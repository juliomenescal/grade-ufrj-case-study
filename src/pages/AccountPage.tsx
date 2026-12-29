import { ICONE_OFICIAL as LOGO } from '../ui/brand';
import { Cloud, CloudOff, GitCompareArrows, History, Lock, LogOut, RefreshCw, ShieldCheck, Smartphone } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useCloud, type CloudStatus } from '../sync/CloudSync';
import type { Dispute } from '../state/store';
import { Btn, Card, cx, Field, inputCls, Modal } from '../ui/kit';

export const STATUS_LABEL: Record<CloudStatus, string> = {
  desativada: 'Demonstração · dados fictícios',
  desconectado: 'Desconectado',
  sincronizando: 'Sincronizando…',
  sincronizado: 'Sincronizado',
  pendente: 'Alterações pendentes',
  offline: 'Offline — será enviado depois',
  conflito: 'Conflito — escolha uma versão',
  suspenso: 'Envio suspenso',
  erro: 'Erro de sincronização',
};

/** Tela de entrada (tela cheia antes do app e, sem nuvem configurada, dentro de "Conta"). */
export function LoginScreen() {
  const cloud = useCloud();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  return (
      <div className="scroll-thin flex h-full items-start justify-center overflow-y-auto px-4 py-8 sm:items-center">
        <div className="w-full max-w-sm">
          <div className="mb-6 text-center">
            <img src={LOGO} alt="Grade UFRJ" width={96} height={96} className="mx-auto mb-3 size-24 rounded-[24px] shadow-lg" />
            <h1 className="text-2xl font-semibold tracking-tight">
              Grade <span className="text-primary-brand">UFRJ</span>
            </h1>
            <p className="muted text-sm">Engenharia Eletrônica e de Computação</p>
          </div>
          <div className="surface shadow-card rounded-2xl p-5">
            {!cloud.configured ? (
              <p className="muted text-sm">
                A sincronização ainda não foi configurada neste build (variáveis <code>VITE_SUPABASE_URL</code> e <code>VITE_SUPABASE_PUBLISHABLE_KEY</code>). Seus dados continuam salvos neste dispositivo e podem ser transferidos por backup.
              </p>
            ) : (
              <form
                className="space-y-3"
                onSubmit={async (e) => {
                  e.preventDefault();
                  setLoading(true);
                  setErr(await cloud.signIn(email.trim(), password));
                  setLoading(false);
                }}
              >
                <h2 className="font-semibold">Entrar</h2>
                <Field label="E-mail">
                  <input className={inputCls} type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
                </Field>
                <Field label="Senha">
                  <input className={inputCls} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
                </Field>
                {err && <p role="alert" className="rounded-lg bg-[var(--st-failed-bg)] px-3 py-2 text-sm text-[var(--st-failed-text)]">{err}</p>}
                <Btn variant="primary" type="submit" className="w-full" disabled={loading}>
                  {loading ? 'Entrando…' : 'Entrar'}
                </Btn>
                <p className="muted text-[11px] leading-snug">Use a mesma conta do Supabase compartilhado. Não há cadastro por aqui. Depois de entrar, o app também funciona offline neste aparelho.</p>
              </form>
            )}
          </div>
        </div>
      </div>
  );
}

/** falha de rede chega com o texto técnico do navegador (varia em cada um) */
const plain = (m: string | null) => (m && /fetch|load failed|network/i.test(m) ? 'A nuvem não respondeu.' : m);

/** espera sem resposta por tempo demais: explica e oferece nova tentativa (um único temporizador por tentativa) */
function useSlow(waiting: boolean) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!waiting) return;
    const t = window.setTimeout(() => setSlow(true), 10_000);
    return () => window.clearTimeout(t);
  }, [waiting]);
  return slow;
}

