import { isValidGrade } from './grade';
import { SCHEMA_VERSION, buildInitialState } from './seed';
import type { Action } from './actions';
import type { Change } from './changes';
import type { AppState, Attempt } from './types';
import { MAX_TEXT, blockingErrors, isObj, validateState } from './validate';

export { validateState };

export const STORAGE_KEY = 'grade-ufrj-cs:state';
/** chaves de versões anteriores (lidas uma vez para migração transparente) */
export const LEGACY_KEYS = ['grade-ufrj-cs-legado:state'];
export const THEME_KEY = 'grade-ufrj-cs:theme';

/**
 * Registro técnico mínimo: a chave leva o identificador interno da conta e o valor, só o número da última revisão
 * confirmada pela nuvem, ou `REV_UNKNOWN` quando há indício de histórico sem revisão legível. Nenhum dado acadêmico,
 * e-mail ou data. Sobrevive a "Sair e apagar" (aprovado em 27/12/2026). Só a presença conta; nunca é revisão-base.
 */
export const SYNCED_PREFIX = 'grade-ufrj-cs:sincronizou:';
export const REV_UNKNOWN = 'desconhecida';

/**
 * VÍNCULO de gravação de uma conta neste aparelho: um valor opaco, emitido quando a conta entra e destruído
 * por "Sair e apagar". Cada aba guarda o que valia quando abriu; se o gravado já não é o dela, tudo o que ela tem é
 * anterior à exclusão e não pode voltar ao armazenamento. Vai também DENTRO de cada cópia dos dados: uma gravação que
 * escape à conferência (não há operação atômica entre abas) é reconhecida e removida na abertura seguinte.
 */
export const GRANT_PREFIX = 'grade-ufrj-cs:vinculo:';
/** vínculo gravado agora; null = não há; undefined = armazenamento ilegível (não prova revogação) */
export function grantNow(storage: Partial<Pick<Storage, 'getItem'>>, uid: string): string | null | undefined {
  try {
    return storage.getItem?.(GRANT_PREFIX + uid) ?? null;
  } catch {
    return undefined;
  }
}
/** conta e vínculo sob os quais um texto foi gravado (null = versão anterior, sem essa informação). Vale até em JSON quebrado */
export function linkOf(text: string | null): { uid: string; grant: string } | null {
  const m = /"vinculo":\s*"([^"#]+)#([^"]+)"/.exec(text ?? '');
  return m && { uid: m[1], grant: m[2] };
}
/** o texto foi gravado sob um vínculo que já não vale? */
export const revokedText = (storage: Pick<Storage, 'getItem'>, text: string | null) => {
  const l = linkOf(text);
  const now = l && grantNow(storage, l.uid);
  return !!l && now !== undefined && now !== l.grant;
};
/** grava dados de `uid` com o vínculo atual e confere de novo depois: revogado no meio → desfaz. Lança se não há espaço */
export function putLinked(storage: Pick<Storage, 'setItem'> & Partial<Pick<Storage, 'getItem' | 'removeItem'>>, key: string, uid: string | null | undefined, text: (link: { vinculo?: string }) => string): boolean {
  const g = uid ? grantNow(storage, uid) : null;
  storage.setItem(key, text(g ? { vinculo: `${uid}#${g}` } : {}));
  if (!g || grantNow(storage, uid!) === g) return true;
  storage.removeItem?.(key);
  return false;
}

/** FNV-1a: detecta texto truncado ou alterado (não é proteção contra adulteração proposital) */
export function checksum(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16);
}

export interface Envelope {
  app: 'grade-ufrj-cs';
  schemaVersion: number;
  savedAt: string;
  state: AppState;
  /** somente no armazenamento local: notas removidas por reparo ainda não reconciliadas */
  repair?: RepairedField[];
  /** somente no armazenamento local: conta dona destes dados (gravada atomicamente com eles; null = sem dono) */
  owner?: string | null;
  /**
   * somente no armazenamento local: revisão da nuvem da qual ESTES dados descendem (null = nunca enviados). Gravada
   * junto com eles, então não se descola do conteúdo; a presença do campo comprova que uma versão que só grava dados
   * confiáveis os escreveu (ver recovery.ts). Ausente em versões anteriores.
   */
  base?: number | null;
  /** somente no armazenamento local: vínculo sob o qual foi gravado (ver `GRANT_PREFIX`) */
  vinculo?: string;
}

