import { describe, expect, it } from 'vitest';
import { reduce, type Action } from './actions';
import { accumulatedCr, crHistory } from './cr';
import { getCourse } from './engine';
import { parseBackup, serialize } from './persistence';
import { EMPTY_SEED, buildInitialState } from './seed';
import type { AppState, Attempt, CourseRecord } from './types';

/** CR e CRA (Resolução CEG 15/1971, arts. 9º a 11). Dados sintéticos: EEL170 = 5 cr, MAC118 = 6 cr, FIS111 = 1 cr. */
const empty = () => buildInitialState(EMPTY_SEED);
const run = (s: AppState, ...as: Action[]) => as.reduce(reduce, s);
const withRecords = (recs: Record<string, Partial<CourseRecord>>) => {
  const s = empty();
  for (const [c, r] of Object.entries(recs)) s.records[c] = { status: 'aprovada', attempts: [], ...r };
  return s;
};
const fail = (term: string, grade?: number, extra: Partial<Attempt> = {}): Attempt => ({ term, result: 'reprovada', ...(grade === undefined ? {} : { grade }), ...extra });
const cr = (s: AppState) => accumulatedCr(s).value;

describe('CRA: média ponderada', () => {
  it('créditos usados nos testes conferem com a base curricular', () => {
    expect(['EEL170', 'MAC118', 'FIS111'].map((c) => getCourse(empty(), c)!.credits)).toEqual([5, 6, 1]);
  });
  it('pondera por créditos diferentes', () => {
    const r = accumulatedCr(withRecords({ EEL170: { grade: 8 }, MAC118: { grade: 5 } }));
    expect(r.value).toBeCloseTo((8 * 5 + 5 * 6) / 11, 10);
    expect(r).toMatchObject({ credits: 11, counted: 2, estimated: false });
  });
  it('zero e dez são notas de verdade', () => {
    expect(cr(withRecords({ EEL170: { grade: 0 } }))).toBe(0);
    expect(cr(withRecords({ EEL170: { grade: 10 } }))).toBe(10);
    expect(cr(withRecords({ EEL170: { grade: 0 }, FIS111: { grade: 10 } }))).toBeCloseTo(10 / 6, 10);
  });
  it('sem registros elegíveis → sem valor (nunca zero)', () => {
    expect(accumulatedCr(empty())).toEqual({ value: null, rounded: null, points: 0, credits: 0, counted: 0, missingFailures: 0, missingApprovals: 0, estimated: false });
  });
  it('aprovação sem nota (ou dispensa) fica fora e sinaliza estimativa', () => {
    const r = accumulatedCr(withRecords({ EEL170: { grade: 8 }, MAC118: {} }));
    expect(r).toMatchObject({ value: 8, credits: 5, missingApprovals: 1, estimated: true });
  });
  it('em andamento, planejada e pendente não entram, mesmo com nota digitada', () => {
    for (const status of ['cursando', 'planejada', 'pendente'] as const) expect(accumulatedCr(withRecords({ EEL170: { status, grade: 9 } })).value, status).toBeNull();
  });
  it('não depende da ordem dos registros', () => {
    const a = { EEL170: { grade: 7.35 }, MAC118: { grade: 6.15 }, FIS111: { grade: 9.99 } };
    const b = Object.fromEntries(Object.entries(a).reverse());
    expect(cr(withRecords(a))).toBe(cr(withRecords(b)));
  });
});

