import { COURSE_INDEX, DRAWERS } from '../data/curriculum';
import { nextTerm, type Action } from './actions';
import { leaves, same } from './changes';
import { latestFailure } from './cr';
import { getCourse } from './engine';
import { PASSING_GRADE, isValidGrade } from './grade';
import type { AppState, Attempt, CourseRecord, ElectiveCategoryId } from './types';

/**
 * CONTRATO DAS AÇÕES: o efeito EXATO que cada ação do usuário pode ter, calculado só a partir do estado
 * anterior e do pedido, nunca do resultado. O que `reduce` produziu é comparado com isto antes de valer: registro fora da
 * lista tem de estar idêntico; registro da lista tem de ter o valor previsto, inteiro. Assim um defeito não aproveita uma
 * edição legítima para mudar outra disciplina, nem outra coisa na mesma.
 *
 * Não é uma segunda implementação das regras acadêmicas (créditos, CRA, requisitos e gavetas ficam em engine/cr): é a
 * tabela de efeitos. Ação nova ou regra mudada em actions.ts → atualizar aqui; contract.test.ts compara os dois em
 * milhares de estados sorteados e acusa qualquer divergência.
 */
type Check = (v: unknown, before: AppState) => boolean;
/** valor final esperado; função = condição; undefined = não pode existir */
type Effects = Map<string, unknown | Check>;

/** identificador novo: texto não vazio que nenhuma tentativa da disciplina já usa */
const newId = (old: Attempt[]): Check => (v) => typeof v === 'string' && v.trim() !== '' && !old.some((t) => t.id === v);

function fits(actual: unknown, want: unknown, before: AppState): boolean {
  if (typeof want === 'function') return (want as Check)(actual, before);
  if (Array.isArray(want)) return Array.isArray(actual) && actual.length === want.length && want.every((w, i) => fits(actual[i], w, before));
  if (want && typeof want === 'object') {
    if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false;
    const keys = (o: object) => Object.keys(o).filter((k) => (o as Record<string, unknown>)[k] !== undefined);
    return keys(actual).length === keys(want).length && keys(want).every((k) => fits((actual as Record<string, unknown>)[k], (want as Record<string, unknown>)[k], before));
  }
  return same(actual, want);
}

const pass = (g: number) => g >= PASSING_GRADE;
const failedBefore = (r: CourseRecord) => r.attempts.some((t) => t.result === 'reprovada');

