import { Maximize2, Minus, Plus, ScanSearch } from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { flushSync } from 'react-dom';
import { DEPENDENTS, DRAWERS, GRID_ROWS, OBLIGATORY, PERIODS, isUnconfirmed } from '../data/curriculum';
import { drawerSummaries, statusOf } from '../domain/engine';
import type { AppState } from '../domain/types';
import { useSelected, useUiActions } from '../state/ui';
import { useStore } from '../state/store';
import { cx, iconBtn } from '../ui/kit';
import { MENU_EVENT } from '../ui/menu';
import { CourseTile, DrawerTile, tileInfo } from './CourseTile';

// Geometria lógica da grade (px antes do zoom)
const CW = 172; // largura da célula
const RH = 116; // altura da linha
const TW = 138; // largura do quadradinho
const TH = 92; // altura do quadradinho
const PX = 20;
const HEAD = 46;
export const GRID_W = PX * 2 + (PERIODS.length - 1) * CW + TW;
export const GRID_H = HEAD + (GRID_ROWS - 1) * RH + TH + 16;
const GAPX = CW - TW;
const GAPY = RH - TH;

const pos = (col: number, row: number) => ({ x: PX + (col - 1) * CW, y: HEAD + row * RH });

interface Edge {
  from: string;
  to: string;
  type: 'pre' | 'co';
  d: string;
  ok: boolean;
}