/**
 * Campos de sincronização, só no armazenamento local e no MESMO texto dos dados: não existe instante em que a alteração
 * esteja gravada e a pendência dela não, nem o contrário. Versões anteriores os ignoram (e, ao gravar, os perdem).
 */
export interface Trail {
  /** diferença autorizada em relação à revisão-base, ainda não confirmada pela nuvem. Ausente = procedência desconhecida */
  delta?: Change[];
  /** última gravação de cada aba já incorporada a estes dados: diz se um texto contém ou não o que certa aba gravou */
  relogio?: Record<string, number>;
  /** aba que gravou este texto, e só o que ela mudou nele: se outra passar por cima sem ter visto, dá para reaplicar */
  aba?: string;
  ultima?: Change[];
  /** envio cujo desfecho ainda não se conhece: reconhecido pela nuvem em vez de repetido ou tomado por conflito */
  envio?: Flight | null;
}
export interface Flight {
  op: string;
  base: number | null;
  /** impressão digital do estado enviado */
  print: string;
  delta: Change[];
}
const isChange = (x: unknown): x is Change => isObj(x) && typeof x.p === 'string' && x.p !== '';
const changesOf = (x: unknown) => (Array.isArray(x) && x.every(isChange) ? (x as Change[]) : undefined);
export function readTrail(text: string | null): Trail {
  let e: unknown;
  try {
    e = JSON.parse(text ?? 'null');
  } catch {
    return {};
  }
  if (!isObj(e)) return {};
  const f = isObj(e.envio) ? e.envio : null;
  const sent = changesOf(f?.delta);
  return {
    delta: changesOf(e.delta),
    relogio: isObj(e.relogio) && Object.values(e.relogio).every((n) => Number.isSafeInteger(n)) ? (e.relogio as Record<string, number>) : undefined,
    aba: typeof e.aba === 'string' ? e.aba : undefined,
    ultima: changesOf(e.ultima),
    envio: f && sent && typeof f.op === 'string' && typeof f.print === 'string' && (f.base === null || isRevision(f.base)) ? { op: f.op, base: f.base, print: f.print, delta: sent } : null,
  };
}

/**
 * Migrações de esquema. Versões futuras adicionam passos aqui. Só transformações documentadas e determinísticas de um
 * formato antigo VÁLIDO; nunca um jeito de fazer dado inválido passar. Até hoje só existiu a versão 1.
 */
export function migrate(raw: Record<string, unknown>): AppState {
  const v = raw.schemaVersion as number;
  if (v > SCHEMA_VERSION) throw new Error(`Backup de versão mais nova (${v}) que o aplicativo (${SCHEMA_VERSION}).`);
  if (typeof v === 'number' && (!Number.isInteger(v) || v < 1)) throw new Error(`O formato deste backup não é suportado (versão ${v}).`);
  // v1 é a versão atual — nenhum passo necessário.
  return raw as unknown as AppState;
}

/**
 * Texto → estado validado, ou a lista de erros (tudo ou nada: nada é corrigido nem aproveitado em parte).
 * `check`: regra completa na importação; `blockingErrors` ao reler o que o próprio app gravou.
 */
