import { describe, expect, it } from 'vitest';
import { fingerprint, decide, decideSafe, hasUserData, parseLoaded, parseOutcome, refuseWrite, sameContent, type WriteConditions } from './logic';
import { EMPTY_SEED, buildInitialState } from '../domain/seed';
import { reduce } from '../domain/actions';

const U = 'u1';
describe('decisão de sincronização', () => {
  it('sem registro remoto → envia', () => expect(decide({ userId: null, revision: null, dirty: false }, U, null)).toBe('push'));
  it('mesma base sem alterações → nada', () => expect(decide({ userId: U, revision: 3, dirty: false }, U, { revision: 3 })).toBe('noop'));
  it('mesma base com alterações → envia', () => expect(decide({ userId: U, revision: 3, dirty: true }, U, { revision: 3 })).toBe('push'));
  it('nuvem mais nova e local limpo → aplica nuvem', () => expect(decide({ userId: U, revision: 3, dirty: false }, U, { revision: 5 })).toBe('apply-remote'));
  it('nuvem mais nova e local alterado (offline) → conflito', () => expect(decide({ userId: U, revision: 3, dirty: true }, U, { revision: 5 })).toBe('conflict'));
  it('primeiro login com dados locais e nuvem existente → conflito (nunca perde dados)', () =>
    expect(decide({ userId: null, revision: null, dirty: true }, U, { revision: 2 })).toBe('conflict'));
  it('primeiro login sem alterações locais → aplica nuvem', () => expect(decide({ userId: null, revision: null, dirty: false }, U, { revision: 2 })).toBe('apply-remote'));
  it('dados locais de OUTRA conta nunca são enviados nem mesclados', () => {
    expect(decide({ userId: 'outro', revision: 9, dirty: true }, U, { revision: 1 })).toBe('switch-account');
    expect(decide({ userId: 'outro', revision: 9, dirty: true }, U, null)).toBe('switch-account');
  });
});

describe('estado local "vazio" não gera conflito', () => {
  it('estado inicial sem seed não contém dados do usuário', () => expect(hasUserData(buildInitialState(EMPTY_SEED))).toBe(false));
  it('qualquer alteração acadêmica conta como dado do usuário', () =>
    expect(hasUserData(reduce(buildInitialState(EMPTY_SEED), { type: 'setStatus', code: 'EEL170', status: 'aprovada' }))).toBe(true));
});

describe('proteção: estado local vazio nunca sobrescreve a nuvem', () => {
  const cheia = { revision: 12, hasData: true };
  it('aparelho novo (vazio) com nuvem preenchida → aplica a nuvem', () =>
    expect(decideSafe({ userId: null, revision: null, dirty: true }, U, cheia, false)).toBe('apply-remote'));
  it('aparelho novo e conta sem registro → não envia estado vazio', () =>
    expect(decideSafe({ userId: null, revision: null, dirty: false }, U, null, false)).toBe('skip-empty'));
  it('armazenamento local zerado na mesma revisão → recupera da nuvem', () =>
    expect(decideSafe({ userId: U, revision: 12, dirty: false }, U, cheia, false)).toBe('apply-remote'));
  it('envio vazio sobre nuvem preenchida → exige escolha (conflito)', () =>
    expect(decideSafe({ userId: U, revision: 12, dirty: true }, U, cheia, false)).toBe('conflict'));
  it('edições offline reais continuam protegidas por conflito', () =>
    expect(decideSafe({ userId: U, revision: 10, dirty: true }, U, cheia, true)).toBe('conflict'));
  it('alterações legítimas na mesma base são enviadas', () =>
    expect(decideSafe({ userId: U, revision: 12, dirty: true }, U, cheia, true)).toBe('push'));
  it('dados locais reais sem registro na nuvem → envia (primeira carga)', () =>
    expect(decideSafe({ userId: null, revision: null, dirty: true }, U, null, true)).toBe('push'));
});

