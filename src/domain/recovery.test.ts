import { describe, expect, it } from 'vitest';
import { parseLoaded, parseOutcome } from '../sync/logic';
import { STORAGE_KEY, readEnvelopeBase, saveState, serialize } from './persistence';
import { COPY_KEY, syncedBefore } from './identity';
import { openState, preserveEvidence, readConfirmedCopy, saveConfirmedCopy } from './recovery';
import { EMPTY_SEED, buildInitialState } from './seed';

const mem = (kv: Record<string, string> = {}, full?: () => boolean) => {
  const m = new Map(Object.entries(kv));
  return {
    m,
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (full?.()) throw new Error('cota');
      m.set(k, v);
    },
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
};
const vazio = () => buildInitialState(EMPTY_SEED);
const cheio = () => {
  const s = vazio();
  s.records.EEL170 = { status: 'aprovada', grade: 9, attempts: [], notes: 'cópia' };
  return s;
};
const META = 'grade-ufrj-cs:sync';
const T = '2026-12-01T00:00:00.000Z';
const meta = (o: object = {}) => JSON.stringify({ userId: 'u', revision: 10, dirty: false, lastSyncedAt: T, ...o });
const auth = JSON.stringify({ user: { id: 'u' } });
const why = (kv: Record<string, string>) => openState(mem(kv), true).recovery?.reason ?? null;
const antes = `${STORAGE_KEY}:corrompido:${Date.parse(T) - 1}`;
const depois = `${STORAGE_KEY}:corrompido:${Date.parse(T) + 1}`;

describe('abertura: o estado local pode ser editado e enviado?', () => {
  it.each<[string, Record<string, string>, string | null]>([
    ['nada no aparelho', {}, 'novo'],
    ['ilegível, sem metadata', { [STORAGE_KEY]: '{x' }, 'corrompido'],
    ['ilegível, com metadata', { [STORAGE_KEY]: '{x', [META]: meta() }, 'corrompido'],
    ['de esquema mais novo que o app', { [STORAGE_KEY]: JSON.stringify({ ...cheio(), schemaVersion: 99 }), [META]: meta() }, 'corrompido'],
    ['sumiu, metadata ficou', { [META]: meta() }, 'ausente'],
    ['sumiu, metadata ilegível', { [META]: '{x' }, 'ausente'],
    ['sumiu, só a cópia confirmada ficou', { [COPY_KEY]: '{x' }, 'ausente'],
    ['sumiu, só uma cópia ilegível ficou', { [depois]: '{x' }, 'ausente'],
    ['gravado por esta versão', { [STORAGE_KEY]: serialize(cheio(), [], 'u', 10), [META]: meta() }, null],
    ['gravado por esta versão e legitimamente vazio', { [STORAGE_KEY]: serialize(vazio(), [], 'u', 10), [META]: meta() }, null],
    ['gravado por esta versão, metadata perdida', { [STORAGE_KEY]: serialize(cheio(), [], 'u', 10) }, null],
    ['versão anterior, sincronizado', { [STORAGE_KEY]: serialize(cheio(), [], 'u'), [META]: meta() }, null],
    ['versão anterior, com pendências', { [STORAGE_KEY]: serialize(cheio(), [], 'u'), [META]: meta({ dirty: true }) }, null],
    ['versão anterior, nunca sincronizado', { [STORAGE_KEY]: serialize(cheio()) }, null],
    ['versão anterior, conta nova confirmada', { [STORAGE_KEY]: serialize(vazio(), [], 'u'), [META]: meta({ revision: null }) }, null],
    ['versão anterior, vazio e nunca sincronizado', { [STORAGE_KEY]: serialize(vazio()) }, 'novo'],
    ['versão anterior, vazio preso a uma revisão', { [STORAGE_KEY]: serialize(vazio(), [], 'u'), [META]: meta() }, 'nao-verificado'],
    ['versão anterior, ilegível DEPOIS da última sincronização', { [STORAGE_KEY]: serialize(cheio(), [], 'u'), [META]: meta(), [depois]: '{x' }, 'nao-verificado'],
    ['versão anterior, ilegível já resolvido', { [STORAGE_KEY]: serialize(cheio(), [], 'u'), [META]: meta(), [antes]: '{x' }, null],
  ])('%s', (_, kv, expected) => {
    expect(why(kv)).toBe(expected);
    expect(why(kv)).toBe(expected); // reabrir não muda a conclusão
  });

  it('abrir não grava nada sobre os dados ilegíveis e guarda uma única cópia deles', () => {
    const s = mem({ [STORAGE_KEY]: '{x', [META]: meta() });
    for (let i = 0; i < 4; i++) openState(s, true);
    expect(s.getItem(STORAGE_KEY)).toBe('{x');
    expect([...s.m.keys()].filter((k) => k.includes(':corrompido:'))).toHaveLength(1);
  });
  it('sem nuvem configurada nada fica bloqueado', () => {
    expect(openState(mem({ [STORAGE_KEY]: '{x' }), false).recovery).toBeNull();
  });
});