export function parseBackup(text: string, check: (x: unknown) => string[] = validateState): { state?: AppState; errors: string[] } {
  if (text.length > MAX_TEXT) return { errors: ['Arquivo grande demais para ser um backup do Grade UFRJ.'] };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { errors: ['Arquivo não é um JSON válido.'] };
  }
  const env = isObj(data) && (data.app === 'grade-ufrj-cs' || data.app === 'grade-ufrj-cs-legado') && isObj(data.state) ? data.state : data;
  if (!isObj(env)) return { errors: ['Formato não reconhecido.'] };
  let state: AppState;
  try {
    state = migrate(env);
  } catch (err) {
    return { errors: [(err as Error).message] };
  }
  const errors = check(state);
  return errors.length ? { errors } : { state, errors: [] };
}

export function serialize(state: AppState, repair?: RepairedField[], owner?: string | null, base?: number | null, link: { vinculo?: string } & Trail = {}): string {
  const env: Envelope = {
    app: 'grade-ufrj-cs',
    schemaVersion: SCHEMA_VERSION,
    savedAt: new Date().toISOString(),
    state,
    ...(repair?.length ? { repair } : {}),
    ...(owner !== undefined ? { owner } : {}),
    ...(base !== undefined ? { base } : {}),
    ...link,
  };
  return JSON.stringify(env, null, 2);
}

export interface LoadResult {
  state: AppState;
  source: 'storage' | 'seed' | 'recovered';
  warning?: string;
  /** notas removidas por reparo automático ainda não reconciliadas (desta abertura e de aberturas anteriores) */
  repaired?: RepairedField[];
  /** dono gravado no envelope (undefined = envelope de versão anterior, sem essa informação) */
  owner?: string | null;
  /** revisão-base gravada no envelope (undefined = envelope de versão anterior) */
  base?: number | null;
}

/**
 * Nota removida por REPARO AUTOMÁTICO (nunca uma exclusão do usuário):
 * - nota final: `{ code }`;
 * - tentativa com identidade estável: `{ code, id }`;
 * - tentativa LEGADA (sem id): `{ code, index, sig }` — `sig` é a estrutura completa do histórico da disciplina no
 *   momento do reparo. Só é reconhecida se o histórico local E o da nuvem continuarem estruturalmente idênticos a
 *   `sig`; qualquer inserção, remoção, reordenação ou mudança de período/resultado → inconclusivo (decisão do usuário).
 */
export interface RepairedField {
  code: string;
  id?: string;
  index?: number;
  sig?: string;
}
/** estrutura do histórico (sem notas): período, resultado, código cursado e identidade de cada tentativa, em ordem */
export const attemptsSig = (atts: Attempt[]) => JSON.stringify(atts.map((a) => [a.term, a.result, a.code ?? null, a.id ?? null]));
const sameField = (a: RepairedField, b: RepairedField) => a.code === b.code && a.id === b.id && a.index === b.index && a.sig === b.sig;
export const mergeRepairs = (a: RepairedField[], b: RepairedField[]) => [...a, ...b.filter((f) => !a.some((x) => sameField(x, f)))];
const asField = (x: unknown): RepairedField | null => {
  if (!isObj(x) || typeof x.code !== 'string') return null;
  if (typeof x.id === 'string') return { code: x.code, id: x.id };
  if (Number.isInteger(x.index) && (x.index as number) >= 0 && typeof x.sig === 'string') return { code: x.code, index: x.index as number, sig: x.sig };
  if (Object.keys(x).length === 1) return { code: x.code };
  return null; // formato desconhecido (ex.: proteção de versão anterior): tratado à parte por quem lê
};
/** proteção de reparo gravada no MESMO envelope do estado (uma única escrita: nunca um estado reparado sem ela) */
export function readEnvelopeRepair(text: string | null): RepairedField[] {
  try {
    const env = JSON.parse(text ?? 'null');
    if (!isObj(env) || !Array.isArray(env.repair)) return [];
    // entrada ilegível/antiga nunca some em silêncio: vira proteção da disciplina inteira (sempre inconclusiva)
    return env.repair.flatMap((x): RepairedField[] => {
      const f = asField(x);
      if (f) return [f];
      return isObj(x) && typeof x.code === 'string' ? [{ code: x.code, index: -1, sig: '' }] : [];
    });
  } catch {
    return [];
  }
}