describe('sameContent (reconhecer que a nuvem já tem o estado local)', () => {
  it('ignora ordem das chaves (jsonb) e campos undefined', () => {
    expect(sameContent({ a: 1, b: { c: [1, { d: 2 }] } }, { b: { c: [1, { d: 2 }] }, a: 1 })).toBe(true);
    expect(sameContent({ a: 1, x: undefined }, { a: 1 })).toBe(true);
  });
  it('qualquer diferença real conta', () => {
    expect(sameContent({ a: 1 }, { a: 2 })).toBe(false);
    expect(sameContent({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
    expect(sameContent({ a: 0 }, { a: null })).toBe(false);
    expect(sameContent({ a: 1 }, { a: 1, b: 0 })).toBe(false);
    expect(sameContent([], {})).toBe(false);
  });
});

describe('barreira central de envio', () => {
  const ok: WriteConditions = { authorized: true, owned: true, locked: false, seen: 12, base: 12, syncedBefore: true, repairs: false, userDecision: false, agreed: true, declared: true, invalid: false };
  it('tabela completa: só passa com todas as condições do instante; a decisão do usuário só dispensa a proteção de reparo', () => {
    const b = [true, false];
    let passaram = 0;
    for (const authorized of b) for (const owned of b) for (const locked of b) for (const seen of [undefined, null, 12, 13]) for (const base of [null, 12]) for (const syncedBefore of b) for (const repairs of b) for (const userDecision of b) for (const agreed of b) for (const declared of b) for (const invalid of b) {
      const c = { authorized, owned, locked, seen, base, syncedBefore, repairs, userDecision, agreed, declared, invalid };
      const deve = authorized && owned && !locked && !invalid && agreed && declared && (!repairs || userDecision) && ((seen === 12 && base === 12) || (seen === null && base === null && !syncedBefore));
      expect(refuseWrite(c) === null, JSON.stringify(c)).toBe(deve);
      if (deve) passaram++;
    }
    expect(passaram).toBeGreaterThan(0);
  });
  it('nuvem vazia em conta que já teve dados, com a base do conflito antigo', () => {
    expect(refuseWrite({ ...ok, seen: null, userDecision: true })).toBe('suspenso');
    expect(refuseWrite({ ...ok, seen: null, base: null, userDecision: true })).toBe('suspenso');
  });
  it('sem uma leitura válida e ainda não usada, nada sai; recuperação vale mais que a decisão do usuário', () => {
    expect(refuseWrite({ ...ok, seen: undefined })).toBe('desatualizado');
    expect(refuseWrite({ ...ok, locked: true, userDecision: true })).toBe('recuperacao');
  });
  it('a decisão não cobre outro conteúdo, mesmo com a nuvem e a revisão-base certas', () => {
    expect(refuseWrite({ ...ok, userDecision: true, agreed: false })).toBe('divergente');
  });
  it('impressão digital: a mesma equivalência de sameContent, e nada além dela', () => {
    const a = { x: 1, y: [{ p: 'á', q: undefined }], z: { m: null } };
    const iguais: unknown[] = [a, { z: { m: null }, y: [{ p: 'á' }], x: 1 }, JSON.parse(JSON.stringify(a))];
    const outros: unknown[] = [{ ...a, x: 2 }, { ...a, y: [] }, { ...a, y: { 0: { p: 'á' } } }, { ...a, z: {} }, { ...a, x: '1' }, null, [], {}, [[]], [{}], ''];
    for (const i of iguais) expect(fingerprint(i)).toBe(fingerprint(a));
    const todos = [a, ...outros];
    for (const p of todos) for (const q of todos) expect(fingerprint(p) === fingerprint(q), JSON.stringify([p, q])).toBe(sameContent(p, q));
  });
  it('confirmações impossíveis não confirmam nada', () => {
    for (const r of [{ revision: 0 }, { revision: 12 }, { revision: 14 }, { revision: '13' }, {}, null, { revision: 13, outcome: 'ok' }]) expect(() => parseOutcome([r && { outcome: 'saved', items: [], ...r }], 12), JSON.stringify(r)).toThrow();
    expect(() => parseOutcome([{ outcome: 'saved', revision: 13 }, { outcome: 'saved', revision: 14 }], 12)).toThrow();
    expect(() => parseOutcome([{ revision: 13, conflict: false }], 12)).toThrow(); // resposta da RPC antiga não confirma
    expect(parseOutcome([{ outcome: 'saved', revision: 13, items: [] }], 12)).toEqual({ outcome: 'saved', revision: 13, items: [] });
    expect(parseOutcome([{ outcome: 'saved', revision: 1, items: null }], null).revision).toBe(1);
    expect(parseOutcome([{ outcome: 'undeclared', revision: 12, items: ['r/X', 3] }], 12)).toEqual({ outcome: 'undeclared', revision: 12, items: ['r/X'] });
    expect(() => parseLoaded([{ state: {}, revision: -2, updated_at: '' }])).toThrow();
  });
});
