import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { reduce, type Action } from '../domain/actions';
import { apply, compose, describe, diff, invert, rebase, sameChanges, type Change } from '../domain/changes';
import { breach } from '../domain/contract';
import { META_KEY, ensureGrant, heldByOther, keepProof, parse, readSafe, sessionUid, sweepRevoked } from '../domain/identity';
import { GRANT_PREFIX, STORAGE_KEY, THEME_KEY, checksum, effectiveEnvelope, envelopeHasRepairField, grantNow, mergeRepairs, readEnvelopeBase, readEnvelopeOwner, readTrail, repairsAfterUserAction, revokedText, saveState, type Flight, type RepairedField, type Trail } from '../domain/persistence';
import { covers, fold, openState, readStashes, readStored, writeStash, type OpenResult, type Pending, type Recovery } from '../domain/recovery';
import { buildInitialState } from '../domain/seed';
import { CLOUD_CONFIGURED } from '../sync/config';
import { newIssue } from '../domain/validate';
import { fingerprint, sameContent } from '../sync/logic';
import type { AppState } from '../domain/types';

interface Toast {
  id: number;
  text: string;
  undo?: boolean;
  tone?: 'info' | 'warn';
}

interface Store {
  state: AppState;
  /** `remote`: os dados vêm de fora desta aba (nuvem, outra aba) e pertencem a essa conta; só entram se for a autorizada agora */
  dispatch: (a: Action, label?: string, opts?: { remote?: string }) => void;
  /** último estado aplicado a partir da nuvem (não deve ser marcado como alteração local) */
  remoteState: { current: AppState | null };
  /** estado mais recente, lido de forma síncrona (inclui alterações ainda não renderizadas) */
  latest: () => AppState;
  /**
   * Recuperação pendente (recovery.ts): o estado em memória é provisório ou só para consulta. Enquanto houver uma,
   * nenhuma alteração acadêmica é aceita e nada é gravado neste aparelho; a nuvem é barrada em CloudSync (`writeBlock`).
   */
  recovery: Recovery | null;
  /** leitura síncrona, para decisões imediatamente antes de gravar */
  locked: () => Recovery | null;
  /** a nuvem comprovou os dados que acabaram de ser gravados: volta ao normal */
  endRecovery: () => void;
  /**
   * IDENTIDADE. `seal`: saiu da conta — os dados deixam o estado do app na hora. `unseal`: entrou `uid` — reavalia o
   * aparelho para ESSA conta (openState). Nada de outra conta passa por aqui; os componentes só veem o que foi liberado.
   */
  seal: () => void;
  unseal: (uid: string) => void;
  /** conta para a qual o estado em memória está liberado */
  viewer: () => string | null;
  /** esta aba ainda representa `uid`? (conta liberada aqui E sessão gravada neste momento, que outra aba pode ter trocado) */
  accepts: (uid: string) => boolean;
  /** os dados desta conta foram apagados deste aparelho depois que esta aba os abriu: nada do que ela tem pode ser gravado */
  revoked: () => boolean;
  /** o aparelho passou a outra conta: guarda as pendências desta, tira tudo da memória e reabre */
  standDown: () => void;
  /** muda a cada troca do que está liberado: as telas são remontadas (rascunhos e simulações de uma conta não atravessam) */
  view: number;
  /** há alterações ainda não enviadas (espelho em memória da metadata, que outra aba pode ter trocado) */
  setDirty: (d: boolean) => void;
  /** diferença autorizada e ainda não confirmada pela nuvem, gravada junto dos dados; undefined = procedência desconhecida */
  delta: () => Change[] | undefined;
  setDelta: (d: Change[] | undefined) => void;
  /** envio de desfecho desconhecido */
  flight: () => Flight | null;
  setFlight: (f: Flight | null) => void;
  /** traz agora o que outra aba tenha gravado e grava o que esta ainda não gravou. false = não foi possível gravar */
  settle: () => boolean;
  /** troca inteira e deliberada do que está gravado (dados da nuvem, troca de conta) */
  overwrite: (state: AppState, repairs: RepairedField[], owner: string, base: number | null, trail: Trail) => boolean;
  /**
   * Traz as pendências desta conta que outra aba deixou guardadas à parte. O que é compatível se soma ao que está
   * aqui. Uma disputa é devolvida sem aplicar nada, e a versão guardada fica até o usuário responder (`answer`).
   */
  collect: (answer?: { id: string; /** registros em que vale a versão guardada; nos demais, a que está aqui */ theirs: string[] }) => Dispute | null;
  /** ainda há alguma versão guardada à parte desta conta */
  parked: () => boolean;
  /** dados da conta que acabou de sair, se ainda em memória: só para a sincronização guardar as pendências dela */
  vault: () => Vault | null;
  /** revisão da nuvem da qual os dados em memória descendem — no MESMO envelope (undefined = envelope antigo) */
  base: () => number | null | undefined;
  setBase: (rev: number | null) => void;
  /**
   * Proteção de reparo: notas removidas automaticamente ainda não reconciliadas com a nuvem.
   * Vive em memória (vale mesmo se o armazenamento falhar) e é gravada no MESMO envelope do estado.
   */
  repairs: () => RepairedField[];
  setRepairs: (f: RepairedField[]) => void;
  /** conta dona dos dados em memória — gravada no MESMO envelope do estado (undefined = envelope antigo, sem dono) */
  owner: () => string | null | undefined;
  setOwner: (uid: string | null) => void;
  undo: () => void;
  canUndo: boolean;
  toasts: Toast[];
  notify: (text: string, tone?: Toast['tone']) => void;
  dismiss: (id: number) => void;
  saved: boolean;
  dark: boolean;
}