describe('CRA: reprovações e tentativas', () => {
  it('reprovação com nota pesa junto com a aprovação posterior', () => {
    const s = withRecords({ MAC118: { grade: 7, attempts: [fail('2024/1', 2), fail('2024/2', 3)] } });
    expect(accumulatedCr(s)).toMatchObject({ value: 4, credits: 18, counted: 3, estimated: false });
  });
  it('a reprovação anterior continua contando enquanto a disciplina é cursada de novo', () => {
    expect(cr(withRecords({ MAC118: { status: 'cursando', attempts: [fail('2024/1', 2)] } }))).toBe(2);
  });
  it('reprovação sem nota não vira zero', () => {
    expect(accumulatedCr(withRecords({ MAC118: { grade: 7, attempts: [fail('2024/1')] } }))).toMatchObject({ value: 7, missingFailures: 1, estimated: true });
  });
  it('nota visível de uma disciplina reprovada é a da última reprovação: conta uma vez', () => {
    const r = accumulatedCr(withRecords({ MAC118: { status: 'reprovada', grade: 3, attempts: [fail('2025/1'), fail('2024/1', 1)] } }));
    expect(r).toMatchObject({ value: 2, counted: 2, missingFailures: 0 });
    expect(accumulatedCr(withRecords({ MAC118: { status: 'reprovada', grade: 3 } }))).toMatchObject({ value: 3, counted: 1 });
  });
  it('registro repetido (mesma disciplina e semestre) e aprovação duplicada contam uma vez', () => {
    const s = withRecords({ MAC118: { grade: 7, attempts: [fail('2024/1', 3), fail('2024/1'), { term: '2025/1', result: 'aprovada', grade: 7 }] } });
    expect(accumulatedCr(s)).toMatchObject({ value: 5, counted: 2, missingFailures: 0, missingApprovals: 0 });
  });
  it('equivalência: tentativa em outro código usa os créditos do código cursado', () => {
    const s = withRecords({ EEL170: { grade: 10, attempts: [fail('2024/1', 4, { code: 'FIS111' })] } });
    expect(cr(s)).toBeCloseTo((10 * 5 + 4 * 1) / 6, 10);
  });
  it('reprovação fora da grade (sem nota nem créditos) só sinaliza a limitação', () => {
    const s = withRecords({ EEL170: { grade: 8 } });
    s.otherAttempts.push({ code: 'XXX000', name: 'Outra', term: '2025/1', result: 'reprovada' });
    expect(accumulatedCr(s)).toMatchObject({ value: 8, missingFailures: 1, estimated: true });
  });
});

describe('CRA: eletivas e atividades sem crédito', () => {
  const custom = (credits: number, grade: number, recognized = true): Action => ({ type: 'addCustom', course: { code: 'LIV001', name: 'Livre', credits, hours: 60, recognized }, status: 'aprovada', grade });
  it('eletiva pesa, vinculada ou não a uma gaveta (independe da integralização)', () => {
    const s = run(withRecords({ EEL170: { grade: 8 } }), { type: 'linkElective', code: 'EEL892', status: 'aprovada' }, { type: 'setGrade', code: 'EEL892', grade: 6 });
    expect(cr(s)).toBe(7); // 5 cr cada
    expect(cr(run(s, { type: 'unlinkElective', code: 'EEL892' }))).toBe(7);
    expect(cr(run(withRecords({ EEL170: { grade: 8 } }), custom(5, 6, false)))).toBe(7);
  });
  it('atividade sem créditos é ignorada', () => {
    expect(accumulatedCr(run(withRecords({ EEL170: { grade: 8 } }), custom(0, 2)))).toMatchObject({ value: 8, counted: 1, estimated: false });
  });
});

describe('CRA: sempre derivado do estado', () => {
  it('registrar, modificar, excluir nota, reprovar no encerramento e voltar ao estado anterior', () => {
    const s0 = run(empty(), { type: 'setStatus', code: 'EEL170', status: 'aprovada' });
    const s1 = run(s0, { type: 'setGrade', code: 'EEL170', grade: 8 });
    const s2 = run(s1, { type: 'setGrade', code: 'EEL170', grade: 9 });
    expect([s0, s1, s2, run(s2, { type: 'setGrade', code: 'EEL170', grade: undefined })].map(cr)).toEqual([null, 8, 9, null]);
    const c = run(s2, { type: 'setStatus', code: 'MAC118', status: 'cursando' });
    const closed = run(c, { type: 'advancePeriod', results: { MAC118: { result: 'reprovada', grade: 1 } }, promote: [], incrementCompleted: true, fromTerm: c.settings.currentTerm });
    expect(cr(closed)).toBeCloseTo((9 * 5 + 1 * 6) / 11, 10);
    expect(cr(s1)).toBe(8); // desfazer = estado anterior intacto
  });
  it('backup exportado e importado produz o mesmo CR, sem gravar o valor', () => {
    const s = withRecords({ EEL170: { grade: 8.5 }, MAC118: { grade: 7, attempts: [fail('2024/1', 2)] } });
    const text = serialize(s);
    expect(accumulatedCr(parseBackup(text).state!)).toEqual(accumulatedCr(s));
    expect(Object.keys(JSON.parse(text).state).sort()).toEqual(Object.keys(empty()).sort());
  });
});