describe('cópia confirmada', () => {
  const damaged = (copy: string) => openState(mem({ [STORAGE_KEY]: '{x', [META]: meta(), 'grade-ufrj-cs:auth': auth, [COPY_KEY]: copy }), true);
  const good = () => {
    const s = mem();
    saveConfirmedCopy(s, 'u', 10, cheio());
    return s.getItem(COPY_KEY)!;
  };
  it('íntegra e da conta da sessão: exibida para consulta', () => {
    const r = damaged(good());
    expect(r.recovery).toMatchObject({ reason: 'corrompido', copy: { owner: 'u' } });
    expect(r.state.records.EEL170.grade).toBe(9);
  });
  it('truncada, alterada, de outra conta ou inválida: ignorada', () => {
    const outra = mem();
    saveConfirmedCopy(outra, 'v', 10, cheio());
    const invalida = mem();
    saveConfirmedCopy(invalida, 'u', 10, { ...cheio(), records: [] } as never);
    for (const c of [good().slice(0, -9), good().replace('cópia', 'outra'), outra.getItem(COPY_KEY)!, invalida.getItem(COPY_KEY)!, '{}']) {
      const r = damaged(c);
      expect(r.recovery).toEqual({ reason: 'corrompido', copy: undefined });
      expect(r.state.records.EEL170?.notes).toBeUndefined();
    }
  });
  it('a mesma revisão não é regravada; falha de espaço mantém a anterior', () => {
    let full = false;
    const s = mem({}, () => full);
    saveConfirmedCopy(s, 'u', 10, cheio());
    const a = s.getItem(COPY_KEY);
    saveConfirmedCopy(s, 'u', 10, vazio());
    expect(s.getItem(COPY_KEY)).toBe(a);
    s.m.set(COPY_KEY, a!.slice(0, -5)); // danificada: a recuperação a refaz
    saveConfirmedCopy(s, 'u', 10, cheio(), true);
    expect(readConfirmedCopy(s)?.revision).toBe(10);
    full = true;
    saveConfirmedCopy(s, 'u', 11, vazio());
    expect(readConfirmedCopy(s)?.revision).toBe(10);
  });
});

describe('prova de sincronização anterior (nuvem vazia = inconsistência, não conta nova)', () => {
  const copia = (owner: string) => {
    const s = mem();
    saveConfirmedCopy(s, owner, 10, cheio());
    return s.getItem(COPY_KEY)!;
  };
  it.each<[string, Record<string, string>, boolean]>([
    ['aparelho sem nada', {}, false],
    ['conta nova já confirmada, sem revisão', { [META]: meta({ revision: null }) }, false],
    ['ilegível, nunca sincronizado', { [STORAGE_KEY]: '{x' }, false],
    ['metadata com revisão', { [META]: meta() }, true],
    ['metadata de outra conta', { [META]: meta({ userId: 'v' }) }, false],
    ['metadata ilegível: na dúvida, sim', { [META]: '{x' }, true],
    ['cópia descartada pela tela de erro', { [META]: meta({ revision: null, lastRevision: 10, dirty: true }) }, true],
    ['só a cópia confirmada', { [COPY_KEY]: copia('u') }, true],
    ['cópia confirmada de outra conta', { [COPY_KEY]: copia('v') }, false],
    ['dados inválidos que ainda dizem a origem', { [STORAGE_KEY]: serialize({ records: [] } as never, [], 'u', 10) }, true],
    ['dados postos de lado que dizem a origem', { [`${STORAGE_KEY}:corrompido:1`]: serialize(cheio(), [], 'u', 10) }, true],
    ['dados de outra conta', { [STORAGE_KEY]: serialize(cheio(), [], 'v', 10) }, false],
  ])('%s', (_, kv, expected) => expect(syncedBefore(mem(kv), 'u')).toBe(expected));
  it('descartar a cópia local pela tela de erro mantém a prova', async () => {
    const { discardLocalData } = await import('../ErrorBoundary');
    const s = mem({ [STORAGE_KEY]: '{x', [META]: meta() });
    expect(discardLocalData(s, '{x', 1)).toBe(true);
    expect(syncedBefore(s, 'u')).toBe(true);
  });
});

