import { describe, expect, it } from 'vitest';
import { nextTerm, reduce, type Action } from './actions';
import { breach } from './contract';
import { plannedPeriodOf } from './engine';
import { EMPTY_SEED, buildInitialState } from './seed';
import { linkPeriod, parseTerm, stepTerm } from './term';

describe('semestre acadêmico', () => {
  it('segue a sequência cronológica nos dois sentidos', () => {
    const seq = ['2025/2', '2026/1', '2026/2', '2027/1', '2027/2', '2028/1', '2028/2'];
    seq.slice(1).forEach((t, i) => {
      expect(stepTerm(seq[i], 1)).toBe(t);
      expect(stepTerm(t, -1)).toBe(seq[i]);
      expect(stepTerm(seq[i], 1)).toBe(nextTerm(seq[i])); // a mesma do encerramento de período
    });
  });
  it('não depende de lista de anos e não sai do formato', () => {
    let t = '1999/2';
    for (let i = 0; i < 200; i++) t = stepTerm(t, 1);
    expect(t).toBe('2099/2');
    expect(stepTerm('9999/2', 1)).toBe('9999/2');
    expect(stepTerm('0000/1', -1)).toBe('0000/1');
  });
  it('recusa formatos inválidos e aceita separadores comuns', () => {
    for (const x of ['', '2026', '2026/0', '2026/3', '26/1', '2026/12', 'abc', '2026//1']) expect(parseTerm(x), x).toBeUndefined();
    for (const x of ['2026/2', ' 2026/2 ', '2026.2', '2026-2', '20262']) expect(parseTerm(x), x).toBe('2026/2');
  });
  it('valor antigo fora do formato recomeça no semestre do calendário', () => {
    expect(stepTerm('2026/', 1, new Date(2027, 2, 1))).toBe('2027/1');
    expect(stepTerm('', -1, new Date(2027, 8, 1))).toBe('2027/2');
  });
});

describe('período em andamento e semestre andam juntos', () => {
  const PAR: [number, string][] = [[4, '2025/2'], [5, '2026/1'], [6, '2026/2'], [7, '2027/1'], [8, '2027/2'], [9, '2028/1'], [10, '2028/2'], [11, '2029/1'], [12, '2029/2'], [13, '2030/1']];
  const situacao = () => {
    const s = buildInitialState(EMPTY_SEED);
    s.settings = { ...s.settings, currentPeriod: 6, completedPeriods: 3, currentTerm: '2026/2' };
    const as: Action[] = [
      { type: 'setStatus', code: 'EEL170', status: 'aprovada' }, { type: 'setStatus', code: 'MAC118', status: 'cursando' },
      { type: 'setStatus', code: 'FIT112', status: 'planejada' }, { type: 'planIn', code: 'MAC128', period: 9 },
    ];
    return as.reduce(reduce, s);
  };

  it('qualquer período digitado leva ao semestre da correspondência, partindo de qualquer par dela', () => {
    for (const [p, t] of PAR) for (const [q, u] of PAR) expect(linkPeriod({ currentPeriod: p, currentTerm: t }, q)).toEqual({ currentPeriod: q, currentTerm: u });
  });
  it('fora do domínio só o período segue, para a validação de sempre decidir', () => {
    expect(linkPeriod({ currentPeriod: 6, currentTerm: '2026/2' }, 5000)).toEqual({ currentPeriod: 5000 });
    expect(linkPeriod({ currentPeriod: 2e9, currentTerm: '2026/2' }, 6)).toEqual({ currentPeriod: 6 });
    expect(linkPeriod({ currentPeriod: 6, currentTerm: '2026/' }, 7)).toEqual({ currentPeriod: 7 });
    expect(linkPeriod({ currentPeriod: 6, currentTerm: '2026/2' }, 0)).toEqual({ currentPeriod: 1, currentTerm: '2024/1' });
  });
  it('só os dois campos mudam: integralizados, notas e situações ficam, e nenhuma planejada sai do período', () => {
    const s = situacao();
    for (const to of [1, 5, 7, 8, 12]) {
      const a: Action = { type: 'updateSettings', patch: linkPeriod(s.settings, to) };
      const d = reduce(s, a);
      expect(breach(s, a, d), `${to}`).toBeNull(); // o contrato aceita exatamente isto
      expect(d.settings).toEqual({ ...s.settings, ...linkPeriod(s.settings, to) });
      expect(plannedPeriodOf(d, 'FIT112')).toBe(7);
      expect(plannedPeriodOf(d, 'MAC128')).toBe(9);
      const semPlano = (x: typeof s) => Object.fromEntries(Object.entries(x.records).map(([k, { plannedPeriod: _, ...r }]) => [k, r]));
      expect(semPlano(d)).toEqual(semPlano(s));
      expect({ ...d, records: 0, settings: 0 }).toEqual({ ...s, records: 0, settings: 0 });
      const volta: Action = { type: 'updateSettings', patch: linkPeriod(d.settings, 6) };
      expect(breach(d, volta, reduce(d, volta))).toBeNull();
      expect(reduce(d, volta).settings).toEqual(s.settings);
    }
  });
  it('o contrato recusa quem mexer em outra coisa junto', () => {
    const s = situacao();
    const a: Action = { type: 'updateSettings', patch: linkPeriod(s.settings, 7) };
    const d = reduce(s, a);
    d.records.MAC118.status = 'aprovada';
    expect(breach(s, a, d)).not.toBeNull();
    const e = reduce(s, a);
    e.settings.completedPeriods += 1;
    expect(breach(s, a, e)).not.toBeNull();
  });
  it('encerrar o período avança um só, antes ou depois de mudar os campos', () => {
    const s = reduce(situacao(), { type: 'setStatus', code: 'MAC118', status: 'aprovada' });
    const fecha = (x: typeof s) => reduce(x, { type: 'advancePeriod', results: {}, promote: [], incrementCompleted: true, fromTerm: x.settings.currentTerm });
    expect(fecha(s).settings).toMatchObject({ currentPeriod: 7, currentTerm: '2027/1', completedPeriods: 4 });
    const indoEVoltando = reduce(reduce(s, { type: 'updateSettings', patch: linkPeriod(s.settings, 7) }), { type: 'updateSettings', patch: { currentPeriod: 6, currentTerm: '2026/2' } });
    expect(fecha(indoEVoltando).settings).toMatchObject({ currentPeriod: 7, currentTerm: '2027/1', completedPeriods: 4 });
    expect(plannedPeriodOf(fecha(indoEVoltando), 'FIT112')).toBe(7);
  });
});
