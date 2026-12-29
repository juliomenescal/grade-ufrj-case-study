/** Regras puras da sincronização local-first (testáveis sem rede). */
import { isRevision } from '../domain/persistence';

export interface SyncMeta {
  userId: string | null;
  /** revisão remota sobre a qual o estado local se baseia */
  revision: number | null;
  /** há alterações locais ainda não enviadas */
  dirty: boolean;
  lastSyncedAt?: string;
}

export interface RemoteInfo {
  revision: number;
}

/**
 * - push: envia o local · apply-remote: substitui local pela nuvem · conflict: usuário escolhe
 * - switch-account: dados locais pertencem a OUTRA conta → descartados (nunca enviados nem mantidos)
 */
export type SyncDecision = 'push' | 'apply-remote' | 'conflict' | 'noop' | 'switch-account';

export function decide(meta: SyncMeta, uid: string, remote: RemoteInfo | null): SyncDecision {
  // Privacidade: dados locais vinculados a outra conta nunca vão para esta conta.
  if (meta.userId !== null && meta.userId !== uid) return 'switch-account';
  if (!remote) return 'push'; // primeiro envio (ex.: situação inicial do BOA a partir do computador)
  if (meta.userId === uid && meta.revision === remote.revision) return meta.dirty ? 'push' : 'noop';
  if (!meta.dirty) return 'apply-remote';
  return 'conflict'; // nunca sobrescreve em silêncio
}

/**
 * Respostas das RPCs, conferidas antes de qualquer decisão. "Sem dados na nuvem" é SÓ a lista vazia de uma leitura
 * bem-sucedida; qualquer outro formato é falha (nunca "conta nova" nem envio confirmado).
 */
export function parseLoaded(rows: unknown): { state: Record<string, unknown>; revision: number; updated_at: string } | null {
  if (Array.isArray(rows) && rows.length === 0) return null;
  const r = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  if (!r || typeof r !== 'object' || !isRevision(r.revision) || !r.state || typeof r.state !== 'object' || Array.isArray(r.state)) throw new Error('Resposta inesperada da nuvem. Nada foi alterado.');
  return r;
}
/** desfecho de `save_state_v2`. Só `saved` confirma, e só se for exatamente a revisão seguinte à base; os demais não gravaram nada */
export type Outcome = 'saved' | 'conflict' | 'missing' | 'undeclared' | 'invalid';
export function parseOutcome(data: unknown, base: number | null): { outcome: Outcome; revision: number | null; items: string[] } {
  const r = Array.isArray(data) ? (data.length === 1 ? data[0] : null) : data;
  const known = r && typeof r === 'object' && ['saved', 'conflict', 'missing', 'undeclared', 'invalid'].includes(r.outcome);
  if (!known || (r.outcome === 'saved' && (!isRevision(r.revision) || r.revision !== (base ?? 0) + 1))) throw new Error('A nuvem não confirmou o envio. As alterações continuam neste aparelho.');
  return { outcome: r.outcome, revision: isRevision(r.revision) ? r.revision : null, items: Array.isArray(r.items) ? r.items.filter((x: unknown) => typeof x === 'string') : [] };
}

/**
 * BARREIRA CENTRAL DE ENVIO. Avaliada com as condições DAQUELE instante, imediatamente antes da única chamada a
 * `save_state`; nenhuma permissão anterior (diálogo aberto, envio agendado, clique antigo) entra na conta.
 */
