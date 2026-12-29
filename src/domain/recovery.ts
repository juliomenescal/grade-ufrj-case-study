import { hasUserData } from '../sync/logic';
import { COPY_KEY, META_KEY, STASH_PREFIX, dataOwner, keepProof, keysOf, parse, readSafe, sessionUid } from './identity';
import { STORAGE_KEY, THEME_KEY, checksum as sum, effectiveEnvelope, envelopeHasBase, isRevision, loadState, putLinked, readEnvelopeRepair, readTrail, revokedText, type LoadResult, type RepairedField, type Trail } from './persistence';
import { compose, diff, isPref, leaves, rebase, same, type Change } from './changes';
import { buildInitialState } from './seed';
import type { AppState } from './types';
import { blockingErrors } from './validate';

/**
 * RECUPERAÇÃO PENDENTE. Decide, na abertura, se os dados deste aparelho podem ser editados e enviados.
 *
 * A marca da recuperação é o próprio armazenamento: enquanto ela está aberta nada é gravado por cima dos dados
 * ilegíveis (ou da ausência deles), então qualquer reabertura chega à mesma conclusão. Não há um "sinalizador" que
 * possa se perder, nem ordem de gravação da qual depender.
 *
 * Um envelope com `base` foi gravado por esta versão, que só grava dados confiáveis: a procedência dele está
 * comprovada. Sem `base` (versões anteriores), só os casos suspeitos abaixo voltam à nuvem antes de liberar a edição.
 */
export type RecoveryReason =
  /** nada neste aparelho e nenhum sinal de uso anterior: espera a nuvem dizer se a conta é nova */
  | 'novo'
  /** há sinais de sincronização anterior, mas os dados sumiram */
  | 'ausente'
  /** dados ilegíveis ou inválidos */
  | 'corrompido'
  /** dados legíveis de versão anterior que podem ter nascido de uma recuperação interrompida */
  | 'nao-verificado'
  /** ninguém entrou, ou os dados deste aparelho são de outra conta (ficam guardados, fora da interface) */
  | 'sem-acesso'
  /** dados legíveis sem nenhuma conta registrada: só a nuvem, ou o usuário, decide de quem são */
  | 'sem-dono';

export interface Recovery {
  reason: RecoveryReason;
  /** cópia confiável exibida em modo somente leitura (dona e data); ausente = nada seguro para mostrar */
  copy?: { owner: string; savedAt: string };
}
export type OpenResult = LoadResult & { recovery: Recovery | null; trail?: Trail };

type Store = Pick<Storage, 'getItem' | 'setItem'> & Partial<Pick<Storage, 'length' | 'key' | 'removeItem'>>;

const CORRUPT = `${STORAGE_KEY}:corrompido:`;
const UNVERIFIED = `${STORAGE_KEY}:nao-verificado:`;

/** guarda o que a nuvem confirmou; repetir a mesma revisão não grava de novo (salvo `force`: a
 * cópia existente pode estar danificada). Falhou → a cópia anterior permanece. */
export function saveConfirmedCopy(storage: Store, owner: string, revision: number, state: AppState, force = false) {
  const head = `{"owner":${JSON.stringify(owner)},"revision":${revision},`;
  try {
    const old = storage.getItem(COPY_KEY);
    if (!force && old?.startsWith(head)) return;
    if (old !== null && parse(old)?.owner !== owner && !keepProof(storage)) return; // a cópia única pode ser o último vestígio de outra conta
    const text = JSON.stringify(state);
    putLinked(storage, COPY_KEY, owner, (l) => `${head}"savedAt":${JSON.stringify(new Date().toISOString())},${l.vinculo ? `"vinculo":${JSON.stringify(l.vinculo)},` : ''}"sum":"${sum(text)}","state":${JSON.stringify(text)}}`);
  } catch {
    /* sem espaço: a cópia é um extra */
  }
}
export function readConfirmedCopy(storage: Store): { owner: string; revision: number; savedAt: string; state: AppState } | null {
  try {
    const raw = storage.getItem(COPY_KEY);
    const c = parse(raw);
    if (!c || revokedText(storage, raw) || typeof c.owner !== 'string' || !isRevision(c.revision) || typeof c.savedAt !== 'string' || typeof c.state !== 'string' || c.sum !== sum(c.state)) return null;
    const state = JSON.parse(c.state) as AppState;
    return blockingErrors(state).length ? null : { owner: c.owner, revision: c.revision, savedAt: c.savedAt, state };
  } catch {
    return null;
  }
}

