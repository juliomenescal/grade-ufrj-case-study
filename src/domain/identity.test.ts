import { describe, expect, it } from 'vitest';
import { AUTH_KEY, COPY_KEY, META_KEY, STASH_PREFIX, clearAccountData, dataOwner, ensureGrant, heldByOther, keepProof, markSynced, sweepRevoked, syncedBefore } from './identity';
import { GRANT_PREFIX, LEGACY_KEYS, REV_UNKNOWN, STORAGE_KEY, SYNCED_PREFIX, THEME_KEY, linkOf, saveState, serialize } from './persistence';
import { openState, readConfirmedCopy, readStash, readStored, saveConfirmedCopy, writeStash } from './recovery';
import { EMPTY_SEED, buildInitialState } from './seed';

/** de quem são os dados deste aparelho, e que contas já sincronizaram nele. Tudo sintético. */
const LEGADA = LEGACY_KEYS[0];
function mem(kv: Record<string, string | undefined> = {}, cheio = false) {
  const m = new Map(Object.entries(kv).filter((e): e is [string, string] => e[1] !== undefined));
  return {
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (cheio) throw new Error('QuotaExceededError');
      m.set(k, v);
    },
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  } as Storage;
}
const de = (quem: string) => {
  const s = buildInitialState(EMPTY_SEED);
  s.records.EEL170 = { status: 'aprovada', grade: 9, attempts: [], notes: `SINTETICO ${quem}` };
  return s;
};
const meta = (userId: string | null, revision: number | null = 12, dirty = false) => JSON.stringify({ userId, revision, dirty, lastSyncedAt: '2026-12-01T00:00:00Z' });
const env = (quem: string, extra: object) => JSON.stringify({ app: 'grade-ufrj-cs', schemaVersion: 1, savedAt: '2026-12-01T00:00:00Z', state: de(quem), ...extra });
const vazado = (s: Storage, viewer: string | null) => JSON.stringify(openState(s, true, viewer)).includes('SINTETICO');

describe('a metadata nunca redefine o dono dos dados', () => {
  it('envelope antigo explicitamente de A + metadata de B', () => {
    const s = mem({ [LEGADA]: serialize(de('A'), [], 'A', 10), [META_KEY]: meta('B') });
    const b = openState(s, true, 'B');
    expect(b.recovery?.reason).toBe('sem-acesso');
    expect(vazado(s, 'B')).toBe(false);
    // e A, de quem são, abre normalmente, com a revisão dela (não a de B)
    const a = openState(s, true, 'A');
    expect(a).toMatchObject({ recovery: null, owner: 'A', base: 10 });
    expect(s.getItem(LEGADA)).toContain('SINTETICO A'); // nada foi apagado
  });
  it.each([
    ['número', 5],
    ['texto vazio', ''],
    ['objeto', { id: 'A' }],
  ])('dono presente mas ilegível (%s): sem dono, mesmo com metadata de alguém', (_, owner) => {
    const s = mem({ [STORAGE_KEY]: env('?', { owner, base: 3 }), [META_KEY]: meta('B') });
    expect(dataOwner(s)).toBeNull();
    expect(openState(s, true, 'B').recovery?.reason).toBe('sem-dono');
    expect(vazado(s, 'B')).toBe(false);
  });
  it('versão que sempre grava o dono, sem o campo: não é completado pela metadata', () => {
    const s = mem({ [STORAGE_KEY]: env('?', { base: 3 }), [META_KEY]: meta('B') });
    expect(openState(s, true, 'B').recovery?.reason).toBe('sem-dono');
  });
  it('só restou um envelope anterior à sincronização: os dados em uso sumiram, e ele não é atribuído a ninguém', () => {
    const s = mem({ [LEGADA]: env('?', {}), [META_KEY]: meta('B') });
    expect(openState(s, true, 'B').recovery?.reason).toBe('ausente');
    expect(vazado(s, 'B')).toBe(false);
  });
  it('compatibilidade: versão publicada (com dono) e muito antiga (sem o campo) da mesma conta continuam abrindo na hora', () => {
    for (const extra of [{ owner: 'A' }, {}]) expect(openState(mem({ [STORAGE_KEY]: env('A', extra), [META_KEY]: meta('A') }), true, 'A')).toMatchObject({ recovery: null, owner: 'A', base: 12 });
  });
  it('revisão-base ilegal não vale como procedência nem como revisão', () => {
    for (const base of [-5, 0, 1.5, 'x']) {
      const r = openState(mem({ [STORAGE_KEY]: env('A', { owner: 'A', base }), [META_KEY]: meta('A') }), true, 'A');
      expect(r.base ?? null, String(base)).toBeNull(); // desconhecida: nunca um envio silencioso
    }
  });
  it('propriedade: em qualquer combinação de fontes, só abre o que é comprovadamente de quem está olhando', () => {
    const donos = [undefined, null, '', 7, 'A', 'B'];
    const bases = [undefined, null, 4, -1];
    const metas = [undefined, '{quebrada', meta(null, null), meta('A'), meta('B'), meta('B', null, true)];
    let abertos = 0;
    for (const chave of [STORAGE_KEY, LEGADA])
      for (const owner of donos)
        for (const base of bases)
          for (const m of metas)
            for (const viewer of ['A', 'B', null]) {
              const s = mem({ [chave]: env('X', { ...(owner === undefined ? {} : { owner }), ...(base === undefined ? {} : { base }) }), [META_KEY]: m });
              const r = openState(s, true, viewer);
              const caso = JSON.stringify({ chave, owner, base, m, viewer });
              if (r.recovery) expect(JSON.stringify(r), caso).not.toContain('SINTETICO');
              else {
                abertos++;
                expect(viewer, caso).not.toBeNull();
                expect(r.owner, caso).toBe(viewer);
                // dono explícito do próprio, ou versão antiga (sem o campo) descrita pela metadata do próprio
                expect(owner === viewer || (owner === undefined && base === undefined && chave === STORAGE_KEY && !!m?.includes(`"userId":"${viewer}"`)), caso).toBe(true);
              }
              expect(s.getItem(chave), caso).toContain('SINTETICO'); // avaliar nunca apaga
            }
    expect(abertos).toBeGreaterThan(20);
  });
  it('heldByOther: só um dono explícito e diferente impede gravar', () => {
    expect(heldByOther(mem({ [STORAGE_KEY]: env('B', { owner: 'B' }) }), 'A')).toBe(true);
    expect(heldByOther(mem({ [STORAGE_KEY]: env('A', { owner: 'A' }) }), 'A')).toBe(false);
    for (const s of [mem(), mem({ [STORAGE_KEY]: '{x' }), mem({ [STORAGE_KEY]: env('?', {}) })]) expect(heldByOther(s, 'A')).toBe(false);
  });
});