describe('gravação dos dados recuperados', () => {
  it('o conteúdo anterior é guardado antes; sem espaço nem abrindo mão da cópia, recusa', () => {
    const s = mem({ [STORAGE_KEY]: '{x' });
    expect(preserveEvidence(s, 'corrompido', 5)).toBe(true);
    expect(preserveEvidence(s, 'corrompido', 6)).toBe(true); // já guardado: não duplica
    expect([...s.m.keys()].filter((k) => k.includes(':corrompido:'))).toEqual([`${STORAGE_KEY}:corrompido:5`]);
    const cheia = mem({ [STORAGE_KEY]: '{x', [COPY_KEY]: 'c' }, () => cheia.m.has(COPY_KEY));
    expect(preserveEvidence(cheia, 'corrompido', 5)).toBe(true);
    const lotada = mem({ [STORAGE_KEY]: '{x' }, () => true);
    expect(preserveEvidence(lotada, 'corrompido', 5)).toBe(false);
    expect(lotada.getItem(STORAGE_KEY)).toBe('{x');
  });
  it('dados, dono e revisão vão na mesma gravação', () => {
    const s = mem();
    saveState(s, cheio(), [], 'u', 12);
    expect(readEnvelopeBase(s.getItem(STORAGE_KEY))).toBe(12);
    expect(readEnvelopeBase(serialize(cheio(), [], 'u'))).toBeUndefined();
    expect(readEnvelopeBase('{x')).toBeUndefined();
  });
});

describe('respostas da nuvem', () => {
  it('"sem dados" é só a lista vazia', () => {
    expect(parseLoaded([])).toBeNull();
    expect(parseLoaded([{ state: {}, revision: 3, updated_at: T }])?.revision).toBe(3);
    for (const x of [null, undefined, {}, '', [null], [{}], [{ state: null, revision: 1 }], [{ state: {}, revision: '1' }], [{ state: {}, revision: 1 }, { state: {}, revision: 2 }]]) expect(() => parseLoaded(x)).toThrow();
  });
  it('envio só é confirmado com revisão e desfecho explícitos', () => {
    expect(parseOutcome([{ revision: 4, outcome: 'saved', items: [] }], 3)).toEqual({ revision: 4, outcome: 'saved', items: [] });
    for (const x of [null, [], [{}], [{ revision: 4 }], { outcome: 'saved' }, { revision: 4, conflict: false }]) expect(() => parseOutcome(x, 3)).toThrow();
  });
});

describe('estrutura: a trava não pode ser contornada', () => {
  it('a recuperação só termina em `recover`, e `writeBlock` a consulta antes de qualquer decisão do usuário', async () => {
    const { readFileSync } = await import('node:fs');
    const c = readFileSync('src/sync/CloudSync.tsx', 'utf8');
    // o bloqueio só termina depois de gravar dados + dono + revisão: troca de conta (2), recuperação (3), decisão sobre dados sem dono (1)
    const part = (from: string, to: string) => c.slice(c.indexOf(from), c.indexOf(to)).match(/endRecovery\(\)/g)?.length;
    expect(part('const switchAccount = useCallback(', 'const recover = useCallback(')).toBe(2);
    expect(part('const recover = useCallback(', 'const sync = useCallback(')).toBe(3);
    expect(part('resolve: async (choice)', 'return <Ctx.Provider')).toBe(1);
    expect(c.match(/endRecovery\(\)/g)).toHaveLength(6);
    // um único envio em todo o código, sempre logo depois da barreira central (ordem das recusas: ver logic.test.ts)
    expect(c.match(/rpc\('save_state_v2'/g)).toHaveLength(1);
    const push = c.slice(c.indexOf('const push = useCallback('), c.indexOf("await c.rpc('save_state_v2'"));
    expect(push).toContain('writeBlock(uid, ep, sent, base, told, decided)');
    expect(push).not.toContain('await'); // nada pode mudar entre a barreira e o envio
    expect(c.slice(c.indexOf('const writeBlock = useCallback('), c.indexOf('type PushResult'))).toContain('return refuseWrite({');
  });
});
