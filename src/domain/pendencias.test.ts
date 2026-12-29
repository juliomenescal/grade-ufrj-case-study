/**
 * pendências da mesma conta guardadas por várias abas, em qualquer ordem: nenhuma versão ocupa o lugar de outra que
 * ela não contenha. Estados sintéticos.
 */
import { describe as grupo, expect, it } from 'vitest';
import { apply, compose, diff, type Change } from './changes';
import { STASH_PREFIX, clearAccountData, syncedBefore } from './identity';
import { covers, fold, readStash, readStashes, writeStash, type Pending } from './recovery';
import { buildInitialState } from './seed';
import type { AppState } from './types';

const U = 'conta-a';
const mem = (kv: Record<string, string> = {}, cheio = () => false) => {
  const m = new Map(Object.entries(kv));
  return { get length() { return m.size; }, key: (i: number) => [...m.keys()][i] ?? null, getItem: (k: string) => m.get(k) ?? null, removeItem: (k: string) => void m.delete(k), clear: () => m.clear(), setItem: (k: string, v: string) => { if (cheio()) throw new Error('quota'); m.set(k, String(v)); } } as unknown as Storage;
};
const base = buildInitialState();
const poe = (s: AppState, code: string, status: string, notes?: string): Change[] => {
  const a = s.records[code];
  return [{ p: `r/${code}`, ...(a ? { a } : {}), b: { status, attempts: [], ...(notes ? { notes } : {}) } }];
};
/** aba simulada: parte de `de` (o que estava gravado) e faz edições próprias, uma gravação para cada */
const aba = (id: string, edicoes: Array<[string, string, string?]>, de: Pending = { state: base, revision: 12, repairs: [], trail: { delta: [], relogio: {} } }): Pending => {
  let state = de.state;
  let delta = de.trail!.delta!;
  const items = edicoes.map(([c, st, nota], i) => {
    const d = poe(state, c, st, nota);
    state = apply(state, d);
    delta = compose(delta, d)!;
    return { n: i + 1, d };
  });
  return { state, revision: 12, repairs: [], trail: { delta, relogio: { ...de.trail!.relogio, [id]: items.length }, aba: id }, made: { since: 0, items } };
};
/** a volta da conta: parte de uma versão e junta as demais, como a loja faz */
function volta(s: Storage) {
  const x = readStash(s, U)!;
  let { state } = x;
  let delta = x.trail.delta;
  const relogio = { ...x.trail.relogio };
  const disputas: Change[] = [];
  for (const y of readStashes(s, U)) {
    const f = fold({ state, delta, relogio }, y);
    disputas.push(...f.clash);
    if (f.clash.length) continue;
    state = apply(state, f.applied);
    delta = delta && (compose(delta, f.applied) ?? undefined);
    for (const [t, n] of Object.entries(y.trail.relogio ?? {})) relogio[t] = Math.max(relogio[t] ?? 0, n);
  }
  return { state, delta, disputas };
}
const ordens = <T,>(xs: T[]): T[][] => (xs.length < 2 ? [xs] : xs.flatMap((x, i) => ordens([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r])));
const st = (s: AppState, c: string) => s.records[c]?.status;