/** dono gravado no envelope: string/null; undefined só se o campo não existe (versão anterior). Presente e ilegível = sem dono */
export function readEnvelopeOwner(text: string | null): string | null | undefined {
  try {
    const env = JSON.parse(text ?? 'null');
    if (!isObj(env) || !('owner' in env)) return undefined;
    return typeof env.owner === 'string' && env.owner ? env.owner : null;
  } catch {
    return undefined;
  }
}
/** revisão da nuvem: inteiro a partir de 1 */
export const isRevision = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 1;
/** revisão-base gravada com os dados: número/null; undefined só se o campo não existe. Presente e ilegal = desconhecida (null) */
export function readEnvelopeBase(text: string | null): number | null | undefined {
  try {
    const env = JSON.parse(text ?? 'null');
    if (!isObj(env) || !('base' in env)) return undefined;
    return isRevision(env.base) ? env.base : null;
  } catch {
    return undefined;
  }
}
/** o envelope comprova a própria procedência? (campo presente E legal) */
export const envelopeHasBase = (text: string | null) => {
  try {
    const env = JSON.parse(text ?? 'null');
    return isObj(env) && (env.base === null || isRevision(env.base));
  } catch {
    return false;
  }
};
/** envelope gravado por esta versão (traz `owner`)? Os de versões anteriores nunca significam "sem proteção". */
export const envelopeHasRepairField = (text: string | null) => {
  try {
    const env = JSON.parse(text ?? 'null');
    return isObj(env) && 'owner' in env;
  } catch {
    return false;
  }
};

/**
 * AUTORIZAÇÃO ÚNICA de remoção de proteção por ação LOCAL do usuário: só a decisão explícita e específica sobre o
 * campo identificado — informar a nota final da disciplina, ou remover a tentativa de mesmo `id`. Nenhuma outra ação
 * (situação, período, plano, importação de backup, restauração do BOA, substituições) remove proteção: depois delas, a
 * reconciliação com a nuvem comprova a nota ou abre conflito explícito. Os demais pontos de remoção são a reconciliação
 * comprovada e a resolução explícita do conflito (CloudSync), fixados por teste estrutural.
 */
export function repairsAfterUserAction(fields: RepairedField[], action: Action, before: AppState): RepairedField[] {
  if (!fields.length) return fields;
  if (action.type === 'setGrade') {
    if (action.grade === undefined) return fields; // limpar a nota não é decisão sobre o valor da nuvem
    const keep = fields.filter((f) => !(f.code === action.code && f.id === undefined && f.index === undefined));
    return keep.length === fields.length ? fields : keep;
  }
  if (action.type === 'removeAttempt') {
    const id = before.records[action.code]?.attempts[action.index]?.id;
    const keep = id ? fields.filter((f) => !(f.code === action.code && f.id === id)) : fields;
    return keep.length === fields.length ? fields : keep;
  }
  return fields;
}

export interface RepairOutcome {
  state: AppState;
  /** códigos cuja nota válida da nuvem voltou ao aparelho */
  restored: string[];
  /** campos ainda NÃO reconciliados com segurança: continuam protegidos e bloqueiam a escrita remota */
  pending: RepairedField[];
}
/**
 * Reconciliação do reparo com a nuvem do dono. Restaura a nota VÁLIDA da nuvem somente quando a
 * correspondência é comprovada: mesma disciplina na mesma situação (nota final), mesmo `id` (tentativa nova) ou
 * histórico estruturalmente idêntico ao do momento do reparo nos dois lados (tentativa legada). Sem nota válida na
 * nuvem para aquele campo → nada a proteger. Qualquer outra situação → pendente (nunca inventa, nunca transfere).
 * `remote` null = não há dados na nuvem (nada a perder).
 */
