import { CATEGORY_INFO, COURSE_INDEX, DRAWERS, OBLIGATORY, isUnconfirmed } from '../data/curriculum';
import type { AppState, CategoryId, Course, ElectiveCategoryId, Status } from './types';

// ───────────────────────── Consulta de disciplinas ─────────────────────────

export function getCourse(state: AppState, code: string): Course | undefined {
  const base = COURSE_INDEX[code];
  if (base) return base;
  const c = state.customCourses.find((x) => x.code === code);
  if (!c) return undefined;
  return {
    code: c.code,
    name: c.name,
    officialName: c.name,
    credits: c.credits,
    hours: c.hours,
    category: 'livre',
    prerequisites: [],
    corequisites: [],
    rulesKnown: false,
    custom: true,
  };
}

export function statusOf(state: AppState, code: string): Status {
  return state.records[code]?.status ?? 'pendente';
}

export function hasFailure(state: AppState, code: string): boolean {
  return (state.records[code]?.attempts ?? []).some((a) => a.result === 'reprovada');
}

export function nextPeriod(state: AppState) {
  return state.settings.currentPeriod + 1;
}

/**
 * O período em andamento pode ser encerrado: nenhuma disciplina continua "cursando" e há resultado
 * (aprovação/reprovação) registrado neste período. Após o avanço, o novo período não tem resultados → falso.
 */
export function canClosePeriod(state: AppState): boolean {
  const term = state.settings.currentTerm;
  const recs = Object.values(state.records);
  if (recs.some((r) => r.status === 'cursando')) return false;
  return recs.some((r) => (r.status === 'aprovada' && r.approvedTerm === term) || r.attempts.some((a) => a.term === term && a.result === 'reprovada'));
}

/**
 * Períodos `first`…`last` para desenhar (colunas, opções). Versões anteriores aceitaram qualquer número nas configurações:
 * o dado fica como está, para ser corrigido, e só o que aparece na tela é limitado.
 */
export const MAX_SHOWN_PERIODS = 120;
export const periodRange = (first: number, last: number): number[] =>
  Array.from({ length: Math.min(MAX_SHOWN_PERIODS, Math.max(0, Math.floor(last - first + 1) || 0)) }, (_, i) => first + i);

/** Período absoluto em que a disciplina está planejada (ou undefined). */
export function plannedPeriodOf(state: AppState, code: string): number | undefined {
  const r = state.records[code];
  if (!r) return undefined;
  if (r.status === 'planejada') return r.plannedPeriod ?? nextPeriod(state);
  if ((r.status === 'pendente' || r.status === 'reprovada') && r.plannedPeriod) return r.plannedPeriod;
  return undefined;
}

// ───────────────────────── Contabilização ─────────────────────────

export interface Bucket {
  credits: number;
  hours: number;
}
const zero = (): Bucket => ({ credits: 0, hours: 0 });
const add = (b: Bucket, c: { credits: number; hours: number }) => {
  b.credits += c.credits;
  b.hours += c.hours;
};

export interface CategoryTotals {
  id: CategoryId | 'ace';
  label: string;
  required: Bucket;
  /** bruto aprovado (pode exceder a exigência) */
  approved: Bucket;
  /** aproveitado para integralização = min(bruto, exigido) */
  effective: Bucket;
  excess: Bucket;
  remaining: Bucket;
  enrolled: Bucket;
  planned: Bucket;
  /** aprovado + cursando + planejado (efetivo, limitado à exigência) */
  projected: Bucket;
  /** créditos aprovados aguardando reconhecimento (ex.: livre manual não reconhecida) */
  pendingRecognition: Bucket;
  count: { approved: number; enrolled: number; planned: number; total?: number };
}

function capped(raw: Bucket, req: Bucket): Bucket {
  return { credits: Math.min(raw.credits, req.credits), hours: Math.min(raw.hours, req.hours) };
}
function finalize(id: CategoryTotals['id'], approved: Bucket, enrolled: Bucket, planned: Bucket, pendingRec: Bucket, count: CategoryTotals['count']): CategoryTotals {
  const info = CATEGORY_INFO[id];
  const required = { credits: info.credits, hours: info.hours };
  const effective = capped(approved, required);
  const proj = capped(
    { credits: approved.credits + enrolled.credits + planned.credits, hours: approved.hours + enrolled.hours + planned.hours },
    required,
  );
  return {
    id,
    label: info.label,
    required,
    approved,
    effective,
    excess: { credits: Math.max(0, approved.credits - required.credits), hours: Math.max(0, approved.hours - required.hours) },
    remaining: { credits: required.credits - effective.credits, hours: required.hours - effective.hours },
    enrolled,
    planned,
    projected: proj,
    pendingRecognition: pendingRec,
    count,
  };
}

