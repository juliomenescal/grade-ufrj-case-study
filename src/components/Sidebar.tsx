import { Cloud, CloudOff, Undo2, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { STATUS_LABEL } from '../pages/AccountPage';
import { useStore } from '../state/store';
import { useCloud } from '../sync/CloudSync';
import { ICONE_INTERNO } from '../ui/brand';
import { cx } from '../ui/kit';
import { isMini, setMini } from '../ui/menu';

/** abaixo de 1280px o menu é sempre recolhido: não sobra largura para os textos */
const WIDE = '(min-width: 1280px)';
const label = 'max-h-5 shrink-0 overflow-hidden opacity-0 transition-[opacity,max-height] duration-[180ms] ease-out motion-reduce:transition-none menu-open:max-h-10 menu-open:opacity-100';
const icon = 'size-5 shrink-0 transition-[width,height] duration-[180ms] motion-reduce:transition-none menu-open:size-4';
const row = 'flex w-full items-center gap-2.5 overflow-hidden rounded-lg px-[11.5px] text-left menu-open:px-2.5';

/** Navegação lateral (desktop). O estado recolhido vive no CSS (`menu-open:`), ver ui/menu.ts. */
export function Sidebar<R extends string>({ routes, route, go }: { routes: readonly { id: R; label: string; icon: LucideIcon }[]; route: R; go: (r: R) => void }) {
  const { undo, canUndo, saved } = useStore();
  const cloud = useCloud();
  const slot = useRef<HTMLDivElement>(null);
  const [mini, setMiniState] = useState(isMini);
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches);
  useEffect(() => {
    const mq = window.matchMedia(WIDE);
    const h = () => setWide(mq.matches);
    mq.addEventListener('change', h);
    return () => mq.removeEventListener('change', h);
  }, []);
  const toggle = () => {
    const before = slot.current!.offsetWidth;
    setMini(!mini, before);
    setMiniState(!mini);
    // a página é redimensionada uma única vez; o deslize é só transform (não refaz o layout a cada quadro)
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches)
      slot.current!.nextElementSibling!.animate([{ transform: `translateX(${before - slot.current!.offsetWidth}px)` }, { transform: 'none' }], { duration: 180, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)' });
  };
  const logo = <img src={ICONE_INTERNO} alt="" width={40} height={40} className="size-10 shrink-0 rounded-[11px] shadow-sm ring-1 ring-black/5 dark:ring-white/10" />;
  const cloudBad = cloud.status === 'offline' || cloud.status === 'erro' || cloud.status === 'conflito' || cloud.status === 'suspenso';
  const CloudIcon = cloudBad ? CloudOff : Cloud;

  return (
    <div ref={slot} className="sidebar relative z-[35] hidden shrink-0 lg:block">
      <nav id="menu-lateral" className="sidebar absolute inset-y-0 left-0 hidden flex-col border-r hairline bg-[var(--surface)] px-3 py-4 [contain:layout_style] lg:flex" aria-label="Principal">
        <div className="mb-6 flex items-center gap-2.5 menu-open:px-2">
          {wide ? (
            <span className="tip shrink-0" data-tip="Expandir menu">
              <button onClick={toggle} aria-expanded={!mini} aria-controls="menu-lateral" aria-label={mini ? 'Expandir menu' : 'Recolher menu'} title={mini ? undefined : 'Recolher menu'} className="focus-ring press block rounded-[11px] hover:brightness-110">
                {logo}
              </button>
            </span>
          ) : (
            logo
          )}
          <div className="w-0 overflow-hidden opacity-0 transition-opacity duration-[180ms] motion-reduce:transition-none menu-open:w-[150px] menu-open:opacity-100">
            <div className="w-[150px]">
              <div className="text-[15px] font-semibold leading-tight tracking-tight">
                Grade <span className="text-primary-brand">UFRJ</span>
              </div>
              <div className="muted text-[11px] leading-tight">Engenharia Eletrônica e de Computação</div>
            </div>
          </div>
        </div>
        <ul className="space-y-0.5">
          {routes.map((r) => (
            <li key={r.id} className="tip" data-tip={r.label}>
              <a
                href={`#/${r.id}`}
                onClick={(e) => {
                  e.preventDefault();
                  go(r.id);
                }}
                aria-current={route === r.id ? 'page' : undefined}
                className={cx('focus-ring press-row py-2 text-sm font-medium', row, route === r.id ? 'bg-[var(--primary-muted)] text-[var(--primary-text)]' : 'muted hover:bg-[var(--surface-2)] hover:text-[var(--text)]')}
              >
                <r.icon className={icon} aria-hidden />
                <span className={cx(label, 'w-[169px]')}>{r.label}</span>
              </a>
            </li>
          ))}
        </ul>
        {/* salvamento, desfazer e nuvem: no menu recolhido ficam só os ícones, com o texto na dica */}
        <div className="muted mt-auto space-y-1 text-[11px]">
          {canUndo && (
            <div className="tip" data-tip="Desfazer última alteração">
              <button onClick={undo} className={cx('focus-ring press-row muted py-1.5 hover:bg-[var(--surface-2)] hover:text-[var(--text)]', row)}>
                <Undo2 className={cx(icon, 'menu-open:size-3.5')} aria-hidden />
                <span className={cx(label, 'w-[169px]')}>Desfazer última alteração</span>
              </button>
            </div>
          )}
          <div className="tip" data-tip={saved ? 'Salvo neste dispositivo' : 'Não foi possível salvar'}>
            <div className={cx('py-1', row)}>
              <span className="grid size-5 shrink-0 place-items-center menu-open:size-3.5">{saved ? <span className="size-2 rounded-full bg-[var(--st-approved)] menu-open:size-1.5" /> : <CloudOff className="size-full text-[var(--st-failed-text)]" aria-hidden />}</span>
              <span className={cx(label, 'w-[169px]')}>{saved ? 'Salvo neste dispositivo' : 'Não foi possível salvar'}</span>
            </div>
          </div>
          <div className="tip" data-tip={STATUS_LABEL[cloud.status]}>
            <div className={cx('py-1', row)}>
              <CloudIcon className={cx(icon, 'menu-open:size-3.5', cloudBad && 'text-[var(--st-progress-text)]')} aria-hidden />
              <span className={cx(label, 'w-[169px]')}>{STATUS_LABEL[cloud.status]}</span>
            </div>
          </div>
        </div>
      </nav>
    </div>
  );
}