describe('prova de sincronização por conta', () => {
  it('pendências guardadas com revisão são prova; sem revisão, não; ilegíveis, na dúvida, sim', () => {
    expect(syncedBefore(mem({ [STASH_PREFIX + 'A']: JSON.stringify({ state: de('A'), revision: 17 }) }), 'A')).toBe(true);
    expect(syncedBefore(mem({ [STASH_PREFIX + 'A']: JSON.stringify({ state: de('A'), revision: null }) }), 'A')).toBe(false);
    expect(syncedBefore(mem({ [STASH_PREFIX + 'A']: '{quebrado' }), 'A')).toBe(true);
  });
  it('cada vestígio sozinho vira marca própria e continua valendo depois que ele desaparece, sem contaminar outra conta', () => {
    const copia = mem();
    saveConfirmedCopy(copia, 'A', 9, de('A'));
    for (const [nome, kv] of Object.entries({
      metadata: { [META_KEY]: meta('A') },
      'revisão descartada': { [META_KEY]: JSON.stringify({ userId: 'A', revision: null, lastRevision: 8 }) },
      'cópia confirmada': { [COPY_KEY]: copia.getItem(COPY_KEY)! },
      envelope: { [STORAGE_KEY]: env('A', { owner: 'A', base: 3 }) },
      'envelope de chave antiga': { [LEGADA]: env('A', { owner: 'A', base: 3 }) },
      'envelope posto de lado': { [`${STORAGE_KEY}:corrompido:1`]: env('A', { owner: 'A', base: 3 }) },
      pendências: { [STASH_PREFIX + 'A']: JSON.stringify({ state: de('A'), revision: 4 }) },
    })) {
      const s = mem(kv);
      expect(syncedBefore(s, 'A'), nome).toBe(true);
      expect(syncedBefore(s, 'B'), nome).toBe(false);
      expect(keepProof(s), nome).toBe(true);
      for (const k of Object.keys(kv)) s.removeItem(k);
      expect(syncedBefore(s, 'A'), nome).toBe(true);
      expect(syncedBefore(s, 'B'), nome).toBe(false);
      expect(s.getItem(SYNCED_PREFIX + 'A')).toMatch(/^\d+$/); // nenhum dado acadêmico
    }
  });
  it('conta que nunca sincronizou não ganha prova', () => {
    const s = mem({ [META_KEY]: meta('A', null, true), [STORAGE_KEY]: env('A', { owner: 'A', base: null }) });
    keepProof(s);
    expect(syncedBefore(s, 'A')).toBe(false);
  });
  it('a marca só avança, e a mesma revisão não é regravada', () => {
    const s = mem();
    let gravacoes = 0;
    const espia = { getItem: s.getItem, setItem: (k: string, v: string) => (gravacoes++, s.setItem(k, v)) };
    for (const r of [3, 3, 2, 4]) markSynced(espia, 'A', r);
    expect([gravacoes, s.getItem(SYNCED_PREFIX + 'A')]).toEqual([2, '4']);
  });
  it('sem espaço para registrar: avisa (quem troca de conta não prossegue)', () => {
    expect(keepProof(mem({ [META_KEY]: meta('A') }, true))).toBe(false);
    expect(keepProof(mem({}, true))).toBe(true); // nada a provar
  });
  it('a cópia confirmada de outra conta não é substituída sem deixar prova', () => {
    const s = mem();
    saveConfirmedCopy(s, 'A', 9, de('A'));
    saveConfirmedCopy(s, 'B', 2, de('B'));
    expect(JSON.parse(s.getItem(COPY_KEY)!).owner).toBe('B');
    expect(syncedBefore(s, 'A')).toBe(true);
  });
});