/** por que estes dados não podem ser usados como estão? (null = confiáveis) */
export function assess(storage: Store, source: LoadResult['source'], state: AppState): RecoveryReason | null {
  if (source === 'recovered') return 'corrompido';
  const rawMeta = storage.getItem(META_KEY);
  const meta = parse(rawMeta);
  const syncedAt = Date.parse(typeof meta?.lastSyncedAt === 'string' ? meta.lastSyncedAt : '');
  // metadata ilegível também é sinal de uso anterior: na dúvida, nunca "aparelho novo"
  const used = (rawMeta !== null && !meta) || typeof meta?.userId === 'string' || typeof meta?.revision === 'number' || !Number.isNaN(syncedAt);
  const corrupt = keysOf(storage).filter((k) => k.startsWith(CORRUPT));
  if (source === 'seed') return used || corrupt.length || storage.getItem(COPY_KEY) !== null ? 'ausente' : 'novo';
  const env = effectiveEnvelope(storage);
  if (envelopeHasBase(env?.text ?? null)) return null;
  // só restou um envelope anterior à própria sincronização: os dados em uso sumiram e estes são mais antigos que eles
  if (used && env?.key !== STORAGE_KEY) return 'ausente';
  // ── envelope de versão anterior ──
  const empty = !hasUserData(state);
  if (!used) return empty ? 'novo' : null; // nunca sincronizado: sem revisão-base, o servidor e o conflito protegem a nuvem
  // leitura ilegível depois da última sincronização: a versão anterior gravou uma grade vazia por cima
  if (corrupt.some((k) => !(Number(k.slice(CORRUPT.length)) < syncedAt))) return 'nao-verificado';
  // grade vazia presa a uma revisão da nuvem: pode ser legítima, mas só a nuvem comprova
  if (empty && (typeof meta?.revision === 'number' || Number.isNaN(syncedAt))) return 'nao-verificado';
  return null;
}

/**
 * Pendências gravadas com os dados. Sem o campo (versão anterior), só se a metadata da mesma conta disser "nada pendente"
 * se sabe que não há; senão a diferença é desconhecida e quem decide é a comparação com a nuvem, no envio.
 */
function trailOf(storage: Store, r: LoadResult): Trail {
  try {
    const t = r.source === 'storage' ? readTrail(effectiveEnvelope(storage)?.text ?? null) : {};
    // nota ilegível removida na leitura: a pendência daquela disciplina passa a descrever o valor que ficou, a partir do que a
    // nuvem confirmou nesta mesma revisão (sem essa cópia, a diferença fica sem explicação e o usuário decide)
    if (r.warning && t.delta) {
      const copy = readConfirmedCopy(storage);
      for (const code of new Set((r.repaired ?? []).map((f) => f.code))) {
        const p = `r/${code}`;
        const b = r.state.records[code];
        const old: Change | undefined = t.delta.find((c) => c.p === p);
        const a: unknown = old ? old.a : copy && copy.revision === r.base ? copy.state.records[code] : b;
        t.delta = t.delta.filter((c) => c.p !== p).concat(same(a, b) ? [] : [{ p, a, b }]);
      }
    }
    const m = parse(readSafe(storage, META_KEY));
    return t.delta || !m || m.userId !== dataOwner(storage) || m.dirty !== false ? t : { ...t, delta: [] };
  } catch {
    return {};
  }
}