/** efeitos do pedido sobre o estado anterior; `null` = a ação não se aplica e nada pode mudar */
function effects(s: AppState, a: Exclude<Action, { type: 'replace' }>): Effects | null {
  const out: Effects = new Map();
  const now = s.settings.currentTerm;
  const rec = (code: string): CourseRecord => s.records[code] ?? { status: 'pendente', attempts: [] };
  const setRec = (code: string, patch: Partial<Record<keyof CourseRecord, unknown>>) => void out.set(`r/${code}`, { ...rec(code), ...patch });
  const category = (code: string) => {
    const c = getCourse(s, code)?.category;
    return c && c !== 'obrigatoria' ? c : null;
  };
  const drawerOf = (cat: ElectiveCategoryId): Check => (v) => DRAWERS.some((d) => d.id === v && d.category === cat);
  /** quem passa a ter resultado ou plano ganha uma gaveta da própria categoria, se ainda não tiver */
  const withDrawer = (code: string) => {
    const cat = category(code);
    if (cat && !s.electives[code]) out.set(`e/${code}`, { code, drawerId: drawerOf(cat), countsToward: cat });
  };
  const failure = (r: CourseRecord, term: string, grade?: number) => [...r.attempts, { id: newId(r.attempts), term, result: 'reprovada', ...(grade === undefined ? {} : { grade }) }];

  /** nota final confirmada: onde ela fica e que situação resulta */
  const final = (code: string, r: CourseRecord, grade: number, term?: string): Record<string, unknown> => {
    if (r.status === 'planejada' || (r.status === 'pendente' && r.plannedPeriod !== undefined)) return { ...r, grade };
    const base = { ...r, plannedPeriod: undefined };
    const at = r.status === 'reprovada' ? latestFailure(r.attempts) : -1;
    const last = r.attempts[at] as Attempt | undefined;
    const old = last?.grade ?? r.grade;
    const decided = r.status === 'aprovada' || r.status === 'reprovada';
    // mesma faixa da nota anterior: a situação escolhida à mão prevalece
    const status = decided && old !== undefined && pass(old) === pass(grade) ? r.status : pass(grade) ? 'aprovada' : 'reprovada';
    if (status === 'aprovada') {
      if (r.status === 'aprovada') return { ...base, grade };
      // corrige a própria reprovação (deste semestre, ou a que uma nota derrubou): ela deixa de existir
      const undo = !!last && (last.code ?? code) === code && (last.term === now || last.term === r.approvedTerm);
      if (r.status === 'reprovada') return { ...base, status, grade, approvedTerm: undo ? last.term : now, attempts: undo ? r.attempts.filter((_, i) => i !== at) : r.attempts };
      return { ...base, status, grade, approvedTerm: term ?? now };
    }
    if (r.status === 'reprovada') return last ? { ...base, grade: undefined, attempts: r.attempts.map((t, i) => (i === at ? { ...t, grade } : t)) } : { ...base, grade };
    const when = term ?? (r.status === 'aprovada' ? r.approvedTerm : undefined) ?? now;
    const i = r.attempts.findIndex((t) => t.result === 'reprovada' && t.term === when && (t.code ?? code) === code);
    return { ...base, status, grade: undefined, approvedTerm: r.approvedTerm === now ? undefined : r.approvedTerm, attempts: i >= 0 ? r.attempts.map((t, j) => (j === i ? { ...t, grade } : t)) : failure(r, when, grade) };
  };

  switch (a.type) {
    case 'setNotes':
      setRec(a.code, { notes: a.notes });
      break;
    case 'setGrade': {
      if (a.grade !== undefined && !isValidGrade(a.grade)) return null;
      const r = rec(a.code);
      if (a.grade === undefined) setRec(a.code, { grade: undefined });
      else {
        out.set(`r/${a.code}`, final(a.code, r, a.grade));
        if (r.status !== 'planejada' && !(r.status === 'pendente' && r.plannedPeriod !== undefined)) withDrawer(a.code);
      }
      break;
    }
    case 'setStatus': {
      const r = rec(a.code);
      const open = a.status === 'pendente' || a.status === 'reprovada';
      const fresh = a.status === 'reprovada' && r.status !== 'reprovada' && !r.attempts.some((t) => t.result === 'reprovada' && t.term === now);
      setRec(a.code, {
        status: a.status,
        plannedPeriod: open ? r.plannedPeriod : undefined,
        approvedTerm: a.status !== 'aprovada' ? undefined : ((r.status === 'aprovada' ? r.approvedTerm : undefined) ?? now),
        attempts: fresh ? failure(r, now) : r.attempts,
      });
      if (a.status !== 'pendente') withDrawer(a.code);
      break;
    }
    case 'addAttempt':
      setRec(a.code, { attempts: [...rec(a.code).attempts, { id: newId(rec(a.code).attempts), term: a.term, result: a.result }] });
      break;
    case 'removeAttempt':
      setRec(a.code, { attempts: rec(a.code).attempts.filter((_, i) => i !== a.index) });
      break;
    case 'setAttemptGrade': {
      const t = s.records[a.code]?.attempts[a.index];
      const { id, term, result, code, grade } = a.expect;
      if ((a.grade !== undefined && !isValidGrade(a.grade)) || !t || !same([t.id, t.term, t.result, t.code, t.grade], [id, term, result, code, grade])) return null;
      setRec(a.code, { attempts: rec(a.code).attempts.map((x, i) => (i === a.index ? { ...x, grade: a.grade } : x)) });
      break;
    }
    case 'planIn': {
      const r = rec(a.code);
      if (r.status === 'aprovada' || r.status === 'cursando') return null;
      const cur = s.settings.currentPeriod;
      const near = a.period === cur + 1 || a.period === cur; // o próximo período ou, à espera da inscrição, o em andamento
      setRec(a.code, { approvedTerm: undefined, status: near ? 'planejada' : failedBefore(r) ? 'reprovada' : 'pendente', plannedPeriod: a.period === null || a.period === cur + 1 ? undefined : a.period });
      if (a.period !== null) withDrawer(a.code);
      break;
    }
    case 'applyPlan':
      // simulação: só situação e período planejados do que ainda não foi cursado, e vínculos que faltavam
      for (const [code, plan] of Object.entries(a.plan)) {
        const r = rec(code);
        if (r.status !== 'aprovada' && r.status !== 'cursando' && ['planejada', 'pendente', 'reprovada'].includes(plan.status)) setRec(code, { status: plan.status, plannedPeriod: plan.plannedPeriod || undefined });
      }
      for (const [code, link] of Object.entries(a.electives)) if (!s.electives[code]) out.set(`e/${code}`, link);
      break;
    case 'linkElective': {
      const cat = category(a.code);
      if (!cat) return null;
      const chosen = DRAWERS.some((d) => d.id === a.drawerId && d.category === cat);
      out.set(`e/${a.code}`, { code: a.code, drawerId: chosen ? a.drawerId : drawerOf(cat), countsToward: s.electives[a.code]?.countsToward ?? cat });
      if (a.status) {
        const r = rec(a.code);
        const kept = r.status === 'aprovada' ? r.approvedTerm : undefined;
        setRec(a.code, { status: a.status, approvedTerm: a.status === 'aprovada' ? (kept ?? now) : kept });
      }
      break;
    }
    case 'unlinkElective': {
      out.set(`e/${a.code}`, undefined);
      const r = s.records[a.code];
      if (r && (r.status === 'planejada' || r.plannedPeriod)) setRec(a.code, { status: failedBefore(r) ? 'reprovada' : 'pendente', plannedPeriod: undefined });
      break;
    }
    case 'moveElective': {
      const link = s.electives[a.code];
      const d = DRAWERS.find((x) => x.id === a.drawerId);
      if (!link || !d || (d.category !== category(a.code) && d.category !== link.countsToward)) return null;
      out.set(`e/${a.code}`, { ...link, drawerId: a.drawerId });
      break;
    }
    case 'setCountsToward': {
      const link = s.electives[a.code];
      const cat = category(a.code);
      if (!link || !cat || (a.target !== cat && a.target !== 'livre')) return null;
      const stays = DRAWERS.find((x) => x.id === link.drawerId)?.category === a.target;
      out.set(`e/${a.code}`, { ...link, countsToward: a.target, drawerId: stays ? link.drawerId : drawerOf(a.target) });
      break;
    }
    case 'addCustom': {
      const code = a.course.code.trim().toUpperCase();
      if (!code || COURSE_INDEX[code] || s.customCourses.some((c) => c.code === code) || (a.grade !== undefined && !isValidGrade(a.grade))) return null;
      const term = a.course.term?.trim() ?? '';
      const r: CourseRecord = { status: a.status, attempts: [] };
      const chosen = DRAWERS.some((d) => d.id === a.drawerId && d.category === 'livre');
      out.set(`c/${code}`, { ...a.course, code });
      out.set(`r/${code}`, a.grade === undefined ? r : final(code, r, a.grade, /^\d{4}\/\d$/.test(term) ? term : undefined));
      out.set(`e/${code}`, { code, drawerId: chosen ? a.drawerId : drawerOf('livre'), countsToward: 'livre' });
      break;
    }
    case 'updateCustom': {
      const c = s.customCourses.find((x) => x.code === a.code);
      if (!c) return null;
      out.set(`c/${a.code}`, { ...c, ...a.patch, code: a.code });
      break;
    }
    case 'removeCustom':
      for (const k of ['c', 'r', 'e']) out.set(`${k}/${a.code}`, undefined);
      break;
    case 'upsertActivity': {
      const x = a.activity;
      const recognized = Math.max(0, x.recognizedHours);
      const completed = Math.max(x.completedHours, recognized); // horas reconhecidas foram cumpridas
      out.set(`a/${x.id}`, { ...x, completedHours: completed, recognizedHours: x.status === 'reconhecida' && recognized === 0 ? completed : recognized });
      break;
    }
    case 'removeActivity':
      out.set(`a/${a.id}`, undefined);
      break;
    case 'updateSettings': {
      const least = { completedPeriods: 0, currentPeriod: 1, targetPeriods: 1 } as Record<string, number>;
      // os três períodos são sempre inteiros, inclusive os que o pedido não cita (valores antigos digitados com vírgula)
      for (const [k, v] of Object.entries({ ...s.settings, ...a.patch })) out.set(`${k === 'theme' || k === 'gridView' ? 'p' : 's'}/${k}`, k in least ? Math.max(least[k], Math.round(v as number)) : v);
      // outro período em andamento: a planejada "para o próximo" continua no período em que estava
      const from = Math.max(1, Math.round(s.settings.currentPeriod));
      if (from <= 100 && a.patch.currentPeriod !== undefined && Math.max(1, Math.round(a.patch.currentPeriod)) !== from)
        for (const [code, r] of Object.entries(s.records)) if (r.status === 'planejada' && r.plannedPeriod === undefined) out.set(`r/${code}`, { ...r, plannedPeriod: from + 1 });
      break;
    }
    case 'advancePeriod': {
      if ((a.fromTerm !== undefined && a.fromTerm !== now) || Object.values(a.results).some((x) => x.grade !== undefined && !isValidGrade(x.grade))) return null;
      const cur = s.settings.currentPeriod + 1;
      for (const [code, r] of Object.entries(s.records)) {
        const got = r.status === 'cursando' ? a.results[code] : undefined;
        let n: Record<string, unknown> = r as never;
        if (got?.result === 'aprovada') n = { ...r, status: 'aprovada', approvedTerm: now, grade: got.grade ?? r.grade };
        else if (got) n = { ...r, status: 'reprovada', attempts: failure(r, now, got.grade) };
        const planned = n.plannedPeriod as number | undefined;
        if (n.status === 'planejada') n = a.promote.includes(code) ? { ...n, status: 'cursando', plannedPeriod: undefined } : { ...n, plannedPeriod: Math.max(planned ?? cur, cur) };
        else if ((n.status === 'pendente' || n.status === 'reprovada') && planned !== undefined && planned <= cur + 1) n = { ...n, status: 'planejada', plannedPeriod: undefined };
        out.set(`r/${code}`, n);
      }
      out.set('s/currentPeriod', cur);
      out.set('s/currentTerm', nextTerm(now));
      if (a.incrementCompleted) out.set('s/completedPeriods', s.settings.completedPeriods + 1);
      break;
    }
  }
  return out;
}

