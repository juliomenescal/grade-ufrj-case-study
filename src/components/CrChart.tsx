import { useMemo, useState } from 'react';
import { crHistory, type CrSummary } from '../domain/cr';
import { useStore } from '../state/store';
import { cx, segBtn, segCls } from '../ui/kit';
import { fmt } from '../ui/status';

const VIEWS = [
  ['cra', 'CRA'],
  ['cr', 'CR por período'],
] as const;
const show = (s: CrSummary) => (s.rounded === null ? '—' : fmt(s.rounded, 1));

/** Evolução do rendimento: uma série por vez, na escala fixa de 0 a 10. O período tocado (ou focado) detalha os números. */
export function CrChart() {
  const { state } = useStore();
  const [view, setView] = useState<'cra' | 'cr'>('cra');
  const [picked, setPicked] = useState<string | null>(null);
  const { periods, undated } = useMemo(() => crHistory(state), [state]);
  if (!periods.length)
    return <p className="muted text-sm">{undated ? 'Suas notas ainda não têm o semestre em que foram obtidas, por isso não há evolução para mostrar.' : 'Registre notas finais para acompanhar sua evolução.'}</p>;

  const n = periods.length;
  const sel = periods.find((p) => p.term === picked) ?? periods[n - 1];
  // o CRA de um semestre só é completo se nada anterior estiver sem nota ou sem semestre
  const partial = (p: (typeof periods)[number]) => (view === 'cr' ? p.cr.estimated : p.cra.estimated || undated > 0);
  const anyPartial = periods.some(partial);
  const at = (i: number) => ((i + 0.5) / n) * 100;
  const line = periods.flatMap((p, i) => (p.cra.value === null ? [] : [`${at(i)},${100 - p.cra.value * 10}`])).join(' ');
  const missing = sel.cr.missingFailures + sel.cr.missingApprovals;

  return (
    <div data-testid="cr-chart">
      <div className={cx(segCls, 'mb-6')} role="group" aria-label="Indicador do gráfico">
        {VIEWS.map(([v, l]) => (
          <button key={v} aria-pressed={view === v} onClick={() => setView(v)} className={cx(segBtn(view === v), 'pointer-coarse:min-h-10')}>
            {l}
          </button>
        ))}
      </div>
      <div className="flex gap-2">
        <div className="muted tabular relative h-40 w-4 shrink-0 text-right text-[11px] lg:h-52" aria-hidden>
          {[10, 5, 0].map((v) => (
            <span key={v} className="absolute right-0 -translate-y-1/2" style={{ top: `${100 - v * 10}%` }}>
              {v}
            </span>
          ))}
        </div>
        <div className="relative min-w-0 flex-1">
          <div className="pointer-events-none absolute inset-x-0 top-0 h-40 lg:h-52" aria-hidden>
            {[10, 5, 0].map((v) => (
              <div key={v} className="absolute inset-x-0 border-t hairline" style={{ top: `${100 - v * 10}%` }} />
            ))}
            {view === 'cra' && (
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
                <polyline points={line} fill="none" stroke="var(--edge-focus)" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
              </svg>
            )}
          </div>
          <div className="relative flex">
            {periods.map((p) => {
              const s = p[view];
              const on = p === sel;
              const soft = partial(p);
              return (
                <button
                  key={p.term}
                  aria-pressed={on}
                  aria-label={`${p.term}: CR ${show(p.cr)}, CRA ${show(p.cra)}${soft ? ', dados incompletos' : ''}`}
                  onClick={() => setPicked(p.term)}
                  onPointerEnter={(e) => e.pointerType === 'mouse' && setPicked(p.term)}
                  onFocus={() => setPicked(p.term)}
                  className="focus-ring min-w-0 flex-1 rounded-lg"
                >
                  <span className={cx('relative block h-40 rounded-t-lg transition-colors duration-150 lg:h-52', on && 'bg-[var(--primary)]/[0.07]')}>
                    {s.value !== null && (
                      <>
                        {view === 'cr' ? (
                          <span
                            className={cx('absolute bottom-0 left-1/2 w-[62%] max-w-9 -translate-x-1/2 rounded-t', soft ? 'border-2 border-b-0 border-dashed border-[var(--edge-focus)]' : 'bg-[var(--edge-focus)]', !on && 'opacity-75')}
                            style={{ height: `${s.value * 10}%` }}
                          />
                        ) : (
                          <span
                            className={cx('absolute left-1/2 -translate-x-1/2 translate-y-1/2 rounded-full border-2 ring-2 ring-[var(--surface)]', 'size-3 transition-transform duration-150 motion-reduce:transition-none', on && 'scale-125', 'border-[var(--edge-focus)]', soft ? 'bg-[var(--surface)]' : 'bg-[var(--edge-focus)]')}
                            style={{ bottom: `${s.value * 10}%` }}
                          />
                        )}
                        <span className={cx('tabular absolute inset-x-0 text-center', on ? 'text-sm font-bold text-[var(--primary-text)]' : 'text-xs font-medium')} style={{ bottom: `calc(${s.value * 10}% + ${view === 'cr' ? 3 : 10}px)` }}>
                          {show(s)}
                        </span>
                      </>
                    )}
                  </span>
                  <span className={cx('tabular block whitespace-nowrap rounded-b-lg py-1.5 text-xs transition-colors duration-150', on ? 'bg-[var(--primary)]/[0.07] font-semibold' : 'muted')}>{p.term.slice(2)}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <p className="tabular mt-2 rounded-xl bg-[var(--surface-2)] px-3 py-2 text-sm" aria-live="polite" data-testid="cr-detail">
        <b>{sel.term}</b> · CR {show(sel.cr)} · CRA {show(sel.cra)} · {fmt(sel.cr.credits)} cr com nota{missing > 0 && ` · ${missing} sem nota`}
      </p>
      {anyPartial && (
        <p className="muted mt-2 text-xs">
          {view === 'cr' ? 'Barra tracejada' : 'Ponto vazado'}: dados incompletos{undated > 0 && ` (${undated} ${undated === 1 ? 'resultado sem semestre registrado fica' : 'resultados sem semestre registrado ficam'} fora do gráfico)`}.
        </p>
      )}
    </div>
  );
}
