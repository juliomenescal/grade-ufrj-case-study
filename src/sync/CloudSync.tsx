import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AUTH_KEY, BACKUP_KEY, META_KEY, COPY_KEY, STASH_PREFIX, clearAccountData, heldByOther, keepProof, markSynced, parse, readSafe, sessionUid, syncedBefore } from '../domain/identity';
import { compose, diff, gains, invert, isPref, losses, sameChanges, type Change } from '../domain/changes';
import { effectiveEnvelope, isRevision, migrate, putLinked, reconcileRepairs, repairGrades, type RepairedField, type Trail } from '../domain/persistence';
import { openState, preserveEvidence, readConfirmedCopy, readStash, readStored, saveConfirmedCopy, writeStash, type RecoveryReason, type Stash } from '../domain/recovery';
import { newAttemptId } from '../domain/actions';
import { EMPTY_SEED, SCHEMA_VERSION, buildInitialState } from '../domain/seed';
import type { AppState } from '../domain/types';
import { blockingErrors, validateState } from '../domain/validate';
import { useStore, type Dispute } from '../state/store';
import { CLOUD_CONFIGURED, CLOUD_KEY, CLOUD_URL } from './config';
import { decideSafe, fingerprint, hasUserData, parseLoaded, parseOutcome, refuseWrite, sameContent, type SyncMeta, type WriteRefusal } from './logic';

export { CLOUD_CONFIGURED };

/**
 * Sincronização opcional com Supabase (schema `grade_ufrj`). O app funciona 100% offline sem ela.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type GradeClient = SupabaseClient<any, 'grade_ufrj', any>;
let client: GradeClient | null = null;
let loading: Promise<GradeClient | null> | null = null;
/**
 * Cliente único, carregado sob demanda (fora do caminho crítico da abertura). Chamadas simultâneas compartilham o mesmo
 * carregamento; se ele falhar (rede), a falha não fica guardada: a próxima chamada tenta de novo.
 */
function loadClient(): Promise<GradeClient | null> {
  if (!CLOUD_CONFIGURED) return Promise.resolve(null);
  loading ??= import('@supabase/supabase-js')
    .then(({ createClient }) => {
      client = createClient(CLOUD_URL!, CLOUD_KEY!, {
        db: { schema: 'grade_ufrj' },
        auth: { persistSession: true, autoRefreshToken: true, storageKey: AUTH_KEY },
      });
      return client;
    })
    .catch((e) => {
      loading = null;
      throw e;
    });
  return loading;
}
/** Cliente já carregado (só existe sessão depois do carregamento). */
function sb() {
  return client;
}
/** Intervalo mínimo entre leituras disparadas por retorno ao app / reconexão. */
const PULL_MIN_INTERVAL_MS = 60_000;
/** leitura da nuvem sem resposta: vira erro com nova tentativa, nunca espera infinita */
const READ_TIMEOUT_MS = 20_000;

/** Há sessão salva neste aparelho? (leitura síncrona: decide a tela inicial sem esperar o cliente Supabase) */
function hasStoredSession() {
  try {
    return !!localStorage.getItem(AUTH_KEY);
  } catch {
    return false;
  }
}
const DEVICE_KEY = 'grade-ufrj-cs:device';

/**
 * Havia dados acadêmicos salvos neste aparelho ANTES desta abertura? (lido no carregamento do módulo,
 * antes do salvamento automático). Aparelho novo/sem uso → nada local a proteger → a nuvem é aplicada
 * sem diálogo de conflito. Aparelho já usado sem sincronizar → pendente (nunca sobrescrito em silêncio).
 */
const HAD_LOCAL_DATA = (() => {
  try {
    const raw = localStorage.getItem('grade-ufrj-cs:state') || localStorage.getItem('grade-ufrj-cs-legado:state');
    return !!raw && hasUserData(JSON.parse(raw).state ?? JSON.parse(raw));
  } catch {
    return false;
  }
})();

function readMeta(): SyncMeta {
  const m = parse(readSafe(localStorage, META_KEY));
  if (!m) return { userId: null, revision: null, dirty: HAD_LOCAL_DATA };
  const legal = m.revision === undefined || m.revision === null || isRevision(m.revision);
  return {
    ...m,
    userId: typeof m.userId === 'string' && m.userId ? m.userId : null,
    revision: isRevision(m.revision) ? m.revision : null,
    dirty: !legal || (typeof m.dirty === 'boolean' ? m.dirty : HAD_LOCAL_DATA), // revisão ilegal: nunca "nada a proteger"
  };
}
/** recusa descrever como sendo de `m.userId` dados que já estão gravados com outro dono (outra aba trocou de conta) */
function writeMeta(m: SyncMeta) {
  try {
    if (m.userId !== null && heldByOther(localStorage, m.userId)) return false;
    localStorage.setItem(META_KEY, JSON.stringify(m));
    return true;
  } catch {
    return false;
  }
}
/** o banco confere só dado acadêmico; tema e visualização vão junto, sem declaração */
const academic = (d: Change[]) => d.filter((c) => !isPref(c.p));
/** o relógio é o DAS PENDÊNCIAS, nunca o do que está gravado agora, que pode ser de outra conta: senão outra versão pareceria já vista */
const trailOf = (s: Stash): Trail => ({ ...s.trail, relogio: s.trail.relogio ?? {} });
/** aviso de sessão que já não é a gravada (atrasado ou fora de ordem): não muda quem está usando o app */
function outdatedSession(uid: string | undefined) {
  if (!uid) return false;
  try {
    return localStorage.getItem(AUTH_KEY) === null || sessionUid(localStorage) !== uid;
  } catch {
    return false; // sem armazenamento, a sessão só existe em memória
  }
}
function deviceId() {
  try {
    let d = localStorage.getItem(DEVICE_KEY);
    if (!d) localStorage.setItem(DEVICE_KEY, (d = crypto.randomUUID()));
    return d;
  } catch {
    return 'desconhecido';
  }
}

export type CloudStatus = 'desativada' | 'desconectado' | 'sincronizando' | 'sincronizado' | 'pendente' | 'offline' | 'conflito' | 'suspenso' | 'erro';

/** login: exige autenticação · carregando: aparelho sem dados aguardando a nuvem · app: libera a interface */
/**
 * Pergunta aberta ao usuário, presa às condições em que foi feita. Responder NÃO autoriza nada por si: `resolve` lê a nuvem
 * de novo e, se conta, sessão, revisão ou recuperação mudaram, a pergunta é descartada e a situação reavaliada.
 */
export interface Conflict {
  /** null: não há versão na nuvem; a pergunta é só de quem são os dados deste aparelho */
  remoteRevision: number | null;
  remoteSavedAt: string | null;
  uid: string;
  epoch: number;
  lock: RecoveryReason | null;
  /**
   * O que foi posto diante do usuário, em impressões digitais (nunca os dados): nuvem, estado em memória (null = bloqueado),
   * notas em reparo, revisão-base e o que está gravado, que outra aba pode mudar. A resposta só vale para isto.
   */
  remote: string | null;
  local: LocalPrint;
  /** o que "Manter este dispositivo" tira ou troca na nuvem, em palavras (vazio quando os dados ainda não têm dono) */
  lost: string[];
  /** o que ela acrescenta ou atualiza na nuvem, sem tirar nada */
  added: string[];
  /** alterações de uma versão do app que não registrava o que mudava: nunca saem sem o usuário confirmar */
  legacy: boolean;
  /** a disputa é entre duas alterações feitas neste aparelho, em abas diferentes; a nuvem não entra nela */
  tabs?: Dispute;
}
interface LocalPrint {
  state: string | null;
  repairs: string;
  base: number | null;
  disk: string | null;
}
/** `raw`: exatamente o que está na nuvem; `state`: o mesmo, sem notas inválidas de versões antigas */
type Remote = { state: AppState; raw: AppState; revision: number; updated_at: string };

export type CloudGate = 'login' | 'carregando' | 'app';

