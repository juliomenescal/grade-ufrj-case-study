/** Sorteio de estados, ações e defeitos SINTÉTICOS para os testes de propriedade (nunca importado pelo app). */
import { DRAWERS, ELECTIVES, OBLIGATORY } from '../data/curriculum';
import type { Action } from './actions';
import { EMPTY_SEED, buildInitialState } from './seed';
import type { ActivityStatus, AppState, Attempt, CourseRecord, Status } from './types';

export type Rnd = () => number;
/** mulberry32: a mesma semente repete exatamente a mesma sequência */
export const semente = (n: number): Rnd => () => {
  n = (n + 0x6d2b79f5) | 0;
  let t = Math.imul(n ^ (n >>> 15), 1 | n);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
export const um = <T>(r: Rnd, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
const talvez = (r: Rnd, p: number) => r() < p;
const STATUS: Status[] = ['aprovada', 'cursando', 'planejada', 'reprovada', 'pendente'];
const TERMOS = ['2024/1', '2024/2', '2025/1', '2025/2', '2026/1', '2026/2', 'livre'];
const nota = (r: Rnd) => um(r, [0, 3, 4.9, 5, 5.5, 7, 8.25, 10]);
const OBR = OBLIGATORY.slice(0, 14).map((c) => c.code);
const ELE = ELECTIVES.filter((_, i) => i % 15 === 0).map((c) => c.code);
const MAN = ['LIV001', 'LIV002', 'LIV003'];
let n = 0;

const tentativa = (r: Rnd): Attempt => ({ ...(talvez(r, 0.6) ? { id: `t${++n}` } : {}), term: um(r, TERMOS), result: talvez(r, 0.85) ? 'reprovada' : 'aprovada', ...(talvez(r, 0.6) ? { grade: nota(r) } : {}), ...(talvez(r, 0.15) ? { code: um(r, OBR) } : {}), ...(talvez(r, 0.1) ? { note: 'obs' } : {}) });
const registro = (r: Rnd): CourseRecord => ({
  status: um(r, STATUS),
  attempts: Array.from({ length: talvez(r, 0.5) ? 0 : 1 + Math.floor(r() * 3) }, () => tentativa(r)),
  ...(talvez(r, 0.5) ? { grade: nota(r) } : {}),
  ...(talvez(r, 0.4) ? { approvedTerm: um(r, TERMOS) } : {}),
  ...(talvez(r, 0.3) ? { plannedPeriod: 5 + Math.floor(r() * 5) } : {}),
  ...(talvez(r, 0.2) ? { notes: um(r, ['anotação', 'rever "prova"', 'linha\nnova']) } : {}),
});
/** estado válido qualquer, inclusive combinações que só versões antigas deixavam gravadas */
export function estado(r: Rnd): AppState {
  const s = buildInitialState(EMPTY_SEED);
  s.settings = { ...s.settings, completedPeriods: 5, currentPeriod: 6, currentTerm: '2026/2' };
  for (const c of OBR) talvez(r, 0.8) && (s.records[c] = registro(r));
  for (const c of ELE.slice(0, 5)) {
    if (talvez(r, 0.5)) s.records[c] = registro(r);
    const cat = ELECTIVES.find((x) => x.code === c)!.category as 'condicionada';
    if (talvez(r, 0.5)) s.electives[c] = { code: c, drawerId: um(r, DRAWERS.filter((d) => d.category === cat)).id, countsToward: cat };
  }
  if (talvez(r, 0.6)) {
    s.customCourses.push({ code: 'LIV001', name: 'Livre', credits: 4, hours: 60, recognized: talvez(r, 0.5) });
    s.records.LIV001 = registro(r);
    if (talvez(r, 0.7)) s.electives.LIV001 = { code: 'LIV001', drawerId: 'livre-9', countsToward: 'livre' };
  }
  for (let i = 0; i < 3; i++) talvez(r, 0.5) && s.activities.push({ id: `a${i}`, name: `Atividade ${i}`, category: 'Extensão', expectedHours: 60, completedHours: 30, recognizedHours: talvez(r, 0.5) ? 20 : 0, status: 'andamento', ...(talvez(r, 0.4) ? { notes: 'x' } : {}) });
  if (talvez(r, 0.5)) s.occurrences.EEL170 = 'T';
  if (talvez(r, 0.5)) s.otherAttempts.push({ code: 'ZZZ1', name: 'Fora', term: '2023/1', result: 'reprovada', grade: 2 }, { code: 'ZZZ2', name: 'Fora 2', term: '2023/2', result: 'aprovada' });
  return s;
}

/** qualquer ação da interface, inclusive repetida, sem efeito ou fora de hora */
export function acao(r: Rnd, s: AppState): Action {
  const code = um(r, [...OBR, ...ELE, ...MAN]);
  const at = s.records[code]?.attempts ?? [];
  const index = Math.floor(r() * (at.length + 0.3));
  const cursando = Object.entries(s.records).filter(([, x]) => x.status === 'cursando').map(([c]) => c);
  const planejadas = Object.entries(s.records).filter(([, x]) => x.status === 'planejada').map(([c]) => c);
  return um<() => Action>(r, [
    () => ({ type: 'setStatus', code, status: um(r, STATUS) }),
    () => ({ type: 'setGrade', code, grade: talvez(r, 0.2) ? undefined : nota(r) }),
    () => ({ type: 'setGrade', code, grade: nota(r) }),
    () => ({ type: 'setNotes', code, notes: um(r, ['', 'nova', 'anotação']) }),
    () => ({ type: 'addAttempt', code, term: um(r, TERMOS), result: um(r, ['reprovada', 'aprovada'] as const) }),
    () => ({ type: 'removeAttempt', code, index }),
    () => ({ type: 'setAttemptGrade', code, index, expect: at[index] ?? { term: 'x', result: 'reprovada' }, grade: talvez(r, 0.3) ? undefined : nota(r) }),
    () => ({ type: 'planIn', code, period: talvez(r, 0.2) ? null : 5 + Math.floor(r() * 6) }),
    () => ({ type: 'linkElective', code: um(r, ELE), drawerId: talvez(r, 0.5) ? um(r, DRAWERS).id : undefined, status: talvez(r, 0.5) ? um(r, STATUS) : undefined }),
    () => ({ type: 'unlinkElective', code: um(r, Object.keys(s.electives).concat(code)) }),
    () => ({ type: 'moveElective', code: um(r, Object.keys(s.electives).concat(code)), drawerId: um(r, DRAWERS).id }),
    () => ({ type: 'setCountsToward', code: um(r, Object.keys(s.electives).concat(code)), target: um(r, ['livre', 'condicionada', 'restrita'] as const) }),
    () => ({ type: 'addCustom', course: { code: um(r, MAN).toLowerCase(), name: 'Manual', credits: 2, hours: 30, recognized: true, ...(talvez(r, 0.5) ? { term: um(r, TERMOS) } : {}) }, status: um(r, STATUS), grade: talvez(r, 0.5) ? nota(r) : undefined, drawerId: talvez(r, 0.5) ? 'livre-10' : undefined }),
    () => ({ type: 'updateCustom', code: um(r, MAN), patch: um(r, [{ recognized: true }, { name: 'Outro nome', credits: 3 }]) }),
    () => ({ type: 'removeCustom', code: um(r, MAN) }),
    () => ({ type: 'upsertActivity', activity: { id: um(r, ['a0', 'a1', 'a9']), name: 'Editada', category: 'Pesquisa', expectedHours: 90, completedHours: um(r, [0, 30, 90]), recognizedHours: um(r, [-5, 0, 45]), status: um(r, ['planejada', 'andamento', 'concluida', 'reconhecida'] as ActivityStatus[]) } }),
    () => ({ type: 'removeActivity', id: um(r, ['a0', 'a1', 'a2', 'a9']) }),
    () => ({ type: 'updateSettings', patch: um(r, [{ targetPeriods: 11 }, { targetPeriods: 2.5 }, { currentPeriod: -1 }, { currentTerm: '2027/1' }, { preferredLoad: 20.5 }, { theme: 'dark' as const }, { gridView: 'period' as const }]) }),
    () => ({ type: 'advancePeriod', results: Object.fromEntries(cursando.filter(() => talvez(r, 0.8)).map((c) => [c, { result: um(r, ['aprovada', 'reprovada'] as const), ...(talvez(r, 0.5) ? { grade: nota(r) } : {}) }])), promote: planejadas.filter(() => talvez(r, 0.2)), incrementCompleted: talvez(r, 0.7), fromTerm: talvez(r, 0.8) ? s.settings.currentTerm : '2020/1' }),
    () => ({ type: 'applyPlan', plan: Object.fromEntries([code, um(r, OBR), um(r, ELE)].map((c) => [c, { status: um(r, STATUS), ...(talvez(r, 0.5) ? { plannedPeriod: 7 + Math.floor(r() * 3) } : {}) }])), electives: talvez(r, 0.5) ? { [ELE[6]]: { code: ELE[6], drawerId: 'condicionada-9', countsToward: 'condicionada' } } : {} }),
  ])();
}

/**
 * Defeitos: cada um altera uma cópia do estado como uma falha de programa alteraria. Devolve null se não se aplica.
 * `alvo`: disciplina que a ação legítima acabou de mudar (os defeitos mais difíceis são os que a acompanham).
 */
export const DEFEITOS: Record<string, (r: Rnd, s: AppState, alvo: string) => unknown> = {
  'nota some': (r, s, c) => reg(r, s, c, (x) => x.grade !== undefined && delete x.grade),
  'nota muda': (r, s, c) => reg(r, s, c, (x) => x.grade !== undefined && ((x.grade = (x.grade + 1) % 10), true)),
  'nota zerada': (r, s, c) => reg(r, s, c, (x) => !!x.grade && ((x.grade = 0), true)),
  'nota impossível': (r, s, c) => reg(r, s, c, (x) => ((x.grade = 75), true)),
  'tentativa some': (r, s, c) => reg(r, s, c, (x) => x.attempts.length > 0 && x.attempts.splice(Math.floor(r() * x.attempts.length), 1)),
  'todas as tentativas somem': (r, s, c) => reg(r, s, c, (x) => x.attempts.length > 0 && ((x.attempts = []), true)),
  'nota de tentativa muda': (r, s, c) => reg(r, s, c, (x) => x.attempts.some((t) => t.grade !== undefined && ((t.grade = (t.grade + 2) % 10), true))),
  'tentativa muda de semestre': (r, s, c) => reg(r, s, c, (x) => x.attempts.length > 0 && ((x.attempts[0].term = '1999/1'), true)),
  'tentativa muda de resultado': (r, s, c) => reg(r, s, c, (x) => x.attempts.length > 0 && ((x.attempts[0].result = x.attempts[0].result === 'aprovada' ? 'reprovada' : 'aprovada'), true)),
  'tentativas trocam de ordem': (r, s, c) => reg(r, s, c, (x) => x.attempts.length > 1 && x.attempts.reverse()),
  'tentativa duplicada': (r, s, c) => reg(r, s, c, (x) => x.attempts.length > 0 && x.attempts.push(structuredClone(x.attempts[0]))),
  // só de tentativa já existente: o identificador de uma recém-criada é um sorteio, e qualquer outro serviria
  'identidade de tentativa muda': (r, s, c) => reg(r, s, c, (x) => x.attempts.some((t) => /^t\d/.test(t.id ?? 't0') && ((t.id = 'outra'), true))),
  'situação muda': (r, s, c) => reg(r, s, c, (x) => ((x.status = um(r, STATUS.filter((y) => y !== x.status))), true)),
  'semestre de aprovação muda': (r, s, c) => reg(r, s, c, (x) => ((x.approvedTerm = '1998/2'), true)),
  'plano muda': (r, s, c) => reg(r, s, c, (x) => ((x.plannedPeriod = (x.plannedPeriod ?? 7) + 1), true)),
  'anotação some': (r, s, c) => reg(r, s, c, (x) => !!x.notes && delete x.notes),
  'campo estranho': (r, s, c) => reg(r, s, c, (x) => (((x as unknown as Record<string, unknown>).lixo = 1), true)),
  'disciplina some': (_r, s, c) => !!s.records[c] && delete s.records[c],
  'disciplinas trocadas': (r, s, c) => {
    const o = um(r, Object.keys(s.records));
    if (o === c || !s.records[c] || JSON.stringify(s.records[o]) === JSON.stringify(s.records[c])) return null;
    [s.records[o], s.records[c]] = [s.records[c], s.records[o]];
    return true;
  },
  'grade quase vazia': (_r, s, c) => ((s.records = s.records[c] ? { [c]: s.records[c] } : {}), (s.electives = {}), (s.activities = []), (s.customCourses = []), true),
  'eletiva some': (r, s) => Object.keys(s.electives).length > 0 && delete s.electives[um(r, Object.keys(s.electives))],
  'eletiva muda de grupo': (_r, s) => Object.values(s.electives).some((e) => e.countsToward !== 'livre' && ((e.countsToward = 'livre'), true)),
  'manual some': (_r, s) => s.customCourses.length > 0 && s.customCourses.pop(),
  'créditos mudam': (_r, s) => s.customCourses.length > 0 && ((s.customCourses[0].credits += 1), true),
  'horas somem': (_r, s) => s.activities.length > 0 && ((s.activities[0].recognizedHours += 7), true),
  'atividade some': (_r, s) => s.activities.length > 0 && s.activities.shift(),
  'atividade duplicada': (_r, s) => s.activities.length > 0 && s.activities.push(structuredClone(s.activities[0])),
  'configuração muda': (_r, s) => ((s.settings.completedPeriods += 3), true),
  'semestre atual muda': (_r, s) => ((s.settings.currentTerm = '1997/1'), true),
  'ocorrência some': (_r, s) => !!s.occurrences.EEL170 && delete s.occurrences.EEL170,
  'histórico externo some': (_r, s) => s.otherAttempts.length > 0 && s.otherAttempts.pop(),
  'histórico externo muda de ordem': (_r, s) => s.otherAttempts.length > 1 && s.otherAttempts.reverse(),
  'boletim muda': (_r, s) => ((s.boaSnapshot.cr = 1.23), true),
  'seção estranha': (_r, s) => (((s as unknown as Record<string, unknown>).outra = { a: 1 }), true),
};
/** aplica no alvo; se ele não tem o que estragar, em outra disciplina */
function reg(r: Rnd, s: AppState, c: string, f: (x: CourseRecord) => unknown): unknown {
  if (s.records[c] && f(s.records[c])) return true;
  const ks = Object.keys(s.records);
  for (let i = 0; i < 8; i++) if (f(s.records[um(r, ks)])) return true;
  return null;
}
