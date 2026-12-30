import { describe, expect, it } from 'vitest';
import { seedSource, studentSeed } from '../../scripts/seed-source';
import catalog from '../data/catalog.json';
import { OBLIGATORY } from '../data/curriculum';
import { availability, overall, withCurrentApproved } from './engine';
import { accumulatedCr, crHistory } from './cr';
import { criticalPath } from './graph';
import { buildInitialState, SEED_DATA, type StudentSeed } from './seed';
import { validateState } from './validate';
import demoJson from '../data/seed/demo-student.json';

const cloud = { VITE_SUPABASE_URL: 'https://x.supabase.test', VITE_SUPABASE_PUBLISHABLE_KEY: 'k' };

describe('origem da situação inicial', () => {
  it.each([[''], [' '], ['DEMO'], ['demo '], ['true'], ['toString']])('SEED_SOURCE=%j é recusada', (v) => {
    for (const mode of ['test', 'development', 'production']) expect(() => seedSource({ SEED_SOURCE: v }, mode)).toThrow(/SEED_SOURCE/);
  });
  it('padrões: demonstração sem nuvem, vazia com nuvem, fixture nos testes', () => {
    for (const mode of ['development', 'production']) {
      expect(seedSource({}, mode)).toBe('demo');
      expect(seedSource({ VITE_SUPABASE_URL: '', VITE_SUPABASE_PUBLISHABLE_KEY: '' }, mode)).toBe('demo');
      expect(seedSource(cloud, mode)).toBe('empty');
    }
    expect(seedSource({}, 'test')).toBe('fixture');
    expect(seedSource({ VITEST: 'true', ...cloud }, 'production')).toBe('fixture');
  });
  it('a escolha explícita vence', () => {
    for (const k of ['demo', 'empty', 'fixture'] as const) expect(seedSource({ SEED_SOURCE: k, VITEST: 'true', ...cloud }, 'test')).toBe(k);
  });
  it('com nuvem, nenhum dado do estudante fictício entra no módulo', () => {
    expect(studentSeed('empty').load('\0virtual:student-seed')).toContain('"approved":{}');
    expect(studentSeed('empty').load('outro')).toBeNull();
  });
  it('esta execução usa a fixture', () => {
    expect(SEED_DATA.failures.some((f) => f.code === 'ZZZ999')).toBe(true);
  });
});