interface Cloud {
  configured: boolean;
  gate: CloudGate;
  status: CloudStatus;
  email: string | null;
  message: string | null;
  lastSyncedAt?: string;
  signIn: (email: string, password: string) => Promise<string | null>;
  /** clearLocal=true apaga os dados acadêmicos deste navegador (aparelho compartilhado) */
  signOut: (clearLocal: boolean) => Promise<void>;
  pending: boolean;
  syncNow: () => Promise<void>;
  conflict: Conflict | null;
  resolve: (choice: 'nuvem' | 'dispositivo') => Promise<void>;
  /** resposta a uma disputa entre abas (`Conflict.tabs`): registros em que vale a versão da outra; nos demais, a que está aqui */
  resolveTabs: (theirs: string[]) => Promise<void>;
  /** recuperação pendente com uma cópia confiável na tela: somente leitura */
  readOnly: { savedAt: string } | null;
  /** há sinais de dados anteriores neste aparelho que ainda não puderam ser recuperados (≠ aparelho novo) */
  recovering: boolean;
}

const Ctx = createContext<Cloud | null>(null);

/**
 * INVARIANTES — valem para qualquer ordem de eventos:
 * 1. Recuperação automática nunca equivale a exclusão intencional.
 * 2. Nota remota válida nunca é eliminada por recuperação inconclusiva (campo pendente bloqueia a escrita).
 * 3. Proteção de reparo só sai após reconciliação conclusiva ou decisão intencional do usuário (editar a nota,
 *    remover a tentativa, importar backup, "Manter este dispositivo"/"Usar a versão da nuvem" no conflito).
 * 4. Identidade ambígua nunca autoriza correspondência (tentativa = única com período+resultado nos dois lados).
 * 5. Falha de armazenamento nunca autoriza escrita: a proteção vive em memória e é gravada JUNTO com o estado
 *    (um único setItem); se a gravação falha, o envelope anterior íntegro permanece e a reabertura repara de novo.
 * 6. Estado reparado sem proteção nunca é snapshot seguro: o gate (`writeBlock`) bloqueia `save_state`.
 * 7. "Sincronizado" nunca com pendência, proteção ativa ou bloqueio.
 * 8. Respostas de sessões obsoletas (`epoch`) não produzem efeito; snapshot só vai ao dono, com a sessão dele.
 * 9. Alterações offline legítimas são preservadas (por conta, com a proteção junto).
 * 11. Recuperação pendente (recovery.ts) bloqueia edição, gravação local e `save_state`; só `recover` a encerra, depois
 *     de uma leitura bem-sucedida da nuvem do dono. Erro, timeout ou resposta estranha nunca contam como "sem dados".
 * 12. A revisão-base usada num envio é a gravada JUNTO dos dados; se a metadata divergir, vale a dos dados.
 * 13. Toda entrada de dados (nuvem, outra aba, cópia, pendências) e todo envio reavaliam a conta autorizada NAQUELE
 *     instante (`authorized`); nada que tenha sido permitido antes vale como permissão agora.
 * 14. Um envio só sai sobre a revisão vista numa leitura completa ainda não usada (`cloudSeen`); nuvem vazia em conta que já teve
 *     dados suspende qualquer envio, inclusive respostas a conflitos antigos.
 * 15. A prova de que uma conta já sincronizou é gravada por conta e sobrevive a trocas, saídas e limpezas, inclusive
 *     quando a revisão é desconhecida.
 * 16. A resposta a um conflito vale só para o conteúdo (local e da nuvem) que estava na pergunta; o envio confere isso.
 * 17. "Sair e apagar" revoga as outras abas da conta (`revoked`): nada anterior à exclusão volta ao aparelho ou à nuvem.
 * 18. Todo envio declara a diferença exata em relação à nuvem, e ela vem das ações do usuário (contract.ts), não da
 *     comparação. Diferença não declarada nunca sai sozinha: o usuário decide, vendo o que mudaria. O banco refaz a conta.
 * 19. Uma versão das pendências só ocupa o lugar de outra que ela contém (recovery.ts); enquanto houver versões não conciliadas,
 *     nada é enviado e a situação nunca é "Sincronizado".
 * 10. Nenhuma falha gera polling ou novas tentativas em laço (bloqueio/erro encerram a rodada).
 */
