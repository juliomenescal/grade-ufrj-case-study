import { ACE_CATALOG, COURSE_INDEX, DRAWERS, OBLIGATORY } from '../data/curriculum';
import type { AppState, ComplementaryActivity, CourseRecord, ElectiveLink } from './types';
import initial, { source } from 'virtual:student-seed';
import empty from '../data/seed/empty.json';

export const SCHEMA_VERSION = 1;

export interface StudentSeed {
  boaDate: string;
  approved: Record<string, number>;
  enrolled: string[];
  occurrences: Record<string, string>;
  failures: { code: string; name: string; term: string; grade?: number }[];
  nonExplicit: { code: string; name: string; credits: number; hours: number; grade?: number }[];
  /** semestre em andamento */
  currentTerm?: string;
  /** semestre de cada aprovação */
  approvedTerms?: Record<string, string>;
  /** período planejado de cada disciplina */
  planned?: Record<string, number>;
  activities?: ComplementaryActivity[];
  /** organização visual inicial das eletivas nas gavetas */
  drawers?: Record<string, string>;
  summary: { completedPeriods: number; maxPeriods: number; cr: number; credits: number; hours: number; extensionHours: number };
}

/** situação vazia */
export const EMPTY_SEED: StudentSeed = empty as StudentSeed;
/** situação inicial desta compilação: demonstração, vazia ou de testes (scripts/seed-source.ts) */
export const SEED_DATA: StudentSeed = initial as StudentSeed;
export const HAS_SEED = source !== 'empty';


function firstDrawer(category: string) {
  return DRAWERS.find((d) => d.category === category)!.id;
}

export function buildInitialState(seed: StudentSeed = SEED_DATA): AppState {
  const aceOf = (code: string) => ACE_CATALOG.find((a) => a.code === code);
  const term = (code: string) => (seed.approvedTerms?.[code] ? { approvedTerm: seed.approvedTerms[code] } : {});
  const records: Record<string, CourseRecord> = {};
  const electives: Record<string, ElectiveLink> = {};

  for (const c of OBLIGATORY) records[c.code] = { status: 'pendente', attempts: [] };

  for (const [code, grade] of Object.entries(seed.approved)) {
    records[code] = { status: 'aprovada', grade, attempts: [], ...term(code) };
  }
  for (const code of seed.enrolled) {
    if (aceOf(code)) continue; // atividade complementar: tratada abaixo
    records[code] = { status: 'cursando', attempts: [] };
  }
  // próximo período = 'planejada'; mais adiante = pendente com o período planejado
  for (const [code, period] of Object.entries(seed.planned ?? {})) {
    records[code] = period === seed.summary.completedPeriods + 2 ? { status: 'planejada', attempts: [] } : { status: 'pendente', attempts: [], plannedPeriod: period };
  }
  const otherAttempts: AppState['otherAttempts'] = [];
  for (const f of seed.failures) {
    const target = COURSE_INDEX[f.code] ? f.code : null;
    if (!target) otherAttempts.push({ code: f.code, name: f.name, term: f.term, result: 'reprovada' });
    else {
      const r = (records[target] ??= { status: 'pendente', attempts: [] });
      r.attempts.push({ term: f.term, result: 'reprovada', ...(f.grade === undefined ? {} : { grade: f.grade }) });
      if (r.status === 'pendente') r.status = 'reprovada';
    }
  }

  // Eletivas do catálogo já aprovadas/cursando → vínculo com gaveta.
  for (const [code, rec] of Object.entries(records)) {
    const c = COURSE_INDEX[code];
    if (!c || c.category === 'obrigatoria') continue;
    if (rec.status === 'pendente' && rec.plannedPeriod === undefined) continue;
    const cat = c.category as ElectiveLink['countsToward'];
    electives[code] = { code, drawerId: seed.drawers?.[code] ?? firstDrawer(cat), countsToward: cat };
  }

  const customCourses = seed.nonExplicit.map((n) => ({
    code: n.code,
    name: n.name,
    credits: n.credits,
    hours: n.hours,
    recognized: true,
    notes: 'Registrada no BOA como "Atividade cursada e não explicitada" — computada em Livre escolha.',
  }));
  for (const n of seed.nonExplicit) {
    records[n.code] = { status: 'aprovada', grade: n.grade, attempts: [], ...term(n.code) };
    electives[n.code] = { code: n.code, drawerId: seed.drawers?.[n.code] ?? firstDrawer('livre'), countsToward: 'livre' };
  }

  const activities: ComplementaryActivity[] = [
    ...seed.enrolled.flatMap((code) => {
      const a = aceOf(code);
      return a ? [{ id: `act-${code}`, code, name: a.name, category: 'Extensão', expectedHours: a.hours, completedHours: 0, recognizedHours: 0, status: 'andamento' as const, notes: 'Horas ainda não reconhecidas oficialmente.' }] : [];
    }),
    ...structuredClone(seed.activities ?? []),
  ];

  const completed = seed.summary.completedPeriods;
  return {
    schemaVersion: SCHEMA_VERSION,
    records,
    electives,
    customCourses,
    activities,
    occurrences: { ...seed.occurrences },
    settings: {
      completedPeriods: completed,
      currentPeriod: completed + 1,
      currentTerm: seed.currentTerm ?? '2026/2',
      targetPeriods: 10,
      maxPeriods: seed.summary.maxPeriods || 15,
      preferredLoad: 27,
      loadWarning: 32,
      theme: 'system',
      gridView: 'grid',
    },
    boaSnapshot: { date: seed.boaDate, cr: seed.summary.cr, completedPeriods: completed },
    otherAttempts,
  };
}
