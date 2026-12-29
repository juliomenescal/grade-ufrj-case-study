import { COURSE_INDEX, DRAWERS } from '../data/curriculum';
import { clone, getCourse, nextPeriod, suggestDrawer } from './engine';
import { latestFailure } from './cr';
import { isValidGrade, resultOf } from './grade';
import type { AcademicSettings, AppState, Attempt, ComplementaryActivity, CustomCourse, ElectiveCategoryId, ElectiveLink, Status } from './types';

/**
 * Transições puras do estado (sem efeitos colaterais). Todas retornam um NOVO estado.
 * A camada de interface usa apenas estas funções, o que garante as mesmas regras nos testes.
 */

export type Action =
  | { type: 'setStatus'; code: string; status: Status }
  | { type: 'setGrade'; code: string; grade?: number }
  | { type: 'setNotes'; code: string; notes: string }
  | { type: 'addAttempt'; code: string; term: string; result: 'reprovada' | 'aprovada' }
  | { type: 'removeAttempt'; code: string; index: number }
  /** `expect` = a tentativa como foi exibida: se a posição já tiver outra, nada muda (nunca grava na tentativa errada) */
  | { type: 'setAttemptGrade'; code: string; index: number; expect: Attempt; grade?: number }
  | { type: 'planIn'; code: string; period: number | null }
  | { type: 'linkElective'; code: string; drawerId?: string; status?: Status }
  | { type: 'unlinkElective'; code: string }
  | { type: 'moveElective'; code: string; drawerId: string }
  | { type: 'setCountsToward'; code: string; target: ElectiveCategoryId }
  | { type: 'addCustom'; course: CustomCourse; status: Status; grade?: number; drawerId?: string }
  | { type: 'updateCustom'; code: string; patch: Partial<CustomCourse> }
  | { type: 'removeCustom'; code: string }
  | { type: 'upsertActivity'; activity: ComplementaryActivity }
  | { type: 'removeActivity'; id: string }
  | { type: 'updateSettings'; patch: Partial<AcademicSettings> }
  | { type: 'advancePeriod'; results: Record<string, { result: 'aprovada' | 'reprovada'; grade?: number }>; promote: string[]; incrementCompleted: boolean; /** período que está sendo encerrado: evita avanço em dobro */ fromTerm?: string }
  /** plano simulado: só situação e período planejados do que ainda não foi cursado, e vínculos de eletiva que faltavam */
  | { type: 'applyPlan'; plan: Record<string, { status: Status; plannedPeriod?: number }>; electives: Record<string, ElectiveLink> }
  /** `seal`: impressão do conteúdo validado e mostrado ao usuário (importar, restaurar). Sem ela, só dados vindos da nuvem */
  | { type: 'replace'; state: AppState; seal?: string };

function ensureRecord(s: AppState, code: string) {
  return (s.records[code] ??= { status: 'pendente', attempts: [] });
}

function categoryOf(s: AppState, code: string): ElectiveCategoryId | null {
  const c = getCourse(s, code);
  if (!c || c.category === 'obrigatoria') return null;
  return c.category;
}

export function nextTerm(term: string): string {
  const m = /^(\d{4})\/(\d)$/.exec(term);
  if (!m) return term;
  const y = +m[1];
  const t = +m[2];
  return t >= 2 ? `${y + 1}/1` : `${y}/${t + 1}`;
}

