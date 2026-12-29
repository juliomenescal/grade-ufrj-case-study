import { Activity, CalendarRange, Cloud, GraduationCap, Layers, LayoutGrid, Settings, Undo2, CloudOff, X } from 'lucide-react';
import { AccountPage, ConflictDialog, LoadingScreen, LoginScreen, ReadOnlyBanner, STATUS_LABEL } from './pages/AccountPage';
import { useCloud } from './sync/CloudSync';
import { DEMO } from './sync/config';
import { useEffect, useState } from 'react';
import { CourseDetail } from './components/CourseDetail';
import { DrawerSheet } from './components/DrawerSheet';
import { ActivitiesPage } from './pages/ActivitiesPage';
import { ElectivesPage } from './pages/ElectivesPage';
import { GridPage } from './pages/GridPage';
import { PlanningPage } from './pages/PlanningPage';
import { ProgressPage } from './pages/ProgressPage';
import { SettingsPage } from './pages/SettingsPage';
import { Sidebar } from './components/Sidebar';
import { useUiActions } from './state/ui';
import { useStore } from './state/store';
import { cx } from './ui/kit';
import { ThemeToggle } from './components/ThemeToggle';
import { ICONE_INTERNO } from './ui/brand';


const ROUTES = [
  { id: 'grade', label: 'Minha Grade', short: 'Grade', icon: LayoutGrid },
  { id: 'planejamento', label: 'Planejamento', short: 'Planejar', icon: CalendarRange },
  { id: 'eletivas', label: 'Eletivas', short: 'Eletivas', icon: Layers },
  { id: 'atividades', label: 'Atividades Complementares', short: 'ACE', icon: Activity },
  { id: 'progresso', label: 'Meu Progresso', short: 'Progresso', icon: GraduationCap },
  { id: 'conta', label: 'Conta e nuvem', short: 'Conta', icon: Cloud },
  { id: 'config', label: 'Configurações', short: 'Ajustes', icon: Settings },
] as const;
type Route = (typeof ROUTES)[number]['id'];

const readRoute = (): Route => {
  const h = window.location.hash.replace('#/', '').replace('#', '') as Route;
  return ROUTES.some((r) => r.id === h) ? h : 'grade';
};

