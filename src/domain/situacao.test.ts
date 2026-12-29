import { describe, expect, it } from 'vitest';
import { reduce, type Action } from './actions';
import { accumulatedCr, crHistory } from './cr';
import { availability, canClosePeriod, overall } from './engine';
import { validateState } from './persistence';
import { EMPTY_SEED, buildInitialState } from './seed';
import type { AppState, CourseRecord } from './types';

/** Situação automática pela nota final confirmada. Dados sintéticos: EEL170 = 5 cr (pré-requisito de EEL270), MAC118 = 6 cr. */
const NOW = '2031/1';
const state = (recs: Record<string, Partial<CourseRecord>> = {}): AppState => {
  const s = buildInitialState(EMPTY_SEED);
  s.settings.currentTerm = NOW;
  for (const [c, r] of Object.entries(recs)) s.records[c] = { status: 'cursando', attempts: [], ...r };
  return s;
};
const run = (s: AppState, ...as: Action[]) => as.reduce(reduce, s);
const nota = (s: AppState, code: string, grade?: number) => reduce(s, { type: 'setGrade', code, grade });
const old = { id: 'antiga', term: '2030/1', result: 'reprovada' as const, grade: 3 };

describe('nota final define a situação', () => {
  it.each([[0, 'reprovada'], [4.9, 'reprovada'], [5, 'aprovada'], [10, 'aprovada']] as const)('%s → %s', (g, status) => {
    const before = state({ EEL170: {} });
    const s = nota(before, 'EEL170', g);
    const r = s.records.EEL170;
    expect(r.status).toBe(status);
    if (status === 'aprovada') expect(r).toEqual({ status, grade: g, approvedTerm: NOW, attempts: [] });
    else expect(r).toEqual({ status, attempts: [{ id: expect.any(String), term: NOW, result: 'reprovada', grade: g }] });
    expect(accumulatedCr(s)).toMatchObject({ value: g, credits: 5, estimated: false });
    expect(crHistory(s).periods.map((p) => [p.term, p.cr.value])).toEqual([[NOW, g]]);
    expect(overall(s).effectiveCredits).toBe(status === 'aprovada' ? 5 : 0);
    expect(availability(s, 'EEL270').kind).toBe(status === 'aprovada' ? 'disponivel' : 'bloqueada');
    expect(validateState(s)).toEqual([]);
    expect(before.records.EEL170).toEqual({ status: 'cursando', attempts: [] }); // desfazer: estado anterior intacto
  });
  it('sem nota ou nota inválida: a situação é preservada', () => {
    const s = state({ EEL170: {}, MAC118: { status: 'aprovada', grade: 8, approvedTerm: '2030/2' } });
    expect(nota(s, 'EEL170').records.EEL170.status).toBe('cursando');
    expect(nota(s, 'MAC118').records.MAC118).toEqual({ status: 'aprovada', approvedTerm: '2030/2', attempts: [] });
    expect(nota(s, 'EEL170', 10.5)).toBe(s);
  });
  it('planejada (próximo período ou futuro) não vira cursada', () => {
    const s = state({ EEL170: { status: 'planejada' }, MAC118: { status: 'pendente', plannedPeriod: 9 } });
    const t = run(s, { type: 'setGrade', code: 'EEL170', grade: 9 }, { type: 'setGrade', code: 'MAC118', grade: 2 });
    expect(t.records.EEL170).toEqual({ status: 'planejada', attempts: [], grade: 9 });
    expect(t.records.MAC118).toEqual({ status: 'pendente', plannedPeriod: 9, attempts: [], grade: 2 });
    expect(accumulatedCr(t).value).toBeNull();
  });
  it('eletiva: aprova, entra na gaveta e conta; cadastro manual segue a mesma regra', () => {
    const s = nota(state(), 'EEL892', 7);
    expect(s.records.EEL892.status).toBe('aprovada');
    expect(s.electives.EEL892).toBeDefined();
    expect(overall(s).effectiveCredits).toBeGreaterThan(0);
    const add = (status: 'cursando' | 'aprovada' | 'planejada', grade: number) => reduce(state(), { type: 'addCustom', course: { code: 'LIV001', name: 'L', credits: 4, hours: 60, recognized: true, term: '2030/2' }, status, grade }).records.LIV001;
    expect(add('cursando', 5)).toMatchObject({ status: 'aprovada', grade: 5 });
    expect(add('aprovada', 4.9)).toMatchObject({ status: 'reprovada', attempts: [{ term: '2030/2', grade: 4.9 }] });
    expect(add('planejada', 8).status).toBe('planejada');
  });
});