/** id novo e único para cada tentativa criada (nunca reaproveitado nem herdado) */
export const newAttemptId = (): string =>
  globalThis.crypto?.randomUUID?.() ?? `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/** eletiva com resultado ou plano precisa de uma gaveta para ser contabilizada */
function ensureDrawer(s: AppState, code: string) {
  const cat = categoryOf(s, code);
  if (cat && !s.electives[code]) s.electives[code] = { code, drawerId: suggestDrawer(s, cat), countsToward: cat };
}

/**
 * Nota final confirmada → situação (≥ 5,0 aprovada; < 5,0 reprovada por média). Regras:
 * - planejada (ou pendente com período futuro) não vira cursada: guarda a nota e mantém a situação;
 * - ajuste manual prevalece: se a nota anterior já estava do mesmo lado da média, a situação não muda
 *   (ex.: reprovação por frequência com 7,0 corrigida para 6,5);
 * - a nota de uma reprovação fica na própria tentativa; uma por semestre, sem duplicar;
 * - corrigir para ≥ 5,0 o MESMO resultado (semestre atual, ou a aprovação que a nota havia derrubado) desfaz aquela
 *   reprovação. Reprovação de semestre anterior é histórico: permanece, e a aprovação é do semestre atual.
 */
function applyFinalGrade(s: AppState, code: string, grade: number, term?: string) {
  const r = ensureRecord(s, code);
  if (r.status === 'planejada' || (r.status === 'pendente' && r.plannedPeriod !== undefined)) {
    r.grade = grade;
    return;
  }
  const at = r.status === 'reprovada' ? latestFailure(r.attempts) : -1;
  const failure = at >= 0 ? r.attempts[at] : undefined;
  const before = failure?.grade ?? r.grade;
  const manual = before !== undefined && resultOf(before) === resultOf(grade);

  if (r.status === 'aprovada' ? manual || resultOf(grade) === 'aprovada' : r.status !== 'reprovada' && resultOf(grade) === 'aprovada') {
    if (r.status !== 'aprovada') r.approvedTerm = term ?? s.settings.currentTerm;
    r.status = 'aprovada';
    r.grade = grade;
  } else if (r.status === 'reprovada' && (manual || resultOf(grade) === 'reprovada')) {
    if (failure) {
      failure.grade = grade;
      delete r.grade;
    } else r.grade = grade;
  } else if (r.status === 'reprovada') {
    const same = failure && (failure.code ?? code) === code && (failure.term === s.settings.currentTerm || failure.term === r.approvedTerm);
    if (same) r.attempts.splice(at, 1);
    r.approvedTerm = same ? failure.term : s.settings.currentTerm;
    r.status = 'aprovada';
    r.grade = grade;
  } else {
    // era aprovação: a reprovação é daquele semestre, e `approvedTerm` guarda a origem caso a nota seja corrigida
    const when = term ?? (r.status === 'aprovada' ? r.approvedTerm : undefined) ?? s.settings.currentTerm;
    const now = r.attempts.find((a) => a.result === 'reprovada' && a.term === when && (a.code ?? code) === code);
    if (now) now.grade = grade;
    else r.attempts.push({ id: newAttemptId(), term: when, result: 'reprovada', grade });
    r.status = 'reprovada';
    delete r.grade;
    if (r.approvedTerm === s.settings.currentTerm) delete r.approvedTerm; // semestre atual: a própria tentativa basta
  }
  delete r.plannedPeriod;
  ensureDrawer(s, code);
}

export function reduce(prev: AppState, action: Action): AppState {
  if (action.type === 'replace') return clone(action.state);
  const s = clone(prev);
  switch (action.type) {
    case 'setStatus': {
      const r = ensureRecord(s, action.code);
      r.status = action.status;
      if (action.status !== 'pendente' && action.status !== 'reprovada') delete r.plannedPeriod;
      const term = s.settings.currentTerm;
      if (action.status === 'reprovada' && prev.records[action.code]?.status !== 'reprovada' && !r.attempts.some((a) => a.result === 'reprovada' && a.term === term)) {
        r.attempts.push({ id: newAttemptId(), term, result: 'reprovada' }); // histórico independente do estado
      }
      if (action.status !== 'aprovada' || prev.records[action.code]?.status !== 'aprovada') delete r.approvedTerm;
      if (action.status === 'aprovada') r.approvedTerm ??= s.settings.currentTerm;
      if (action.status !== 'pendente') ensureDrawer(s, action.code);
      return s;
    }
    case 'setGrade': {
      if (action.grade !== undefined && !isValidGrade(action.grade)) return prev; // inválida: rejeitada, nunca ajustada
      if (action.grade === undefined) delete ensureRecord(s, action.code).grade; // sem nota: a situação é preservada
      else applyFinalGrade(s, action.code, action.grade);
      return s;
    }
    case 'setNotes':
      ensureRecord(s, action.code).notes = action.notes;
      return s;
    case 'addAttempt':
      ensureRecord(s, action.code).attempts.push({ id: newAttemptId(), term: action.term, result: action.result });
      return s;
    case 'removeAttempt':
      ensureRecord(s, action.code).attempts.splice(action.index, 1);
      return s;
    case 'setAttemptGrade': {
      if (action.grade !== undefined && !isValidGrade(action.grade)) return prev;
      const a = s.records[action.code]?.attempts[action.index];
      const e = action.expect;
      if (!a || a.id !== e.id || a.term !== e.term || a.result !== e.result || a.code !== e.code || a.grade !== e.grade) return prev;
      if (action.grade === undefined) delete a.grade;
      else a.grade = action.grade;
      return s;
    }
    case 'planIn': {
      const r = ensureRecord(s, action.code);
      if (r.status === 'aprovada' || r.status === 'cursando') return prev; // não se planeja o que já foi cursado
      const failed = r.attempts.some((a) => a.result === 'reprovada');
      delete r.approvedTerm;
      if (action.period === null) {
        r.status = failed ? 'reprovada' : 'pendente';
        delete r.plannedPeriod;
      } else if (action.period === nextPeriod(s)) {
        r.status = 'planejada';
        delete r.plannedPeriod;
      } else if (action.period === s.settings.currentPeriod) {
        r.status = 'planejada'; // aguardando confirmação da inscrição no período em andamento
        r.plannedPeriod = action.period;
      } else {
        r.status = failed ? 'reprovada' : 'pendente';
        r.plannedPeriod = action.period;
      }
      if (action.period !== null) ensureDrawer(s, action.code);
      return s;
    }
    case 'applyPlan':
      for (const [code, plan] of Object.entries(action.plan)) {
        if (!['planejada', 'pendente', 'reprovada'].includes(plan.status)) continue;
        const r = ensureRecord(s, code);
        if (r.status === 'aprovada' || r.status === 'cursando') continue; // o que foi ou está sendo cursado não é plano
        r.status = plan.status;
        if (plan.plannedPeriod) r.plannedPeriod = plan.plannedPeriod;
        else delete r.plannedPeriod;
      }
      s.electives = { ...clone(action.electives), ...s.electives };
      return s;
    case 'linkElective': {
      const cat = categoryOf(s, action.code);
      if (!cat) return prev;
      const drawer = action.drawerId && DRAWERS.find((d) => d.id === action.drawerId);
      const drawerId = drawer && drawer.category === cat ? drawer.id : suggestDrawer(s, cat);
      s.electives[action.code] = { code: action.code, drawerId, countsToward: s.electives[action.code]?.countsToward ?? cat };
      if (action.status) {
        const r = ensureRecord(s, action.code);
        if (r.status !== 'aprovada') delete r.approvedTerm;
        r.status = action.status;
        if (action.status === 'aprovada') r.approvedTerm ??= s.settings.currentTerm;
      }
      return s;
    }
    case 'unlinkElective': {
      delete s.electives[action.code];
      const r = s.records[action.code];
      // remover o vínculo de uma disciplina ainda não cursada limpa o planejamento;
      // aprovações/cursando continuam registradas no histórico (e voltam a contar ao vincular).
      if (r && (r.status === 'planejada' || r.plannedPeriod)) {
        r.status = r.attempts.some((a) => a.result === 'reprovada') ? 'reprovada' : 'pendente';
        delete r.plannedPeriod;
      }
      return s;
    }
    case 'moveElective': {
      const link = s.electives[action.code];
      const d = DRAWERS.find((x) => x.id === action.drawerId);
      const cat = categoryOf(s, action.code);
      // Só é permitido mover entre gavetas da MESMA categoria (ou da categoria para a qual o excedente foi aproveitado).
      if (!link || !d || (d.category !== cat && d.category !== link.countsToward)) return prev;
      link.drawerId = d.id;
      return s;
    }
    case 'setCountsToward': {
      const link = s.electives[action.code];
      const cat = categoryOf(s, action.code);
      if (!link || !cat) return prev;
      // Única transferência modelada: excedente de outro grupo → livre escolha (confirmação manual).
      if (action.target !== cat && action.target !== 'livre') return prev;
      link.countsToward = action.target;
      const d = DRAWERS.find((x) => x.id === link.drawerId)!;
      if (d.category !== action.target) link.drawerId = suggestDrawer(s, action.target);
      return s;
    }
    case 'addCustom': {
      const code = action.course.code.trim().toUpperCase();
      if (!code || COURSE_INDEX[code] || s.customCourses.some((c) => c.code === code)) return prev;
      if (action.grade !== undefined && !isValidGrade(action.grade)) return prev;
      s.customCourses.push({ ...action.course, code });
      s.records[code] = { status: action.status, attempts: [] };
      const drawer = action.drawerId && DRAWERS.find((d) => d.id === action.drawerId && d.category === 'livre');
      s.electives[code] = { code, drawerId: drawer ? drawer.id : suggestDrawer(s, 'livre'), countsToward: 'livre' };
      if (action.grade !== undefined) applyFinalGrade(s, code, action.grade, /^\d{4}\/\d$/.test(action.course.term?.trim() ?? '') ? action.course.term!.trim() : undefined);
      return s;
    }
    case 'updateCustom': {
      const c = s.customCourses.find((x) => x.code === action.code);
      if (!c) return prev;
      Object.assign(c, { ...action.patch, code: c.code });
      return s;
    }
    case 'removeCustom':
      s.customCourses = s.customCourses.filter((c) => c.code !== action.code);
      delete s.records[action.code];
      delete s.electives[action.code];
      return s;
    case 'upsertActivity': {
      const a = { ...action.activity };
      a.recognizedHours = Math.max(0, a.recognizedHours);
      a.completedHours = Math.max(a.completedHours, a.recognizedHours);
      if (a.status === 'reconhecida' && a.recognizedHours === 0) a.recognizedHours = a.completedHours;
      const i = s.activities.findIndex((x) => x.id === a.id);
      if (i >= 0) s.activities[i] = a;
      else s.activities.push(a);
      return s;
    }
    case 'removeActivity':
      s.activities = s.activities.filter((a) => a.id !== action.id);
      return s;
    case 'updateSettings': {
      const was = Math.max(1, Math.round(s.settings.currentPeriod));
      Object.assign(s.settings, action.patch);
      s.settings.completedPeriods = Math.max(0, Math.round(s.settings.completedPeriods));
      s.settings.currentPeriod = Math.max(1, Math.round(s.settings.currentPeriod));
      // "planejada" sem período quer dizer "no próximo": mudar o período em andamento não pode deslocá-la, então ela fica
      // presa ao período em que estava (como no encerramento). Fora de 1 a 100 o valor é antigo e só está sendo corrigido
      if (action.patch.currentPeriod !== undefined && s.settings.currentPeriod !== was && was <= 100)
        for (const r of Object.values(s.records)) if (r.status === 'planejada') r.plannedPeriod ??= was + 1;
      s.settings.targetPeriods = Math.max(1, Math.round(s.settings.targetPeriods));
      return s;
    }
    case 'advancePeriod': {
      const term = s.settings.currentTerm;
      if (action.fromTerm !== undefined && action.fromTerm !== term) return prev; // já encerrado (clique/dispatch repetido)
      if (Object.values(action.results).some((x) => x.grade !== undefined && !isValidGrade(x.grade))) return prev; // nada parcial
      for (const [code, r] of Object.entries(s.records)) {
        if (r.status !== 'cursando') continue;
        const res = action.results[code];
        if (!res) continue; // sem informação: continua cursando
        if (res.result === 'aprovada') {
          r.status = 'aprovada';
          r.approvedTerm = term;
          if (res.grade !== undefined) r.grade = res.grade;
        } else {
          r.status = 'reprovada';
          r.attempts.push({ id: newAttemptId(), term, result: 'reprovada', ...(res.grade === undefined ? {} : { grade: res.grade }) });
        }
      }
      s.settings.currentPeriod += 1;
      if (action.incrementCompleted) s.settings.completedPeriods += 1;
      s.settings.currentTerm = nextTerm(term);
      const promote = new Set(action.promote);
      const np = nextPeriod(s);
      const cur = s.settings.currentPeriod;
      for (const [code, r] of Object.entries(s.records)) {
        if (r.status === 'planejada' && promote.has(code)) {
          r.status = 'cursando';
          delete r.plannedPeriod;
        } else if (r.status === 'planejada') {
          // encerrar um período NÃO confirma a matrícula: a planejada continua azul, ligada ao período
          // que agora está em andamento (o usuário muda para "cursando" manualmente após a inscrição)
          r.plannedPeriod = Math.max(r.plannedPeriod ?? cur, cur);
        }
        if ((r.status === 'pendente' || r.status === 'reprovada') && r.plannedPeriod !== undefined) {
          if (r.plannedPeriod <= np) {
            r.status = 'planejada';
            delete r.plannedPeriod;
          }
        }
      }
      return s;
    }
  }
}