export function categoryTotals(state: AppState): Record<CategoryId | 'ace', CategoryTotals> {
  // Obrigatórias
  const ob = { a: zero(), e: zero(), p: zero(), n: { approved: 0, enrolled: 0, planned: 0, total: OBLIGATORY.length } };
  for (const c of OBLIGATORY) {
    const s = statusOf(state, c.code);
    if (s === 'aprovada') add(ob.a, c), ob.n.approved++;
    else if (s === 'cursando') add(ob.e, c), ob.n.enrolled++;
    else if (plannedPeriodOf(state, c.code)) add(ob.p, c), ob.n.planned++;
  }

  // Eletivas: cada disciplina conta em UM único requisito (countsToward).
  const el: Record<ElectiveCategoryId, { a: Bucket; e: Bucket; p: Bucket; r: Bucket; n: CategoryTotals['count'] }> = {
    condicionada: { a: zero(), e: zero(), p: zero(), r: zero(), n: { approved: 0, enrolled: 0, planned: 0 } },
    restrita: { a: zero(), e: zero(), p: zero(), r: zero(), n: { approved: 0, enrolled: 0, planned: 0 } },
    livre: { a: zero(), e: zero(), p: zero(), r: zero(), n: { approved: 0, enrolled: 0, planned: 0 } },
  };
  const seen = new Set<string>();
  for (const link of Object.values(state.electives)) {
    if (seen.has(link.code)) continue;
    seen.add(link.code);
    const c = getCourse(state, link.code);
    if (!c) continue;
    const b = el[link.countsToward];
    const s = statusOf(state, c.code);
    const custom = state.customCourses.find((x) => x.code === c.code);
    if (s === 'aprovada') {
      if (custom && !custom.recognized) add(b.r, c);
      else add(b.a, c), b.n.approved++;
    } else if (s === 'cursando') add(b.e, c), b.n.enrolled++;
    else if (plannedPeriodOf(state, c.code)) add(b.p, c), b.n.planned++;
  }

  // ACE (horas; nunca convertidas em créditos)
  const ace = { a: zero(), e: zero(), p: zero(), r: zero() };
  for (const act of state.activities) {
    ace.a.hours += act.recognizedHours;
    if (act.status === 'concluida') ace.r.hours += Math.max(0, act.completedHours - act.recognizedHours);
    if (act.status === 'andamento') ace.e.hours += Math.max(0, act.expectedHours - act.recognizedHours);
    if (act.status === 'planejada') ace.p.hours += act.expectedHours;
  }

  return {
    obrigatoria: finalize('obrigatoria', ob.a, ob.e, ob.p, zero(), ob.n),
    condicionada: finalize('condicionada', el.condicionada.a, el.condicionada.e, el.condicionada.p, el.condicionada.r, el.condicionada.n),
    restrita: finalize('restrita', el.restrita.a, el.restrita.e, el.restrita.p, el.restrita.r, el.restrita.n),
    livre: finalize('livre', el.livre.a, el.livre.e, el.livre.p, el.livre.r, el.livre.n),
    ace: finalize('ace', ace.a, ace.e, ace.p, ace.r, { approved: 0, enrolled: 0, planned: 0 }),
  };
}

export interface Overall {
  requiredCredits: number;
  requiredHours: number;
  effectiveCredits: number;
  effectiveHours: number;
  rawCredits: number;
  remainingCredits: number;
  remainingHours: number;
  enrolledCredits: number;
  enrolledHours: number;
  plannedCredits: number;
  plannedHours: number;
  creditPct: number;
  hoursPct: number;
  categories: Record<CategoryId | 'ace', CategoryTotals>;
}