/** caminho ortogonal com cantos arredondados */
function rounded(points: [number, number][], r = 7) {
  let d = `M${points[0][0]},${points[0][1]}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    const [x2, y2] = points[i + 1];
    const d1 = Math.hypot(x1 - x0, y1 - y0);
    const d2 = Math.hypot(x2 - x1, y2 - y1);
    const rr = Math.min(r, d1 / 2, d2 / 2);
    if (rr < 0.5) {
      d += ` L${x1},${y1}`;
      continue;
    }
    const ax = x1 - ((x1 - x0) / d1) * rr;
    const ay = y1 - ((y1 - y0) / d1) * rr;
    const bx = x1 + ((x2 - x1) / d2) * rr;
    const by = y1 + ((y2 - y1) / d2) * rr;
    d += ` L${ax},${ay} Q${x1},${y1} ${bx},${by}`;
  }
  const [lx, ly] = points[points.length - 1];
  return d + ` L${lx},${ly}`;
}

function buildEdges(state: AppState): Edge[] {
  const byCode = Object.fromEntries(OBLIGATORY.map((c) => [c.code, c]));
  // distribuição das chegadas no lado esquerdo de cada destino
  const incoming: Record<string, string[]> = {};
  for (const c of OBLIGATORY) incoming[c.code] = c.prerequisites.filter((p) => byCode[p].layout!.col !== c.layout!.col);
  const edges: Edge[] = [];
  for (const c of OBLIGATORY) {
    const t = pos(c.layout!.col, c.layout!.row);
    const all = [...c.prerequisites.map((p) => ({ p, type: 'pre' as const })), ...c.corequisites.map((p) => ({ p, type: 'co' as const }))];
    for (const { p, type } of all) {
      const sc = byCode[p];
      const s = pos(sc.layout!.col, sc.layout!.row);
      const ok = statusOf(state, p) === 'aprovada';
      let pts: [number, number][];
      if (sc.layout!.col === c.layout!.col) {
        // mesma coluna (correquisito EEL630 → EEL640): vertical
        const x = s.x + TW / 2;
        pts = sc.layout!.row > c.layout!.row ? [[x, s.y], [x, t.y + TH]] : [[x, s.y + TH], [x, t.y]];
      } else {
        const inc = incoming[c.code];
        const k = inc.indexOf(p);
        const y2 = t.y + (TH * (k + 1)) / (inc.length + 1);
        const x1 = s.x + TW;
        const y1 = s.y + TH / 2;
        const x2 = t.x;
        const chA = x1 + GAPX / 2 - 3;
        const chB = x2 - GAPX / 2 + 3 + (inc.length > 1 ? (k - (inc.length - 1) / 2) * 5 : 0);
        if (c.layout!.col - sc.layout!.col === 1) {
          pts = [[x1, y1], [chA, y1], [chA, y2], [x2, y2]];
          if (Math.abs(y1 - y2) < 1) pts = [[x1, y1], [x2, y2]];
        } else {
          // atravessa colunas pelo corredor entre linhas, sem cortar quadradinhos
          const corridor = c.layout!.row >= sc.layout!.row ? t.y - GAPY / 2 : t.y + TH + GAPY / 2;
          const sameRow = c.layout!.row === sc.layout!.row;
          const cy = sameRow ? s.y - GAPY / 2 - 2 : corridor + (sc.layout!.row % 2 ? 3 : -3);
          pts = [[x1, y1], [chA, y1], [chA, cy], [chB, cy], [chB, y2], [x2, y2]];
        }
      }
      edges.push({ from: p, to: c.code, type, d: rounded(pts), ok });
    }
  }
  return edges;
}

function related(code: string | null) {
  if (!code) return null;
  const c = OBLIGATORY.find((x) => x.code === code);
  const pre = new Set([...(c?.prerequisites ?? []), ...(c?.corequisites ?? [])]);
  const dep = new Set((DEPENDENTS[code] ?? []).map((d) => d.code));
  return { pre, dep };
}

/**
 * Zoom em uso, até fechar o app (vale ao trocar de página). `manual`: escolhido por botões ou pinça, só o usuário muda.
 * `auto` (inicial) e `fit` (Ajustar à tela) acompanham a área disponível.
 */
const zoom = { mode: 'auto' as 'auto' | 'fit' | 'manual', scale: 0 };
/** canto superior esquerdo visível ao sair da página, em coordenadas da grade: a volta é ao mesmo lugar */
let place: { x: number; y: number } | null = null;
/**
 * Zoom automático em telas maiores: largura inteira, para o texto ficar legível. Só cede para caber também na altura
 * quando já está grande (≥ 90%). Desconta a barra de rolagem quando a altura não couber.
 */
const autoZoom = (width: number, height: number) => {
  const w = (width - 8) / GRID_W;
  const h = height / GRID_H;
  const z = Math.min(1.15, w, Math.max(h, 0.9));
  return z > h ? Math.min(z, (width - 20) / GRID_W) : z;
};
const isPhone = (width: number) => (width - 8) / GRID_W < 0.55;
/**
 * Escala para uma área. Usa sempre o tamanho externo: a barra de rolagem, que aparece e some com o próprio zoom,
 * não realimenta a conta (não oscila). Celular: 75% (três períodos à vista) e o usuário desloca a grade.
 */
const scaleFor = (width: number, height: number) => {
  if (zoom.mode === 'manual') return zoom.scale;
  if (zoom.mode === 'fit') return Math.max(0.3, Math.min((width - 8) / GRID_W, (height - 8) / GRID_H, 1.15));
  return isPhone(width) ? 0.75 : autoZoom(width, height);
};

/**
 * Desenho da grade (faixas, setas e cartões), sem saber do zoom: ampliar ou arrastar não renderiza nada aqui.
 */
const GridCanvas = memo(function GridCanvas({ pinned, setPinned, lastPointer }: { pinned: string | null; setPinned: (code: string | null) => void; lastPointer: MutableRefObject<string | null> }) {
  const { state } = useStore();
  const selected = useSelected();
  const { select, openDrawer } = useUiActions();
  const [hover, setHover] = useState<string | null>(null);
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;
  const onTile = useCallback(
    (code: string) => {
      const pt = lastPointer.current;
      lastPointer.current = null;
      // tipo do ponteiro do próprio toque; sem ele (teclado), a capacidade do aparelho decide
      const touch = pt ? pt !== 'mouse' : !window.matchMedia?.('(hover: hover)').matches;
      if (!touch || pinnedRef.current === code) {
        setPinned(null);
        select(code);
      } else setPinned(code);
    },
    [select, setPinned, lastPointer],
  );
  const focus = selected && OBLIGATORY.some((c) => c.code === selected) ? selected : (pinned ?? hover);
  const rel = useMemo(() => related(focus), [focus]);
  const edges = useMemo(() => buildEdges(state), [state]);
  const drawers = useMemo(() => drawerSummaries(state), [state]);
  const tiles = useMemo(() => new Map(OBLIGATORY.map((c) => [c.code, tileInfo(state, c.code)])), [state]);
  const edgeColor = (e: Edge) => (e.type === 'co' ? 'var(--edge-co)' : e.ok ? 'var(--edge-ok)' : 'var(--edge-pending)');
  const isRel = (e: Edge) => !!focus && (e.to === focus || e.from === focus);
  const current = state.settings.currentPeriod;

  return (
    <>
      {/* faixas dos períodos */}
      {PERIODS.map((p) => {
        const x = PX + (p - 1) * CW - GAPX / 2 + 2;
        const isCur = p === current;
        const isNext = p === current + 1;
        return (
          <div key={p} className="absolute top-0" style={{ left: x, width: CW - 4, height: GRID_H }}>
            <div className={cx('absolute inset-x-1 bottom-0 top-9 rounded-2xl', isCur ? 'bg-[var(--primary-muted)] opacity-70' : p % 2 ? 'bg-[var(--surface-2)] opacity-60' : '')} />
            <div className="relative flex h-9 items-center justify-center gap-1.5">
              <span className={cx('inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] font-semibold tracking-tight text-white', isCur ? 'brand-gradient shadow-sm' : 'bg-[var(--brand-dark)] dark:bg-[var(--surface-elevated)] dark:text-[var(--brand-lavender)] dark:ring-1 dark:ring-[var(--border)]')} title={isCur ? 'Período em andamento' : isNext ? 'Próximo período (planejadas em azul)' : undefined}>
                {isNext && <span className="size-1.5 rounded-full bg-[var(--st-planned)]" aria-hidden />}
                {p}º Período
              </span>
            </div>
          </div>
        );
      })}

      {/* setas */}
      <svg className="pointer-events-none absolute inset-0" width={GRID_W} height={GRID_H} aria-hidden>
        <defs>
          {[
            ['ok', 'var(--edge-ok)'],
            ['pending', 'var(--edge-pending)'],
            ['co', 'var(--edge-co)'],
            ['focus', 'var(--edge-focus)'],
          ].map(([id, col]) => (
            <marker key={id} id={`arrow-${id}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,1 L10,5 L0,9 z" fill={col} />
            </marker>
          ))}
        </defs>
        {edges.map((e) => {
          const r = isRel(e);
          const faded = focus && !r;
          const kind = r ? 'focus' : e.type === 'co' ? 'co' : e.ok ? 'ok' : 'pending';
          return (
            <g key={`${e.from}-${e.to}`} style={{ opacity: faded ? 0.1 : 1, transition: 'opacity .15s' }}>
              <path d={e.d} fill="none" stroke={r ? 'var(--edge-focus)' : edgeColor(e)} strokeWidth={r ? 2.6 : 1.7} strokeDasharray={e.type === 'co' ? '5 4' : !e.ok && !r ? '0' : undefined} markerEnd={`url(#arrow-${kind})`} />
              <path d={e.d} fill="none" stroke="transparent" strokeWidth={10} className="pointer-events-auto cursor-help" onPointerEnter={(ev) => ev.pointerType === 'mouse' && setHover(e.to)} onPointerLeave={() => setHover(null)}>
                <title>
                  {e.type === 'co'
                    ? `${e.from} é CORREQUISITO de ${e.to}: cursar antes ou no mesmo período — ${e.ok ? 'cumprido' : 'pendente'}`
                    : `${e.from} é PRÉ-REQUISITO de ${e.to} — ${e.ok ? 'cumprido' : 'ainda não satisfeito'}${isUnconfirmed(e.from, e.to) ? ' · lido da grade, a confirmar no SIGA' : ''}`}
                </title>
              </path>
            </g>
          );
        })}
      </svg>

      {/* disciplinas */}
      {OBLIGATORY.map((c) => {
        const p = pos(c.layout!.col, c.layout!.row);
        const f = !focus ? null : c.code === focus ? 'self' : rel?.pre.has(c.code) ? 'pre' : rel?.dep.has(c.code) ? 'dep' : null;
        return (
          <div key={c.code} className="absolute" style={{ left: p.x, top: p.y, width: TW, height: TH, contain: 'layout style' }} onPointerEnter={(e) => e.pointerType === 'mouse' && setHover(c.code)} onPointerLeave={() => setHover(null)}>
            <CourseTile {...tiles.get(c.code)!} onSelect={onTile} focus={f} dim={!!focus && !f} />
          </div>
        );
      })}
      {DRAWERS.map((d) => {
        const p = pos(d.layout.col, d.layout.row);
        const sum = drawers.find((x) => x.id === d.id)!;
        return (
          <div key={d.id} className="absolute" style={{ left: p.x, top: p.y, width: TW, height: TH }}>
            <DrawerTile d={sum} onClick={() => openDrawer(d.id)} dim={!!focus} />
          </div>
        );
      })}
    </>
  );
});