export function CloudProvider({ children }: { children: ReactNode }) {
  const { state, dispatch, notify, remoteState, latest, repairs, setRepairs, owner, setOwner, base: dataBase, setBase, setDirty, delta, setDelta, flight, setFlight, settle, overwrite, collect, parked, recovery, locked, endRecovery, seal, unseal, standDown, revoked, accepts, viewer, vault } = useStore();
  const [session, setSession] = useState<Session | null>(null);
  const [status, setStatus] = useState<CloudStatus>(CLOUD_CONFIGURED ? 'desconectado' : 'desativada');
  const [message, setMessage] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  /** a pergunta em aberto agora (síncrona): uma resposta a qualquer outra é ignorada */
  const asked = useRef<Conflict | null>(null);
  /** revisão vista na última leitura completa; consumida por cada envio (undefined = nenhuma leitura vale agora) */
  const cloudSeen = useRef<number | null | undefined>(undefined);
  /** conteúdo dessa mesma leitura */
  const cloudRead = useRef<Remote | null>(null);
  const busy = useRef(false);
  /** pedido de sincronização chegou durante outra (ou houve edição durante o envio): roda de novo ao terminar */
  const again = useRef(false);
  const lastPull = useRef(0);
  /** a leitura anterior veio com revisão mais antiga que a dos dados (resposta fora de ordem) */
  const outdated = useRef(false);
  /** o último envio encontrou a nuvem já mudada: a releitura automática vale uma vez, sem laço */
  const raced = useRef(false);
  /** o aviso de envio suspenso já foi dado (uma vez por episódio) */
  const suspended = useRef(false);
  /** último snapshot confirmado pela nuvem nesta sessão (indicador não fica "pendente" à toa) */
  const confirmed = useRef<AppState | null>(null);
  /** contexto de autenticação: usuário atual e geração (muda a cada troca de usuário/saída) */
  const authUid = useRef<string | null>(null);
  const epoch = useRef(0);
  const [meta, setMetaState] = useState<SyncMeta>(readMeta);
  // sem nuvem configurada (build local/testes) não há porta de entrada; com nuvem, exige sessão salva
  const [signedIn, setSignedIn] = useState(() => !CLOUD_CONFIGURED || hasStoredSession());
  /** dono dos dados EM MEMÓRIA nesta aba (não depende só do armazenamento, que pode falhar ou ser de outra aba) */
  // dados bloqueados de versão anterior (sem dono gravado): o dono é o da metadata. Liberados, openState já o informa
  useEffect(() => {
    if (owner() === undefined) setOwner(meta.userId);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- uma vez, na abertura
  const setMeta = (m: SyncMeta) => {
    if (revoked()) return false; // a conta foi apagada deste aparelho: o store descarta esta aba
    const ok = writeMeta(m);
    if (!ok && m.userId !== null && heldByOther(localStorage, m.userId)) return false; // o store cede o lugar (standDown)
    setDirty(m.dirty);
    if (!m.dirty) setDelta([]); // a nuvem tem exatamente estes dados
    setOwner(m.userId); // gravados junto com o estado no próximo salvamento (mesmo envelope)
    setBase(m.revision);
    setMetaState(m);
    return ok;
  };
  /**
   * Metadata efetiva: o DONO gravado no envelope (atômico com os dados) prevalece. Se divergir da metadata (falha
   * parcial de gravação), a revisão é desconhecida e há pendência → nunca "push" silencioso; vira troca/conflito.
   * Mesma conta com revisão divergente (app fechado entre as duas gravações, ou outra aba enviou): vale a dos dados.
   */
  const effectiveMeta = (): SyncMeta => {
    const m = readMeta();
    const eo = owner();
    if (eo != null && eo !== m.userId) return { ...m, userId: eo, revision: null, dirty: true };
    const rev = dataBase();
    const d = delta();
    // a pendência gravada COM os dados vale mais que a metadata, que é outra gravação (e pode ser de outra aba)
    if (d && eo != null) return { ...m, revision: rev !== undefined ? rev : m.revision, dirty: d.length > 0 };
    return rev !== undefined && rev !== m.revision ? { ...m, revision: rev, dirty: m.dirty || confirmed.current !== latest() } : m;
  };
  /** troca de dono dos dados: envelope (estado + proteção + dono) gravado ANTES da metadata; falhou → não troca */
  const commitOwnerData = (uid: string, st: AppState, rep: RepairedField[], next: SyncMeta, trail: Trail = {}) => {
    if (!accepts(uid) || !overwrite(st, rep, uid, next.revision, next.dirty ? trail : { delta: [] })) return false;
    dispatch({ type: 'replace', state: st }, undefined, { remote: uid });
    setRepairs(rep);
    setMeta(next); // se esta gravação falhar, o dono do envelope prevalece na reabertura (effectiveMeta)
    return true;
  };

  /** a operação iniciada em `ep` por `uid` ainda pode ler, mostrar, gravar ou enviar? Sempre avaliado na hora do efeito */
  const authorized = useCallback((uid: string, ep: number) => epoch.current === ep && authUid.current === uid && accepts(uid), [accepts]);
  /** por que a edição está bloqueada, segundo o que está gravado AGORA (outra aba pode ter mudado o motivo); null = não está */
  const lockReason = (uid: string): RecoveryReason | null => (locked() ? (openState(localStorage, true, uid).recovery?.reason ?? null) : null);
  const remotePrint = (r: Remote | null) => r && fingerprint(r.state);
  const localPrint = (): LocalPrint => {
    const text = (() => {
      try {
        return effectiveEnvelope(localStorage)?.text ?? null;
      } catch {
        return null;
      }
    })();
    const env = parse(text);
    return { state: locked() ? null : fingerprint(latest()), repairs: JSON.stringify(repairs()), base: dataBase() ?? null, disk: text && fingerprint(env?.state ?? env ?? text) };
  };
  /** o conteúdo local ainda é o da pergunta? O gravado pode ter passado a ser o que estava em memória (salvamento) */
  const sameLocal = (then: LocalPrint) => {
    const now = localPrint();
    return now.state === then.state && now.repairs === then.repairs && now.base === then.base && (now.disk === then.disk || (now.disk !== null && now.disk === then.state));
  };
  const ask = (remote: Remote | null, uid: string) => {
    const lock = lockReason(uid);
    const d = remote && !lock ? diff(remote.raw, latest()) : [];
    const c: Conflict = { remoteRevision: remote?.revision ?? null, remoteSavedAt: remote?.updated_at ?? null, uid, epoch: epoch.current, lock, remote: remotePrint(remote), local: localPrint(), lost: losses(d), added: gains(d), legacy: !lock && !delta() };
    const old = asked.current;
    // a mesma pergunta feita de novo continua sendo a mesma (um clique durante a releitura não se perde)
    if (!old || (Object.keys(c) as Array<keyof Conflict>).some((k) => !['remoteSavedAt', 'local', 'lost', 'added', 'legacy'].includes(k) && old[k] !== c[k]) || !sameLocal(old.local)) setConflict((asked.current = c));
    setStatus('conflito');
  };
  const askTabs = (tabs: Dispute, uid: string) => {
    const c: Conflict = { remoteRevision: null, remoteSavedAt: null, uid, epoch: epoch.current, lock: null, remote: null, local: localPrint(), lost: [], added: [], legacy: false, tabs };
    if (asked.current?.tabs?.id !== tabs.id || !sameLocal(asked.current.local)) setConflict((asked.current = c));
    setStatus('conflito');
  };
  const dropConflict = useCallback(() => {
    asked.current = null;
    setConflict(null);
  }, []);

  /** troca de usuário ou saída: invalida toda operação em andamento (respostas antigas passam a ser ignoradas) */
  const setAuthUser = useCallback((uid: string | null) => {
    // identidade primeiro, na mesma renderização: o app só monta com dados liberados para `uid`
    if (uid) unseal(uid);
    if (authUid.current === uid) return; // renovação de token da mesma conta: operações continuam válidas
    if (!uid) seal();
    authUid.current = uid;
    epoch.current++;
    busy.current = false;
    again.current = false;
    confirmed.current = null;
    cloudSeen.current = undefined;
    suspended.current = false;
    dropConflict();
    setMessage(null);
  }, [seal, unseal, dropConflict]);

  /** sem sessão: a tela de entrada nunca convive com dados de alguém em memória */
  const toLogin = useCallback(() => {
    seal();
    setSignedIn(false);
  }, [seal]);

  /** saída local imediata (sem rede): também usada quando não é seguro trocar de conta */
  const localSignOut = useCallback(async () => {
    setAuthUser(null);
    seal();
    try {
      localStorage.removeItem(AUTH_KEY); // offline o cliente pode manter a sessão; a saída é sempre local e imediata
    } catch {
      /* ignore */
    }
    setSignedIn(false);
    await client?.auth.signOut({ scope: 'local' }); // nunca carregado: não há sessão em memória a encerrar
  }, [setAuthUser, seal]);

  /** módulo da nuvem não pôde ser carregado (rede): motivo mostrado no indicador; os dados locais seguem valendo */
  const [unreachable, setUnreachable] = useState<'erro' | 'offline' | null>(null);
  const alive = useRef(true);
  const unsub = useRef<(() => void) | null>(null);
  /**
   * Conecta à nuvem uma única vez. Falhou → `unreachable`; nova tentativa só por um sinal real (rede de volta, retorno
   * ao app, edição ou "Tentar novamente"), nunca por timer próprio. Conectado, tudo segue o fluxo normal da sessão.
   */
  const connect = useCallback(async () => {
    try {
      const c = await loadClient();
      if (!c || !alive.current) return;
      setUnreachable(null);
      if (unsub.current && !(locked() && !authUid.current)) return; // já inscrito (chamadas simultâneas)
      void c.auth.getSession().then(({ data }) => {
        if (!alive.current || (!data.session && authUid.current) || outdatedSession(data.session?.user.id)) return; // resposta atrasada: já entrou alguém
        setAuthUser(data.session?.user.id ?? null);
        setSession(data.session);
        // sessão inválida/expirada sem renovação possível: o cliente remove a chave → volta ao login.
        // Offline com sessão salva: a chave permanece → o app abre normalmente.
        if (!data.session && !hasStoredSession()) toLogin();
        // recuperação à espera de uma sessão que não pôde ser renovada: mostra a falha em vez de esperar para sempre
        else if (!data.session && locked()) setUnreachable(navigator.onLine ? 'erro' : 'offline');
      });
      unsub.current ??= c.auth.onAuthStateChange((e, s) => {
        if (outdatedSession(s?.user.id)) return;
        setAuthUser(s?.user.id ?? null);
        setSession(s);
        if (s) setSignedIn(true);
        else if (e === 'SIGNED_OUT' || !hasStoredSession()) toLogin();
      }).data.subscription.unsubscribe;
    } catch {
      if (!alive.current) return;
      setUnreachable(navigator.onLine ? 'erro' : 'offline');
      if (!hasStoredSession()) toLogin(); // sessão encerrada em outra aba: volta ao login
    }
  }, [setAuthUser, locked, toLogin]);

  // sessão: carrega depois da primeira pintura (a grade nunca espera pela nuvem)
  useEffect(() => {
    if (!CLOUD_CONFIGURED) return;
    alive.current = true;
    void connect();
    return () => {
      alive.current = false;
      unsub.current?.();
      unsub.current = null;
    };
  }, [connect]);
  useEffect(() => {
    if (!unreachable) return;
    const h = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) void connect();
    };
    window.addEventListener('online', h);
    document.addEventListener('visibilitychange', h);
    return () => {
      window.removeEventListener('online', h);
      document.removeEventListener('visibilitychange', h);
    };
  }, [unreachable, connect]);
  // rede instável nem sempre avisa que voltou: cada alteração local tenta uma vez (mesmo atraso do envio)
  const seen = useRef(state);
  useEffect(() => {
    if (seen.current === state) return;
    seen.current = state;
    if (!unreachable) return;
    const t = window.setTimeout(() => void connect(), 2000);
    return () => window.clearTimeout(t);
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  // qualquer alteração local (exceto aplicação da nuvem) marca pendência
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true; // a montagem inicial não é uma alteração do usuário
      return;
    }
    if (remoteState.current === state) return;
    // dono e revisão dos DADOS: uma metadata adiantada (gravação interrompida, outra aba) não passa a valer por uma edição
    if (!readMeta().dirty) setMeta({ ...effectiveMeta(), dirty: true });
  }, [state]);

  // a pendência gravada com os dados manda: se outra aba a trouxe (ou a devolveu, depois de uma confirmação que não a
  // incluía), a metadata acompanha e o envio é agendado. Nunca "Sincronizado" com algo por enviar
  const owes = () => {
    const d = delta();
    return d ? d.length > 0 : readMeta().dirty; // sem o registro (aba de versão anterior gravou por cima): vale o que ela deixou dito
  };
  useEffect(() => {
    if (session && !meta.dirty && !locked() && owes()) setMeta({ ...effectiveMeta(), dirty: true });
  });

  /** troca os dados deste aparelho pelos da nuvem. false = não autorizado ou não gravado: nada mudou, nem em memória */
  const applyRemote = useCallback(
    (remote: Remote, uid: string, chosen = false): boolean => {
      if (!accepts(uid) || heldByOther(localStorage, uid)) return false;
      if (chosen) {
        // o usuário trocou alterações não enviadas pela nuvem: sem a cópia delas gravada, não troca. Uma atualização comum não
        // tem o que preservar, e por isso não escreve por cima desta cópia
        const put = () => {
          try {
            return putLinked(localStorage, BACKUP_KEY, uid, (link) => JSON.stringify({ ...link, owner: owner() ?? null, state: latest() }));
          } catch {
            return false;
          }
        };
        if (!put()) {
          if (!keepProof(localStorage)) return false;
          localStorage.removeItem(COPY_KEY);
          if (!put()) return false;
        }
      }
      // dados e revisão numa só gravação, antes da metadata: app fechado no meio nunca deixa dados velhos com revisão nova
      const save = () => overwrite(remote.state, [], uid, remote.revision, { delta: [] });
      if (!save()) {
        // sem espaço: abre mão da cópia extra (o que ela guarda acabou de chegar da nuvem) e tenta uma vez mais
        if (!keepProof(localStorage)) return false;
        localStorage.removeItem(COPY_KEY);
        if (!save()) return false;
      }
      dispatch({ type: 'replace', state: remote.state }, undefined, { remote: uid });
      setRepairs([]); // os dados agora são exatamente os da nuvem: nada a proteger
      confirmed.current = remote.state;
      setMeta({ userId: uid, revision: remote.revision, dirty: false, lastSyncedAt: new Date().toISOString() });
      return true;
    },
    [accepts, dispatch, latest, setRepairs], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const NOT_SAVED = 'Não foi possível gravar neste aparelho os dados da nuvem. Nada foi alterado.';

  /**
   * Leitura da nuvem, única para sincronizar e para responder a um conflito. VINCULADA AO DONO: com o token
   * de outra conta o servidor rejeita (42501), nunca uma falsa "nuvem vazia". `undefined` = a operação deixou de valer
   * enquanto esperava; null = a conta não tem dados. Só uma leitura completa e válida atualiza `cloudSeen`.
   */
  const readCloud = useCallback(
    async (uid: string, ep: number): Promise<Remote | null | undefined> => {
      cloudSeen.current = undefined;
      cloudRead.current = null;
      const abort = new AbortController();
      const timer = window.setTimeout(() => abort.abort(), READ_TIMEOUT_MS);
      const { data: rows, error } = await sb()!.rpc('load_state', { p_owner_uid: uid }).abortSignal(abort.signal);
      window.clearTimeout(timer);
      if (!authorized(uid, ep)) return undefined;
      if (abort.signal.aborted) throw new Error('A nuvem demorou demais para responder. Tente novamente.');
      if (error) throw error;
      const data = parseLoaded(rows);
      if (!data) {
        cloudSeen.current = null;
        return null;
      }
      markSynced(localStorage, uid, data.revision); // a linha existe, mesmo que o conteúdo não sirva
      let st = migrate(data.state);
      const errs = blockingErrors(st);
      if (errs.length) {
        // só notas inválidas (versões anteriores): usa o restante e avisa; qualquer outro problema → erro explícito
        const rep = repairGrades(JSON.stringify(st));
        if (!rep) throw new Error(`Dados da nuvem inválidos: ${errs[0]}`);
        st = rep.state;
        notify(`Nota inválida da nuvem ignorada em ${rep.codes.join(', ')} — informe-a novamente.`, 'warn');
      }
      cloudSeen.current = data.revision;
      return (cloudRead.current = { state: st, raw: data.state as unknown as AppState, revision: data.revision, updated_at: data.updated_at });
    },
    [authorized, notify],
  );

  /**
   * Envia um SNAPSHOT e confirma somente ele. `ep`: geração da sessão que iniciou a operação —
   * a escrita só começa se ela ainda for a atual e se os dados locais pertencerem a `uid`; a resposta só produz
   * efeito se a geração continuar a mesma (senão `stale`: ignorada; a nuvem do dono é reconciliada quando ele voltar).
   */
  /**
   * GATE ÚNICO de escrita remota (`refuseWrite`, logic.ts): avaliado imediatamente antes da ÚNICA chamada a `save_state`
   * (em `push`), por onde passam sincronização normal, reconexão, retorno ao app, rodadas extras, recuperação de pendências,
   * retorno a uma conta anterior e resolução de conflito. `stale` = operação de outra sessão/dono (ignorada sem efeito);
   * os demais = escrita potencialmente destrutiva bloqueada (nada é apagado, limpo ou dado como sincronizado).
   */
  const writeBlock = useCallback(
    (uid: string, ep: number, snapshot: AppState, base: number | null, told: Change[] | null, decided?: string): WriteRefusal | null => {
      const metaOwner = readMeta().userId;
      return refuseWrite({
        authorized: authorized(uid, ep),
        owned: (metaOwner === null || metaOwner === uid) && owner() === uid && !heldByOther(localStorage, uid), // só dados comprovadamente desta conta
        locked: !!locked(),
        seen: cloudSeen.current,
        base,
        syncedBefore: syncedBefore(localStorage, uid),
        repairs: repairs().length > 0, // reparo ainda não reconciliado (memória: vale mesmo se o armazenamento falhar)
        userDecision: decided !== undefined,
        agreed: decided === undefined || fingerprint(snapshot) === decided,
        declared: base === null || (!!told && !!cloudRead.current && sameChanges(academic(diff(cloudRead.current.raw, snapshot)), academic(told))),
        invalid: validateState(snapshot).length > 0,
      });
    },
    [authorized, repairs, owner, locked],
  );
  type Blocked = Exclude<WriteRefusal, 'stale'>;
  type PushResult = { kind: 'stale' } | { kind: 'blocked'; reason: Blocked; detail?: string } | { kind: 'done'; conflict: boolean; more: boolean; /** o que está em memória veio de outra aba durante o envio */ foreign?: boolean };
  /**
   * O que este envio declara mudar na nuvem lida: as notas inválidas que ela ainda tinha (reparo determinístico) mais as
   * alterações autorizadas por ações do usuário. null = não se sabe (dados de versão anterior ou histórias que não encaixam)
   */
  const declaration = (): Change[] | null => {
    const r = cloudRead.current;
    const d = delta();
    if (!r || !d) return null;
    return compose(r.raw === r.state ? [] : diff(r.raw, r.state), d);
  };
  /** `decided`: impressão do conteúdo que o usuário escolheu enviar num conflito; só ele pode sair */
  const push = useCallback(
    async (uid: string, base: number | null, ep: number, decided?: string): Promise<PushResult> => {
      const c = sb()!;
      if (decided === undefined) settle(); // junta o que outra aba tenha gravado e grava o que falta: envia-se o que está no aparelho
      const sent = latest();
      const before = delta();
      // numa decisão de conflito a declaração é a própria escolha: a diferença inteira entre as duas versões apresentadas
      const told = decided !== undefined && cloudRead.current ? diff(cloudRead.current.raw, sent) : declaration();
      const block = writeBlock(uid, ep, sent, base, told, decided);
      if (block === 'stale') return { kind: 'stale' };
      if (block) return { kind: 'blocked', reason: block, detail: block === 'invalido' ? validateState(sent)[0] : undefined };
      cloudSeen.current = undefined; // cada leitura autoriza um envio; o desfecho deste ainda é desconhecido
      cloudRead.current = null;
      const print = fingerprint(sent);
      const old = flight();
      // repetir o mesmo envio é o MESMO envio (o banco o reconhece). Fica gravado antes de sair: a resposta pode se perder
      const op = old && old.base === base && old.print === print ? old.op : newAttemptId();
      if (decided === undefined && before) {
        setFlight({ op, base, print, delta: before });
        settle();
      }
      const { data, error } = await c.rpc('save_state_v2', { p_owner_uid: uid, p_state: sent, p_schema_version: SCHEMA_VERSION, p_base_revision: base, p_device_id: deviceId(), p_op: op, p_changes: base === null ? [] : academic(told!) });
      // a conta pode ter mudado durante o envio (aqui ou em outra aba): a resposta não descreve mais o que está neste aparelho
      if (!authorized(uid, ep) || owner() !== uid || heldByOther(localStorage, uid)) return { kind: 'stale' };
      if (error) throw error.code === 'PGRST202' ? new Error('A nuvem ainda não aceita envios desta versão. Suas alterações continuam neste aparelho.') : error;
      const row = parseOutcome(data, base);
      if (row.outcome === 'conflict') return { kind: 'done', conflict: true, more: false };
      if (row.outcome === 'missing') {
        markSynced(localStorage, uid, null); // a conta já teve dados: nunca mais tratada como nova aqui
        return { kind: 'blocked', reason: 'suspenso' };
      }
      if (row.outcome === 'undeclared') return { kind: 'blocked', reason: 'nao-declarado', detail: row.items.join(', ') };
      if (row.outcome === 'invalid') return { kind: 'blocked', reason: 'invalido', detail: row.items.join(', ') };
      const revision = row.revision!;
      const more = latest() !== sent;
      confirmed.current = sent;
      markSynced(localStorage, uid, revision);
      setFlight(null);
      if (decided !== undefined && more && remoteState.current === latest()) {
        // enquanto o envio escolhido ia, outra aba trouxe outro conteúdo: ele NÃO descende do que acabou de ser enviado e a
        // escolha não o cobre. Fica com a própria revisão-base, e a próxima leitura pergunta de novo
        setMeta({ userId: uid, revision: dataBase() ?? null, dirty: true, lastSyncedAt: new Date().toISOString() });
        return { kind: 'done', conflict: false, more, foreign: true };
      }
      if (more) {
        // o que se fez durante o envio continua pendente, agora sobre a revisão confirmada
        const now = delta();
        setDelta((before && now && compose(invert(before), now)) || undefined);
      }
      setMeta({ userId: uid, revision, dirty: more && (delta()?.length ?? 1) > 0, lastSyncedAt: new Date().toISOString() });
      saveConfirmedCopy(localStorage, uid, revision, sent);
      return { kind: 'done', conflict: false, more };
    },
    [authorized, latest, owner, writeBlock], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const blockedMessage = (reason: Blocked, detail = '') =>
    ({
      recuperacao: 'Envio bloqueado: a recuperação dos seus dados ainda não terminou.',
      suspenso: 'Envio suspenso: a nuvem respondeu que esta conta está vazia, mas ela já teve dados.',
      desatualizado: 'A nuvem mudou desde a última leitura. Nada foi enviado; tente novamente.',
      divergente: 'Os dados deste aparelho mudaram desde a escolha. Nada foi enviado.',
      'nao-declarado': `Envio recusado para proteger seu histórico: há mudanças que nenhuma ação sua explica${detail && ` (${detail})`}.`,
      reparo: 'Envio bloqueado: há notas recuperadas automaticamente aguardando confirmação com a nuvem.',
      invalido: `Envio bloqueado: há um valor inválido nos dados deste aparelho. ${detail}`.trim(),
    })[reason];

  /** não foi possível registrar a troca de dono neste aparelho: sai desta conta sem tocar nos dados da anterior */
  const abortSwitch = useCallback(() => {
    setStatus('erro');
    void localSignOut(); // antes do aviso: a saída limpa os avisos da conta
    notify('Não foi possível trocar de conta neste aparelho (armazenamento indisponível). Os dados da conta anterior foram mantidos.', 'warn');
  }, [notify, localSignOut]);

  /**
   * Os dados deste aparelho são de OUTRA conta: nunca enviados a esta nem mostrados. As pendências dela ficam guardadas
   * por conta; se não der para guardá-las, não troca (sai desta conta), para não perder nem expor nada.
   */
  const switchAccount = useCallback(
    (remote: Remote | null, uid: string): CloudStatus | null => {
      const now = new Date().toISOString();
      const disk = readStored(localStorage);
      const v = vault(); // mais novo que o disco quando a gravação local falhou
      const prev = v ? { owner: v.owner, state: v.state, repairs: v.repairs, trail: v.trail, made: v.made, revision: v.base ?? null, dirty: !disk || disk.dirty || disk.owner !== v.owner || !sameContent(disk.state, v.state) } : disk;
      // o que está em memória e o que está gravado podem ter pendências diferentes: guarda os dois (o repetido não ocupa espaço)
      for (const old of [prev, v && disk?.dirty ? disk : null]) {
        if (!old?.owner || old.owner === uid || !old.dirty) continue;
        // notas reparadas seguem junto: ao voltar, a nota válida da nuvem do dono ainda é reconciliada antes do envio
        if (!writeStash(localStorage, old.owner, old)) {
          void localSignOut();
          notify('Não foi possível guardar as alterações pendentes da conta anterior. Entre nela para sincronizá-las.', 'warn');
          return 'erro';
        }
      }
      // o que vai ser substituído pode ser o último sinal de que a outra conta já tinha dados na nuvem
      if (!keepProof(localStorage)) return abortSwitch(), null;
      const own = readStash(localStorage, uid);
      if (own) {
        // pendências desta conta deixadas neste aparelho: voltam como pendentes e seguem o fluxo normal (envio/conflito)
        // a proteção guardada com as pendências volta com elas; o guardado só é removido depois de gravado
        if (!commitOwnerData(uid, own.state, own.repaired, { userId: uid, revision: own.revision, dirty: true, lastSyncedAt: now }, trailOf(own))) return abortSwitch(), null;
        localStorage.removeItem(own.key); // as demais, se houver, `collect` concilia antes de qualquer envio
        endRecovery();
        notify('Alterações pendentes desta conta foram recuperadas.');
        again.current = true;
        return 'pendente';
      }
      // dados + dono gravados antes da metadata: se não puder registrar, não troca (os dados continuam da conta anterior)
      if (!commitOwnerData(uid, remote?.state ?? buildInitialState(EMPTY_SEED), [], { userId: uid, revision: remote?.revision ?? null, dirty: false, lastSyncedAt: now })) return abortSwitch(), null;
      confirmed.current = remote?.state ?? null;
      endRecovery();
      return 'sincronizado';
    },
    [abortSwitch, endRecovery, localSignOut, notify, vault], // eslint-disable-line react-hooks/exhaustive-deps
  );

  /**
   * ÚNICA saída de um bloqueio (recuperação, outra conta, dados sem dono). Recebe uma leitura bem-sucedida da nuvem do
   * dono (`remote` null = a conta comprovadamente não tem dados) e só libera a edição depois de gravar neste aparelho
   * dados + dono + revisão juntos. Interrompida em qualquer ponto antes disso, a próxima abertura recomeça do mesmo
   * lugar. Lança → continua bloqueado. Devolve a situação da sincronização (null = já definida).
   */
  const recover = useCallback(
    (remote: Remote | null, uid: string): CloudStatus | null => {
      // o motivo é reavaliado com o que está gravado AGORA: outra aba pode ter recuperado, trocado de conta ou apagado
      const reason = lockReason(uid);
      if (!reason) {
        // outra aba já concluiu para esta mesma conta: abre o que ela gravou, sem recarregar a página do usuário
        seal();
        unseal(uid);
        again.current = true;
        return null;
      }
      const m = readMeta();
      const now = new Date().toISOString();
      // inconsistência, não conta nova: continua bloqueado e nada muda no aparelho (decisão operacional, ver syncedBefore)
      if (!remote && syncedBefore(localStorage, uid))
        throw new Error('A nuvem respondeu que esta conta está vazia, mas este aparelho já sincronizou dados com ela. É uma inconsistência, não a confirmação de uma perda. Tudo o que há neste aparelho foi mantido.');
      if (!keepProof(localStorage)) throw new Error('Sem espaço neste aparelho para concluir com segurança. Nada foi alterado.');
      // aparelho esvaziado por outra conta ("sair e apagar"): as alterações desta, que ficaram guardadas, voltam primeiro
      if (reason === 'novo' && readStash(localStorage, uid)) return switchAccount(remote, uid);
      if (reason === 'novo') {
        if (remote) {
          if (!applyRemote(remote, uid)) throw new Error(NOT_SAVED);
        } else setMeta({ userId: uid, revision: null, dirty: hasUserData(latest()), lastSyncedAt: now });
        endRecovery();
        return remote || !hasUserData(latest()) ? 'sincronizado' : 'pendente';
      }
      if (reason === 'sem-acesso') return switchAccount(remote, uid);
      const failed = 'Não foi possível gravar os dados recuperados neste aparelho. Nada foi alterado.';
      const local = readStored(localStorage);
      if (reason === 'sem-dono' && local) {
        // de quem são? Só conteúdo idêntico ao da nuvem desta conta comprova; senão o usuário decide, sem que o app os mostre
        if (!remote || !sameContent(remote.state, local.state)) return ask(remote, uid), 'conflito';
        if (!commitOwnerData(uid, local.state, local.repairs, { userId: uid, revision: remote.revision, dirty: false, lastSyncedAt: now })) throw new Error(failed);
        endRecovery();
        return 'sincronizado';
      }
      if (!preserveEvidence(localStorage, reason)) throw new Error('Sem espaço neste aparelho para concluir a recuperação com segurança. Nada foi alterado.');
      const own = readStash(localStorage, uid); // alterações desta conta guardadas numa troca de conta: voltam como pendentes
      const mine = local?.owner === uid ? local.state : null; // procedência incerta fica guardada, nunca vira desta conta
      const next: AppState = own?.state ?? remote?.state ?? mine ?? buildInitialState();
      const revision = own ? own.revision : (remote?.revision ?? null);
      if (!commitOwnerData(uid, next, own?.repaired ?? [], { userId: uid, revision, dirty: own ? true : !remote && hasUserData(next), lastSyncedAt: now }, own ? trailOf(own) : {})) throw new Error(failed);
      if (own) localStorage.removeItem(own.key);
      confirmed.current = own ? null : (remote?.state ?? null);
      endRecovery();
      again.current = !!own;
      const kept = reason === 'nao-verificado' || m.dirty ? ' O que estava neste aparelho foi guardado em uma cópia.' : '';
      notify(remote ? `Sua grade foi recuperada da nuvem.${kept}` : 'Esta conta ainda não tem dados na nuvem. O conteúdo ilegível foi guardado em uma cópia.', remote ? 'info' : 'warn');
      return own || (!remote && hasUserData(next)) ? 'pendente' : 'sincronizado';
    },
    [applyRemote, endRecovery, latest, locked, notify, switchAccount], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const sync = useCallback(async () => {
    const c = sb();
    const uid = authUid.current;
    if (!c || !uid) return;
    if (revoked()) return standDown();
    if (busy.current) {
      again.current = true; // coalesce: uma única rodada extra ao final, com o estado mais recente
      return;
    }
    if (!navigator.onLine) return setStatus('offline');
    const ep = epoch.current;
    const live = () => epoch.current === ep;
    let read = false; // a leitura se completou: uma pergunta anterior só continua aberta se for feita de novo
    let asking = false;
    busy.current = true;
    again.current = false;
    lastPull.current = Date.now();
    setStatus('sincronizando');
    setMessage(null);
    const start = latest();
    try {
      const remote = await readCloud(uid, ep);
      if (remote === undefined) return; // outra sessão ou outra conta: nenhum efeito
      read = true;
      if (locked()) {
        const next = recover(remote, uid);
        if (remote && !locked()) saveConfirmedCopy(localStorage, uid, remote.revision, remote.state, true);
        asking = next === 'conflito';
        if (next) setStatus(next);
        return;
      }
      // aparelho saudável, nuvem inesperadamente vazia: os dados locais continuam em uso; só o ENVIO fica suspenso, para
      // não recriar a nuvem em silêncio. Reavaliado a cada leitura (nova tentativa, edição, retorno ao app).
      if (!remote && syncedBefore(localStorage, uid)) {
        if (!suspended.current) notify('A nuvem respondeu que sua conta está vazia. Seus dados continuam neste aparelho; o envio ficou suspenso.', 'warn');
        suspended.current = true;
        setStatus('suspenso');
        setMessage('A nuvem respondeu que esta conta está vazia, mas este aparelho já sincronizou dados com ela. Você pode continuar usando e editando a grade; nada será enviado até a nuvem voltar a responder com os dados.');
        return;
      }
      suspended.current = false;
      settle(); // o que outra aba gravou durante a leitura entra antes de qualquer decisão
      const tabs = collect(); // e o que outra aba guardou à parte também; em disputa, nada é enviado nem trocado
      if (tabs) {
        asking = true;
        askTabs(tabs, uid);
        return;
      }
      const f = flight();
      if (f && remote && remote.revision === (f.base ?? 0) + 1 && fingerprint(remote.raw) === f.print && (dataBase() ?? null) === f.base) {
        // a resposta de um envio se perdeu, mas ele foi gravado: é confirmação, não versão de outro aparelho
        const now = delta();
        setDelta((now && compose(invert(f.delta), now)) || undefined);
        setBase(remote.revision);
        setFlight(null);
      }
      // edição feita durante a leitura conta como pendência mesmo antes do efeito que marca `dirty`
      const m0 = effectiveMeta();
      const m = !delta() && !m0.dirty && latest() !== start ? { ...m0, dirty: true } : m0;
      // revisão que ANDOU PARA TRÁS: resposta atrasada (outra aba já avançou) → lê de novo, uma vez. Se persistir, a nuvem
      // regrediu de fato: conflito explícito. Dados mais novos nunca são trocados por mais antigos em silêncio.
      const older = !!remote && m.userId === uid && m.revision !== null && remote.revision < m.revision;
      if (older && !outdated.current) {
        outdated.current = true;
        again.current = true;
        return;
      }
      outdated.current = false;
      // a nuvem avançou e aqui não consta nada pendente: há algo que ninguém registrou? Não é trocado sem o usuário saber
      const copy = remote && delta() && !m.dirty && m.revision !== remote.revision ? readConfirmedCopy(localStorage) : null;
      const unexplained = !!copy && copy.owner === uid && copy.revision === m.revision && !repairs().length && academic(diff(copy.state, latest())).length > 0;
      if (remote) saveConfirmedCopy(localStorage, uid, remote.revision, remote.state);
      // notas removidas por REPARO (não pelo usuário) recebem o valor válido da nuvem do dono
      // antes de qualquer decisão/envio — o reparo nunca vira exclusão remota.
      // Só sai da proteção o campo reconciliado de forma conclusiva; inconclusivo → permanece protegido, nada é
      // enviado e o usuário decide pelo mecanismo de conflito (decisão intencional).
      const rep = repairs();
      if (rep.length && (m.userId === null || m.userId === uid)) {
        const out = reconcileRepairs(latest(), remote?.state ?? null, rep);
        if (out.state !== latest()) {
          // o reparo e a volta da nota não são alterações do usuário: a pendência de cada disciplina acompanha o valor atual
          const fixed = diff(latest(), out.state);
          const d = delta();
          dispatch({ type: 'replace', state: out.state }, undefined, { remote: uid });
          if (d && remote) setDelta(d.flatMap((x) => (fixed.some((y) => y.p === x.p) ? diff(remote.raw, out.state).filter((y) => y.p === x.p) : [x])));
        }
        setRepairs(out.pending); // mesma renderização do estado restaurado → gravados juntos no mesmo envelope
        if (out.restored.length) notify(`Nota válida da nuvem mantida em ${out.restored.join(', ')}.`);
        if (out.pending.length && remote) {
          asking = true;
          ask(remote, uid);
          notify(`Não foi possível confirmar com segurança a nota de ${[...new Set(out.pending.map((f) => f.code))].join(', ')} com a nuvem. Nada foi enviado — escolha qual versão manter.`, 'warn');
          return;
        }
      }
      const d = older || unexplained ? 'conflict' : decideSafe(m, uid, remote && { revision: remote.revision, hasData: hasUserData(remote.state) }, hasUserData(latest()));
      const real = remote && !older && (d === 'push' || d === 'noop') && m.revision === remote.revision ? diff(remote.raw, latest()) : null;
      // versão anterior, sem registro do que mudou: só se nada acadêmico difere. Qualquer diferença, mesmo que só acrescente,
      // não foi autorizada por uma ação conhecida e vira pergunta (abaixo), com a lista do que entra e do que sai
      if (remote && real && !delta() && !academic(real).length) setDelta(diff(remote.state, latest()));
      if (remote && real && !validateState(latest()).length) {
        // mesma revisão: a diferença tem de ser exatamente a declarada (valor inválido: `push` explica o que corrigir)
        const told = declaration();
        if (!told || !sameChanges(academic(real), academic(told))) {
          asking = true;
          ask(remote, uid);
          if (delta()) notify('Há diferenças entre este aparelho e a nuvem que nenhuma alteração sua explica. Nada foi enviado; escolha qual versão manter.', 'warn');
          return;
        }
      }
      if (d === 'skip-empty') {
        setMeta({ userId: uid, revision: null, dirty: false, lastSyncedAt: new Date().toISOString() });
        setStatus('sincronizado');
        return;
      }
      if (d === 'conflict' && remote && sameContent(remote.state, latest())) {
        // a nuvem já tem exatamente este estado (ex.: envio gravado, resposta perdida): só reconhece a revisão
        confirmed.current = latest();
        setMeta({ userId: uid, revision: remote.revision, dirty: false, lastSyncedAt: new Date().toISOString() });
        setStatus('sincronizado');
        return;
      }
      if (d === 'switch-account') {
        // não deveria acontecer com dados liberados para `uid`: metadata trocada por fora. Reavalia a identidade do zero
        seal();
        unseal(uid);
        again.current = true;
        return;
      } else if (d === 'apply-remote' && remote) {
        if (!applyRemote(remote, uid)) throw new Error(NOT_SAVED);
      }
      else if (d === 'push') {
        const r = await push(uid, m.userId === uid ? m.revision : null, ep);
        if (r.kind === 'stale') return;
        if (r.kind === 'blocked') {
          // bloqueio seguro: pendência mantida, nada limpo, sem nova tentativa automática (sem laço)
          again.current = false;
          setStatus(r.reason === 'suspenso' ? 'suspenso' : 'erro');
          setMessage(blockedMessage(r.reason, r.detail));
          return;
        }
        if (r.conflict) {
          // outra aba ou aparelho gravou no meio: lê de novo, uma vez (se foi este mesmo conteúdo, é só a confirmação)
          if (raced.current) throw new Error('A nuvem mudou durante o envio — tente novamente.');
          raced.current = true;
          again.current = true;
          return;
        }
        raced.current = false;
        if (r.more) again.current = true; // houve edição durante o envio: envia a versão nova em seguida
      } else if (d === 'conflict' && remote) {
        asking = true;
        ask(remote, uid);
        return;
      }
      // "Sincronizado" somente sem nenhuma alteração local pendente de confirmação
      const cur = latest();
      setStatus(effectiveMeta().dirty || repairs().length || parked() || (cur !== start && cur !== remoteState.current && cur !== confirmed.current) ? 'pendente' : 'sincronizado');
    } catch (e) {
      if (!authorized(uid, ep)) return;
      again.current = false; // sem nova tentativa em laço: a próxima edição, reconexão ou retorno ao app tenta de novo
      setStatus('erro');
      setMessage((e as Error).message);
      lastPull.current = 0; // a leitura não se completou: a volta da rede/do app tenta de novo sem o intervalo mínimo
    } finally {
      // operação de outra sessão: não mexe no controle da sessão atual (que já foi reiniciado)
      if (live()) {
        busy.current = false;
        if (read && !asking) dropConflict();
        if (again.current) queueMicrotask(() => void syncRef.current());
      }
    }
  }, [applyRemote, authorized, dropConflict, readCloud, push, latest, dispatch, notify, remoteState, repairs, setRepairs, locked, recover, seal, unseal]); // eslint-disable-line react-hooks/exhaustive-deps
  const syncRef = useRef(sync);
  syncRef.current = sync;

  useEffect(() => {
    if (!CLOUD_CONFIGURED) return;
    const h = (e: StorageEvent) => {
      if (e.storageArea !== localStorage) return;
      const mine = viewer();
      if (e.key === AUTH_KEY && mine) {
        // a sessão gravada mudou de conta ou acabou em outra aba: não espera o aviso do cliente da nuvem para reagir
        const uid = sessionUid(localStorage);
        if (uid && uid !== mine) return standDown();
        if (!uid && !hasStoredSession()) {
          setAuthUser(null);
          toLogin();
        }
        return;
      }
      if (mine && e.newValue && e.key?.startsWith(STASH_PREFIX + mine)) return void syncRef.current(); // outra aba guardou pendências desta conta
      if (e.key !== META_KEY) return;
      const m = parse(readSafe(localStorage, META_KEY)); // ilegível: trata como troca
      if ((m?.userId ?? null) === (owner() ?? null)) return setDirty(!!m?.dirty);
      if (heldByOther(localStorage, mine)) standDown();
      else if (m?.userId === mine && locked()) return; // outra aba acabou de abrir esta mesma conta: a leitura em curso aqui adota
      else window.location.reload();
    };
    window.addEventListener('storage', h);
    return () => window.removeEventListener('storage', h);
  }, [owner, setAuthUser, setDirty, standDown, toLogin, viewer]);

  // sincroniza ao entrar, ao voltar a ficar online/visível e (com atraso) após alterações
  useEffect(() => {
    if (session) void sync();
  }, [session?.user.id]); // eslint-disable-line react-hooks/exhaustive-deps -- renovação de token não re-sincroniza
  useEffect(() => {
    if (!session) return;
    const h = () => {
      if (document.visibilityState !== 'visible') return;
      // alternar rapidamente entre apps não gera novas leituras; pendências locais sempre sincronizam
      if (!readMeta().dirty && Date.now() - lastPull.current < PULL_MIN_INTERVAL_MS) return;
      void sync();
    };
    window.addEventListener('online', h);
    document.addEventListener('visibilitychange', h);
    return () => {
      window.removeEventListener('online', h);
      document.removeEventListener('visibilitychange', h);
    };
  }, [session, sync]);
  useEffect(() => {
    if (!session || !meta.dirty || status === 'conflito' || locked()) return;
    // este efeito pode rodar depois de o envio já ter terminado (WebKit): vale a pendência de agora, não a da renderização
    setStatus((s) => (s === 'sincronizando' || !readMeta().dirty ? s : navigator.onLine ? 'pendente' : 'offline'));
    const t = window.setTimeout(() => void sync(), 2000);
    return () => window.clearTimeout(t);
  }, [state, session, meta.dirty, recovery]); // eslint-disable-line react-hooks/exhaustive-deps

  const value = useMemo<Cloud>(
    () => ({
      configured: CLOUD_CONFIGURED,
      // recuperação pendente sem cópia confiável: aguarda a nuvem (nunca exibe uma grade vazia como real)
      gate: !signedIn ? 'login' : recovery && !recovery.copy ? 'carregando' : 'app',
      recovering: !!recovery && ['ausente', 'corrompido', 'nao-verificado'].includes(recovery.reason),
      readOnly: recovery?.copy ? { savedAt: recovery.copy.savedAt } : null,
      status: !CLOUD_CONFIGURED ? 'desativada' : session ? (status === 'sincronizado' && !locked() && (owes() || parked()) ? 'pendente' : status) : (unreachable ?? 'desconectado'),
      email: session?.user.email ?? null,
      message,
      lastSyncedAt: meta.lastSyncedAt,
      conflict,
      signIn: async (email, password) => {
        await connect();
        const c = sb();
        if (CLOUD_CONFIGURED && !c) return 'Sem conexão com a nuvem. Tente novamente.';
        if (!c) return 'Sincronização não configurada.';
        const { error } = await c.auth.signInWithPassword({ email, password });
        return error ? 'E-mail ou senha inválidos.' : null;
      },
      pending: meta.dirty || parked(), // "Sair e apagar" avisa também sobre as versões guardadas à parte
      signOut: async (clearLocal) => {
        // invalida imediatamente (de forma síncrona) qualquer operação em andamento desta conta
        const uid = authUid.current ?? sessionUid(localStorage); // antes da saída, que esquece a conta
        const out = localSignOut().catch(() => undefined);
        if (clearLocal) {
          try {
            clearAccountData(localStorage, uid); // antes de qualquer espera: apaga mesmo se o cliente não carregar
          } catch {
            /* ignore */
          }
          await out;
          window.location.reload(); // descarta também o histórico de desfazer em memória
          return;
        }
        await out;
        setStatus('desconectado');
      },
      syncNow: () => (sb() && (authUid.current || !locked()) ? sync() : connect()),
      resolveTabs: async (theirs) => {
        const q = conflict;
        const uid = authUid.current;
        if (!q?.tabs || asked.current !== q || !uid || busy.current) return;
        if (q.uid !== uid || q.epoch !== epoch.current || !accepts(uid)) return dropConflict();
        // só entre versões deste aparelho: não depende da nuvem. O resultado segue como pendência normal
        const left = sameLocal(q.local) ? collect({ id: q.tabs.id, theirs }) : q.tabs;
        dropConflict();
        notify(left?.id === q.tabs.id ? 'A situação mudou desde a pergunta. Nada foi alterado; estamos conferindo de novo.' : 'Escolha aplicada. As demais alterações das duas abas foram mantidas.', left?.id === q.tabs.id ? 'warn' : 'info');
        return sync();
      },
      resolve: async (choice) => {
        // o clique vale para a pergunta que estava na tela dele, e só se ela ainda for a atual
        const q = conflict;
        const uid = authUid.current;
        const ep = epoch.current;
        if (!q || q.tabs || asked.current !== q || !uid || busy.current) return;
        if (q.uid !== uid || q.epoch !== ep || !accepts(uid)) return dropConflict();
        if (!navigator.onLine) {
          dropConflict();
          setStatus('offline');
          return notify('Sem conexão: nada foi alterado. A escolha volta a aparecer quando a nuvem puder ser consultada.', 'warn');
        }
        busy.current = true; // nunca duas operações simultâneas
        again.current = false;
        setStatus('sincronizando');
        setMessage(null);
        try {
          const remote = await readCloud(uid, ep);
          if (remote === undefined) return; // a conta mudou durante a resolução: nada a fazer nesta sessão
          const lock = lockReason(uid);
          if (asked.current !== q || (remote?.revision ?? null) !== q.remoteRevision || lock !== q.lock || remotePrint(remote) !== q.remote || !sameLocal(q.local) || (!remote && syncedBefore(localStorage, uid))) {
            dropConflict();
            notify('A situação mudou desde a pergunta. Nada foi alterado; estamos conferindo de novo.', 'warn');
            again.current = true;
            return;
          }
          if (lock === 'sem-dono') {
            // decisão explícita sobre dados sem dono: só agora passam a ser desta conta (ou são postos de lado)
            const local = readStored(localStorage);
            const keep = choice === 'dispositivo' && local?.owner === null ? local : null;
            const ok =
              (keep || preserveEvidence(localStorage, 'sem-dono')) &&
              commitOwnerData(uid, keep?.state ?? remote?.state ?? buildInitialState(EMPTY_SEED), keep?.repairs ?? [], { userId: uid, revision: remote?.revision ?? null, dirty: !!keep, lastSyncedAt: new Date().toISOString() });
            if (!ok) {
              setStatus('conflito');
              return notify('Não foi possível gravar neste aparelho. Nada foi alterado.', 'warn');
            }
            if (!keep) confirmed.current = remote?.state ?? null;
            endRecovery();
          } else if (!remote) return dropConflict();
          else if (choice === 'nuvem' && !applyRemote(remote, uid, true)) throw new Error(NOT_SAVED);
          let more = false;
          if (choice === 'dispositivo') {
            // a versão do aparelho vale, inclusive sem as notas reparadas — a proteção só é descartada DEPOIS do envio
            // confirmado (qualquer outro desfecho a mantém)
            // daqui até o envio nada espera: sai exatamente o conteúdo conferido acima
            const r = await push(uid, remote?.revision ?? null, ep, lock ? fingerprint(latest()) : q.local.state!);
            if (r.kind === 'stale') return;
            if (r.kind === 'blocked') {
              if (r.reason === 'divergente') again.current = true;
              dropConflict(); // libera a tela para corrigir o que impede o envio; a pergunta volta na próxima leitura
              setStatus('erro');
              return setMessage(blockedMessage(r.reason, r.detail));
            }
            if (r.conflict) {
              dropConflict();
              again.current = true;
              return notify('A nuvem mudou novamente. Nada foi enviado; estamos conferindo de novo.', 'warn');
            }
            if (!r.foreign) setRepairs([]);
            more = r.more;
          }
          dropConflict();
          setStatus(more ? 'pendente' : 'sincronizado');
          again.current ||= more;
          notify(choice === 'nuvem' ? (remote ? 'Dados da nuvem aplicados (cópia local anterior preservada).' : 'Os dados que estavam neste aparelho foram guardados à parte.') : 'Dados deste dispositivo enviados para a nuvem.');
        } catch (e) {
          if (!authorized(uid, ep)) return;
          again.current = false;
          setStatus('erro');
          setMessage((e as Error).message);
        } finally {
          if (epoch.current === ep) {
            busy.current = false;
            if (again.current) queueMicrotask(() => void syncRef.current());
          }
        }
      },
    }),
    [session, signedIn, unreachable, connect, recovery, locked, status, message, meta.lastSyncedAt, meta.dirty, conflict, accepts, authorized, dropConflict, readCloud, sync, applyRemote, push, notify, localSignOut, repairs, setRepairs],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useCloud() {
  const c = useContext(Ctx);
  if (!c) throw new Error('CloudProvider ausente');
  return c;
}