/**
 * Abertura do app e troca de conta: ÚNICA porta entre o armazenamento e a interface. `cloud` false (build sem nuvem):
 * não há de onde recuperar nem o que sobrescrever. `viewer`: conta que vai ver os dados (null = ninguém entrou;
 * omitido = só avalia a integridade).
 *
 * Com qualquer motivo de bloqueio, o estado devolvido é VAZIO (ou a cópia confirmada da própria conta): dados de outra
 * conta, sem dono ou suspeitos ficam no armazenamento e nem chegam à memória da interface.
 */
export function openState(storage: Store | null, cloud: boolean, viewer?: string | null): OpenResult {
  const r = loadState(storage);
  const trail = storage ? trailOf(storage, r) : {};
  if (!cloud) return { ...r, trail, recovery: null };
  let reason: RecoveryReason | null = 'novo';
  try {
    if (storage) reason = assess(storage, r.source, r.state);
    if (storage && viewer !== undefined) {
      const owner = dataOwner(storage);
      if (viewer === null || (!reason && owner !== null && owner !== viewer)) reason = 'sem-acesso';
      else if (!reason && owner === null) reason = hasUserData(r.state) ? 'sem-dono' : 'novo';
      // gravados por uma aba anterior à exclusão, com a conta já de volta: não valem como dados dela
      else if (!reason && revokedText(storage, effectiveEnvelope(storage)?.text ?? null)) reason = 'nao-verificado';
    }
  } catch {
    /* armazenamento inacessível: espera a nuvem */
  }
  if (!reason) {
    if (viewer === undefined || !storage) return { ...r, trail, recovery: null };
    // envelope de versão anterior: dono e revisão vêm da metadata da mesma conta
    const m = parse(readSafe(storage, META_KEY));
    return { ...r, trail, owner: dataOwner(storage), base: r.base !== undefined ? r.base : m?.userId === viewer && isRevision(m.revision) ? m.revision : null, recovery: null };
  }
  let state = buildInitialState();
  let copy: Recovery['copy'];
  if (storage && (reason === 'ausente' || reason === 'corrompido' || reason === 'nao-verificado')) {
    // só a cópia da conta que está com a sessão
    const c = readConfirmedCopy(storage);
    if (c && c.owner === (viewer === undefined ? sessionUid(storage) : viewer)) {
      state = c.state;
      copy = { owner: c.owner, savedAt: c.savedAt };
    }
  }
  // o tema escolhido não depende dos dados acadêmicos
  const theme = storage && readSafe(storage, THEME_KEY);
  if (theme === 'light' || theme === 'dark' || theme === 'system') state = { ...state, settings: { ...state.settings, theme } };
  // sem detalhes: a mensagem original cita disciplinas, que podem ser de outra conta
  const warning = reason === 'corrompido' && !copy ? 'Os dados salvos neste aparelho estavam ilegíveis. Uma cópia foi preservada; com a nuvem conectada, seus dados são recuperados dela.' : undefined;
  return { state, source: r.source, ...(warning ? { warning } : {}), owner: r.owner, recovery: { reason, copy } };
}

/** dados gravados neste aparelho, lidos SÓ pela sincronização ao resolver uma troca de conta ou adoção */
export function readStored(storage: Store): { owner: string | null; state: AppState; repairs: RepairedField[]; revision: number | null; dirty: boolean; trail: Trail } | null {
  const r = loadState(storage);
  if (r.source !== 'storage' || revokedText(storage, effectiveEnvelope(storage)?.text ?? null)) return null;
  const owner = dataOwner(storage);
  const m = parse(readSafe(storage, META_KEY));
  const mine = m?.userId === owner;
  const metaRev = mine && isRevision(m?.revision) ? m.revision : null;
  const trail = trailOf(storage, r);
  // a pendência gravada com os dados vale mais que a metadata, que é outra gravação
  return { owner, state: r.state, repairs: r.repaired ?? [], trail, revision: r.base !== undefined ? r.base : metaRev, dirty: trail.delta && r.base !== undefined ? trail.delta.length > 0 : !mine || !!m?.dirty || (r.base !== undefined && r.base !== metaRev) };
}