describe('"Sair e apagar deste aparelho" (condições de 27/12/2026)', () => {
  const chaves = (s: Storage) => Array.from({ length: s.length }, (_, i) => s.key(i)!).sort();
  /** tudo o que o app pode ter gravado para A, com dado acadêmico, e-mail e datas */
  const cheio = (): Record<string, string> => ({
    [THEME_KEY]: 'dark',
    [AUTH_KEY]: JSON.stringify({ access_token: 'SEGREDO', user: { id: 'A', email: 'pessoa@e2e.test' } }),
    [META_KEY]: meta('A'),
    [STORAGE_KEY]: env('A', { owner: 'A', base: 12 }),
    [`${STORAGE_KEY}:corrompido:1`]: '{quebrado',
    [`${STORAGE_KEY}:nao-verificado:2`]: env('A', { owner: 'A', base: 3 }),
    [LEGADA]: env('A', {}),
    [COPY_KEY]: JSON.stringify({ owner: 'A', revision: 11, state: de('A') }),
    [STASH_PREFIX + 'A']: JSON.stringify({ state: de('A'), revision: 9 }),
    'grade-ufrj-cs:device': 'x',
    'grade-ufrj-cs:backup-antes-da-nuvem': env('A', {}),
    'outro-app': 'intocado',
  });
  it('1 e 4 · da conta fica só o identificador interno e um número; nada a reconstruir', () => {
    const s = mem(cheio());
    clearAccountData(s, 'A');
    expect(chaves(s)).toEqual([SYNCED_PREFIX + 'A', THEME_KEY, 'outro-app'].sort());
    expect(s.getItem(SYNCED_PREFIX + 'A')).toMatch(/^\d+$/);
    expect(chaves(s).map((k) => k + s.getItem(k)).join()).not.toMatch(/SINTETICO|SEGREDO|@|\d{4}-\d{2}/);
    expect(syncedBefore(s, 'A')).toBe(true);
    expect(dataOwner(s)).toBeNull();
    clearAccountData(s, 'A'); // repetir não muda nada
    expect(s.getItem(SYNCED_PREFIX + 'A')).toMatch(/^\d+$/);
  });
  it('2 · alterações não enviadas e dados explicitamente de outra conta não são apagados por A', () => {
    const pend = JSON.stringify({ state: de('B'), revision: 5 });
    const s = mem({ ...cheio(), [STASH_PREFIX + 'B']: pend, [`${STORAGE_KEY}:corrompido:7`]: env('B', { owner: 'B', base: 4 }) });
    clearAccountData(s, 'A');
    expect(s.getItem(STASH_PREFIX + 'B')).toBe(pend);
    expect(s.getItem(`${STORAGE_KEY}:corrompido:7`)).toBe(env('B', { owner: 'B', base: 4 }));
    expect(s.getItem(STASH_PREFIX + 'A')).toBeNull();
    // aba atrasada de A depois que o aparelho passou a B: os dados em uso de B ficam, com a metadata dele
    const t = mem({ [STORAGE_KEY]: env('B', { owner: 'B', base: 4 }), [META_KEY]: meta('B', 4, true), [STASH_PREFIX + 'A']: cheio()[STASH_PREFIX + 'A'] });
    clearAccountData(t, 'A');
    expect(chaves(t)).toEqual([SYNCED_PREFIX + 'A', SYNCED_PREFIX + 'B', META_KEY, STORAGE_KEY].sort());
  });
  it('2 · dados em uso de versão antiga, sem dono gravado: valem para a conta que a metadata indica', () => {
    const antigo = (m: string) => mem({ [STORAGE_KEY]: env('?', {}), [META_KEY]: m });
    const deB = antigo(meta('B', 4, true));
    clearAccountData(deB, 'A');
    expect(deB.getItem(STORAGE_KEY)).toContain('SINTETICO');
    const deA = antigo(meta('A', 4, true));
    clearAccountData(deA, 'A');
    expect(chaves(deA)).toEqual([SYNCED_PREFIX + 'A']);
  });
  it('sem espaço para o registro: apaga mesmo assim e grava o registro no espaço liberado', () => {
    const s = mem(cheio());
    const grava = s.setItem.bind(s);
    s.setItem = (k: string, v: string) => {
      if (s.getItem(STORAGE_KEY) !== null) throw new Error('QuotaExceededError');
      grava(k, v);
    };
    clearAccountData(s, 'A');
    expect(chaves(s)).toEqual([SYNCED_PREFIX + 'A', THEME_KEY, 'outro-app'].sort());
  });
  it('conta que nunca sincronizou não deixa registro algum', () => {
    const s = mem({ [META_KEY]: meta('A', null, true), [STORAGE_KEY]: env('A', { owner: 'A', base: null }) });
    clearAccountData(s, 'A');
    expect(chaves(s)).toEqual([]);
  });
});