/** quem mudou o que não podia (caminho do registro); null = o resultado é exatamente o pedido */
export function breach(before: AppState, a: Action, after: AppState): string | null {
  const was = leaves(before);
  const is = leaves(after);
  // substituição total (importar, restaurar): só o conteúdo que foi validado e mostrado ao usuário, sem tirar nem pôr
  const want: Effects = a.type === 'replace' ? new Map(leaves(a.state)) : (effects(before, a) ?? new Map());
  if (a.type === 'replace') for (const p of was.keys()) if (!want.has(p)) want.set(p, undefined);
  for (const [p, w] of want) if (w === undefined ? is.has(p) : !is.has(p) || !fits(is.get(p), w, before)) return p;
  for (const [p, v] of is) if (!want.has(p) && !(was.has(p) && same(was.get(p), v))) return p;
  for (const p of was.keys()) if (!want.has(p) && !is.has(p)) return p;
  // a comparação é por chave: registro repetido numa lista se esconderia atrás do outro
  for (const [list, id] of [['customCourses', 'code'], ['activities', 'id']] as const) {
    const ids = (s: AppState) => (s[list] as unknown as Array<Record<string, string>>).map((x) => x[id]);
    const times = (xs: string[], x: string) => xs.filter((y) => y === x).length;
    const was = ids(before);
    const n = ids(after);
    const twice = n.find((x, i) => n.indexOf(x) !== i && times(n, x) > times(was, x));
    if (twice !== undefined) return `${list === 'activities' ? 'a' : 'c'}/${twice}`;
  }
  return null;
}