/**
 * PENDÊNCIAS GUARDADAS de uma conta que deixa este aparelho, ou uma aba. Várias abas podem guardar, em qualquer
 * ordem, e a que acorda por último pode ser a mais antiga. Por isso uma cópia só ocupa o lugar de outra que ela CONTÉM: quem
 * diz é o `relogio`, o mesmo que concilia abas abertas. Sem essa prova as duas ficam, e a conciliação (`fold`) é feita quando a
 * conta volta: o compatível se soma; o resto o usuário decide.
 */
export interface Pending {
  state: AppState;
  revision: number | null;
  repairs: RepairedField[];
  trail?: Trail;
  /** o que a aba `trail.aba` mudou, gravação a gravação, depois da gravação `since` */
  made?: { since: number; items: Array<{ n: number; d: Change[] }> };
}
export interface Stash extends Pending {
  key: string;
  repaired: RepairedField[];
  trail: Trail;
}
type Clock = Record<string, number>;
const hasClock = (c: Clock | undefined): c is Clock => !!c && Object.keys(c).length > 0;
/** `x` já contém tudo o que há em `y`? Sem relógio (versão anterior), só conteúdo idêntico sobre a mesma revisão comprova */
export function covers(x: Pick<Pending, 'state' | 'revision' | 'trail'>, y: Pick<Pending, 'state' | 'revision' | 'trail'>): boolean {
  const c = y.trail?.relogio;
  if (hasClock(c) && Object.entries(c).every(([t, n]) => (x.trail?.relogio?.[t] ?? 0) >= n)) return true;
  return x.revision === y.revision && (!y.trail?.delta || !!x.trail?.delta) && same(x.state, y.state);
}
/** `apart`: gravação de uma aba, que pode coincidir com a de outra: chave só dela. false = não gravou */
export function writeStash(storage: Store, uid: string, s: Pending, apart = false): boolean {
  try {
    const plain = STASH_PREFIX + uid;
    const all = readStashes(storage, uid);
    if (all.some((x) => covers(x, s))) return true;
    const raw = storage.getItem(plain);
    const old = all.find((x) => x.key === plain);
    const free = raw === null || revokedText(storage, raw) || (!!old && covers(s, old)); // ilegível também fica onde está
    const { aba, relogio, delta, envio, ultima } = s.trail ?? {};
    const key = !apart && free ? plain : `${plain}#${aba ?? Math.random().toString(36).slice(2, 10)}.${relogio?.[aba ?? ''] ?? 0}`;
    if (!putLinked(storage, key, uid, (link) => JSON.stringify({ ...link, savedAt: new Date().toISOString(), delta, envio, relogio, aba, ultima, feitas: s.made, state: s.state, revision: s.revision, ...(s.repairs.length ? { repaired: s.repairs } : {}) }))) return false;
    for (const x of all) if (x.key !== key && covers(s, x)) storage.removeItem?.(x.key);
    return true;
  } catch {
    return false;
  }
}
/** todas as versões guardadas e utilizáveis desta conta */
export function readStashes(storage: Pick<Storage, 'getItem'> & Partial<Pick<Storage, 'length' | 'key'>>, uid: string): Stash[] {
  const plain = STASH_PREFIX + uid;
  return [plain, ...keysOf(storage as Store).filter((k) => k.startsWith(`${plain}#`)).sort()].flatMap((key) => {
    const raw = readSafe(storage, key);
    const v = parse(raw);
    if (!v || revokedText(storage, raw) || blockingErrors(v.state).length) return [];
    const trail = readTrail(raw);
    const repaired = readEnvelopeRepair(JSON.stringify({ repair: v.repaired }));
    const f = v.feitas as Pending['made'];
    const n = trail.relogio?.[trail.aba ?? ''];
    const items = Array.isArray(f?.items) && Number.isSafeInteger(f.since) ? f.items.map((i) => ({ n: i?.n, d: readTrail(JSON.stringify({ delta: i?.d })).delta })) : null;
    const made = items?.every((i) => Number.isSafeInteger(i.n) && i.d) ? { since: f!.since, items: items as Array<{ n: number; d: Change[] }> } : n && trail.ultima ? { since: n - 1, items: [{ n, d: trail.ultima }] } : undefined;
    return [{ key, state: v.state as AppState, revision: isRevision(v.revision) ? v.revision : null, repairs: repaired, repaired, trail, made }];
  });
}
/** a versão da qual partir quando a conta volta: nenhuma outra a contém; de preferência com as mudanças registradas */
export function readStash(storage: Parameters<typeof readStashes>[0], uid: string): Stash | null {
  const all = readStashes(storage, uid);
  const top = all.filter((x, i) => !all.some((y, j) => i !== j && covers(y, x) && (i > j || !covers(x, y))));
  return top.find((x) => x.trail.delta) ?? top[0] ?? null;
}
/**
 * O que falta de `y` em `x`. `applied`: mudanças da aba de `y` que `x` comprovadamente não viu, sobre valores que não mudaram.
 * `clash` ({p, a: valor em x, b: valor em y}): os dois lados mudaram o mesmo registro, ou não dá para provar a ordem.
 */