export function CurriculumGrid() {
  const { state } = useStore();
  // toque (sem hover): 1º toque fixa o destaque (equivale ao hover do desktop); 2º toque na MESMA disciplina abre
  // os detalhes. Estado só visual e local — nunca altera dados nem sincroniza.
  const [pinned, setPinned] = useState<string | null>(null);
  const lastPointer = useRef<string | null>(null);
  // gesto de toque em andamento: arrasto (>10px) ou dois dedos (pinça) nunca viram toque em disciplina
  const gesture = useRef({ x: 0, y: 0, active: 0, multi: false, moved: false });

  // ── zoom / pan ──
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0); // 0 = ainda não medido
  const scaleRef = useRef(0);
  /** rolagem que acompanha a nova escala: aplicada antes da pintura, junto com ela (sem salto) */
  const scroll = useRef<{ left: number; top: number } | null>(null);
  /** última rolagem pedida: o Safari arredonda a dele, e o erro somaria a cada passo da pinça */
  const exact = useRef({ left: 0, top: 0 });
  const apply = useCallback((next: number, px = 0, py = 0) => {
    const el = box.current;
    const old = scaleRef.current;
    if (!el || next === old) return;
    const near = (k: 'left' | 'top', real: number) => (Math.abs(exact.current[k] - real) <= 1 ? exact.current[k] : real);
    const from = scroll.current ?? { left: near('left', el.scrollLeft), top: near('top', el.scrollTop) };
    if (old) scroll.current = { left: ((from.left + px) / old) * next - px, top: ((from.top + py) / old) * next - py };
    zoom.scale = scaleRef.current = next;
    setScale(next);
  }, []);
  useLayoutEffect(() => {
    if (!scroll.current) return;
    box.current?.scrollTo(scroll.current);
    exact.current = scroll.current;
    scroll.current = null;
  }, [scale]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const s = scaleFor(el.offsetWidth, el.offsetHeight);
    apply(s);
    // volta ao lugar de antes; no celular, a primeira abertura mostra o período em andamento
    if (place) scroll.current = { left: place.x * s, top: place.y * s };
    else if (isPhone(el.offsetWidth)) scroll.current = { left: Math.max(0, (PX + (state.settings.currentPeriod - 2) * CW) * s), top: 0 };
    // qualquer mudança da área (janela, orientação, menu, barras do navegador), na mesma pintura
    const ro = new ResizeObserver(() => {
      if (el.offsetWidth && el.offsetHeight) flushSync(() => apply(scaleFor(el.offsetWidth, el.offsetHeight)));
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      place = { x: el.scrollLeft / scaleRef.current, y: el.scrollTop / scaleRef.current };
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const fit = () => {
    const el = box.current;
    if (!el) return;
    zoom.mode = 'fit';
    apply(scaleFor(el.offsetWidth, el.offsetHeight));
    scroll.current = null;
    el.scrollTo({ left: 0, top: 0 });
  };
  const zoomAt = useCallback(
    (factor: number, px?: number, py?: number) => {
      const el = box.current;
      if (!el) return;
      zoom.mode = 'manual';
      apply(Math.min(2, Math.max(0.3, scaleRef.current * factor)), px ?? el.clientWidth / 2, py ?? el.clientHeight / 2);
    },
    [apply],
  );
  // menu lateral recolhido/expandido: a grade cresce no mesmo ritmo dele (só este caso é animado)
  const [resizing, setResizing] = useState(false);
  useEffect(() => {
    let t = 0;
    const h = (e: Event) => {
      const el = box.current;
      if (!el || zoom.mode === 'manual') return;
      setResizing(true);
      apply(scaleFor(el.offsetWidth + (e as CustomEvent<number>).detail, el.offsetHeight));
      window.clearTimeout(t);
      t = window.setTimeout(() => setResizing(false), 220);
    };
    window.addEventListener(MENU_EVENT, h);
    return () => {
      window.removeEventListener(MENU_EVENT, h);
      window.clearTimeout(t);
    };
  }, [apply]);
  const center = () => {
    const el = box.current;
    if (!el) return;
    const col = state.settings.currentPeriod;
    el.scrollTo({ left: Math.max(0, (PX + (col - 1) * CW) * scale - el.clientWidth / 2 + (TW * scale) / 2), top: 0, behavior: 'smooth' });
  };
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * 0.0022), e.clientX - r.left, e.clientY - r.top);
    };
    // pinça (dois dedos)
    const pts = new Map<number, { x: number; y: number }>();
    let last = 0;
    const down = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        last = Math.hypot(a.x - b.x, a.y - b.y);
      }
    };
    const move = (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2 && last) {
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const r = el.getBoundingClientRect();
        zoomAt(d / last, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
        last = d;
      }
    };
    const up = (e: PointerEvent) => {
      pts.delete(e.pointerId);
      if (pts.size < 2) last = 0;
    };
    const gesture = (e: Event) => e.preventDefault();
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('gesturestart', gesture);
    return () => {
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.removeEventListener('gesturestart', gesture);
    };
  }, [zoomAt]);

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <div
        ref={box}
        className="scroll-thin relative min-h-0 flex-1 overflow-auto overscroll-contain"
        style={{ touchAction: 'pan-x pan-y' }}
        data-testid="grid-viewport"
        onPointerDownCapture={(e) => {
          lastPointer.current = e.pointerType;
          const g = gesture.current;
          if (g.active === 0) Object.assign(g, { x: e.clientX, y: e.clientY, multi: false, moved: false });
          else g.multi = true;
          g.active++;
        }}
        onPointerMoveCapture={(e) => {
          const g = gesture.current;
          if (g.active && !g.moved && Math.hypot(e.clientX - g.x, e.clientY - g.y) > 10) g.moved = true;
        }}
        onPointerUpCapture={() => (gesture.current.active = Math.max(0, gesture.current.active - 1))}
        onPointerCancelCapture={() => {
          gesture.current.moved = true; // rolagem/pinça assumida pelo navegador
          gesture.current.active = Math.max(0, gesture.current.active - 1);
        }}
        onClickCapture={(e) => {
          const g = gesture.current;
          if (lastPointer.current !== 'mouse' && (g.multi || g.moved)) {
            e.stopPropagation();
            e.preventDefault();
            lastPointer.current = null;
          }
        }}
        // toque em área vazia limpa o destaque (arrastar/rolar não gera clique)
        onClick={(e) => !(e.target as Element).closest('button') && setPinned(null)}
      >
        {scale > 0 && <div className="max-lg:mb-16 short:mb-12" style={{ width: GRID_W * scale, height: GRID_H * scale }}>
          <div className={cx('relative origin-top-left', resizing && 'grid-resizing')} style={{ width: GRID_W, height: GRID_H, transform: `scale(${scale})`, contain: 'layout paint style', willChange: 'transform' }}>
            <GridCanvas pinned={pinned} setPinned={setPinned} lastPointer={lastPointer} />
          </div>
        </div>}
      </div>

      {/* controles de zoom */}
      <div className="surface absolute bottom-3 right-3 flex items-center gap-0.5 rounded-xl p-1 shadow-lg pointer-coarse:gap-0 pointer-coarse:p-0.5">
        <button className={cx(iconBtn, 'pointer-coarse:h-11! pointer-coarse:w-10!')} onClick={() => zoomAt(1 / 1.2)} aria-label="Diminuir zoom">
          <Minus className="size-4" />
        </button>
        <span className="tabular w-11 text-center text-xs font-medium pointer-coarse:w-9">{Math.round(scale * 100)}%</span>
        <button className={cx(iconBtn, 'pointer-coarse:h-11! pointer-coarse:w-10!')} onClick={() => zoomAt(1.2)} aria-label="Aumentar zoom">
          <Plus className="size-4" />
        </button>
        <div className="mx-0.5 h-5 w-px bg-[var(--border)]" />
        <button className={cx(iconBtn, 'pointer-coarse:h-11! pointer-coarse:w-10!')} onClick={fit} aria-label="Ajustar à tela" title="Ajustar à tela">
          <Maximize2 className="size-4" />
        </button>
        <button className={cx(iconBtn, 'pointer-coarse:h-11! pointer-coarse:w-10!')} onClick={center} aria-label="Centralizar no período atual" title="Centralizar no período atual">
          <ScanSearch className="size-4" />
        </button>
      </div>
    </div>
  );
}