export function overall(state: AppState): Overall {
  const cats = categoryTotals(state);
  const list = Object.values(cats);
  const sum = (f: (c: CategoryTotals) => number) => list.reduce((s, c) => s + f(c), 0);
  const requiredCredits = sum((c) => c.required.credits);
  const requiredHours = sum((c) => c.required.hours);
  const effectiveCredits = sum((c) => c.effective.credits);
  const effectiveHours = sum((c) => c.effective.hours);
  return {
    requiredCredits,
    requiredHours,
    effectiveCredits,
    effectiveHours,
    rawCredits: sum((c) => c.approved.credits),
    remainingCredits: requiredCredits - effectiveCredits,
    remainingHours: requiredHours - effectiveHours,
    enrolledCredits: sum((c) => c.enrolled.credits),
    enrolledHours: sum((c) => c.enrolled.hours),
    plannedCredits: sum((c) => c.planned.credits),
    plannedHours: sum((c) => c.planned.hours),
    creditPct: requiredCredits ? effectiveCredits / requiredCredits : 0,
    hoursPct: requiredHours ? effectiveHours / requiredHours : 0,
    categories: cats,
  };
}

// ───────────────────────── Gavetas ─────────────────────────

export interface DrawerSummary {
  id: string;
  category: ElectiveCategoryId;
  period: number;
  target: number;
  approved: number;
  enrolled: number;
  planned: number;
  codes: string[];
  approvedCount: number;
}

export function drawerSummaries(state: AppState): DrawerSummary[] {
  return DRAWERS.map((d) => {
    const links = Object.values(state.electives).filter((l) => l.drawerId === d.id);
    const s: DrawerSummary = { id: d.id, category: d.category, period: d.period, target: d.targetCredits, approved: 0, enrolled: 0, planned: 0, codes: [], approvedCount: 0 };
    for (const l of links) {
      const c = getCourse(state, l.code);
      if (!c) continue;
      s.codes.push(l.code);
      const st = statusOf(state, l.code);
      if (st === 'aprovada') (s.approved += c.credits), s.approvedCount++;
      else if (st === 'cursando') s.enrolled += c.credits;
      else if (plannedPeriodOf(state, l.code)) s.planned += c.credits;
    }
    return s;
  });
}

/** Primeira gaveta da categoria com espaço projetado; senão a última da categoria. */
export function suggestDrawer(state: AppState, category: ElectiveCategoryId): string {
  const sums = drawerSummaries(state).filter((d) => d.category === category);
  const free = sums.find((d) => d.approved + d.enrolled + d.planned < d.target);
  return (free ?? sums[sums.length - 1]).id;
}

// ───────────────────────── Pré-requisitos e correquisitos ─────────────────────────

export type AvailabilityKind = 'concluida' | 'disponivel' | 'condicional' | 'bloqueada' | 'nao-verificada';

export interface Availability {
  kind: AvailabilityKind;
  /** requisitos já cumpridos */
  met: string[];
  /** requisitos sendo cursados agora (liberam se aprovado) */
  conditional: string[];
  /** requisitos pendentes */
  missing: string[];
  /** correquisitos não atendidos */
  coreqMissing: string[];
  /** correquisitos atendidos por cursar simultaneamente */
  coreqSimultaneous: string[];
  reasons: string[];
}

/**
 * Avalia se a disciplina pode ser cursada.
 * @param inPeriod período (absoluto) em que se pretende cursar; padrão = próximo período.
 */
