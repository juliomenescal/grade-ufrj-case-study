import { GRANT_PREFIX, LEGACY_KEYS, REV_UNKNOWN, STORAGE_KEY, SYNCED_PREFIX, THEME_KEY, checksum, effectiveEnvelope, envelopeHasBase, grantNow, isRevision, linkOf, readEnvelopeBase, readEnvelopeOwner } from './persistence';

/**
 * IDENTIDADE E PROCEDÊNCIA neste aparelho: a única política sobre de quem são os dados. O armazenamento é compartilhado por
 * todas as abas e contas do navegador, então nada nele é prova por si; cada fonte tem um peso fixo:
 *
 * 1. a CONTA AUTORIZADA é a da sessão gravada agora (`sessionUid`), não a que estava ativa quando uma operação começou;
 * 2. o DONO dos dados é o gravado no envelope, junto com eles. A metadata só responde por envelopes da chave atual que não
 *    têm esse campo (versões anteriores); nunca redefine um dono explícito, nem fala por uma chave mais antiga que ela;
 * 3. dono ilegível, vazio ou ausente sem como comprovar = sem dono. Nunca se adivinha.
 *
 * E a prova de que uma conta JÁ TEVE dados na nuvem fica gravada por conta (`SYNCED_PREFIX`), fora do que troca de dono.
 */
type Store = Pick<Storage, 'getItem' | 'setItem'> & Partial<Pick<Storage, 'length' | 'key' | 'removeItem'>>;

export const META_KEY = 'grade-ufrj-cs:sync';
export const AUTH_KEY = 'grade-ufrj-cs:auth';
/** última versão confirmada pela nuvem: só leitura, usada apenas enquanto uma recuperação estiver aberta */
export const COPY_KEY = 'grade-ufrj-cs:confirmado';
/** pendências não enviadas de uma conta, guardadas NESTE aparelho ao trocar de conta (nunca vistas por outra) */
export const STASH_PREFIX = 'grade-ufrj-cs:pendencias:';
/** conta de uma chave de pendências: `<prefixo><conta>` ou, para uma versão que não pôde ser juntada, `<prefixo><conta>#<aba>` */
const stashUid = (k: string) => k.slice(STASH_PREFIX.length).split('#')[0];
/** o que estava neste aparelho antes da última troca pelos dados da nuvem */
export const BACKUP_KEY = 'grade-ufrj-cs:backup-antes-da-nuvem';

export const parse = (text: string | null): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(text ?? 'null');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
};
export const readSafe = (s: Pick<Storage, 'getItem'>, k: string) => {
  try {
    return s.getItem(k);
  } catch {
    return null;
  }
};
export const keysOf = (s: Store) => Array.from({ length: s.length ?? 0 }, (_, i) => s.key?.(i) ?? '');
const isUid = (x: unknown): x is string => typeof x === 'string' && x !== '';

/** conta da sessão guardada neste aparelho (leitura síncrona, sem esperar o cliente da nuvem); null = nenhuma */
export const sessionUid = (storage: Pick<Storage, 'getItem'> | null): string | null => {
  const id = (parse(storage && readSafe(storage, AUTH_KEY))?.user as { id?: unknown } | undefined)?.id;
  return isUid(id) ? id : null;
};

/** conta dona dos dados gravados; null = nenhuma comprovada */
export function dataOwner(storage: Pick<Storage, 'getItem'>): string | null {
  let env: ReturnType<typeof effectiveEnvelope> = null;
  try {
    env = effectiveEnvelope(storage);
  } catch {
    return null;
  }
  const o = readEnvelopeOwner(env?.text ?? null);
  if (o !== undefined) return o;
  if (env && env.key !== STORAGE_KEY) return null; // anterior à própria sincronização: a metadata não fala por ela
  if (readEnvelopeBase(env?.text ?? null) !== undefined) return null; // versão que sempre grava o dono: o campo se perdeu
  const u = parse(readSafe(storage, META_KEY))?.userId;
  return isUid(u) ? u : null;
}

const effectiveKey = (storage: Pick<Storage, 'getItem'>) => {
  try {
    return effectiveEnvelope(storage)?.key;
  } catch {
    return undefined;
  }
};

/** os dados gravados agora são EXPLICITAMENTE de outra conta? Então nada desta aba pode ser gravado por cima. */
export function heldByOther(storage: Pick<Storage, 'getItem'>, uid: string | null | undefined): boolean {
  try {
    const o = readEnvelopeOwner(effectiveEnvelope(storage)?.text ?? null);
    return isUid(o) && o !== uid;
  } catch {
    return false;
  }
}

