import { X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import type { Status } from '../domain/types';
import { STATUS, STATUS_ORDER } from './status';

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(' ');
}

/** Elevação sob o cursor: 1px e sombra média. Única no app: disciplinas, gavetas e indicadores do topo. Só com mouse. */
export const hoverLift = 'hover:-translate-y-px hover:shadow-md motion-reduce:hover:translate-none';

/** a mesma condição do CSS: onde a luz não existe, o movimento do cursor não faz trabalho nenhum */
const lit = window.matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
/** Luz do cursor: grava a posição direto no cartão `.spot` sob o mouse (sem estado React); o CSS faz o resto. */
export function trackLight(e: PointerEvent<HTMLElement>) {
  if (!lit.matches || e.pointerType !== 'mouse') return;
  const c = (e.target as Element).closest<HTMLElement>('.spot');
  if (!c) return;
  const r = c.getBoundingClientRect();
  c.style.setProperty('--mx', `${e.clientX - r.left}px`);
  c.style.setProperty('--my', `${e.clientY - r.top}px`);
}

/**
 * Cor da luz do cursor (`data-luz` em `.spot`), pela identidade visual do cartão inteiro: `marca` é o roxo padrão,
 * `neutra` são os números informativos. Na grade original não há luz; os indicadores acima dela ficam com a luz padrão, sem `data-luz`.
 */
export type Luz = 'marca' | 'neutra' | 'aprovada' | 'planejada' | 'cursando' | 'reprovada';

/** Controle segmentado (abas da grade, gráfico, tema). */
export const segCls = 'inline-flex rounded-xl bg-[var(--surface-2)] p-1';
export const segBtn = (on: boolean) =>
  cx('focus-ring press inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium pointer-coarse:relative pointer-coarse:min-h-9 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1', on ? 'bg-[var(--seg-on)] shadow-sm' : 'muted hover:text-[var(--text-primary)]');

/**
 * Setas, Home e End num grupo de opções (`radio` ou `tab`): o Tab entra uma vez no grupo e as setas andam nele.
 * Com `focusOnly` as setas só movem o foco e Espaço ou Enter escolhe (para o que altera dados acadêmicos).
 */
export function moveInGroup(e: ReactKeyboardEvent<HTMLElement>, focusOnly?: boolean) {
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=radio],[role=tab]')];
  const i = all.indexOf(e.target as HTMLElement);
  const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: all.length - 1 }[e.key];
  if (i < 0 || to === undefined || e.ctrlKey || e.metaKey || e.altKey) return;
  e.preventDefault();
  const next = all[(to + all.length) % all.length];
  next.focus();
  if (!focusOnly) next.click();
}

/** Botão só de ícone: 32px no mouse, 44px no toque. */
export const iconBtn = 'focus-ring press grid size-8 shrink-0 place-items-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)] pointer-coarse:size-11 disabled:pointer-events-none disabled:opacity-30';

/** Ação "planejar" repetida em listas: tom suave da cor de planejada, para não competir com o conteúdo. */
export const planTone = 'border border-[var(--st-planned-border)]/50 bg-[var(--st-planned-bg)] text-[var(--st-planned-text)] hover:border-[var(--st-planned-border)]';
/** Pequena ação com texto dentro de listas e tabelas. */
export const miniBtn = 'focus-ring press inline-flex shrink-0 items-center justify-center rounded-lg px-2.5 py-1.5 text-xs font-semibold pointer-coarse:min-h-10';

const FOCUSABLE = 'a[href],button:not(:disabled),input:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])';
const dialogs: object[] = [];
/** Escape fecha só o diálogo de cima; o foco entra no painel ao abrir, circula dentro dele e volta à origem ao fechar. */
function useDialog(open: boolean, onClose: () => void) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const me = {};
    dialogs.push(me);
    const from = document.activeElement;
    if (!panel.current?.contains(from)) panel.current?.focus({ preventScroll: true });
    const h = (e: KeyboardEvent) => {
      if (dialogs[dialogs.length - 1] !== me) return;
      if (e.key === 'Escape') return close.current();
      const box = panel.current;
      if (e.key !== 'Tab' || !box) return;
      const all = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.tabIndex >= 0 && x.getClientRects().length);
      const now = document.activeElement;
      const i = all.indexOf(now as HTMLElement);
      if (i < 0 && now !== box && box.contains(now)) return; // opção de um grupo: o navegador sabe a próxima
      e.preventDefault(); // sempre aqui: o Safari pularia os botões
      all[i < 0 ? (e.shiftKey ? all.length - 1 : 0) : (i + (e.shiftKey ? -1 : 1) + all.length) % all.length]?.focus();
    };
    window.addEventListener('keydown', h);
    return () => {
      window.removeEventListener('keydown', h);
      dialogs.splice(dialogs.indexOf(me), 1);
      if (from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true });
    };
  }, [open]);
  return panel;
}