describe('estudante da demonstração', () => {
  const seed = demoJson as unknown as StudentSeed;
  const s = buildInitialState(seed);
  /** contas refeitas só com o arquivo e o catálogo, sem usar o motor do aplicativo */
  const all = [...catalog.obligatory, ...catalog.conditioned, ...catalog.restrictedG1, ...seed.nonExplicit];
  const of = (code: string) => all.find((c) => c.code === code)!;
  const sum = (codes: string[], k: 'credits' | 'hours') => codes.reduce((n, c) => n + of(c)[k], 0);
  const passed = [...Object.keys(seed.approved), ...seed.nonExplicit.map((n) => n.code)];
  const graded = [
    ...Object.entries(seed.approved).map(([code, grade]) => ({ code, grade, term: seed.approvedTerms![code] })),
    ...seed.nonExplicit.map((n) => ({ code: n.code, grade: n.grade!, term: seed.approvedTerms![n.code] })),
    ...seed.failures.map((f) => ({ code: f.code, grade: f.grade!, term: f.term })),
  ];
  const mean = (xs: typeof graded) => xs.reduce((n, x) => n + x.grade * of(x.code).credits, 0) / sum(xs.map((x) => x.code), 'credits');

  it('é um estado válido, com todas as situações representadas', () => {
    expect(validateState(s)).toEqual([]);
    const count = (x: string) => Object.values(s.records).filter((r) => r.status === x).length;
    expect({ aprovada: count('aprovada'), cursando: count('cursando'), reprovada: count('reprovada') }).toEqual({ aprovada: passed.length, cursando: seed.enrolled.length, reprovada: 1 });
    expect(count('planejada')).toBe(5);
  });
  it('CR 7,9: vem das notas, nunca de um valor informado', () => {
    expect(seed.summary.cr).toBe(0);
    expect(mean(graded)).toBeCloseTo(7.897, 3);
    expect(accumulatedCr(s)).toMatchObject({ rounded: 7.9, counted: graded.length, estimated: false });
    expect(accumulatedCr(s).value).toBeCloseTo(mean(graded), 10);
    expect(graded.filter((x) => Number.isInteger(x.grade))).toEqual([]);
  });
  it('CR e CRA de cada semestre iguais à conta independente', () => {
    const { periods, undated } = crHistory(s);
    expect([periods.length, undated]).toEqual([seed.summary.completedPeriods, 0]);
    for (const p of periods) {
      expect(p.cr.value, p.term).toBeCloseTo(mean(graded.filter((x) => x.term === p.term)), 10);
      expect(p.cra.value, p.term).toBeCloseTo(mean(graded.filter((x) => x.term <= p.term)), 10);
    }
  });
  it('créditos, horas e percentual iguais à conta independente', () => {
    const o = overall(s);
    const ace = seed.activities!.reduce((n, a) => n + a.recognizedHours, 0);
    expect([o.effectiveCredits, o.effectiveHours]).toEqual([sum(passed, 'credits'), sum(passed, 'hours') + ace]);
    expect([o.enrolledCredits, o.plannedCredits]).toEqual([sum(seed.enrolled, 'credits'), sum(Object.keys(seed.planned!), 'credits')]);
    expect(o.remainingCredits).toBe(237 - sum(passed, 'credits'));
    expect(o.creditPct).toBeCloseTo(sum(passed, 'credits') / 237, 10);
  });
  it('a ordem em que cursou respeita os pré-requisitos', () => {
    const when = (code: string) => seed.approvedTerms![code] ?? '9999/9';
    for (const x of graded) for (const p of OBLIGATORY.find((c) => c.code === x.code)?.prerequisites ?? []) expect(when(p) < x.term, `${p} antes de ${x.code}`).toBe(true);
    for (const [code, r] of Object.entries(s.records)) if (r.status === 'cursando' || r.status === 'planejada' || r.plannedPeriod) expect(availability(s, code).kind, code).not.toBe('bloqueada');
  });
  it('uma reprovação em Sistemas Lineares I inviabiliza a meta: 4 períodos viram 5, e restam 4', () => {
    const left = s.settings.targetPeriods - s.settings.currentPeriod;
    expect([criticalPath(s, true).minPeriods, criticalPath(withCurrentApproved(s, ['EEL350']), false).minPeriods, left]).toEqual([4, 5, 4]);
    expect(criticalPath(s, true).longestChain).toEqual(['EEL420', 'EEL410', 'EEL515', 'EEL615']);
    expect(criticalPath(withCurrentApproved(s, ['EEL350']), false).longestChain).toEqual(['EEL350', 'EEL420', 'EEL410', 'EEL515', 'EEL615']);
  });
  it('das disciplinas em curso, só Sistemas Lineares I muda o mínimo', () => {
    const changes = seed.enrolled.filter((c) => criticalPath(withCurrentApproved(s, [c]), false).minPeriods > criticalPath(s, true).minPeriods);
    expect(changes).toEqual(['EEL350']);
  });
  it('Sistemas Lineares I é a disciplina que mais libera outras diretamente (5; 14 no total)', () => {
    const none = { ...s, records: Object.fromEntries(OBLIGATORY.map((c) => [c.code, { status: 'pendente' as const, attempts: [] }])) };
    const { nodes, minPeriods } = criticalPath(none, false);
    const [first, second] = Object.values(nodes).sort((a, b) => b.directUnlocks.length - a.directUnlocks.length);
    expect([first.code, first.directUnlocks.length, first.allUnlocks.length, second.directUnlocks.length]).toEqual(['EEL350', 5, 14, 4]);
    expect([first.critical, first.earliest, first.chainFromHere, minPeriods]).toEqual([true, 3, 5, 7]);
  });
});