export function fold(x: { state: AppState; delta?: Change[]; relogio: Clock }, y: Stash): { applied: Change[]; clash: Change[] } {
  const c = y.trail.relogio;
  const now = leaves(x.state);
  const seen = (t: string) => x.relogio[t] ?? 0;
  if (hasClock(c)) {
    const aba = y.trail.aba ?? '';
    if (Object.entries(c).every(([t, n]) => seen(t) >= n)) return { applied: [], clash: [] };
    if (y.made && seen(aba) >= y.made.since && Object.entries(c).every(([t, n]) => t === aba || seen(t) >= n)) {
      const mine = y.made.items.filter((i) => i.n > seen(aba)).reduce<Change[] | null>((m, i) => m && compose(m, i.d), []);
      if (mine) {
        const r = rebase(x.state, mine);
        return { applied: r.applied, clash: r.clash.filter((k) => !isPref(k.p)).map(({ p, b }) => ({ p, a: now.get(p), b })) };
      }
    }
  }
  const told = x.delta && y.trail.delta && new Set([...x.delta, ...y.trail.delta].map((k) => k.p));
  return { applied: [], clash: diff(x.state, y.state).filter((k) => !isPref(k.p) && (!told || told.has(k.p))) };
}

/**
 * Antes de gravar os dados recuperados por cima: o conteúdo atual deste aparelho precisa estar guardado à parte.
 * Sem espaço, abre mão só da cópia confirmada (a nuvem acabou de entregar uma versão mais nova); ainda sem espaço → false.
 */
export function preserveEvidence(storage: Storage, reason: RecoveryReason, now = Date.now()): boolean {
  const raw = readSafe(storage, STORAGE_KEY); // um envelope de chave antiga nunca é sobrescrito: já fica onde está
  if (!raw || reason === 'novo' || reason === 'ausente' || reason === 'sem-acesso') return true;
  const prefix = reason === 'corrompido' ? CORRUPT : UNVERIFIED;
  if (keysOf(storage).some((k) => k.startsWith(prefix) && readSafe(storage, k) === raw)) return true;
  for (const free of [false, true]) {
    try {
      if (free) {
        if (!keepProof(storage)) return false;
        storage.removeItem(COPY_KEY);
      }
      storage.setItem(`${prefix}${now}`, raw);
      return true;
    } catch {
      /* tenta de novo com mais espaço */
    }
  }
  return false;
}