export function useIsDesktop() {
  const q = '(min-width: 1024px)';
  const [m, setM] = useState(() => window.matchMedia?.(q).matches ?? true);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const h = () => setM(mq.matches);
    mq.addEventListener('change', h);
    return () => mq.removeEventListener('change', h);
  }, []);
  return m;
}

export function StatusChip({ status, small }: { status: Status; small?: boolean }) {
  const s = STATUS[status];
  const Icon = s.icon;
  return (
    <span className={cx('inline-flex items-center gap-1 rounded-full font-medium whitespace-nowrap', s.chip, small ? 'px-1.5 py-px text-[10px]' : 'px-2 py-0.5 text-xs')}>
      <Icon className={small ? 'size-3' : 'size-3.5'} aria-hidden />
      {s.label}
    </span>
  );
}

export function StatusPicker({ value, onChange, allowed = STATUS_ORDER }: { value: Status; onChange: (s: Status) => void; allowed?: Status[] }) {
  return (
    <div role="radiogroup" aria-label="Estado acadêmico" onKeyDown={(e) => moveInGroup(e, true)} className="grid grid-cols-5 gap-1.5">
      {allowed.map((st) => {
        const s = STATUS[st];
        const Icon = s.icon;
        const on = value === st;
        return (
          <button
            key={st}
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(st)}
            className={cx(
              'focus-ring flex min-h-14 flex-col items-center justify-center gap-1 press rounded-xl border px-1 py-2 text-[11px] font-medium',
              on ? cx(s.chip, 'border-transparent shadow-md') : 'hairline lift muted hover:text-[var(--text-primary)]',
            )}
          >
            <Icon className="size-4" aria-hidden />
            {s.label}
          </button>
        );
      })}
    </div>
  );
}

export function Bar({ segments, total, className, label }: { segments: { value: number; className: string; title?: string }[]; total: number; className?: string; label?: string }) {
  return (
    <div className={cx('flex h-2 w-full overflow-hidden rounded-full bg-[var(--surface-2)]', className)} role={label && 'img'} aria-label={label} aria-hidden={!label || undefined}>
      {segments.map((s, i) =>
        s.value > 0 ? <div key={i} title={s.title} className={cx('h-full transition-all', s.className)} style={{ width: `${Math.min(100, (s.value / Math.max(total, 1e-9)) * 100)}%` }} /> : null,
      )}
    </div>
  );
}

export function Ring({ value, size = 88, stroke = 9, color, track, children }: { value: number; size?: number; stroke?: number; color?: string; track?: string; children?: ReactNode }) {
  const id = useId();
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="var(--brand-violet)" />
            <stop offset="60%" stopColor="var(--brand-bright)" />
            <stop offset="100%" stopColor="var(--brand-orchid)" />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track ?? 'var(--surface-2)'} strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color ?? `url(#${id})`} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - Math.min(1, value))} style={{ transition: 'stroke-dashoffset .5s ease' }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">{children}</div>
    </div>
  );
}

