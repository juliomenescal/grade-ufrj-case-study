import { describe, expect, it } from 'vitest';
import { reduce, type Action } from './actions';
import { canClosePeriod, overall, paceNow, plannedPeriodOf } from './engine';
import { EMPTY_SEED, buildInitialState } from './seed';
import type { AppState } from './types';

const run = (s: AppState, ...as: Action[]) => as.reduce(reduce, s);
const base = () => {
  const s = buildInitialState(EMPTY_SEED);
  s.settings = { ...s.settings, currentPeriod: 3, completedPeriods: 2, currentTerm: '2026/2' };
  return run(s, { type: 'setStatus', code: 'EEL170', status: 'cursando' }, { type: 'setStatus', code: 'MAC118', status: 'cursando' },
    { type: 'setStatus', code: 'FIT112', status: 'planejada' }, { type: 'planIn', code: 'MAC128', period: 5 });
};
const advance = (s: AppState) => reduce(s, { type: 'advancePeriod', results: {}, promote: [], incrementCompleted: true, fromTerm: s.settings.currentTerm });

describe('encerramento do período', () => {
  it('só pode encerrar depois de registrar o resultado de TODAS as cursadas', () => {
    let s = base();
    expect(canClosePeriod(s)).toBe(false);
    s = run(s, { type: 'setStatus', code: 'EEL170', status: 'aprovada' });
    expect(canClosePeriod(s)).toBe(false); // MAC118 ainda cursando
    s = run(s, { type: 'setStatus', code: 'MAC118', status: 'reprovada' });
    expect(canClosePeriod(s)).toBe(true);
  });

  it('avanço: aprovadas verdes, reprovadas vermelhas, planejadas continuam azuis (sem promoção automática)', () => {
    const before = run(base(), { type: 'setStatus', code: 'EEL170', status: 'aprovada' }, { type: 'setStatus', code: 'MAC118', status: 'reprovada' });
    const s = advance(before);
    expect(s.settings).toMatchObject({ currentPeriod: 4, completedPeriods: 3, currentTerm: '2027/1' });
    expect(s.records.EEL170.status).toBe('aprovada');
    expect(s.records.MAC118.status).toBe('reprovada');
    expect(s.records.MAC118.attempts).toEqual([{ id: expect.any(String), term: '2026/2', result: 'reprovada' }]); // histórico preservado
    expect(s.records.FIT112.status).toBe('planejada');
    expect(plannedPeriodOf(s, 'FIT112')).toBe(4); // continua no período que agora está em andamento
    expect(Object.values(s.records).some((r) => r.status === 'cursando')).toBe(false);
    // período futuro não é deslocado nem reclassificado indevidamente
    expect(plannedPeriodOf(s, 'MAC128')).toBe(5);
    expect(canClosePeriod(s)).toBe(false); // novo período sem resultados
  });

  it('avanço não ocorre duas vezes acidentalmente', () => {
    const before = run(base(), { type: 'setStatus', code: 'EEL170', status: 'aprovada' }, { type: 'setStatus', code: 'MAC118', status: 'aprovada' });
    const action: Action = { type: 'advancePeriod', results: {}, promote: [], incrementCompleted: true, fromTerm: before.settings.currentTerm };
    const once = reduce(before, action);
    const twice = reduce(once, action);
    expect(twice).toBe(once);
    expect(twice.settings.currentPeriod).toBe(4);
  });

  it('planejada → cursando somente por ação manual; remover/substituir continua possível', () => {
    let s = advance(run(base(), { type: 'setStatus', code: 'EEL170', status: 'aprovada' }, { type: 'setStatus', code: 'MAC118', status: 'aprovada' }));
    s = run(s, { type: 'setStatus', code: 'FIT112', status: 'cursando' });
    expect(s.records.FIT112.status).toBe('cursando');
    expect(s.records.FIT112.plannedPeriod).toBeUndefined();
    s = run(s, { type: 'planIn', code: 'MAC128', period: null });
    expect(plannedPeriodOf(s, 'MAC128')).toBeUndefined();
  });

  it('indicadores e projeções recalculados', () => {
    const before = run(base(), { type: 'setStatus', code: 'EEL170', status: 'aprovada' }, { type: 'setStatus', code: 'MAC118', status: 'aprovada' });
    const after = advance(before);
    expect(overall(after).effectiveCredits).toBe(overall(before).effectiveCredits);
    // um período a menos até a meta → ritmo exigido recalculado
    expect(paceNow(after).periodsLeft).toBe(paceNow(before).periodsLeft - 1);
  });
});