export interface WriteConditions {
  /** esta operação ainda é da sessão atual, e a sessão gravada no aparelho é a dela */
  authorized: boolean;
  /** dono dos dados em memória = dono na metadata = esta conta, e o que está gravado não é explicitamente de outra */
  owned: boolean;
  /** recuperação pendente (nem decisão do usuário libera) */
  locked: boolean;
  /** revisão vista na última leitura COMPLETA da nuvem, ainda não usada: null = conta sem dados; undefined = nenhuma leitura válida */
  seen: number | null | undefined;
  /** revisão-base que este envio declara */
  base: number | null;
  /** esta conta já teve dados na nuvem? */
  syncedBefore: boolean;
  repairs: boolean;
  /** escolha explícita do usuário num conflito (dispensa só a proteção de reparo) */
  userDecision: boolean;
  /** o conteúdo a enviar é exatamente o que o usuário tinha diante de si ao escolher (sempre true sem decisão) */
  agreed: boolean;
  /** a diferença entre a nuvem lida e o que se quer enviar é exatamente a declarada (null = conta sem dados: nada a perder) */
  declared: boolean;
  invalid: boolean;
}
export type WriteRefusal = 'stale' | 'recuperacao' | 'suspenso' | 'desatualizado' | 'divergente' | 'nao-declarado' | 'reparo' | 'invalido';
export function refuseWrite(c: WriteConditions): WriteRefusal | null {
  if (!c.authorized || !c.owned) return 'stale';
  if (c.locked) return 'recuperacao';
  if (c.seen === null && c.syncedBefore) return 'suspenso'; // nuvem inesperadamente vazia: nunca recriada
  if (c.seen === undefined || c.seen !== c.base) return 'desatualizado'; // a nuvem lida não é aquela sobre a qual se quer gravar
  if (!c.agreed) return 'divergente'; // uma escolha não autoriza outro conteúdo, nem com a mesma revisão-base
  if (c.repairs && !c.userDecision) return 'reparo';
  if (c.invalid) return 'invalido';
  if (!c.declared) return 'nao-declarado'; // algo mudou sem que uma ação do usuário o tenha pedido
  return null;
}

/** 'skip-empty': conta sem registro na nuvem e aparelho vazio → nada a enviar (não cria registro vazio). */
export type SafeDecision = SyncDecision | 'skip-empty';

/**
 * decide() + PROTEÇÃO DE DADOS: um estado local sem dados acadêmicos nunca substitui a nuvem.
 * - aparelho vazio no primeiro login → aplica a nuvem (sem diálogo)
 * - armazenamento local zerado/perdido com nuvem preenchida → recupera da nuvem
 * - envio que apagaria a nuvem → somente com escolha explícita (conflito)
 */
export function decideSafe(meta: SyncMeta, uid: string, remote: (RemoteInfo & { hasData: boolean }) | null, localHas: boolean): SafeDecision {
  const d = decide(meta, uid, remote);
  if (d === 'switch-account') return d;
  if (!remote) return d === 'push' && !localHas ? 'skip-empty' : d;
  if (d === 'conflict' && meta.userId === null && !localHas) return 'apply-remote';
  if (!localHas && remote.hasData) {
    if (d === 'noop') return 'apply-remote';
    if (d === 'push') return 'conflict';
  }
  return d;
}

/**
 * O estado local contém algum dado acadêmico do usuário? Um estado "vazio" (aparelho novo, build
 * público sem seed) não deve gerar conflito no primeiro login: a nuvem é simplesmente aplicada.
 */
export function hasUserData(state: unknown): boolean {
  if (!state || typeof state !== 'object') return false;
  const s = state as { records?: Record<string, { status?: string; attempts?: unknown[]; notes?: string; grade?: number; plannedPeriod?: number }>; electives?: object; customCourses?: unknown[]; activities?: unknown[] };
  if (Object.keys(s.electives ?? {}).length || (s.customCourses ?? []).length || (s.activities ?? []).length) return true;
  return Object.values(s.records ?? {}).some((r) => (r.status && r.status !== 'pendente') || (r.attempts ?? []).length > 0 || !!r.notes || r.grade !== undefined || r.plannedPeriod !== undefined);
}

/**
 * Mesmo conteúdo, independentemente da ordem das chaves (o jsonb do Postgres reordena) e de campos
 * `undefined` (que o JSON omite). Usado para reconhecer que a nuvem já tem exatamente o estado local
 * (ex.: o envio foi gravado, mas a resposta se perdeu) sem abrir um falso conflito.
 */
export function sameContent(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((x, i) => sameContent(x ?? null, bb[i] ?? null));
  }
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => sameContent((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/**
 * Impressão digital do CONTEÚDO (mesma equivalência de `sameContent`): identifica o que foi apresentado numa pergunta sem
 * guardar os dados. Dois estados com a mesma revisão-base têm impressões diferentes; alterar e desfazer volta à mesma.
 */
export function fingerprint(x: unknown): string {
  const canon = (v: unknown): unknown => {
    if (Array.isArray(v)) return ['lista', ...v.map((i) => canon(i ?? null))];
    if (!v || typeof v !== 'object') return v;
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o).filter((k) => o[k] !== undefined);
    return ['objeto', ...keys.sort().flatMap((k) => [k, canon(o[k])])];
  };
  const t = JSON.stringify(canon(x)) ?? '';
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${t.length}:${(a >>> 0).toString(36)}:${(b >>> 0).toString(36)}`;
}