/**
 * Metadata que indica uso anterior sem dizer de quem: ilegível, ou com revisão mas sem conta. Na dúvida, vale como
 * indício para qualquer conta que pergunte (`syncedBefore`), e para as que deixaram dados aqui (`traces`).
 */
function blindMeta(storage: Store): boolean {
  const raw = readSafe(storage, META_KEY);
  const m = parse(raw);
  return raw !== null && (!m || (!isUid(m.userId) && ((m.revision ?? null) !== null || (m.lastRevision ?? null) !== null)));
}

/**
 * Contas com histórico na nuvem conhecido ou provável → maior revisão confirmada; null = houve sincronização, ou não dá
 * para descartá-la, mas a revisão é DESCONHECIDA. Falta de revisão nunca é tratada como falta de histórico;
 * só é "conta nova" a que diz explicitamente nunca ter enviado nada (`revision`/`base` null, com metadata legível).
 */
function traces(storage: Store): Map<string, number | null> {
  const out = new Map<string, number | null>();
  const add = (uid: unknown, rev: unknown) => {
    if (!isUid(uid)) return;
    const old = out.get(uid) ?? null;
    out.set(uid, isRevision(rev) ? Math.max(old ?? 1, rev) : old);
  };
  const told = (uid: unknown, rev: unknown) => (rev ?? null) !== null && add(uid, rev); // ausente/null = nunca enviado
  const blind = blindMeta(storage);
  const meta = parse(readSafe(storage, META_KEY));
  told(meta?.userId, meta?.revision);
  told(meta?.userId, meta?.lastRevision);
  const copy = parse(readSafe(storage, COPY_KEY));
  if (copy) add(copy.owner, copy.revision); // só existe depois de a nuvem confirmar
  for (const k of keysOf(storage)) {
    const text = readSafe(storage, k);
    if (k.startsWith(STASH_PREFIX)) {
      const uid = stashUid(k);
      // guardado ilegível também é sinal: na dúvida, a conta já existia
      const v = parse(text);
      if (!v || blind) add(uid, v?.revision);
      else told(uid, v.revision);
    } else if (k === STORAGE_KEY || k.startsWith(`${STORAGE_KEY}:`) || LEGACY_KEYS.includes(k)) {
      // os próprios dados, mesmo inválidos ou já postos de lado, dizem de qual conta e revisão vieram
      const uid = readEnvelopeOwner(text);
      const base = readEnvelopeBase(text);
      if (isRevision(base)) add(uid, base);
      // sem revisão legível: só a metadata da MESMA conta pode dizer que ela nunca enviou nada
      else if (blind || (base === undefined ? meta?.userId !== uid : !envelopeHasBase(text))) add(uid, null);
    }
  }
  return out;
}

/** registra (sem repetir gravação) que a nuvem desta conta já teve dados; null = revisão desconhecida. false = não gravou */
export function markSynced(storage: Pick<Storage, 'getItem' | 'setItem'>, uid: string, revision: number | null): boolean {
  try {
    const cur = storage.getItem(SYNCED_PREFIX + uid);
    const known = cur !== null && /^\d+$/.test(cur) && isRevision(Number(cur)) ? Number(cur) : null;
    if (revision === null ? cur !== null && (known !== null || cur === REV_UNKNOWN) : known !== null && known >= revision) return true;
    storage.setItem(SYNCED_PREFIX + uid, revision === null ? REV_UNKNOWN : String(revision));
    return true;
  } catch {
    return false;
  }
}
/**
 * Antes de qualquer gravação que apague vestígios (troca de conta, "sair e apagar"): passa a prova de TODAS as contas para
 * a marca própria de cada uma. false = alguma não pôde ser gravada; quem chama não deve prosseguir.
 */
export const keepProof = (storage: Store): boolean => [...traces(storage)].every(([uid, rev]) => markSynced(storage, uid, rev));

/**
 * "Sair e apagar deste aparelho": remove os dados acadêmicos de `uid` e tudo o que não comprovadamente pertence a outra
 * conta. Ficam só o tema, o registro técnico mínimo por conta (`SYNCED_PREFIX`) e o que é EXPLICITAMENTE de outra conta,
 * como as alterações dela ainda não enviadas, que não existem em nenhum outro lugar. Devolve as chaves removidas.
 * O apagamento nunca é impedido pelo registro: sem espaço para gravá-lo antes, ele é gravado no espaço liberado.
 */
