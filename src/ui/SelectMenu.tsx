import { Check, ChevronDown } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
import { cx } from './kit';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
}

const GAP = 6;
const EDGE = 8;
const MAX_H = 356;
const stop = (e: SyntheticEvent) => e.stopPropagation();
/** busca por letra sem diferenciar maiúsculas, acentos nem símbolos iniciais */
const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/^[^a-z0-9]+/, '');

/**
 * Menu de seleção único do app (substitui o <select> nativo). O foco permanece no botão (padrão ARIA "select-only
 * combobox"); a lista é um portal, então nenhum contêiner com rolagem ou animação a corta. Abre como lista ancorada
 * no computador e como folha inferior em telas estreitas. Sem temporizadores; ouvintes globais só enquanto aberto.
 */
export function SelectMenu<T extends string>({ label, value, options, onChange, placeholder, compact, className }: { label: string; value: T | ''; options: SelectOption<T>[]; onChange: (v: T) => void; placeholder?: string; compact?: boolean; className?: string }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [active, setActive] = useState(0);
  const [byKeyboard, setByKeyboard] = useState(false);
  const [pos, setPos] = useState<CSSProperties>({ visibility: 'hidden' });
  const selected = options.findIndex((o) => o.value === value);

  const show = (keyboard: boolean) => {
    setSheet(window.matchMedia('(max-width: 639px)').matches);
    setPos({ visibility: 'hidden' });
    setActive(Math.max(0, selected));
    setByKeyboard(keyboard);
    typed.current = { text: '', at: 0 };
    trigger.current?.focus({ preventScroll: true }); // o Safari não foca botões ao clicar: sem isto o teclado não chega à lista
    setOpen(true);
  };
  const choose = (i: number) => {
    setOpen(false);
    const o = options[i];
    if (o && o.value !== value) onChange(o.value);
  };

  // abaixo do botão ou acima, sempre inteira na janela; botão fora da tela → fecha
  const place = () => {
    if (!trigger.current || !popup.current || !list.current) return;
    const t = trigger.current.getBoundingClientRect();
    if (t.bottom < 0 || t.top > window.innerHeight) return setOpen(false);
    const below = window.innerHeight - t.bottom - GAP - EDGE;
    const above = t.top - GAP - EDGE;
    const wanted = Math.min(MAX_H, list.current.scrollHeight + 2);
    const up = below < wanted && above > below;
    const width = Math.min(Math.max(t.width, popup.current.offsetWidth), window.innerWidth - 2 * EDGE);
    setPos({
      left: Math.max(EDGE, Math.min(t.left, window.innerWidth - width - EDGE)),
      minWidth: t.width,
      maxHeight: Math.min(MAX_H, up ? above : below),
      ...(up ? { bottom: window.innerHeight - t.top + GAP } : { top: t.bottom + GAP }),
    });
  };
  // posição calculada antes da pintura; se a página rolar (inclusive por inércia) a lista acompanha o botão
  useLayoutEffect(() => {
    if (!open || sheet) return;
    place();
    const follow = (e: Event) => {
      if (!(e.target instanceof Node && popup.current?.contains(e.target))) place();
    };
    window.addEventListener('scroll', follow, true);
    window.addEventListener('resize', follow);
    return () => {
      window.removeEventListener('scroll', follow, true);
      window.removeEventListener('resize', follow);
    };
  }, [open, sheet]);

  // mantém a opção ativa visível rolando apenas a lista
  useLayoutEffect(() => {
    const box = list.current;
    const el = box?.children[active] as HTMLElement | undefined;
    if (!open || !box || !el) return;
    if (el.offsetTop < box.scrollTop) box.scrollTop = el.offsetTop - 4;
    else if (el.offsetTop + el.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = el.offsetTop + el.offsetHeight - box.clientHeight + 4;
  }, [open, active, pos]);

  const jumpTo = (key: string) => {
    const now = Date.now();
    typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : '') + norm(key), at: now };
    const i = options.findIndex((o) => norm(o.label).startsWith(typed.current.text));
    if (i >= 0) setActive(i);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const letter = e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (!open) {
      if (letter || ['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        show(true);
        if (letter) jumpTo(e.key);
      }
      return;
    }
    if (e.key === 'Tab') return setOpen(false);
    const last = options.length - 1;
    const to: Record<string, number> = { ArrowDown: active + 1, ArrowUp: active - 1, Home: 0, End: last, PageDown: active + 8, PageUp: active - 8 };
    if (e.key in to) setActive(Math.max(0, Math.min(last, to[e.key])));
    else if (e.key === 'Enter' || e.key === ' ') choose(active);
    else if (e.key === 'Escape') setOpen(false);
    else if (letter) jumpTo(e.key);
    else return;
    setByKeyboard(true);
    e.preventDefault();
    e.stopPropagation(); // Escape fecha só o menu, não o painel onde ele está
  };

  const listbox = (
    <ul ref={list} id={`${id}-list`} role="listbox" aria-label={label} className="scroll-thin relative min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
      {options.map((o, i) => {
        const on = i === selected;
        return (
          <li
            key={o.value}
            id={`${id}-${i}`}
            role="option"
            aria-selected={on}
            data-active={(i === active && !sheet) || undefined}
            onClick={() => choose(i)}
            onPointerMove={(e) => {
              if (e.pointerType !== 'mouse') return;
              setByKeyboard(false);
              if (i !== active) setActive(i);
            }}
            className={cx(
              'opt flex cursor-pointer select-none items-center gap-3 rounded-lg px-3',
              sheet ? 'min-h-12 py-2 text-base' : 'min-h-9 py-1.5 text-sm pointer-coarse:min-h-11',
              on && 'font-semibold',
              i === active && byKeyboard && 'outline-2 -outline-offset-2 outline-[var(--primary)]',
            )}
          >
            <span className="min-w-0 flex-1">{o.label}</span>
            <Check className={cx('size-4 shrink-0', !on && 'invisible')} strokeWidth={2.5} aria-hidden />
          </li>
        );
      })}
    </ul>
  );

  return (
    <>
      <button
        ref={trigger}
        type="button"
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        data-value={value}
        onClick={() => (open ? setOpen(false) : show(false))}
        onKeyDown={onKeyDown}
        className={cx(
          'focus-ring press-row inline-flex min-w-0 cursor-pointer items-center justify-between gap-1.5 border bg-[var(--surface)] text-left',
          open ? 'border-[var(--primary)]' : 'hairline lift',
          compact ? 'rounded-lg px-2 py-1.5 text-xs pointer-coarse:min-h-10' : 'w-full rounded-lg px-3 py-2 text-[15px] pointer-coarse:min-h-11 sm:text-sm',
          className,
        )}
      >
        <span className="truncate">{options[selected]?.label ?? placeholder ?? '—'}</span>
        <ChevronDown className={cx('shrink-0 text-[var(--primary-text)] transition-transform duration-150', compact ? 'size-3.5' : 'size-4', open && 'rotate-180')} aria-hidden />
      </button>
      {open &&
        createPortal(
          // eventos sintéticos de portal sobem pela árvore React: não podem acionar os cartões/painéis de origem
          <div className="fixed inset-0 z-[70]" onClick={stop} onPointerDown={stop} onMouseDown={(e) => { stop(e); e.preventDefault(); }}>
            <div className={cx('absolute inset-0', sheet && 'anim-fade touch-none bg-slate-950/45')} onClick={() => setOpen(false)} data-testid="menu-backdrop" />
            {sheet ? (
              <div className="anim-sheet pb-safe absolute inset-x-0 bottom-0 flex pl-[var(--safe-left)] pr-[var(--safe-right)] max-h-[75dvh] flex-col rounded-t-3xl border-t hairline bg-[var(--surface-elevated)] shadow-2xl">
                <div className="mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-[var(--st-pending)]" />
                <div className="muted px-5 pb-1 pt-3 text-xs font-medium" aria-hidden>
                  {label}
                </div>
                {listbox}
              </div>
            ) : (
              <div ref={popup} style={{ ...pos, transformOrigin: 'bottom' in pos ? 'bottom left' : 'top left' }} className="anim-menu absolute flex w-max max-w-[min(26rem,calc(100vw-16px))] flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] shadow-xl">
                {listbox}
              </div>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