export default function App() {
  const [route, setRoute] = useState<Route>(readRoute);
  const { toasts, dismiss, undo, canUndo } = useStore();
  const { select, openDrawer } = useUiActions();
  const cloud = useCloud();
  useEffect(() => {
    const h = () => {
      setRoute(readRoute());
      select(null);
      openDrawer(null);
    };
    window.addEventListener('hashchange', h);
    h(); // navegação feita entre a montagem (as telas são remontadas na troca de conta) e este registro
    return () => window.removeEventListener('hashchange', h);
  }, [select, openDrawer]);
  const go = (r: Route) => {
    window.location.hash = `/${r}`;
    setRoute(r);
    select(null);
    openDrawer(null);
  };

  // porta de entrada: sem sessão → login; aparelho novo → aguarda a nuvem (nunca uma grade vazia como progresso real)
  if (cloud.gate === 'login')
    return (
      <div className="h-dvh" style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}>
        <LoginScreen />
      </div>
    );
  // sem dados liberados nada acadêmico é montado; o conflito aqui é sobre dados sem dono, que o diálogo não mostra
  if (cloud.gate === 'carregando')
    return (
      <>
        <LoadingScreen />
        <ConflictDialog />
      </>
    );

  return (
    <div className="flex h-dvh overflow-hidden">
      <Sidebar routes={ROUTES} route={route} go={go} />

      {/* celular: cabeçalho e navegação FIXOS e opacos (o WebKit usa a cor sólida deles nas bordas do sistema em vez
          de aplicar o efeito de desfoque de borda); o conteúdo ocupa exatamente o espaço entre os dois */}
      <main className="relative flex min-w-0 flex-1 flex-col pb-[var(--nav-h)] pl-[var(--safe-left)] pr-[var(--safe-right)] pt-[var(--header-h)] lg:p-0">
        {/* cabeçalho compacto (celular): marca + nome + ações; respeita a safe area / Dynamic Island */}
        <header className="fixed inset-x-0 top-0 z-40 flex h-[var(--header-h)] items-center gap-2.5 border-b hairline bg-[var(--surface)] pl-[calc(1rem+var(--safe-left))] pr-[calc(0.5rem+var(--safe-right))] pt-[var(--app-top)] lg:hidden">
          <img src={ICONE_INTERNO} alt="" width={38} height={38} className="size-[38px] shrink-0 rounded-[11px] short:size-8 short:rounded-[9px] shadow-sm ring-1 ring-black/5 dark:ring-white/10" />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-[15.5px] font-semibold tracking-tight">
              Grade <span className="text-primary-brand">UFRJ</span>
            </div>
            <div className="muted line-clamp-2 text-[11px] leading-[1.2]">{DEMO ? 'Demonstração · dados fictícios' : 'Engenharia Eletrônica e de Computação'}</div>
          </div>
          <div className="ml-auto flex shrink-0 items-center">
            {canUndo && (
              <button onClick={undo} aria-label="Desfazer" className="focus-ring press grid size-11 place-items-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)] short:h-10">
                <Undo2 className="size-5" />
              </button>
            )}
            {cloud.configured && (
              <button onClick={() => go('conta')} aria-label={`Nuvem: ${STATUS_LABEL[cloud.status]}`} title={STATUS_LABEL[cloud.status]} className="focus-ring press grid size-11 place-items-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)] short:h-10">
                {cloud.status === 'offline' || cloud.status === 'erro' || cloud.status === 'conflito' || cloud.status === 'suspenso' ? <CloudOff className="size-5 text-[var(--st-progress-text)]" /> : <Cloud className="size-5" />}
              </button>
            )}
            <button onClick={() => go('config')} aria-label="Configurações" className="focus-ring press grid size-11 place-items-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)] short:h-10">
              <Settings className="size-5" />
            </button>
            <ThemeToggle />
          </div>
        </header>

        {/* alternância rápida de tema no canto superior direito (desktop) */}
        <div className="absolute right-4 top-3 z-30 hidden lg:block">
          <ThemeToggle className="surface shadow-card" />
        </div>

        <ReadOnlyBanner />
        <div className="min-h-0 flex-1">
          {route === 'grade' && <GridPage />}
          {route === 'planejamento' && <PlanningPage />}
          {route === 'eletivas' && <ElectivesPage />}
          {route === 'atividades' && <ActivitiesPage />}
          {route === 'progresso' && <ProgressPage />}
          {route === 'config' && <SettingsPage />}
          {route === 'conta' && <AccountPage />}
        </div>

        {/* barra inferior (celular) */}
        <nav className="fixed inset-x-0 bottom-0 z-40 grid h-[var(--nav-h)] grid-cols-5 border-t hairline bg-[var(--surface)] pb-[var(--app-bottom)] pl-[var(--safe-left)] pr-[var(--safe-right)] lg:hidden" aria-label="Principal">
          {ROUTES.filter((r) => r.id !== 'config' && r.id !== 'conta').map((r) => (
            <button key={r.id} onClick={() => go(r.id)} aria-current={route === r.id ? 'page' : undefined} className={cx('focus-ring group flex h-full flex-col items-center justify-center gap-0.5 text-[10.5px] font-medium short:flex-row short:gap-1', route === r.id ? 'font-semibold text-[var(--primary-text)]' : 'muted')}>
              <span className={cx('press grid h-7 w-12 place-items-center rounded-full group-active:scale-90 motion-reduce:group-active:scale-100', route === r.id ? 'bg-[var(--primary-muted)]' : 'group-active:bg-[var(--surface-2)]')}>
                <r.icon className="size-5" />
              </span>
              {r.short}
            </button>
          ))}
        </nav>
      </main>

      <ConflictDialog />
      <CourseDetail />
      <DrawerSheet />

      {/* notificações */}
      <div className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--nav-h)+12px)] z-[70] flex flex-col items-center gap-2 px-4 lg:bottom-5" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={cx('anim-sheet pointer-events-auto flex max-w-md items-center gap-3 rounded-xl px-4 py-2.5 text-sm shadow-xl', t.tone === 'warn' ? 'bg-[var(--st-progress-bg)] text-[var(--st-progress-fg)] border border-[var(--st-progress-border)]' : 'bg-[var(--brand-deep)] text-white dark:bg-[var(--surface-elevated)] dark:border dark:border-[var(--border)]')}>
            <span className="min-w-0 flex-1">{t.text}</span>
            {t.undo && (
              <button onClick={undo} className={cx('focus-ring press -my-1 min-h-9 rounded-lg px-2 font-semibold pointer-coarse:min-h-11', t.tone === 'warn' ? 'text-inherit underline underline-offset-2' : 'text-[#e2b3f7] hover:text-white')}>
                Desfazer
              </button>
            )}
            <button onClick={() => dismiss(t.id)} aria-label="Fechar aviso" className="focus-ring press -my-1 -mr-2 grid size-9 place-items-center rounded-lg opacity-70 hover:opacity-100 pointer-coarse:size-11">
              <X className="size-4" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