/** fora do estado e do contexto do React: nenhum componente alcança (vale quando o armazenamento falhou) */
export interface Vault {
  owner: string;
  state: AppState;
  repairs: RepairedField[];
  base: number | null | undefined;
  /** vínculo sob o qual esta memória foi aberta (null = não pôde ser gravado) */
  grant: string | null;
  trail: Trail;
  made: Pending['made'];
}
/** a mesma informação mudou de dois jeitos neste aparelho; `id` prende a resposta ao que foi mostrado */
export interface Dispute {
  id: string;
  items: Array<ReturnType<typeof describe>>;
}

const Ctx = createContext<Store | null>(null);
/** ajustes só de exibição: valem também durante a recuperação (em memória; o tema tem chave própria) */
const isVisual = (a: Action) => a.type === 'updateSettings' && Object.keys(a.patch).every((k) => k === 'theme' || k === 'gridView');
/** identidade desta aba nesta conta: distingue as gravações de cada uma. Nova a cada saída: a contagem de uma conta não vale em outra */
const newTab = () => Math.random().toString(36).slice(2, 10);
let TAB = newTab();
/** nome do registro como o usuário o conhece */
const inWords = (cs: Change[]) =>
  [...new Set(cs.map(({ p, a, b }) => (/^[re]\//.test(p) ? p.slice(2) : /^[ca]\//.test(p) ? ((b ?? a) as { name?: string }).name || p.slice(2) : 'configurações')))].join(', ');
const storage = (() => {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
})();

export function StoreProvider({ children }: { children: ReactNode }) {
  /** abre os dados de `uid` para esta aba: termina uma exclusão interrompida, avalia e obtém o vínculo de gravação */
  const openFor = (uid: string | null) => {
    if (storage) {
      sweepRevoked(storage);
      // dados de versão anterior: o primeiro salvamento lhes dá uma revisão-base (null, se não houver), e "não se sabe"
      // passaria a dizer "nunca enviado". O indício de histórico é guardado antes
      if (readEnvelopeBase(readSafe(storage, STORAGE_KEY)) === undefined) keepProof(storage);
    }
    const r = openState(storage, true, uid);
    return { ...r, grant: storage && uid ? ensureGrant(storage, uid) : null };
  };
  const initial = useMemo(() => (CLOUD_CONFIGURED ? openFor(sessionUid(storage)) : { ...openState(storage, false), grant: null }), []);
  const [state, setStateRaw] = useState<AppState>(initial.state);
  const stateRef = useRef(state);
  const setState = (s: AppState) => {
    stateRef.current = s;
    setStateRaw(s);
  };
  const repairRef = useRef<RepairedField[]>(initial.repaired ?? []);
  const ownerRef = useRef<string | null | undefined>(initial.owner);
  const baseRef = useRef<number | null | undefined>(initial.base);
  const lockRef = useRef<Recovery | null>(initial.recovery);
  /** conta para a qual o estado em memória foi liberado */
  const viewer = useRef(sessionUid(storage));
  const vaultRef = useRef<Vault | null>(null);
  const grantRef = useRef<string | null>(initial.grant);
  /** `grant` já não é o gravado para `uid`? Sem vínculo obtido (sem espaço) ou com armazenamento ilegível não há como afirmar */
  const lost = (uid: string | null, grant: string | null) => {
    const now = storage && uid && grant ? grantNow(storage, uid) : undefined;
    return now !== undefined && now !== grant;
  };
  const revoked = useCallback(() => lost(viewer.current, grantRef.current), []);
  const [view, setView] = useState(0);
  const viewRef = useRef(0);
  const dirtyOnDisk = () => {
    const m = parse(storage && readSafe(storage, META_KEY));
    return !m || m.userId !== ownerRef.current || !!m.dirty;
  };
  const dirtyRef = useRef(dirtyOnDisk());
  const setDirty = useCallback((d: boolean) => void (dirtyRef.current = d), []);
  // ── pendências e concorrência entre abas ──
  const deltaRef = useRef<Change[] | undefined>(initial.trail?.delta);
  const flightRef = useRef<Flight | null>(initial.trail?.envio ?? null);
  /** última gravação de cada aba já incorporada à memória desta */
  const clock = useRef<Record<string, number>>(initial.trail?.relogio ?? {});
  /** alterações do usuário ainda não gravadas, e as gravadas que ainda não se viu incorporadas por outra aba */
  const unsaved = useRef<Change[]>([]);
  const written = useRef<Array<{ n: number; d: Change[] }>>([]);
  /** gravação desta aba a partir da qual `written` está completo */
  const since = useRef(0);
  /**
   * Resumo do que esta aba gravou ou adotou por último: diferente no disco = outra aba gravou depois. Só o resumo: o texto
   * pode ser de outra conta, e os dados dela nunca ficam na memória desta.
   */
  const stamp = () => {
    const t = storage && readSafe(storage, STORAGE_KEY);
    return t && `${t.length}:${checksum(t)}`;
  };
  const known = useRef<string | null>(stamp());
  const setDelta = useCallback((d: Change[] | undefined) => {
    if (deltaRef.current === d) return;
    deltaRef.current = d;
    setRepairVer((v) => v + 1);
  }, []);
  const setFlight = useCallback((f: Flight | null) => {
    if (flightRef.current === f) return;
    flightRef.current = f;
    setRepairVer((v) => v + 1);
  }, []);
  const pending = () => (deltaRef.current ? deltaRef.current.length > 0 : dirtyRef.current);
  /** último estado que se sabe estar gravado neste aparelho */
  const persisted = useRef<AppState | null>(initial.recovery ? null : initial.state);
  /** exatamente o que está gravado (null = não se sabe). Repetir a gravação do que se acabou de adotar de outra aba poderia
   * cair em cima de uma mais nova dela */
  const onDisk = useRef<unknown[] | null>(null);
  const inMemory = () => [stateRef.current, repairRef.current, ownerRef.current, baseRef.current, deltaRef.current, flightRef.current];
  const accepts = useCallback((uid: string) => !CLOUD_CONFIGURED || (viewer.current === uid && sessionUid(storage) === uid && !revoked()), [revoked]);
  const [recovery, setRecovery] = useState(initial.recovery);
  const [repairVer, setRepairVer] = useState(0);
  const setRepairs = useCallback((f: RepairedField[]) => {
    repairRef.current = f;
    setRepairVer((v) => v + 1);
  }, []);
  const setOwner = useCallback((uid: string | null) => {
    if (ownerRef.current === uid) return;
    ownerRef.current = uid;
    setRepairVer((v) => v + 1);
  }, []);
  const setBase = useCallback((rev: number | null) => {
    if (baseRef.current === rev) return;
    baseRef.current = rev;
    setRepairVer((v) => v + 1);
  }, []);
  /** desfazer restaura o estado JUNTO com a proteção daquele momento (nunca um estado reparado sem proteção) */
  const history = useRef<Array<{ s: AppState; r: RepairedField[]; d: Change[] }>>([]);
  const remoteState = useRef<AppState | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>(initial.warning ? [{ id: 1, text: initial.warning, tone: 'warn' }] : []);
  const [saved, setSaved] = useState(true);
  const seq = useRef(10);

  const notify = useCallback((text: string, tone: Toast['tone'] = 'info', undo = false) => {
    const id = ++seq.current;
    setToasts((t) => [...t.filter((x) => !x.undo || !undo).slice(-2), { id, text, tone, undo }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), undo ? 5000 : 6000);
  }, []);

  /** alteração autorizada: passa a valer como pendência no mesmo instante em que vale nos dados */
  const record = (d: Change[]) => {
    deltaRef.current &&= compose(deltaRef.current, d) ?? undefined; // não encaixa: a procedência deixa de ser conhecida
    unsaved.current = compose(unsaved.current, d) ?? [];
  };
  const dispatch = useCallback(
    (a: Action, label?: string, opts?: { remote?: string }) => {
      if (opts?.remote !== undefined ? !accepts(opts.remote) : view !== viewRef.current) return; // de outra conta, ou de uma tela que já não existe
      if (lockRef.current && !opts?.remote && !isVisual(a)) return notify('Alterações bloqueadas enquanto recuperamos sua grade.', 'warn');
      const prev = stateRef.current;
      const next = reduce(prev, a);
      if (next === prev) return;
      if (!opts?.remote) {
        // o que a ação produziu tem de ser exatamente o que ela pede (contract.ts): um defeito não pega carona numa edição
        const wrong = a.type === 'replace' && fingerprint(next) !== a.seal ? 'o conteúdo não é o que foi conferido' : breach(prev, a, next);
        if (wrong !== null) return notify(`Alteração não aplicada: ela mudaria dados além do pedido (${wrong.replace(/^\w\//, '')}). Seus dados não foram alterados.`, 'warn');
      }
      if (!opts?.remote && !isVisual(a)) {
        // toda alteração do usuário (formulários, importação, simulador, BOA) passa por aqui: nada inválido entra
        const issue = newIssue(prev, next);
        if (issue) return notify(`Alteração não aplicada. ${issue}`, 'warn');
      }
      const prevRepairs = repairRef.current;
      // autorização ÚNICA (persistence.ts): só decisão explícita sobre o campo identificado; importação/BOA mantêm a
      // proteção — a reconciliação seguinte comprova a nota da nuvem ou abre conflito explícito
      if (!opts?.remote) {
        const keep = repairsAfterUserAction(prevRepairs, a, prev);
        if (keep !== prevRepairs) setRepairs(keep);
      }
      if (opts?.remote || lockRef.current) {
        // dados vindos da nuvem/troca de conta/outra aba: "desfazer" nunca pode trazer de volta o estado anterior
        // (de outra conta, ou sem a nota restaurada) e reenviá-lo como alteração do usuário
        history.current = [];
        setCanUndo(false);
        remoteState.current = next;
      } else {
        dirtyRef.current = true;
        const d = diff(prev, next);
        record(d);
        history.current = [...history.current.slice(-29), { s: prev, r: prevRepairs, d }];
        setCanUndo(true);
      }
      setState(next);
      if (label) notify(label, 'info', true);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [notify, view],
  );

  const undo = useCallback(() => {
    if (lockRef.current) return;
    const prev = history.current.pop();
    if (!prev) return;
    setCanUndo(history.current.length > 0);
    // desfazer é o inverso exato da ação: nem o estado guardado nem o atual podem ter mudado por outro motivo
    const back = invert(prev.d);
    if (!sameChanges(diff(stateRef.current, prev.s), back)) return notify('Não foi possível desfazer com segurança. Nada foi alterado.', 'warn');
    record(back);
    // objeto novo: desfazer é uma alteração do usuário mesmo quando volta ao estado que veio da nuvem — com a mesma
    // referência, a sincronização o tomaria por "recebido da nuvem" e nunca enviaria o desfazer
    dirtyRef.current = true;
    setState({ ...prev.s });
    setRepairs(prev.r);
    setToasts((t) => t.filter((x) => !x.undo));
  }, [notify, setRepairs]);

  const endRecovery = useCallback(() => {
    lockRef.current = null;
    vaultRef.current = null;
    setRecovery(null);
    setRepairVer((v) => v + 1);
  }, []);
  /** troca TUDO o que está em memória pelo resultado de uma abertura; o histórico de desfazer nunca atravessa */
  const load = useCallback((r: Pick<OpenResult, 'state' | 'repaired' | 'owner' | 'base' | 'recovery' | 'trail'>, kept?: Change[]) => {
    lockRef.current = r.recovery;
    repairRef.current = r.repaired ?? [];
    ownerRef.current = r.owner;
    baseRef.current = r.base;
    history.current = [];
    remoteState.current = r.state;
    dirtyRef.current = dirtyOnDisk();
    persisted.current = r.recovery ? null : r.state;
    onDisk.current = null;
    deltaRef.current = r.trail?.delta;
    flightRef.current = r.trail?.envio ?? null;
    clock.current = r.trail?.relogio ?? {};
    unsaved.current = kept ?? [];
    written.current = [];
    since.current = clock.current[TAB] ?? 0;
    known.current = kept ? null : stamp(); // memória mais nova que o disco: a próxima gravação confere
    setView(++viewRef.current);
    setCanUndo(false);
    setToasts([]);
    setRecovery(r.recovery);
    setState(r.state);
    setRepairVer((v) => v + 1);
  }, []);
  /** o que está em memória, com o bastante para se saber depois o que contém e o que esta aba mudou */
  const mine = (): Pending & { trail: Trail } => {
    const n = clock.current[TAB] ?? 0;
    const left = unsaved.current.length ? [{ n: n + 1, d: unsaved.current }] : [];
    return {
      state: stateRef.current,
      revision: baseRef.current ?? null,
      repairs: repairRef.current,
      trail: { delta: deltaRef.current, envio: flightRef.current, relogio: { ...clock.current, ...(left.length ? { [TAB]: n + 1 } : {}) }, aba: TAB },
      made: { since: since.current, items: [...written.current, ...left] },
    };
  };
  const seal = useCallback(() => {
    if (!CLOUD_CONFIGURED) return;
    const dead = revoked(); // anteriores a uma exclusão: não ficam guardados nem em memória
    viewer.current = null;
    if (lockRef.current?.reason === 'sem-acesso') return;
    // só o que NÃO está gravado no aparelho fica em memória: o gravado pode ser atualizado por outra aba enquanto isso
    const stored = persisted.current === stateRef.current && !!storage && !heldByOther(storage, ownerRef.current);
    if (!dead && !lockRef.current && ownerRef.current && !stored) vaultRef.current = { owner: ownerRef.current, state: stateRef.current, repairs: repairRef.current, base: baseRef.current, grant: grantRef.current, trail: { ...mine().trail, ultima: unsaved.current }, made: mine().made };
    TAB = newTab();
    const seed = buildInitialState();
    load({ state: { ...seed, settings: { ...seed.settings, theme: stateRef.current.settings.theme } }, owner: ownerRef.current, recovery: { reason: 'sem-acesso' } });
  }, [load, revoked]);
  const openHere = (uid: string) => {
    const r = openFor(uid);
    grantRef.current = r.grant;
    load(r);
  };
  const unseal = useCallback(
    (uid: string) => {
      if (!CLOUD_CONFIGURED || viewer.current === uid) return;
      viewer.current = uid;
      const v = vaultRef.current;
      if (v?.owner === uid) {
        vaultRef.current = null;
        if (lost(uid, v.grant)) return openHere(uid);
        grantRef.current = v.grant;
        return load({ state: v.state, repaired: v.repairs, owner: v.owner, base: v.base, recovery: null, trail: v.trail }, v.trail.ultima);
      }
      openHere(uid);
    },
    [load], // eslint-disable-line react-hooks/exhaustive-deps
  );

  /**
   * Os dados gravados agora são de outra conta (outra aba entrou nela). Esta aba não grava por cima nem continua mostrando
   * os seus: guarda o que ainda não foi enviado, sai da memória e reabre, onde a sessão ATUAL decide o que se vê.
   */
  const standDown = useCallback(() => {
    if (revoked()) {
      // "sair e apagar" em outra aba: descarta, desfaz o que esta possa ter gravado no meio da exclusão e reabre
      const mine = { uid: viewer.current!, grant: grantRef.current! };
      seal();
      sweepRevoked(storage!, mine);
      return window.location.reload();
    }
    const uid = ownerRef.current;
    const owes = !lockRef.current && pending() && uid;
    // sem vínculo (aparelho sem espaço nem para ele) não há como saber se houve exclusão: as pendências ficam só em memória
    // sempre guarda, mesmo que os dados gravados agora já contenham tudo: outra aba pode estar prestes a trocá-los. A cópia nunca
    // ocupa o lugar de uma mais nova, e a repetida sai em `collect`. Só sem espaço basta já estar gravado: quem troca de conta guarda antes
    const stored = () => {
      const disk = readStored(storage!);
      return !!disk && disk.owner === uid && covers(disk, mine());
    };
    const kept = !owes || (!!storage && !!grantRef.current && (writeStash(storage, uid, mine(), true) || stored()));
    seal();
    if (kept) window.location.reload(); // sem espaço para guardar: fica fechada, com as pendências só em memória (`vault`)
  }, [revoked, seal]);

  /** troca a memória por um estado que já inclui o que veio de fora */
  const adopt = (state: AppState, extra: Change[], clash: Change[]) => {
    if (!sameContent(state, stateRef.current)) dispatch({ type: 'replace', state }, undefined, { remote: viewer.current ?? '' });
    if (extra.length) {
      remoteState.current = null; // há algo desta aba por enviar: não é um estado que veio pronto de fora
      dirtyRef.current = true;
    }
    if (clash.length) notify(`Duas abas alteraram ao mesmo tempo: ${inWords(clash)}. Ficou a alteração da outra aba; confira e refaça a sua, se precisar.`, 'warn');
  };
  /**
   * CONCORRÊNCIA ENTRE ABAS. O navegador não oferece "ler, conferir e gravar" numa operação só, então a garantia não vem de
   * uma trava, mas de reconhecer depois o que cada texto contém (`relogio`): o que esta aba gravou e o disco não contém é
   * reaplicado sobre ele. Registros diferentes somam; no mesmo registro fica o que já está gravado, e o usuário é avisado.
   * O evento de armazenamento só avisa; quem decide é `openState`, com o que está gravado AGORA.
   */
  const takeDisk = () => {
    if (!storage) return;
    const r = openState(storage, CLOUD_CONFIGURED, CLOUD_CONFIGURED ? viewer.current : undefined);
    if (r.recovery || r.source !== 'storage') return; // ilegível, suspeito ou sem dono: esta aba segue com os dados dela
    const text = effectiveEnvelope(storage)!.text;
    known.current = stamp();
    const trail = r.trail ?? {};
    const seen = trail.relogio?.[TAB] ?? 0;
    const own = [...written.current.filter((w) => w.n > seen).map((w) => w.d), unsaved.current].reduce((x, y) => compose(x, y) ?? y, [] as Change[]);
    const m = rebase(r.state, own);
    // a revisão-base acompanha os dados gravados (mesmo quando só ela mudou)
    const b = readEnvelopeBase(text);
    if (b !== undefined) baseRef.current = b;
    if (r.owner !== undefined) ownerRef.current = r.owner;
    deltaRef.current = trail.delta && (compose(trail.delta, m.applied) ?? undefined);
    flightRef.current = trail.envio ?? null;
    for (const [t, n] of Object.entries(trail.relogio ?? {})) clock.current[t] = Math.max(clock.current[t] ?? 0, n);
    written.current = [];
    since.current = seen;
    unsaved.current = m.applied;
    // envelope de versão anterior (sem os campos novos) nunca remove a proteção desta aba
    const theirs = envelopeHasRepairField(text) ? (r.repaired ?? []) : mergeRepairs(repairRef.current, r.repaired ?? []);
    adopt(m.state, m.applied, m.clash);
    if (JSON.stringify(theirs) !== JSON.stringify(repairRef.current)) setRepairs(theirs); // a proteção acompanha os dados adotados
    dirtyRef.current = m.applied.length > 0 || dirtyOnDisk();
    setRepairVer((v) => v + 1); // a pendência pode ter mudado mesmo com o conteúdo igual: quem sincroniza precisa saber
    if (m.applied.length) return; // falta gravar o que é desta aba
    // envelope completo e aproveitado sem reparo: o que fica em memória é o que está gravado
    if (b === undefined || !envelopeHasRepairField(text) || r.warning || r.owner !== ownerRef.current) return;
    persisted.current = stateRef.current;
    onDisk.current = inMemory();
  };
  const changedOutside = () => {
    const now = stamp();
    return !!now && now !== known.current;
  };
  /** grava dados, proteção, dono, revisão e pendências num texto só, sempre sobre o que se sabe estar gravado */
  const persist = (): boolean => {
    if (changedOutside()) takeDisk();
    const n = (clock.current[TAB] ?? 0) + 1;
    const ticks = Object.entries(clock.current).slice(-40); // abas fechadas há muito não gravam mais
    const d = unsaved.current;
    const trail: Trail = { delta: deltaRef.current, envio: flightRef.current, relogio: { ...Object.fromEntries(ticks), [TAB]: n }, aba: TAB, ultima: d };
    const ok = saveState(storage, stateRef.current, repairRef.current, ownerRef.current, baseRef.current, trail);
    if (!ok) return (onDisk.current = null), false;
    clock.current[TAB] = n;
    known.current = stamp();
    if (d.length) {
      if (written.current.length > 48) since.current = written.current.shift()!.n;
      written.current = [...written.current, { n, d }];
    }
    unsaved.current = [];
    persisted.current = stateRef.current;
    onDisk.current = inMemory();
    return true;
  };
  /** outra aba gravou `text` e alguém passou por cima sem ter visto: o que ela mudou volta, mesmo que já esteja fechada */
  const rescue = (text: string | null) => {
    const t = readTrail(text);
    if (!text || !t.aba || t.aba === TAB || !t.ultima?.length || !t.relogio || lockRef.current) return;
    if ((clock.current[t.aba] ?? 0) >= t.relogio[t.aba] || readEnvelopeOwner(text) !== ownerRef.current || (storage && revokedText(storage, text))) return;
    clock.current[t.aba] = t.relogio[t.aba];
    const m = rebase(stateRef.current, t.ultima);
    deltaRef.current &&= compose(deltaRef.current, m.applied) ?? undefined;
    unsaved.current = compose(unsaved.current, m.applied) ?? unsaved.current;
    adopt(m.state, m.applied, m.clash);
    if (m.applied.length) setRepairVer((v) => v + 1);
  };
  const settle = useCallback(() => {
    if (lockRef.current) return true;
    if (changedOutside()) takeDisk();
    return (onDisk.current && inMemory().every((x, i) => x === onDisk.current![i])) || persist();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- só referências
  const overwrite = useCallback((s: AppState, repairs: RepairedField[], owner: string, base: number | null, trail: Trail) => {
    const n = (clock.current[TAB] ?? 0) + 1;
    const t: Trail = { envio: null, ...trail, relogio: { ...(trail.relogio ?? readTrail(storage && readSafe(storage, STORAGE_KEY)).relogio), [TAB]: n }, aba: TAB, ultima: [] };
    if (!saveState(storage, s, repairs, owner, base, t)) return false;
    clock.current = t.relogio!;
    known.current = stamp();
    unsaved.current = [];
    written.current = [];
    since.current = n;
    deltaRef.current = t.delta;
    flightRef.current = t.envio ?? null;
    return true;
  }, []);

  const stashes = () => (storage && viewer.current && !lockRef.current && ownerRef.current === viewer.current && accepts(viewer.current) ? readStashes(storage, viewer.current) : []);
  const collect = useCallback((answer?: { id: string; theirs: string[] }): Dispute | null => {
    for (const y of stashes()) {
      const f = fold({ state: stateRef.current, delta: deltaRef.current, relogio: clock.current }, y);
      const id = checksum(JSON.stringify([y.key, f]));
      if (f.clash.length && answer?.id !== id) return { id, items: f.clash.map(describe) };
      const extra = [...f.applied, ...f.clash.filter((c) => answer!.theirs.includes(c.p))];
      if (!covers({ ...mine(), trail: { relogio: clock.current } }, y)) {
        if (!flightRef.current && y.revision === (baseRef.current ?? null)) flightRef.current = y.trail.envio ?? null;
        if (y.repairs.length) setRepairs(mergeRepairs(repairRef.current, y.repairs));
      }
      record(extra);
      for (const [t, n] of Object.entries(y.trail.relogio ?? {})) clock.current[t] = Math.max(clock.current[t] ?? 0, n);
      adopt(extra.length ? apply(stateRef.current, extra) : stateRef.current, extra, []);
      setRepairVer((v) => v + 1);
      onDisk.current = null; // o relógio mudou: precisa ir para o disco antes de a versão guardada sair
      if (!settle()) return null; // sem espaço: ela fica, e já consta como incluída
      storage!.removeItem(y.key);
    }
    return null;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- só referências

  // salvamento automático: estado, proteção, dono e revisão numa única escrita (falha → o envelope anterior, íntegro,
  // permanece). Com recuperação pendente nada é gravado: um estado provisório nunca substitui o que está no aparelho.
  useEffect(() => {
    if (lockRef.current) return;
    if (CLOUD_CONFIGURED && storage) {
      // o aviso de outra aba pode ainda não ter chegado: confere o que está gravado antes de escrever por cima
      if (revoked() || heldByOther(storage, ownerRef.current)) return standDown();
      if (!sessionUid(storage) && !effectiveEnvelope(storage)) return; // "sair e apagar" em outra aba: não recria o que foi apagado
    }
    if (onDisk.current && inMemory().every((x, i) => x === onDisk.current![i])) return;
    setSaved(persist());
    if (revoked()) return standDown(); // excluídos durante a própria gravação
  }, [state, repairVer]);

  /** confere de quem é o aparelho agora e adota o que outra aba gravou. false = esta aba cedeu o lugar ou não pode adotar */
  const adoptDisk = useCallback((): boolean => {
    if (!storage) return false;
    if (revoked() || (CLOUD_CONFIGURED && viewer.current && (sessionUid(storage) ?? viewer.current) !== viewer.current)) return standDown(), false;
    if (lockRef.current) return false; // só a leitura da nuvem encerra a recuperação desta aba
    if (CLOUD_CONFIGURED && heldByOther(storage, viewer.current)) return standDown(), false;
    if (changedOutside()) takeDisk();
    return true;
  }, [revoked, standDown]); // eslint-disable-line react-hooks/exhaustive-deps -- só referências
  useEffect(() => {
    if (!storage) return;
    const h = (e: StorageEvent) => {
      if (e.storageArea !== localStorage) return;
      if ((e.key === null || e.key.startsWith(GRANT_PREFIX)) && revoked()) return standDown();
      if (e.key !== STORAGE_KEY) return;
      if (revoked()) return standDown();
      if (localStorage.getItem(STORAGE_KEY) === null) return window.location.reload(); // apagados em outra aba
      if (adoptDisk()) rescue(e.newValue);
    };
    // aba que ficou congelada (celular, voltar do histórico) pode não ter recebido os avisos: confere ao reaparecer
    const back = () => {
      if (document.visibilityState === 'visible') adoptDisk();
    };
    window.addEventListener('storage', h);
    window.addEventListener('pageshow', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      window.removeEventListener('storage', h);
      window.removeEventListener('pageshow', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, [adoptDisk, revoked, standDown]);

  // tema
  const [systemDark, setSystemDark] = useState(() => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    const h = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', h);
    return () => mq.removeEventListener('change', h);
  }, []);
  const dark = state.settings.theme === 'dark' || (state.settings.theme === 'system' && systemDark);
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', dark);
    root.style.backgroundColor = dark ? '#11061f' : '#faf7fd';
    root.style.colorScheme = dark ? 'dark' : 'light';
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', dark ? '#1c0f2e' : '#ffffff') /* = superfície do cabeçalho */);
  }, [dark]);
  // preferência de tema em chave própria, lida pelo index.html antes da 1ª pintura
  useEffect(() => {
    try {
      localStorage.setItem(THEME_KEY, state.settings.theme);
    } catch {
      /* ignore */
    }
  }, [state.settings.theme]);

  // Ctrl/Cmd+Z
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undo();
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [undo]);

  const latest = useCallback(() => stateRef.current, []);
  const value: Store = {
    remoteState,
    latest,
    recovery,
    locked: useCallback(() => lockRef.current, []),
    endRecovery,
    seal,
    unseal,
    standDown,
    revoked,
    accepts,
    view,
    setDirty,
    delta: useCallback(() => deltaRef.current, []),
    setDelta,
    flight: useCallback(() => flightRef.current, []),
    setFlight,
    settle,
    overwrite,
    collect,
    parked: () => stashes().length > 0,
    viewer: useCallback(() => viewer.current, []),
    vault: useCallback(() => (vaultRef.current && lost(vaultRef.current.owner, vaultRef.current.grant) ? null : vaultRef.current), []),
    base: useCallback(() => baseRef.current, []),
    setBase,
    repairs: useCallback(() => repairRef.current, []),
    setRepairs,
    owner: useCallback(() => ownerRef.current, []),
    setOwner,
    state,
    dispatch,
    undo,
    canUndo,
    toasts,
    notify: (t, tone) => notify(t, tone),
    dismiss: (id) => setToasts((t) => t.filter((x) => x.id !== id)),
    saved,
    dark,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore() {
  const s = useContext(Ctx);
  if (!s) throw new Error('StoreProvider ausente');
  return s;
}