export function availability(state: AppState, code: string, inPeriod?: number): Availability {
  const c = getCourse(state, code);
  const res: Availability = { kind: 'disponivel', met: [], conditional: [], missing: [], coreqMissing: [], coreqSimultaneous: [], reasons: [] };
  if (!c) return { ...res, kind: 'nao-verificada', reasons: ['Disciplina não encontrada na base.'] };
  const own = statusOf(state, code);
  if (own === 'aprovada') return { ...res, kind: 'concluida' };
  if (!c.rulesKnown) {
    return { ...res, kind: 'nao-verificada', reasons: ['Pré-requisitos desta eletiva não constam nos documentos — verifique no SIGA.'] };
  }
  const target = own === 'cursando' ? state.settings.currentPeriod : inPeriod ?? plannedPeriodOf(state, code) ?? nextPeriod(state);
  const current = state.settings.currentPeriod;

  for (const p of c.prerequisites) {
    const s = statusOf(state, p);
    const pp = plannedPeriodOf(state, p);
    if (s === 'aprovada') res.met.push(p);
    else if (s === 'cursando' && own !== 'cursando') res.conditional.push(p);
    else if (pp && pp < target) res.conditional.push(p);
    else res.missing.push(p);
  }
  for (const q of c.corequisites) {
    const s = statusOf(state, q);
    const pq = plannedPeriodOf(state, q);
    if (s === 'aprovada') res.met.push(q);
    else if (s === 'cursando' && (own === 'cursando' || target > current)) {
      if (own === 'cursando') res.coreqSimultaneous.push(q);
      else res.conditional.push(q);
    } else if (pq && pq <= target) {
      if (pq === target) res.coreqSimultaneous.push(q);
      else res.conditional.push(q);
    } else res.coreqMissing.push(q);
  }

  const name = (x: string) => `${x} (${getCourse(state, x)?.name ?? x})`;
  if (res.missing.length) res.reasons.push(`Pré-requisito pendente: ${res.missing.map(name).join(', ')}.`);
  const unconf = [...res.missing, ...res.conditional].filter((p) => isUnconfirmed(p, code));
  if (unconf.length) res.reasons.push(`Regra lida da grade, ainda a confirmar no SIGA: ${unconf.join(', ')} → ${code}.`);
  if (res.coreqMissing.length)
    res.reasons.push(`Correquisito: ${res.coreqMissing.map(name).join(', ')} deve estar aprovado ou ser cursado no mesmo período.`);
  if (res.conditional.length) res.reasons.push(`Libera se houver aprovação em: ${res.conditional.map(name).join(', ')}.`);
  if (res.coreqSimultaneous.length) res.reasons.push(`Correquisito cursado simultaneamente: ${res.coreqSimultaneous.map(name).join(', ')}.`);

  res.kind = res.missing.length || res.coreqMissing.length ? 'bloqueada' : res.conditional.length ? 'condicional' : 'disponivel';
  return res;
}

/** Bloqueio é propriedade independente do estado: só faz sentido para o que ainda não foi cursado/aprovado. */
export function isBlocked(state: AppState, code: string): boolean {
  const s = statusOf(state, code);
  if (s === 'aprovada' || s === 'cursando') return false;
  return availability(state, code).kind === 'bloqueada';
}

// ───────────────────────── Simulação (sem efeitos) ─────────────────────────

export function clone<T>(x: T): T {
  return structuredClone(x);
}

/** Aplica "aprovado em tudo que está cursando" em uma CÓPIA do estado. */
export function withCurrentApproved(state: AppState, failed: string[] = []): AppState {
  const s = clone(state);
  for (const [code, r] of Object.entries(s.records)) {
    if (r.status !== 'cursando') continue;
    if (failed.includes(code)) {
      r.status = 'reprovada';
      r.attempts.push({ term: s.settings.currentTerm, result: 'reprovada' });
    } else r.status = 'aprovada';
  }
  return s;
}

export interface PaceInfo {
  remainingCredits: number;
  remainingHours: number;
  periodsLeft: number;
  avgCredits: number | null;
  avgHours: number | null;
  note?: string;
}

function pace(remainingCredits: number, remainingHours: number, periodsLeft: number): PaceInfo {
  if (remainingCredits <= 0 && remainingHours <= 0)
    return { remainingCredits: 0, remainingHours: 0, periodsLeft, avgCredits: 0, avgHours: 0, note: 'Todos os requisitos quantitativos foram cumpridos.' };
  if (periodsLeft <= 0)
    return { remainingCredits, remainingHours, periodsLeft, avgCredits: null, avgHours: null, note: 'A meta já foi atingida ou ultrapassada sem concluir os requisitos — ajuste a meta.' };
  return { remainingCredits, remainingHours, periodsLeft, avgCredits: remainingCredits / periodsLeft, avgHours: remainingHours / periodsLeft };
}

/** Cenário atual: períodos restantes = meta − integralizados. */
export function paceNow(state: AppState, target = state.settings.targetPeriods): PaceInfo {
  const o = overall(state);
  return pace(o.remainingCredits, o.remainingHours, target - state.settings.completedPeriods);
}

/** Cenário após aprovação nas disciplinas atuais: períodos futuros = meta − período atual. */
export function paceAfterCurrent(state: AppState, target = state.settings.targetPeriods, failed: string[] = []): PaceInfo {
  const o = overall(withCurrentApproved(state, failed));
  return pace(o.remainingCredits, o.remainingHours, target - state.settings.currentPeriod);
}