describe('histórico: nada duplicado, transferido ou perdido', () => {
  it('nova reprovação ou aprovação mantém a tentativa anterior intacta', () => {
    const s = state({ MAC118: { attempts: [old] } });
    expect(nota(s, 'MAC118', 4).records.MAC118.attempts).toEqual([old, { id: expect.any(String), term: NOW, result: 'reprovada', grade: 4 }]);
    expect(nota(s, 'MAC118', 8).records.MAC118).toEqual({ status: 'aprovada', grade: 8, approvedTerm: NOW, attempts: [old] });
  });
  it('corrigir o mesmo resultado várias vezes não acumula registros', () => {
    let s = state({ MAC118: { attempts: [old] } });
    for (const g of [4, 3.5, 6, 4.9]) s = nota(s, 'MAC118', g);
    expect(s.records.MAC118).toEqual({ status: 'reprovada', attempts: [old, { id: expect.any(String), term: NOW, result: 'reprovada', grade: 4.9 }] });
    expect(nota(s, 'MAC118', 5).records.MAC118).toEqual({ status: 'aprovada', grade: 5, approvedTerm: NOW, attempts: [old] });
  });
  it('aprovação antiga derrubada por engano e corrigida volta exatamente ao que era', () => {
    const s = state({ MAC118: { status: 'aprovada', grade: 8, approvedTerm: '2030/2', attempts: [old] } });
    const t = nota(s, 'MAC118', 3);
    expect(t.records.MAC118.attempts).toEqual([old, { id: expect.any(String), term: '2030/2', result: 'reprovada', grade: 3 }]);
    expect(nota(t, 'MAC118', 8).records.MAC118).toEqual(s.records.MAC118);
  });
  it('reprovação de semestre anterior nunca é apagada pela aprovação seguinte', () => {
    const s = state({ MAC118: { status: 'reprovada', attempts: [old] } });
    expect(nota(s, 'MAC118', 8).records.MAC118).toEqual({ status: 'aprovada', grade: 8, approvedTerm: NOW, attempts: [old] });
    expect(nota(s, 'MAC118', 2).records.MAC118).toEqual({ status: 'reprovada', attempts: [{ ...old, grade: 2 }] });
  });
  it('editar a nota de uma tentativa histórica não altera a situação atual', () => {
    for (const status of ['aprovada', 'reprovada', 'cursando'] as const) {
      const s = state({ MAC118: { status, attempts: [old] } });
      const t = reduce(s, { type: 'setAttemptGrade', code: 'MAC118', index: 0, expect: old, grade: 9 });
      expect(t.records.MAC118).toEqual({ status, attempts: [{ ...old, grade: 9 }] });
    }
  });
});

describe('ajuste manual e encerramento', () => {
  it('reprovação por frequência: ajuste manual com nota ≥ 5 é mantido ao corrigir a nota', () => {
    let s = run(state({ MAC118: {} }), { type: 'setGrade', code: 'MAC118', grade: 7 }, { type: 'setStatus', code: 'MAC118', status: 'reprovada' });
    expect(s.records.MAC118.status).toBe('reprovada');
    expect(accumulatedCr(s)).toMatchObject({ value: 7, counted: 1, estimated: false });
    s = nota(s, 'MAC118', 6.5);
    expect(s.records.MAC118).toEqual({ status: 'reprovada', attempts: [{ id: expect.any(String), term: NOW, result: 'reprovada', grade: 6.5 }] });
    expect(accumulatedCr(s)).toMatchObject({ value: 6.5, counted: 1 });
  });
  it('último resultado libera o aviso de encerramento, sem avançar sozinho nem mexer nas planejadas', () => {
    const s = state({ EEL170: {}, MAC118: {}, EEL270: { status: 'planejada' } });
    const a = nota(s, 'EEL170', 8);
    expect(canClosePeriod(a)).toBe(false);
    const b = nota(a, 'MAC118', 3);
    expect(canClosePeriod(b)).toBe(true);
    expect(b.settings).toEqual(s.settings);
    expect(b.records.EEL270).toEqual(s.records.EEL270);
  });
});