describe('histórico de revisão desconhecida não vira conta nova', () => {
  const legado = env('A', { owner: 'A' });
  it.each<[string, Record<string, string>]>([
    ['metadata ilegível, dados antigos de A', { [META_KEY]: '{x', [STORAGE_KEY]: legado }],
    ['metadata ilegível e nada mais', { [META_KEY]: '{x' }],
    ['metadata sumiu, dados antigos de A', { [STORAGE_KEY]: legado }],
    ['metadata já é de outra conta, dados antigos de A', { [META_KEY]: meta('B'), [LEGADA]: legado }],
    ['metadata com revisão e sem conta', { [META_KEY]: JSON.stringify({ revision: 9 }), [STORAGE_KEY]: legado }],
    ['revisão em formato ilegal na metadata (X01)', { [META_KEY]: JSON.stringify({ userId: 'A', revision: '17', dirty: true }) }],
    ['revisão ilegal nos dados (X01)', { [STORAGE_KEY]: env('A', { owner: 'A', base: -4 }) }],
    ['revisão ilegal nas pendências (X01)', { [STASH_PREFIX + 'A']: JSON.stringify({ state: de('A'), revision: '17' }) }],
    ['cópia confirmada com revisão ilegível', { [COPY_KEY]: JSON.stringify({ owner: 'A', revision: 'x' }) }],
  ])('%s: suspende antes e depois de apagar, sem inventar revisão', (_, kv) => {
    const s = mem(kv);
    expect(syncedBefore(s, 'A')).toBe(true);
    clearAccountData(s, 'A');
    expect(s.getItem(SYNCED_PREFIX + 'A')).toBe(REV_UNKNOWN);
    expect(syncedBefore(s, 'A')).toBe(true);
    expect(syncedBefore(s, 'C')).toBe(false); // conta sem relação nenhuma
    expect(JSON.stringify([...Array(s.length)].map((_, i) => s.getItem(s.key(i)!)))).not.toContain('SINTETICO A');
  });
  it('a troca de conta também preserva o indício', () => {
    const s = mem({ [META_KEY]: '{x', [STORAGE_KEY]: legado });
    expect(keepProof(s)).toBe(true);
    s.setItem(META_KEY, meta('B', 2));
    s.setItem(STORAGE_KEY, env('B', { owner: 'B', base: 2 }));
    expect([syncedBefore(s, 'A'), s.getItem(SYNCED_PREFIX + 'A')]).toEqual([true, REV_UNKNOWN]);
  });
  it('conta comprovadamente nova (diz que nunca enviou nada) continua nova', () => {
    for (const kv of [{ [META_KEY]: meta('A', null, true), [STORAGE_KEY]: legado }, { [META_KEY]: meta('A', null), [STORAGE_KEY]: env('A', { owner: 'A', base: null }) }, { [STASH_PREFIX + 'A']: JSON.stringify({ state: de('A'), revision: null }) }]) {
      const s = mem(kv);
      expect(syncedBefore(s, 'A')).toBe(false);
      clearAccountData(s, 'A');
      expect([syncedBefore(s, 'A'), s.getItem(SYNCED_PREFIX + 'A')]).toEqual([false, null]);
    }
  });
  it('a marca: desconhecida nunca apaga uma revisão, uma revisão substitui a desconhecida, e valor ilegal é refeito (X04)', () => {
    const s = mem();
    const v = () => s.getItem(SYNCED_PREFIX + 'A');
    markSynced(s, 'A', null);
    expect(v()).toBe(REV_UNKNOWN);
    markSynced(s, 'A', 1);
    expect(v()).toBe('1');
    markSynced(s, 'A', null);
    expect(v()).toBe('1');
    for (const ruim of ['Infinity', '', '-3', '1e9', 'x']) {
      s.setItem(SYNCED_PREFIX + 'A', ruim);
      expect(syncedBefore(s, 'A')).toBe(true); // na dúvida, a presença basta
      markSynced(s, 'A', 42);
      expect(v(), ruim).toBe('42');
    }
  });
});