export function reconcileRepairs(local: AppState, remote: AppState | null, fields: RepairedField[]): RepairOutcome {
  if (!remote) return { state: local, restored: [], pending: [] };
  const restored = new Set<string>();
  const pending: RepairedField[] = [];
  let out: AppState | null = null;
  const draft = () => (out ??= JSON.parse(JSON.stringify(local)) as AppState);
  for (const f of fields) {
    const lr = local.records[f.code];
    const rr = remote.records[f.code];
    if (f.id === undefined && f.index === undefined) {
      if (!rr || !isValidGrade(rr.grade)) continue; // nuvem sem nota final válida: nada a proteger
      // mesma aprovação: situação, período de aprovação e histórico estruturalmente iguais nos dois lados
      const sameApproval = !!lr && lr.status === rr.status && lr.approvedTerm === rr.approvedTerm && attemptsSig(lr.attempts) === attemptsSig(rr.attempts);
      if (sameApproval && lr!.grade === undefined) {
        draft().records[f.code].grade = rr.grade;
        restored.add(f.code);
      } else pending.push(f); // situação mudou (ou registro ausente/nota diferente): decisão do usuário
      continue;
    }
    if (f.id !== undefined) {
      const ra = rr?.attempts.find((a) => a.id === f.id);
      if (ra && !isValidGrade(ra.grade)) continue; // esta tentativa existe na nuvem sem nota válida
      if (!ra) {
        if (rr?.attempts.some((a) => isValidGrade(a.grade))) pending.push(f); // id ausente na nuvem com notas válidas: não comprovável
        continue;
      }
      const li = lr ? lr.attempts.findIndex((a) => a.id === f.id) : -1;
      const once = (xs: Attempt[] | undefined) => (xs ?? []).filter((a) => a.id === f.id).length === 1; // id duplicado (dado forjado) → inconclusivo
      if (li >= 0 && once(lr!.attempts) && once(rr!.attempts) && lr!.attempts[li].grade === undefined) {
        draft().records[f.code].attempts[li].grade = ra.grade;
        restored.add(f.code);
      } else pending.push(f);
      continue;
    }
    if (!rr || !rr.attempts.some((a) => isValidGrade(a.grade))) continue; // nenhuma nota válida de tentativa na nuvem
    const i = f.index!;
    // tentativas legadas com a mesma combinação são indistinguíveis entre si: nunca recebem nota automaticamente
    const unique = (() => {
      try {
        const rows = (JSON.parse(f.sig!) as unknown[]).map((x) => JSON.stringify(x));
        return rows[i] !== undefined && rows.filter((x) => x === rows[i]).length === 1;
      } catch {
        return false;
      }
    })();
    const same = unique && !!lr && attemptsSig(lr.attempts) === f.sig && attemptsSig(rr.attempts) === f.sig;
    if (same && lr!.attempts[i] && lr!.attempts[i].grade === undefined) {
      if (isValidGrade(rr.attempts[i].grade)) {
        draft().records[f.code].attempts[i].grade = rr.attempts[i].grade;
        restored.add(f.code);
      }
      continue;
    }
    pending.push(f); // histórico alterado em algum dos lados: identidade não comprovada
  }
  return { state: out ?? local, restored: [...restored], pending };
}

/**
 * O envelope EFETIVO deste aparelho: a chave atual ou, na falta dela, a de versões anteriores. Conteúdo, dono, revisão e
 * proteção saem sempre deste mesmo texto (ler o conteúdo de uma chave e o dono de outra trocava a identidade).
 */
export function effectiveEnvelope(storage: Pick<Storage, 'getItem'>): { key: string; text: string } | null {
  for (const key of [STORAGE_KEY, ...LEGACY_KEYS]) {
    const text = storage.getItem(key);
    if (text) return { key, text };
  }
  return null;
}