export function clearAccountData(storage: Storage, uid: string | null): string[] {
  const seen = traces(storage);
  // o indício que hoje suspende o envio desta conta não pode sumir com os dados dela, mesmo sem revisão legível
  if (uid && !seen.has(uid) && syncedBefore(storage, uid)) seen.set(uid, null);
  const proof = [...seen];
  const mark = () => proof.map(([u, rev]) => markSynced(storage, u, rev)).every(Boolean);
  const marked = mark();
  const revoke = () => {
    try {
      if (uid) storage.removeItem(GRANT_PREFIX + uid); // primeiro: interrompida daqui em diante, `sweepRevoked` termina
    } catch {
      /* tenta de novo no fim */
    }
  };
  const owner = dataOwner(storage);
  const holder = effectiveKey(storage);
  const other = (o: unknown) => isUid(o) && o !== uid;
  const keep = (k: string) => {
    if (k === THEME_KEY || k.startsWith(SYNCED_PREFIX)) return true;
    if (k.startsWith(GRANT_PREFIX)) return other(k.slice(GRANT_PREFIX.length));
    if (k === BACKUP_KEY) return other(readEnvelopeOwner(readSafe(storage, k)));
    if (k.startsWith(STASH_PREFIX)) return other(stashUid(k));
    if (k === META_KEY) return other(parse(readSafe(storage, k))?.userId);
    if (k === COPY_KEY) return other(parse(readSafe(storage, k))?.owner);
    // dados em uso, postos de lado ou de versão antiga: o dono é o gravado dentro deles (ou, nos em uso, `dataOwner`)
    if (k === holder) return other(owner);
    if (k === STORAGE_KEY || k.startsWith(`${STORAGE_KEY}:`) || LEGACY_KEYS.includes(k)) return other(readEnvelopeOwner(readSafe(storage, k)));
    return false;
  };
  const gone = keysOf(storage).filter((k) => (k.startsWith('grade-ufrj-cs:') || k.startsWith('grade-ufrj-cs-legado:')) && !keep(k));
  revoke();
  const left = remove(storage, gone);
  if (!marked) mark();
  if (left.length) revoke();
  return gone.filter((k) => !left.includes(k));
}
/** uma falha não impede as demais remoções; devolve o que não saiu */
const remove = (storage: Store, keys: string[]) =>
  keys.filter((k) => {
    try {
      storage.removeItem?.(k);
      return false;
    } catch {
      return true;
    }
  });

/** vínculo desta conta para a aba que está abrindo os dados dela AGORA: o que já vale ou um novo. null = não foi possível gravar */
export function ensureGrant(storage: Storage, uid: string): string | null {
  try {
    const cur = grantNow(storage, uid);
    if (cur) return cur;
    // derivado da sessão gravada (só um resumo dela): abas que recebem o mesmo login juntas chegam ao mesmo valor, em vez
    // de uma revogar a outra; e cada novo login, o único caminho depois de uma exclusão, tem outra sessão
    const auth = sessionUid(storage) === uid ? storage.getItem(AUTH_KEY)! : `${Math.random()}${Math.random()}`;
    storage.setItem(GRANT_PREFIX + uid, `${checksum(auth)}${checksum(uid + auth)}`);
    return grantNow(storage, uid) ?? null;
  } catch {
    return null;
  }
}
/**
 * Remove dados gravados sob um vínculo destruído: exclusão interrompida, ou gravação de aba antiga que passou no meio dela.
 * `mine`: vínculo que ESTA aba sabe ter sido revogado, mesmo que a conta já tenha entrado de novo com outro.
 */
export function sweepRevoked(storage: Storage, mine?: { uid: string; grant: string }): string[] {
  const gone = keysOf(storage).filter((k) => {
    const l = k.startsWith('grade-ufrj-cs:') ? linkOf(readSafe(storage, k)) : null;
    return !!l && (grantNow(storage, l.uid) === null || (l.uid === mine?.uid && l.grant === mine.grant));
  });
  if (gone.length) keepProof(storage);
  remove(storage, gone);
  return gone;
}

/**
 * Este aparelho já sincronizou dados desta conta? Decisão operacional (26/12/2026): se sim e a nuvem responder "conta
 * vazia", é uma INCONSISTÊNCIA, não uma conta nova: nada é recriado e, numa recuperação, tudo continua bloqueado e
 * preservado; só uma leitura com dados resolve. Na dúvida (metadata ilegível), vale como "sim".
 */
export function syncedBefore(storage: Store, uid: string): boolean {
  if (readSafe(storage, SYNCED_PREFIX + uid) !== null || blindMeta(storage)) return true;
  return traces(storage).has(uid);
}