describe('vínculo de gravação: nada anterior à exclusão volta', () => {
  const chaves = (s: Storage) => Array.from({ length: s.length }, (_, i) => s.key(i)!).sort();
  const grava = (s: Storage, quem: string, base = 3) => saveState(s, de(quem), [], quem, base);
  it('emitido uma vez, igual para abas que recebem juntas o mesmo login, e novo depois de cada exclusão', () => {
    const login = (n: number) => JSON.stringify({ access_token: `t${n}`, user: { id: 'A' } });
    const a = mem({ [AUTH_KEY]: login(1), [STORAGE_KEY]: env('A', { owner: 'A', base: 3 }) });
    const b = mem({ [AUTH_KEY]: login(1) });
    const g = ensureGrant(a, 'A');
    expect(g).toBeTruthy();
    expect(ensureGrant(b, 'A')).toBe(g);
    expect(ensureGrant(a, 'A')).toBe(g);
    clearAccountData(a, 'A');
    expect(a.getItem(GRANT_PREFIX + 'A')).toBeNull(); // nenhum resíduo além da marca
    a.setItem(AUTH_KEY, login(2));
    const h = ensureGrant(a, 'A');
    expect(h).not.toBe(g);
    clearAccountData(a, 'A');
    a.setItem(AUTH_KEY, login(3));
    expect(ensureGrant(mem({ [AUTH_KEY]: login(3) }), 'B')).not.toBe(ensureGrant(mem({ [AUTH_KEY]: login(3) }), 'A'));
    expect([g, h]).not.toContain(ensureGrant(a, 'A'));
    expect(ensureGrant(mem({}, true), 'A')).toBeNull(); // sem espaço: não finge
  });
  it('vai em toda cópia dos dados, e um texto digitado pelo usuário não se passa por ele', () => {
    const s = mem();
    const g = ensureGrant(s, 'A');
    grava(s, 'A');
    saveConfirmedCopy(s, 'A', 3, de('A'));
    writeStash(s, 'A', { state: de('A'), revision: 3, repairs: [] });
    for (const k of [STORAGE_KEY, COPY_KEY, STASH_PREFIX + 'A']) expect(linkOf(s.getItem(k)), k).toEqual({ uid: 'A', grant: g });
    expect([openState(s, true, 'A').recovery, readConfirmedCopy(s)?.revision, readStash(s, 'A')?.revision]).toEqual([null, 3, 3]);
    const falso = de('A');
    falso.records.EEL170.notes = '"vinculo": "A#x"';
    expect(linkOf(serialize(falso, [], 'A', 3))).toBeNull();
    expect(serialize(de('A'))).not.toContain('vinculo'); // backup exportado
  });
  it('exclusão no meio da gravação: a própria gravação se desfaz', () => {
    for (const escreve of [(s: Storage) => grava(s, 'A'), (s: Storage) => writeStash(s, 'A', { state: de('A'), revision: 3, repairs: [] })]) {
      const s = mem();
      ensureGrant(s, 'A');
      const set = s.setItem.bind(s);
      s.setItem = (k, v) => {
        s.setItem = set;
        clearAccountData(s, 'A'); // a outra aba apaga entre a conferência e a escrita
        set(k, v);
      };
      expect(escreve(s)).toBe(false);
      expect(chaves(s)).toEqual([]);
    }
  });
  it('gravação que escapou, ou exclusão interrompida: a abertura seguinte termina, sem tocar em outra conta', () => {
    const s = mem();
    ensureGrant(s, 'A');
    ensureGrant(s, 'B');
    grava(s, 'A');
    saveConfirmedCopy(s, 'A', 3, de('A'));
    writeStash(s, 'B', { state: de('B'), revision: 5, repairs: [] });
    const quebrado = s.getItem(STORAGE_KEY)!.replace('"records"', 'records');
    s.setItem(`${STORAGE_KEY}:corrompido:1`, quebrado);
    s.removeItem(GRANT_PREFIX + 'A'); // só o primeiro passo da exclusão aconteceu
    sweepRevoked(s);
    expect(chaves(s)).toEqual([STASH_PREFIX + 'B', GRANT_PREFIX + 'B', SYNCED_PREFIX + 'A', SYNCED_PREFIX + 'B'].sort());
    expect(sweepRevoked(s)).toEqual([]);
  });
  it('versão anterior, sem vínculo nos dados: nunca é removida por falta dele', () => {
    const s = mem({ [STORAGE_KEY]: env('A', { owner: 'A', base: 3 }), [STASH_PREFIX + 'B']: JSON.stringify({ state: de('B'), revision: 5 }) });
    expect(sweepRevoked(s)).toEqual([]);
    expect(openState(s, true, 'A').recovery).toBeNull();
    expect(readStash(s, 'B')?.revision).toBe(5);
  });
  it('A saiu apagando e voltou: o que era do vínculo antigo não é aceito nem relançado como dela', () => {
    const velha = mem();
    ensureGrant(velha, 'A');
    grava(velha, 'A');
    writeStash(velha, 'A', { state: de('A'), revision: 3, repairs: [] });
    saveConfirmedCopy(velha, 'A', 3, de('A'));
    const s = mem({ [META_KEY]: meta('A') });
    ensureGrant(s, 'A');
    for (const k of [STORAGE_KEY, STASH_PREFIX + 'A', COPY_KEY]) s.setItem(k, velha.getItem(k)!);
    expect(vazado(s, 'A')).toBe(false);
    expect(openState(s, true, 'A').recovery?.reason).toBe('nao-verificado');
    expect([readStash(s, 'A'), readConfirmedCopy(s), readStored(s)]).toEqual([null, null, null]);
    sweepRevoked(s, { uid: 'A', grant: velha.getItem(GRANT_PREFIX + 'A')! });
    expect(chaves(s).filter((k) => /state|pendencias|confirmado/.test(k))).toEqual([]);
  });
  it('o vínculo é o primeiro a sair: fechado em qualquer ponto depois disso, a abertura seguinte completa a exclusão', () => {
    const s = mem();
    ensureGrant(s, 'A');
    grava(s, 'A');
    saveConfirmedCopy(s, 'A', 3, de('A'));
    const g = s.getItem(GRANT_PREFIX + 'A')!;
    s.removeItem(GRANT_PREFIX + 'A');
    s.setItem(GRANT_PREFIX + 'A', g); // último na ordem do armazenamento
    const ordem: string[] = [];
    const rm = s.removeItem.bind(s);
    s.removeItem = (k) => (ordem.push(k), rm(k));
    clearAccountData(s, 'A');
    expect(ordem[0]).toBe(GRANT_PREFIX + 'A');
    expect(ordem.length).toBeGreaterThan(2);
  });
  it('uma remoção que falha não impede as outras', () => {
    const s = mem();
    ensureGrant(s, 'A');
    grava(s, 'A');
    saveConfirmedCopy(s, 'A', 3, de('A'));
    const rm = s.removeItem.bind(s);
    s.removeItem = (k) => {
      if (k === COPY_KEY) throw new Error('falha');
      rm(k);
    };
    expect(clearAccountData(s, 'A')).not.toContain(COPY_KEY);
    expect(chaves(s)).toEqual([COPY_KEY, SYNCED_PREFIX + 'A'].sort());
    s.removeItem = rm;
    sweepRevoked(s);
    expect(chaves(s)).toEqual([SYNCED_PREFIX + 'A']);
  });
});
