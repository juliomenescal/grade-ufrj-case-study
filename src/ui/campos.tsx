import { ChevronDown, ChevronUp, Info } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type InputHTMLAttributes, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { cx, inputCls } from './kit';

/**
 * Setas dentro do campo: empilhadas no mouse, lado a lado (40×44) no toque. Segurar com o mouse repete, como nas nativas.
 * São um atalho visual: teclado e leitor de tela usam o próprio campo, que já aceita ↑ e ↓. Num campo sem digitação, `names`
 * as apresenta também ao leitor de tela.
 */
function Steps({ onStep, up = true, down = true, names }: { onStep: (dir: 1 | -1) => void; up?: boolean; down?: boolean; names?: [up: string, down: string] }) {
  const step = useRef(onStep);
  step.current = onStep;
  const timer = useRef(0);
  const held = useRef(false);
  const stop = () => window.clearTimeout(timer.current);
  useEffect(() => stop, []);
  const press = (e: PointerEvent, dir: 1 | -1) => {
    held.current = false;
    if (e.pointerType !== 'mouse' || e.button !== 0) return; // no toque, pressionar pode ser o começo de uma rolagem
    const again = () => {
      held.current = true;
      step.current(dir);
      timer.current = window.setTimeout(again, 80);
    };
    stop();
    timer.current = window.setTimeout(again, 450);
    window.addEventListener('pointerup', stop, { once: true });
  };
  return (
    <span aria-hidden={!names || undefined} className="absolute inset-y-px right-px flex w-7 select-none flex-col overflow-hidden rounded-r-[7px] border-l hairline pointer-coarse:w-20 pointer-coarse:flex-row-reverse max-[374px]:pointer-coarse:w-[72px]">
      {([[1, ChevronUp, up], [-1, ChevronDown, down]] as const).map(([dir, Icon, on]) => (
        <button
          key={dir}
          type="button"
          tabIndex={-1}
          data-passo={dir}
          onMouseDown={(e) => e.preventDefault()} // o foco fica onde está: no toque, o teclado não abre
          onPointerDown={(e) => press(e, dir)}
          onPointerLeave={stop}
          onClick={() => !held.current && onStep(dir)}
          className={cx('grid min-h-0 flex-1 touch-manipulation place-items-center text-[var(--primary-text)] transition-colors', on ? 'cursor-pointer hover:bg-[var(--primary-muted)] active:bg-[var(--opt-press)]' : 'cursor-default opacity-30')}
        >
          <Icon className="size-3.5 pointer-coarse:size-[18px]" strokeWidth={2.25} aria-hidden />
          {names && <span className="sr-only">{names[dir > 0 ? 0 : 1]}</span>}
        </button>
      ))}
    </span>
  );
}

const stepRoom = 'pr-9 pointer-coarse:pr-[84px] max-[374px]:pointer-coarse:pr-[74px]';

/** Campo numérico do app: o <input type="number"> de sempre (digitação, limites e validação intactos) com as setas próprias. */
export function NumberInput({ className, box, ...p }: InputHTMLAttributes<HTMLInputElement> & { box?: string }) {
  const el = useRef<HTMLInputElement>(null);
  const step = (dir: 1 | -1) => {
    const i = el.current;
    if (!i) return;
    const was = i.value;
    if (dir > 0) i.stepUp();
    else i.stepDown();
    if (i.value !== was) i.dispatchEvent(new Event('input', { bubbles: true })); // chega ao onChange como uma digitação
  };
  const v = p.value === '' ? NaN : Number(p.value);
  return (
    <span className={cx('relative', box ?? 'block')}>
      <input {...p} ref={el} type="number" className={cx('sem-setas tabular', className ?? inputCls, stepRoom)} />
      <Steps onStep={step} up={!(v >= Number(p.max ?? Infinity))} down={!(v <= Number(p.min ?? -Infinity))} />
    </span>
  );
}

/** Semestre letivo: muda só pelas setas (ou ↑ e ↓ no teclado), na ordem cronológica. Não abre o teclado do aparelho. */
export function TermInput({ value, onStep, id, up, down }: { value: string; onStep: (dir: 1 | -1) => void; id: string; up?: boolean; down?: boolean }) {
  return (
    <span className="relative block">
      <input
        id={id}
        readOnly
        role="spinbutton"
        aria-valuenow={Number(value.replace(/\D/g, '')) || 0}
        aria-valuetext={value}
        className={cx('tabular cursor-default', inputCls, stepRoom)}
        value={value}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
          e.preventDefault();
          onStep(e.key === 'ArrowUp' ? 1 : -1);
        }}
      />
      <Steps onStep={onStep} up={up} down={down} names={['Próximo semestre', 'Semestre anterior']} />
    </span>
  );
}

/** ⓘ com explicação curta: cursor em cima, toque ou foco do teclado. Escape, toque fora ou rolagem fecham. */
export function InfoTip({ about, children }: { about: string; children: string }) {
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  const mouse = useRef(false);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<CSSProperties>({ visibility: 'hidden' });
  const show = () => {
    window.clearTimeout(timer.current);
    setOpen(true);
  };
  const leave = () => void (timer.current = window.setTimeout(() => setOpen(false), 150)); // dá tempo de levar o cursor até o texto
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    if (!open || !btn.current || !tip.current) return;
    const b = btn.current.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = tip.current;
    const below = b.bottom + 8;
    setPos({ left: Math.max(8, Math.min(b.left + b.width / 2 - w / 2, window.innerWidth - w - 8)), top: below + h > window.innerHeight - 8 ? Math.max(8, b.top - h - 8) : below });
    const close = () => setOpen(false);
    const out = (e: Event) => !(e.target instanceof Node && (btn.current?.contains(e.target) || tip.current?.contains(e.target))) && close();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('pointerdown', out, true);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', out, true);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', key);
    };
  }, [open]);
  const hover = { onPointerEnter: (e: PointerEvent) => e.pointerType === 'mouse' && show(), onPointerLeave: (e: PointerEvent) => e.pointerType === 'mouse' && leave() };
  return (
    <>
      <button
        ref={btn}
        type="button"
        aria-describedby={open ? id : undefined}
        {...hover}
        onPointerDown={(e) => void (mouse.current = e.pointerType === 'mouse')}
        onClick={() => (mouse.current ? show() : setOpen(!open))}
        onKeyDown={() => void (mouse.current = false)}
        onFocus={(e) => e.currentTarget.matches(':focus-visible') && show()}
        onBlur={() => setOpen(false)}
        className="focus-ring relative shrink-0 rounded-full text-[var(--text-secondary)] transition-colors after:absolute after:-inset-x-3 after:-bottom-1.5 after:-top-4 hover:text-[var(--primary-text)]"
      >
        <Info className="size-3.5" aria-hidden />
        <span className="sr-only">O que é: {about}</span>
      </button>
      {open &&
        createPortal(
          <div ref={tip} id={id} role="tooltip" style={pos} {...hover} className="anim-fade fixed z-[80] w-max max-w-[min(18rem,calc(100vw-16px))] rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3 py-2.5 text-[13px] leading-snug text-[var(--text-primary)] shadow-xl">
            {children}
          </div>,
          document.body,
        )}
    </>
  );
}
