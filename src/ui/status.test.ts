import { describe, expect, it } from 'vitest';
import { fmt, pct } from './status';

describe('fmt (pt-BR sem Intl)', () => {
  it('equivale a Intl.NumberFormat pt-BR', () => {
    for (const [n, d] of [[0, 0], [7.1, 1], [26.8, 1], [26.25, 1], [1665, 0], [4420, 0], [12345.678, 2], [0.4346 * 100, 1], [-3.5, 1], [999999, 0], [2755, 0], [9.4, 1]] as const) {
      expect(fmt(n, d)).toBe(new Intl.NumberFormat('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d }).format(n));
    }
    expect(pct(0.4346)).toBe('43,5%');
  });
});