grupo('guardar', () => {
  const q = aba('q', [['FIT112', 'cursando']]);
  const p = aba('p', [['MAC118', 'cursando']], q); // viu a edição de q e fez a sua
  for (const ordem of ordens([['q', q], ['p', p]] as const)) for (const separada of [false, true])
    it(`na ordem ${ordem.map((x) => x[0]).join(' → ')}${separada ? ', em chaves próprias' : ''}: a antiga nunca substitui a mais nova`, () => {
      const s = mem();
      for (const [, v] of ordem) expect(writeStash(s, U, v, separada)).toBe(true);
      expect(readStashes(s, U)).toHaveLength(1); // e a contida não ocupa espaço
      const r = volta(s);
      expect([st(r.state, 'FIT112'), st(r.state, 'MAC118'), r.disputas]).toEqual(['cursando', 'cursando', []]);
    });
  it('versões independentes: as duas ficam, e a volta soma, com a pendência exata; em qualquer ordem', () => {
    const vs = [q, aba('r', [['MAC118', 'cursando'], ['IQG111', 'reprovada']]), aba('t', [['EEL170', 'cursando']])];
    for (const o of ordens(vs)) {
      const s = mem();
      for (const v of o) writeStash(s, U, v, true);
      expect(readStashes(s, U)).toHaveLength(3);
      const r = volta(s);
      expect(r.disputas).toEqual([]);
      expect(['FIT112', 'MAC118', 'IQG111', 'EEL170'].map((c) => st(r.state, c))).toEqual(['cursando', 'cursando', 'reprovada', 'cursando']);
      expect(diff(apply(base, r.delta!), r.state)).toEqual([]);
      expect(r.delta).toHaveLength(4);
    }
  });
  it('desfazer também é alteração: a versão antiga não traz de volta o que a mais nova desfez', () => {
    const d = { ...p, state: base, trail: { delta: [], relogio: { q: 1, p: 2 }, aba: 'p' } } as Pending;
    const s = mem();
    writeStash(s, U, d);
    writeStash(s, U, q, true);
    expect(volta(s).state).toEqual(d.state);
  });
  it('sem espaço: o que já estava guardado continua intacto, e quem chama fica sabendo', () => {
    let cheio = false;
    const s = mem({}, () => cheio);
    writeStash(s, U, p);
    const antes = s.getItem(STASH_PREFIX + U);
    cheio = true;
    expect(writeStash(s, U, aba('r', [['IQG111', 'cursando']]), true)).toBe(false);
    expect(writeStash(s, U, q, true)).toBe(true); // já contida: não precisa de espaço
    expect(s.getItem(STASH_PREFIX + U)).toBe(antes);
  });
  it('guardado ilegível fica onde está; o de versão anterior, sem registro, não é tomado por contido', () => {
    const s = mem({ [STASH_PREFIX + U]: '{quebrado' });
    expect(writeStash(s, U, q)).toBe(true);
    expect(s.getItem(STASH_PREFIX + U)).toBe('{quebrado');
    expect(readStash(s, U)!.state).toEqual(q.state);
    const v = mem({ [STASH_PREFIX + U]: JSON.stringify({ state: aba('x', [['IQG111', 'cursando']]).state, revision: 12 }) });
    writeStash(v, U, q);
    expect(readStashes(v, U)).toHaveLength(2);
    expect(volta(v).disputas.map((c) => c.p).sort()).toEqual(['r/FIT112', 'r/IQG111']);
  });
});

grupo('conciliar', () => {
  const x = aba('x', [['MAC118', 'cursando'], ['FIT112', 'cursando']]);
  const y = aba('y', [['MAC118', 'reprovada'], ['IQG111', 'cursando']]);
  it('mesma disciplina com valores diferentes: disputa com os dois valores; o resto é somado; igual não é disputa', () => {
    const s = mem();
    writeStash(s, U, y, true);
    const f = fold({ state: x.state, delta: x.trail!.delta, relogio: x.trail!.relogio! }, readStash(s, U)!);
    expect(f.clash.map((c) => [c.p, (c.a as { status: string }).status, (c.b as { status: string }).status])).toEqual([['r/MAC118', 'cursando', 'reprovada']]);
    expect(f.applied.map((c) => c.p)).toEqual(['r/IQG111']);
    const z = mem();
    writeStash(z, U, aba('z', [['MAC118', 'cursando']]), true);
    expect(fold({ state: x.state, delta: x.trail!.delta, relogio: x.trail!.relogio! }, readStash(z, U)!)).toEqual({ applied: [], clash: [] });
  });
  it('ordem não comprovável (falta o que uma terceira aba fez): nada é somado por conta própria', () => {
    const terceira = aba('t', [['EEL170', 'cursando']]);
    const s = mem();
    writeStash(s, U, aba('y', [['MAC118', 'cursando']], terceira), true);
    const f = fold({ state: x.state, delta: x.trail!.delta, relogio: x.trail!.relogio! }, readStash(s, U)!);
    expect(f.applied).toEqual([]);
    expect(f.clash.map((c) => c.p).sort()).toEqual(['r/EEL170', 'r/FIT112']); // MAC118 é igual nos dois
  });
  it('contém: relógio igual ou maior em todas as abas; sem relógio, só conteúdo idêntico na mesma revisão', () => {
    expect(covers(x, x)).toBe(true);
    expect(covers(x, y)).toBe(false);
    const nu = { state: x.state, revision: 12 };
    expect(covers(x, nu)).toBe(true);
    expect(covers({ ...x, revision: 13 }, nu)).toBe(false);
    expect(covers(nu, { ...x, trail: { delta: [] } })).toBe(false); // a versão com registro nunca é descartada pela sem registro
  });
});

grupo('outras contas e exclusão', () => {
  it('"Sair e apagar" remove todas as versões da conta que sai e nenhuma das outras; a prova de histórico fica', () => {
    const s = mem();
    for (const id of ['1', '2']) for (const u of [U, 'conta-b']) writeStash(s, u, aba(id, [[id === '1' ? 'FIT112' : 'MAC118', 'cursando']]), true);
    expect(syncedBefore(s, U)).toBe(true);
    clearAccountData(s, U);
    expect(readStashes(s, U)).toEqual([]);
    expect(readStashes(s, 'conta-b')).toHaveLength(2);
    expect([syncedBefore(s, U), syncedBefore(s, 'conta-b')]).toEqual([true, true]);
  });
});