describe('apresentação do SIGA: uma casa decimal, valor mais próximo', () => {
  it('arredonda só no fim, sem erro binário', () => {
    for (const [g, r] of [[6.24, 6.2], [6.25, 6.3], [6.35, 6.4], [9.95, 10], [0, 0], [10, 10]]) expect(accumulatedCr(withRecords({ EEL170: { grade: g } })).rounded, String(g)).toBe(r);
    const s = accumulatedCr(withRecords({ EEL170: { grade: 6.2 }, FIS111: { grade: 6.6 } }));
    expect(s.value).toBeCloseTo(37.6 / 6, 12);
    expect(s).toMatchObject({ points: 37.6, credits: 6, rounded: 6.3 });
  });
});

describe('evolução por semestre', () => {
  const hist = () => {
    const s = withRecords({
      EEL170: { grade: 9, approvedTerm: '2030/1' },
      MAC118: { grade: 8, approvedTerm: '2030/2', attempts: [fail('2030', 2)] },
      FIS111: { grade: 4, status: 'reprovada', attempts: [fail('2030/2')] },
    });
    return s;
  };
  it('CR usa só o semestre; CRA usa todas as tentativas até ele (não a média dos CRs)', () => {
    const { periods, undated } = crHistory(hist());
    expect(undated).toBe(0);
    expect(periods.map((p) => [p.term, p.cr.rounded, p.cra.rounded])).toEqual([['2030/0', 2, 2], ['2030/1', 9, 5.2], ['2030/2', 7.4, 6.1]]);
    expect(periods[1].cra.value).toBeCloseTo((2 * 6 + 9 * 5) / 11, 12);
    expect(periods[2].cra).toEqual(accumulatedCr(hist()));
  });
  it('nota ausente marca o semestre e o CRA dali em diante; resultado sem semestre é informado à parte', () => {
    const s = hist();
    delete s.records.EEL170.grade;
    s.records.FIS121 = { status: 'aprovada', grade: 7, attempts: [] };
    const { periods, undated } = crHistory(s);
    expect(periods.map((p) => [p.cr.estimated, p.cra.estimated])).toEqual([[false, false], [true, true], [false, true]]);
    expect(periods[1].cr.value).toBeNull();
    expect(undated).toBe(1);
  });
  it('fora da grade: pesa apenas com nota e créditos oficiais', () => {
    const s = withRecords({ EEL170: { grade: 8, approvedTerm: '2030/1' } });
    s.otherAttempts.push({ code: 'XXX000', name: 'Outra', term: '2030/1', result: 'reprovada', grade: 3 });
    expect(accumulatedCr(s)).toMatchObject({ value: 8, missingFailures: 1 });
    s.otherAttempts[0].credits = 5;
    expect(accumulatedCr(s)).toMatchObject({ value: 5.5, credits: 10, estimated: false });
    expect(crHistory(parseBackup(serialize(s)).state!).periods[0].cr.value).toBe(5.5);
  });
});

describe('editar a nota de uma tentativa anterior', () => {
  const base = () => withRecords({ MAC118: { grade: 8, approvedTerm: '2030/2', attempts: [fail('2030/1'), fail('2030/1', undefined, { id: 'k' }), fail('2030/0')] } });
  const set = (s: AppState, index: number, grade?: number, expected = s.records.MAC118.attempts[index]) => reduce(s, { type: 'setAttemptGrade', code: 'MAC118', index, expect: expected, grade });
  it('altera só a tentativa indicada; situação, nota final, id e quantidade ficam iguais', () => {
    const s = base();
    const t = set(s, 2, 3);
    const want = base();
    want.records.MAC118.attempts[2].grade = 3;
    expect(t).toEqual(want);
    expect(s).toEqual(base()); // estado anterior intacto (desfazer)
    expect(set(t, 2, undefined)).toEqual(base());
    expect(set(s, 1, 0).records.MAC118.attempts[1]).toEqual({ id: 'k', term: '2030/1', result: 'reprovada', grade: 0 });
  });
  it('nota inválida ou posição que já é outra tentativa: nada muda', () => {
    const s = base();
    for (const bad of [11, -1, Number.NaN]) expect(set(s, 0, bad)).toBe(s);
    expect(set(s, 0, 5, s.records.MAC118.attempts[1])).toBe(s);
    expect(set(s, 0, 5, s.records.MAC118.attempts[2])).toBe(s);
    expect(set(s, 9, 5, s.records.MAC118.attempts[0])).toBe(s);
  });
  it('CRA recalcula, e a nota da tentativa prevalece sobre a nota solta do registro', () => {
    const s = withRecords({ MAC118: { status: 'reprovada', grade: 4, attempts: [fail('2030/1')] } });
    expect(cr(s)).toBe(4);
    expect(cr(set(s, 0, 2))).toBe(2);
  });
});