/** `spot`: luz do cursor. Para cartões de resumo, informação ou ação, e o painel de campos das Configurações; nunca com tabelas ou gráficos dentro. */
export function Card({ children, className, title, action, id, spot }: { children: ReactNode; className?: string; title?: ReactNode; action?: ReactNode; id?: string; spot?: boolean }) {
  return (
    <section id={id} data-luz={spot ? ('marca' satisfies Luz) : undefined} onPointerMove={spot ? trackLight : undefined} className={cx('surface shadow-card min-w-0 rounded-2xl p-4 sm:p-5', spot && 'spot', className)}>
      {(title || action) && (
        <div className="mb-3 flex items-center justify-between gap-3">
          {title && <h2 className="text-[15px] font-semibold tracking-tight">{title}</h2>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Btn({ children, onClick, variant = 'default', className, disabled, title, type = 'button' }: { children: ReactNode; onClick?: () => void; variant?: 'default' | 'primary' | 'ghost' | 'danger'; className?: string; disabled?: boolean; title?: string; type?: 'button' | 'submit' }) {
  const v = {
    default: 'surface lift',
    primary: 'brand-gradient text-white shadow-sm hover:brightness-110',
    ghost: 'hover:bg-[var(--surface-2)]',
    danger: 'bg-[var(--st-failed-chip)] text-white hover:brightness-110',
  }[variant];
  return (
    <button type={type} title={title} disabled={disabled} onClick={onClick} className={cx('focus-ring press inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-medium pointer-coarse:min-h-11 disabled:pointer-events-none disabled:opacity-40', v, className)}>
      {children}
    </button>
  );
}

/** Painel lateral no desktop, bottom sheet no celular. */
export function Sheet({ open, onClose, title, subtitle, children, wide }: { open: boolean; onClose: () => void; title: ReactNode; subtitle?: ReactNode; children: ReactNode; wide?: boolean }) {
  const desktop = useIsDesktop();
  const id = useId();
  const panel = useDialog(open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-labelledby={id}>
      <div className={cx('anim-fade absolute inset-0', desktop ? 'bg-slate-950/[0.06]' : 'bg-slate-950/40')} onClick={onClose} />
      <div
        ref={panel}
        tabIndex={-1}
        className={cx(
          'absolute flex flex-col bg-[var(--surface)] shadow-2xl outline-none',
          desktop ? cx('anim-panel inset-y-3 right-3 rounded-2xl border hairline', wide ? 'w-[560px]' : 'w-[440px]') : 'anim-sheet inset-x-0 bottom-0 max-h-[88dvh] rounded-t-3xl pl-[var(--safe-left)] pr-[var(--safe-right)]',
        )}
      >
        {!desktop && <div className="mx-auto mt-2.5 h-1.5 w-10 rounded-full bg-[var(--st-pending)]" />}
        <header className="flex items-start gap-3 border-b hairline px-5 pb-3 pt-4">
          <div className="min-w-0 flex-1">
            <div id={id} className="text-lg font-semibold leading-tight tracking-tight">{title}</div>
            {subtitle && <div className="muted mt-0.5 text-sm">{subtitle}</div>}
          </div>
          <button onClick={onClose} aria-label="Fechar" className={cx(iconBtn, '-mr-1.5 -mt-1 size-9')}>
            <X className="size-5" />
          </button>
        </header>
        <div className="scroll-thin pb-safe flex-1 overflow-y-auto overscroll-contain px-5 py-4">{children}</div>
      </div>
    </div>
  );
}

export function Modal({ open, onClose, title, children, footer }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode }) {
  const id = useId();
  const panel = useDialog(open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-labelledby={id}>
      <div className="anim-fade absolute inset-0 bg-slate-950/45" onClick={onClose} />
      <div ref={panel} tabIndex={-1} className="anim-sheet surface relative flex max-h-[90dvh] w-full flex-col rounded-t-3xl shadow-2xl outline-none sm:max-w-lg sm:rounded-2xl">
        <header className="flex items-center justify-between border-b hairline px-5 py-4">
          <h2 id={id} className="text-lg font-semibold tracking-tight">{title}</h2>
          <button onClick={onClose} aria-label="Fechar" className={cx(iconBtn, '-mr-1.5 size-9')}>
            <X className="size-5" />
          </button>
        </header>
        <div className={cx('scroll-thin overflow-y-auto overscroll-contain px-5 pt-4', footer ? 'pb-4' : 'pb-safe')}>{children}</div>
        {footer && <footer className="pb-safe flex justify-end gap-2 border-t hairline px-5 py-3">{footer}</footer>}
      </div>
    </div>
  );
}

/** com `id`, o rótulo aponta para o campo e os botões (`aside`, setas) ficam fora dele, sem entrar no nome do campo */
export function Field({ label, children, hint, id, aside }: { label: string; children: ReactNode; hint?: string; id?: string; aside?: ReactNode }) {
  if (id)
    return (
      <div>
        <div className="mb-1 flex items-center gap-1">
          <label htmlFor={id} className="text-xs font-medium muted">
            {label}
          </label>
          {aside}
        </div>
        {children}
        {hint && <span className="muted mt-1 block text-[11px]">{hint}</span>}
      </div>
    );
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium muted">{label}</span>
      {children}
      {hint && <span className="muted mt-1 block text-[11px]">{hint}</span>}
    </label>
  );
}

export const inputCls = 'focus-ring w-full min-w-0 rounded-lg border hairline bg-[var(--surface)] px-3 py-2 text-[15px] sm:text-sm outline-none transition-colors hover:border-[var(--border-strong)] focus:border-[var(--primary)] pointer-coarse:min-h-11';

export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: string }) {
  return (
    <div className="min-w-0">
      <div className="muted truncate text-[11px] font-medium uppercase tracking-wide">{label}</div>
      <div className={cx('tabular mt-0.5 text-xl font-semibold tracking-tight', tone)}>{value}</div>
      {sub && <div className="muted truncate text-xs">{sub}</div>}
    </div>
  );
}