/** Aparelho autenticado sem dados confiáveis: aguarda a nuvem com um indicador discreto (nunca uma grade vazia). */
export function LoadingScreen() {
  const cloud = useCloud();
  const failed = cloud.status === 'erro' || cloud.status === 'offline';
  const slow = useSlow(!failed);
  return (
    <div className="grid h-dvh place-items-center px-6 text-center" role="status" aria-live="polite">
      <div className="w-full max-w-xs">
        <img src={LOGO} alt="" width={72} height={72} className="mx-auto mb-4 size-[72px] rounded-[20px] shadow-lg" />
        {failed ? (
          <>
            <p className="font-semibold">Não foi possível carregar seus dados</p>
            {cloud.recovering && <p className="mt-1 text-sm">Não foi possível recuperar seus dados acadêmicos neste momento. Para protegê-los, as alterações permanecem bloqueadas.</p>}
            <p className="muted mt-1 text-sm">{cloud.status === 'offline' ? (cloud.recovering ? 'Sem conexão. Tente novamente quando ela voltar.' : 'Sem conexão. Conecte-se à internet para trazer seu histórico da nuvem.') : (plain(cloud.message) ?? 'Tente novamente em instantes.')}</p>
            <div className="mt-4 flex justify-center gap-2">
              <Btn variant="primary" onClick={() => void cloud.syncNow()}>
                <RefreshCw className="size-4" /> Tentar novamente
              </Btn>
              <Btn variant="ghost" onClick={() => void cloud.signOut(false)}>
                Sair
              </Btn>
            </div>
          </>
        ) : (
          <>
            <RefreshCw className="mx-auto size-5 animate-spin text-[var(--primary-text)] motion-reduce:animate-none" aria-hidden />
            <p className="muted mt-2 text-sm">{cloud.recovering ? 'Recuperando sua grade da nuvem…' : 'Carregando seus dados…'}</p>
            {slow && (
              <>
                <p className="muted mt-3 text-sm">Está demorando mais que o normal. Nada foi alterado.</p>
                <Btn className="mt-3" onClick={() => void cloud.syncNow()}>
                  <RefreshCw className="size-4" /> Tentar novamente
                </Btn>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** Recuperação pendente com cópia confiável na tela: consulta liberada, alterações bloqueadas. */
export function ReadOnlyBanner() {
  const cloud = useCloud();
  if (!cloud.readOnly) return null;
  const busy = cloud.status === 'sincronizando';
  const when = new Date(cloud.readOnly.savedAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  return (
    <div data-testid="somente-leitura" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-[var(--st-progress-border)] bg-[var(--st-progress-bg)] px-4 py-2 text-[13px] leading-snug text-[var(--st-progress-fg)] lg:pl-6 lg:pr-20">
      <Lock className="size-4 shrink-0" aria-hidden />
      <p role="status" className="min-w-0 flex-1 basis-56">
        <b className="font-semibold">Somente consulta.</b> Esta é a cópia de {when}. As alterações estão bloqueadas enquanto recuperamos e verificamos sua grade.{' '}
        {busy ? 'Recuperando…' : cloud.status === 'offline' ? 'Sem conexão.' : cloud.status === 'erro' ? (plain(cloud.message) ?? 'Não foi possível recuperar agora.') : ''}
      </p>
      <Btn onClick={() => void cloud.syncNow()} disabled={busy}>
        <RefreshCw className={cx('size-4', busy && 'animate-spin motion-reduce:animate-none')} aria-hidden /> Tentar novamente
      </Btn>
    </div>
  );
}

/** Status da conta e da sincronização. */
export function AccountPage() {
  const cloud = useCloud();
  const [leaving, setLeaving] = useState(false);

  if (!cloud.email) {
    if (!cloud.configured) return <LoginScreen />;
    return <p className="muted p-6 text-center text-sm">Conectando à sua conta…</p>;
  }

  const tone =
    cloud.status === 'sincronizado'
      ? 'bg-[var(--st-approved-bg)] text-[var(--st-approved-text)]'
      : cloud.status === 'erro' || cloud.status === 'conflito'
        ? 'bg-[var(--st-failed-bg)] text-[var(--st-failed-text)]'
        : cloud.status === 'offline' || cloud.status === 'pendente' || cloud.status === 'suspenso'
          ? 'bg-[var(--st-progress-bg)] text-[var(--st-progress-text)]'
          : 'bg-[var(--primary-muted)] text-[var(--primary-text)]';
  return (
    <div className="scroll-thin h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-5 px-4 py-4 lg:px-6 lg:py-6">
        <h1 className="text-2xl font-semibold tracking-tight">Conta e sincronização</h1>
        <Card spot>
          <div className="flex items-center gap-3">
            <div className={cx('grid size-12 shrink-0 place-items-center rounded-xl', tone)}>
              {cloud.status === 'offline' || cloud.status === 'erro' || cloud.status === 'suspenso' ? <CloudOff className="size-5" /> : <Cloud className="size-5" />}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-lg font-semibold leading-tight tracking-tight">{STATUS_LABEL[cloud.status]}</div>
              {cloud.message && <div className={cx('mt-0.5 text-sm', cloud.status === 'suspenso' ? 'muted' : 'text-[var(--st-failed-text)]')}>{cloud.message}</div>}
            </div>
          </div>
          <dl className="mt-4 grid gap-x-6 gap-y-3 border-t hairline pt-4 text-sm sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="muted text-xs">Conta</dt>
              <dd className="font-medium [overflow-wrap:anywhere]">{cloud.email}</dd>
            </div>
            <div>
              <dt className="muted text-xs">Última sincronização</dt>
              <dd className="tabular font-medium">{cloud.lastSyncedAt ? new Date(cloud.lastSyncedAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : 'Ainda não sincronizado neste aparelho'}</dd>
            </div>
          </dl>
          <div className="mt-4 flex flex-wrap gap-2">
            <Btn onClick={() => void cloud.syncNow()}>
              <RefreshCw className="size-4" /> Sincronizar agora
            </Btn>
            <Btn variant="ghost" onClick={() => setLeaving(true)}>
              <LogOut className="size-4" /> Sair
            </Btn>
          </div>
        </Card>
        <Modal
          open={leaving}
          onClose={() => setLeaving(false)}
          title="Sair da conta"
          footer={
            <>
              <Btn variant="ghost" onClick={() => void cloud.signOut(false)}>
                Sair e manter neste aparelho
              </Btn>
              {/* com recuperação pendente, o que está neste aparelho pode ser necessário para ela */}
              {!cloud.readOnly && (
                <Btn variant="danger" onClick={() => void cloud.signOut(true)}>
                  Sair e apagar deste aparelho
                </Btn>
              )}
            </>
          }
        >
          {cloud.readOnly ? (
            <p className="text-sm">A recuperação da sua grade ainda não terminou, por isso os dados deste aparelho serão mantidos.</p>
          ) : (
            <div className="space-y-2 text-sm">
              <p>
                Em aparelho compartilhado, escolha <b>apagar</b>: o histórico acadêmico desta conta some deste navegador{cloud.status === 'suspenso' ? '' : ' (o que já foi sincronizado continua na nuvem)'}. Em aparelho pessoal, você pode manter os dados para uso offline.
              </p>
              {cloud.status === 'suspenso' && <p className="text-[var(--st-failed-text)]">A nuvem não está entregando os dados desta conta: a cópia deste aparelho pode ser a única. Exporte um backup antes de apagar.</p>}
              {cloud.pending && <p className="text-[var(--st-failed-text)]">Há alterações ainda não enviadas à nuvem — apagar agora as perderá. Use “Sincronizar agora” antes, ou exporte um backup.</p>}
              <p className="muted">
                Ao apagar, fica neste navegador só um registro técnico mínimo: o identificador interno da conta e o número da última versão confirmada pela nuvem, quando conhecido. Ele não contém dados acadêmicos, não permite recuperá-los nem entrar na conta, e serve exclusivamente para proteger a integridade dos seus dados.
              </p>
            </div>
          )}
        </Modal>
        <Card spot title="Como funciona">
          <ul className="space-y-3 text-sm leading-relaxed">
            <li className="flex gap-2.5">
              <Smartphone className="mt-0.5 size-4 shrink-0 text-[var(--primary-text)]" aria-hidden />
              <span>Toda alteração é salva primeiro neste dispositivo e enviada à nuvem em seguida, ou quando a conexão voltar.</span>
            </li>
            <li className="flex gap-2.5">
              <GitCompareArrows className="mt-0.5 size-4 shrink-0 text-[var(--primary-text)]" aria-hidden />
              <span>Se dois dispositivos alterarem os dados ao mesmo tempo, você escolhe qual versão manter. Nada é sobrescrito em silêncio.</span>
            </li>
            <li className="flex gap-2.5">
              <History className="mt-0.5 size-4 shrink-0 text-[var(--primary-text)]" aria-hidden />
              <span>A nuvem mantém as 30 versões anteriores para recuperação.</span>
            </li>
            <li className="flex gap-2.5">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-[var(--primary-text)]" aria-hidden />
              <span>Seus dados ficam em uma área isolada, visível apenas para a sua conta.</span>
            </li>
          </ul>
        </Card>
      </div>
    </div>
  );
}

/** o que uma substituição tira ou troca, para a escolha ser consciente. Nada a perder → nada aparece */
export function Losses({ items, lead }: { items: string[]; lead: string }) {
  if (!items.length) return null;
  const shown = items.slice(0, 8);
  return (
    <p className="mt-2 text-sm [overflow-wrap:anywhere]">
      <b className="font-semibold">{lead}</b> {shown.join('; ')}
      {items.length > shown.length ? ` e mais ${items.length - shown.length}` : ''}.
    </p>
  );
}

/** duas abas deste aparelho mudaram a mesma informação: cada item tem a sua escolha, e nenhuma vem marcada */
function TabsDialog({ tabs, busy }: { tabs: Dispute; busy: boolean }) {
  const cloud = useCloud();
  const [picks, setPicks] = useState<Record<string, 'aqui' | 'outra'>>({});
  const one = tabs.items.length === 1;
  return (
    <Modal
      open
      onClose={() => undefined}
      title="Alterações diferentes em duas abas"
      footer={
        one ? (
          <>
            <Btn disabled={busy} onClick={() => void cloud.resolveTabs([tabs.items[0].p])}>
              Usar a da outra aba
            </Btn>
            <Btn variant="primary" disabled={busy} onClick={() => void cloud.resolveTabs([])}>
              Manter a que está aqui
            </Btn>
          </>
        ) : (
          <Btn variant="primary" disabled={busy || tabs.items.some((i) => !picks[i.p])} onClick={() => void cloud.resolveTabs(tabs.items.filter((i) => picks[i.p] === 'outra').map((i) => i.p))}>
            Aplicar escolhas
          </Btn>
        )
      }
    >
      <p className="text-sm">Este aparelho guardou alterações feitas em duas abas do app. Escolha qual vale{one ? '' : ' em cada item'}. As outras alterações das duas são mantidas, e nada é enviado à nuvem antes da escolha.</p>
      <ul className="mt-2 space-y-2 text-sm [overflow-wrap:anywhere]">
        {tabs.items.map((i) => (
          <li key={i.p}>
            <b className="font-semibold">{i.name}</b>
            {one ? (
              <>
                {' '}
                — aqui: {i.here}; na outra aba: {i.there}.
              </>
            ) : (
              <span role="radiogroup" aria-label={i.name} className="mt-1 block space-y-1">
                {(['aqui', 'outra'] as const).map((k) => (
                  <label key={k} className="flex items-center gap-2 pointer-coarse:min-h-11">
                    <input type="radio" className="shrink-0 accent-[var(--primary)]" name={i.p} checked={picks[i.p] === k} onChange={() => setPicks({ ...picks, [i.p]: k })} />
                    {k === 'aqui' ? `Aqui: ${i.here}` : `Na outra aba: ${i.there}`}
                  </label>
                ))}
              </span>
            )}
          </li>
        ))}
      </ul>
    </Modal>
  );
}

/** Diálogo global de conflito de sincronização. */
export function ConflictDialog() {
  const cloud = useCloud();
  const q = cloud.conflict;
  if (!q) return null;
  const busy = cloud.status === 'sincronizando';
  if (q.tabs) return <TabsDialog key={q.tabs.id} tabs={q.tabs} busy={busy} />;
  // dados deste aparelho sem conta registrada: a pergunta é de quem são, e nada deles é mostrado
  const whose = q.lock === 'sem-dono';
  return (
    <Modal
      open
      onClose={() => undefined}
      title={q.remoteRevision === null ? 'De quem são os dados deste aparelho?' : 'Versões diferentes encontradas'}
      footer={
        <>
          <Btn disabled={busy} onClick={() => void cloud.resolve('nuvem')}>
            {q.remoteRevision === null ? 'Não são meus' : 'Usar a versão da nuvem'}
          </Btn>
          <Btn variant="primary" disabled={busy} onClick={() => void cloud.resolve('dispositivo')}>
            {q.remoteRevision === null ? 'São meus' : 'Manter este dispositivo'}
          </Btn>
        </>
      }
    >
      <p className="text-sm">
        {q.remoteRevision === null ? (
          'Este aparelho tem um histórico acadêmico sem nenhuma conta registrada, e a sua conta ainda não tem dados na nuvem. Se ele for seu, passa a ser desta conta e é enviado. Se não for, fica guardado à parte neste navegador e a sua grade começa vazia.'
        ) : (
          <>
            A nuvem tem uma versão salva em {new Date(q.remoteSavedAt ?? '').toLocaleString('pt-BR')} (revisão {q.remoteRevision}) e {whose ? 'este dispositivo tem um histórico sem nenhuma conta registrada' : 'este dispositivo tem alterações não enviadas'}. Escolha qual manter. Se escolher a nuvem, a cópia local atual fica preservada como backup no navegador; a versão substituída na nuvem fica no histórico.
          </>
        )}
      </p>
      {q.legacy && <p className="mt-2 text-sm">As alterações deste dispositivo vêm de uma versão anterior do app, que não registrava o que mudava. Confira antes de enviar.</p>}
      <Losses items={q.lost} lead="Manter este dispositivo remove ou troca na nuvem:" />
      <Losses items={q.added} lead="Manter este dispositivo acrescenta ou atualiza na nuvem:" />
    </Modal>
  );
}