export function loadState(storage: Pick<Storage, 'getItem' | 'setItem'> | null): LoadResult {
  if (!storage) return { state: buildInitialState(), source: 'seed' };
  let text: string | null = null;
  try {
    text = effectiveEnvelope(storage)?.text ?? null;
  } catch {
    return { state: buildInitialState(), source: 'seed', warning: 'Armazenamento local indisponível — alterações não serão salvas.' };
  }
  if (!text) return { state: buildInitialState(), source: 'seed' };
  const { state, errors } = parseBackup(text, blockingErrors);
  const prior = readEnvelopeRepair(text);
  const owner = readEnvelopeOwner(text);
  const base = readEnvelopeBase(text);
  if (state) return { state, source: 'storage', owner, base, ...(prior.length ? { repaired: prior } : {}) };
  // Notas inválidas de versões anteriores (ex.: NaN gravado como null): remove SÓ a nota afetada — nunca inventa
  // um valor e nunca descarta o resto do histórico. A cópia original é preservada para recuperação.
  const repaired = repairGrades(text);
  if (repaired) {
    try {
      storage.setItem(`${STORAGE_KEY}:original:${Date.now()}`, text);
    } catch {
      /* ignore */
    }
    return {
      state: repaired.state,
      source: 'storage',
      repaired: mergeRepairs(prior, repaired.fields),
      owner,
      base,
      warning: `Nota inválida removida de ${repaired.codes.join(', ')} — informe-a novamente. O restante dos dados foi mantido e uma cópia do original foi preservada.`,
    };
  }
  // Recuperação segura: preserva a cópia inválida antes de usar a situação inicial (uma só, em quantas aberturas forem).
  try {
    const s = storage as Storage;
    const kept = Array.from({ length: s.length ?? 0 }, (_, i) => s.key(i) ?? '').some((k) => k.startsWith(`${STORAGE_KEY}:corrompido:`) && s.getItem(k) === text);
    if (!kept) storage.setItem(`${STORAGE_KEY}:corrompido:${Date.now()}`, text);
  } catch {
    /* ignore */
  }
  return {
    state: buildInitialState(),
    source: 'recovered',
    warning: `Os dados salvos neste aparelho estavam ilegíveis (${errors[0]}). Uma cópia foi preservada; com a nuvem conectada, seus dados são recuperados dela.`,
  };
}

/** Estado salvo que só é inválido por notas: devolve-o sem essas notas (ou null se houver outro problema). */
export function repairGrades(text: string): { state: AppState; codes: string[]; fields: RepairedField[] } | null {
  let env: unknown;
  try {
    env = JSON.parse(text);
  } catch {
    return null;
  }
  const raw = isObj(env) && isObj(env.state) ? env.state : env;
  if (!isObj(raw) || !isObj(raw.records)) return null;
  const codes = new Set<string>();
  const fields: RepairedField[] = [];
  for (const [k, r] of Object.entries(raw.records)) {
    if (!isObj(r)) continue;
    if ('grade' in r && !isValidGrade(r.grade)) {
      delete r.grade;
      codes.add(k);
      fields.push({ code: k });
    }
    if (Array.isArray(r.attempts)) {
      const sig = attemptsSig(r.attempts.filter(isObj) as unknown as Attempt[]);
      r.attempts.forEach((a, index) => {
        if (isObj(a) && 'grade' in a && !isValidGrade(a.grade)) {
          delete a.grade;
          codes.add(k);
          fields.push(typeof a.id === 'string' ? { code: k, id: a.id } : { code: k, index, sig });
        }
      });
    }
  }
  if (!codes.size) return null;
  let state: AppState;
  try {
    state = migrate(raw);
  } catch {
    return null;
  }
  return blockingErrors(state).length ? null : { state, codes: [...codes], fields };
}

/** grava estado, proteção de reparo, dono e revisão-base numa única escrita: ou ambos, ou nenhum (o anterior continua íntegro) */
export function saveState(storage: Parameters<typeof putLinked>[0] | null, state: AppState, repair?: RepairedField[], owner?: string | null, base?: number | null, trail: Trail = {}): boolean {
  if (!storage) return false;
  try {
    return putLinked(storage, STORAGE_KEY, owner, (link) => serialize(state, repair, owner, base, { ...trail, ...link }));
  } catch {
    return false;
  }
}
