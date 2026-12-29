import { AlertTriangle, ArrowLeft, ArrowRight, CalendarCheck2, CheckCircle2, ChevronsRight, Clock3, FlaskConical, Lock, Plus, Route, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { CATEGORY_INFO, OBLIGATORY } from '../data/curriculum';
import { availability, clone, getCourse, nextPeriod, overall, paceAfterCurrent, paceNow, periodRange, plannedPeriodOf, statusOf, withCurrentApproved } from '../domain/engine';
import { criticalPath } from '../domain/graph';
import type { AppState } from '../domain/types';
import { reduce } from '../domain/actions';
import { parseGrade, resultOf } from '../domain/grade';
import { useUiActions } from '../state/ui';
import { useStore } from '../state/store';
import { NumberInput } from '../ui/campos';
import { Bar, Btn, Card, cx, iconBtn, Modal, moveInGroup, planTone, StatusChip, trackLight, type Luz } from '../ui/kit';
import { SelectMenu } from '../ui/SelectMenu';
import { fmt } from '../ui/status';

/** Disciplinas (obrigatórias + eletivas vinculadas) planejadas por período absoluto. */
function plannedByPeriod(state: AppState) {
  const m: Record<number, string[]> = {};
  const codes = new Set([...Object.keys(state.records)]);
  for (const code of codes) {
    const p = plannedPeriodOf(state, code);
    if (p) (m[p] ??= []).push(code);
  }
  return m;
}

function loadOf(state: AppState, codes: string[]) {
  return codes.reduce(
    (a, c) => {
      const x = getCourse(state, c);
      return x ? { credits: a.credits + x.credits, hours: a.hours + x.hours } : a;
    },
    { credits: 0, hours: 0 },
  );
}

const AV_ICON = { disponivel: CheckCircle2, condicional: Clock3, bloqueada: Lock, 'nao-verificada': AlertTriangle, concluida: CheckCircle2 };
const AV_CLS = { disponivel: 'text-[var(--st-approved-text)]', condicional: 'text-[var(--st-progress-text)]', bloqueada: 'text-[var(--st-failed-text)]', 'nao-verificada': 'text-[var(--text-secondary)]', concluida: 'text-[var(--st-approved-text)]' };

function PlanRow({ state, code, period, onMove, onRemove, onOpen }: { state: AppState; code: string; period: number; onMove?: (d: number) => void; onRemove: () => void; onOpen: () => void }) {
  const c = getCourse(state, code)!;
  const av = availability(state, code, period);
  const I = AV_ICON[av.kind];
  return (
    <li className="flex items-center gap-2 rounded-xl border hairline bg-[var(--surface)] py-1.5 pl-2.5 pr-1 transition-colors duration-150 hover:border-[var(--border-strong)]">
      <I className={cx('size-4 shrink-0', AV_CLS[av.kind])} aria-label={av.kind} />
      <button onClick={onOpen} className="focus-ring press-row -my-1 min-w-0 flex-1 rounded-lg px-1 py-1 text-left hover:text-[var(--primary-text)]" title={av.reasons.join(' ')}>
        <div className="flex flex-wrap items-center gap-x-1.5">
          <span className="font-mono text-xs font-bold">{code}</span>
          <span className="tabular muted text-xs">{c.credits} cr</span>
          {c.category !== 'obrigatoria' && <span className="rounded bg-[var(--primary-muted)] px-1.5 text-[10.5px] font-semibold text-[var(--primary-text)]">{CATEGORY_INFO[c.category].short}</span>}
          {state.records[code]?.attempts.some((a) => a.result === 'reprovada') && <span className="rounded bg-[var(--st-failed-bg)] px-1.5 text-[10.5px] font-semibold text-[var(--st-failed-text)]">refazer</span>}
        </div>
        <div className="text-[13px] leading-snug">{c.name}</div>
        {av.kind === 'bloqueada' && <div className="text-[11px] leading-snug text-[var(--st-failed-text)]">{av.reasons[0]}</div>}
      </button>
      {onMove && (
        <span className="flex shrink-0">
          {/* o próximo período é o mais cedo possível: ali não há o que antecipar */}
          {period > nextPeriod(state) && (
            <button onClick={() => onMove(-1)} aria-label="Antecipar" title="Antecipar um período" className={iconBtn}>
              <ArrowLeft className="size-4" />
            </button>
          )}
          <button onClick={() => onMove(1)} aria-label="Adiar" title="Adiar um período" className={iconBtn}>
            <ArrowRight className="size-4" />
          </button>
        </span>
      )}
      <button onClick={onRemove} aria-label={`Remover ${code} do planejamento`} title="Remover do planejamento" className={cx(iconBtn, 'hover:bg-[var(--st-failed-bg)] hover:text-[var(--st-failed-text)]')}>
        <X className="size-4" />
      </button>
    </li>
  );
}

function AddCourse({ state, period, onAdd }: { state: AppState; period: number; onAdd: (code: string) => void }) {
  const opts = OBLIGATORY.filter((c) => !['aprovada', 'cursando'].includes(statusOf(state, c.code)) && plannedPeriodOf(state, c.code) !== period)
    .map((c) => ({ c, av: availability(state, c.code, period) }))
    .sort((a, b) => (a.av.kind === 'bloqueada' ? 1 : 0) - (b.av.kind === 'bloqueada' ? 1 : 0) || a.c.layout!.col - b.c.layout!.col);
  return (
    <SelectMenu
      label={`Adicionar disciplina ao ${period}º período`}
      placeholder="+ Adicionar obrigatória…"
      className="text-xs sm:text-xs"
      value=""
      options={opts.map(({ c, av }) => {
        const on = plannedPeriodOf(state, c.code);
        return { value: c.code, label: `${av.kind === 'bloqueada' ? '🔒 ' : av.kind === 'condicional' ? '◔ ' : ''}${c.code} — ${c.name} (${c.credits} cr)${on ? ` · hoje no ${on}º` : ''}` };
      })}
      onChange={onAdd}
    />
  );
}

export function PlanningPage() {
  const { state, dispatch } = useStore();
  const { select } = useUiActions();
  const [advancing, setAdvancing] = useState(false);
  const np = nextPeriod(state);
  const s = state.settings;
  const byP = useMemo(() => plannedByPeriod(state), [state]);
  const next = byP[np] ?? [];
  const nextLoad = loadOf(state, next);
  const after = paceAfterCurrent(state);
  const cp = useMemo(() => criticalPath(state), [state]);
  const lastCol = Math.max(s.targetPeriods, ...Object.keys(byP).map(Number), np);
  // planejadas do período em andamento (aguardando inscrição) continuam visíveis na sua coluna
  const firstCol = byP[s.currentPeriod]?.length ? s.currentPeriod : np;
  // além do limite de colunas, só os períodos que têm disciplina
  const shown = periodRange(firstCol, lastCol);
  const cols = [...shown, ...Object.keys(byP).map(Number).filter((p) => p > shown[shown.length - 1]).sort((a, b) => a - b)];
  const unallocated = OBLIGATORY.filter((c) => !['aprovada', 'cursando'].includes(statusOf(state, c.code)) && !plannedPeriodOf(state, c.code));
  const suggestions = unallocated
    .map((c) => ({ c, av: availability(state, c.code, np), crit: cp.nodes[c.code] }))
    .filter((x) => x.av.kind !== 'bloqueada')
    .sort((a, b) => (b.crit?.chainFromHere ?? 0) - (a.crit?.chainFromHere ?? 0) || (b.crit?.allUnlocks.length ?? 0) - (a.crit?.allUnlocks.length ?? 0));
  const plan = (code: string, period: number | null) => dispatch({ type: 'planIn', code, period }, period ? `${code} → ${period}º período` : `${code} removida do planejamento`);
  const blockedNext = next.filter((c) => availability(state, c, np).kind === 'bloqueada');
  const byCat = next.reduce<Record<string, number>>((a, c) => {
    const x = getCourse(state, c)!;
    a[x.category] = (a[x.category] ?? 0) + x.credits;
    return a;
  }, {});

  return (
    <div className="scroll-thin h-full overflow-y-auto">
      <div className="mx-auto max-w-[1400px] space-y-5 px-4 py-4 lg:px-6 lg:py-6">
        <div className="flex flex-wrap items-end justify-between gap-3 lg:pr-14">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Planejamento</h1>
            <p className="muted text-sm">
              Período atual: {s.currentPeriod}º ({s.currentTerm}) · meta: {s.targetPeriods}º período · prazo máximo: {s.maxPeriods}º
            </p>
          </div>
          <Btn variant="primary" onClick={() => setAdvancing(true)}>
            <ChevronsRight className="size-4" /> Avançar período
          </Btn>
        </div>

        {/* Meu próximo período */}
        <Card
          title={
            <span className="flex items-center gap-2">
              <CalendarCheck2 className="size-5 text-[var(--st-planned-text)]" /> Meu próximo período — {np}º
            </span>
          }
        >
          <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr] [&>*]:min-w-0">
            <div>
              <ul className="space-y-1.5" data-testid="next-period-list">
                {next.length === 0 && <li className="muted rounded-xl border border-dashed hairline p-5 text-center text-sm">Nenhuma disciplina planejada. Marque disciplinas como “Planejada” na grade ou use as sugestões.</li>}
                {next.map((code) => (
                  <PlanRow key={code} state={state} code={code} period={np} onOpen={() => select(code)} onRemove={() => plan(code, null)} onMove={(d) => d > 0 && plan(code, np + 1)} />
                ))}
              </ul>
              <div className="mt-3">
                <AddCourse state={state} period={np} onAdd={(c) => plan(c, np)} />
              </div>
            </div>
            <div className="space-y-3">
              <div onPointerMove={trackLight} className="grid grid-cols-3 gap-2 text-center">
                <div data-luz="planejada" className="spot rounded-xl bg-[var(--st-planned-bg)] p-2.5">
                  <div className="tabular text-xl font-semibold text-[var(--st-planned-text)] ">{nextLoad.credits}</div>
                  <div className="muted text-[11px]">créditos</div>
                </div>
                <div data-luz="neutra" className="spot rounded-xl bg-[var(--surface-2)] p-2.5">
                  <div className="tabular text-xl font-semibold">{nextLoad.hours}</div>
                  <div className="muted text-[11px]">horas</div>
                </div>
                <div data-luz="neutra" className="spot rounded-xl bg-[var(--surface-2)] p-2.5">
                  <div className="tabular text-xl font-semibold">{after.avgCredits === null ? '—' : fmt(after.avgCredits, 1)}</div>
                  <div className="muted text-[11px]">média necessária</div>
                </div>
              </div>
              {after.avgCredits !== null && (
                <div>
                  <div className="muted mb-1 flex justify-between gap-3 text-xs">
                    <span>Carga planejada × média necessária (após aprovação nas atuais)</span>
                    <span className={cx('tabular shrink-0 font-semibold', nextLoad.credits >= after.avgCredits && 'text-[var(--st-approved-text)]')}>{nextLoad.credits >= after.avgCredits ? 'meta atingida' : `faltam ${fmt(after.avgCredits - nextLoad.credits, 1)} cr`}</span>
                  </div>
                  <Bar total={Math.max(after.avgCredits, nextLoad.credits, s.loadWarning)} className="h-2.5" segments={[{ value: nextLoad.credits, className: nextLoad.credits > s.loadWarning ? 'bg-[var(--st-failed)]' : 'bg-[var(--st-planned)]' }]} />
                </div>
              )}
              <div className="flex flex-wrap gap-1.5 text-xs">
                {Object.entries(byCat).map(([k, v]) => (
                  <span key={k} className="rounded-full bg-[var(--surface-2)] px-2 py-0.5">
                    {CATEGORY_INFO[k as keyof typeof CATEGORY_INFO].short}: <b className="tabular">{v} cr</b>
                  </span>
                ))}
              </div>
              {nextLoad.credits > s.loadWarning && (
                <p className="flex gap-1.5 rounded-lg bg-[var(--st-progress-bg)] p-2.5 text-xs text-[var(--st-progress-text)] ">
                  <AlertTriangle className="size-4 shrink-0" /> Carga acima do seu limite pessoal de {s.loadWarning} créditos (ajustável em Configurações). Aviso informativo — não é regra institucional.
                </p>
              )}
              {blockedNext.length > 0 && (
                <p className="flex gap-1.5 rounded-lg bg-[var(--st-failed-bg)] p-2.5 text-xs text-[var(--st-failed-text)] ">
                  <Lock className="size-4 shrink-0" /> {blockedNext.join(', ')}: requisito conhecido não atendido.
                </p>
              )}
              <div>
                <h3 className="mb-1.5 text-sm font-semibold">Sugestões cursáveis (prioridade pelo caminho crítico)</h3>
                <ul className="space-y-1">
                  {suggestions.slice(0, 7).map(({ c, av, crit }) => (
                    <li key={c.code} className="-mx-1 flex items-center gap-2 rounded-lg px-1 text-sm transition-colors duration-150 hover:bg-[var(--wash)]">
                      {av.kind === 'condicional' ? <Clock3 className="size-3.5 text-[var(--st-progress-text)]" aria-label="depende das atuais" /> : <CheckCircle2 className="size-3.5 text-[var(--st-approved-text)]" />}
                      <button onClick={() => select(c.code)} className="focus-ring min-w-0 flex-1 rounded py-1 text-left leading-snug hover:text-[var(--primary-text)] pointer-coarse:min-h-11">
                        <span className="font-mono text-xs font-semibold">{c.code}</span> {c.name}
                      </button>
                      <span className="muted tabular shrink-0 text-[11px]" title="cadeia de dependências a partir desta disciplina">
                        cadeia {crit?.chainFromHere ?? 1}
                      </span>
                      <button onClick={() => plan(c.code, np)} className={cx(planTone, 'focus-ring press relative grid size-7 shrink-0 place-items-center rounded-lg pointer-coarse:size-9 pointer-coarse:after:absolute pointer-coarse:after:-inset-1')} aria-label={`Planejar ${c.code}`} title={`Planejar para o ${np}º período`}>
                        <Plus className="size-4" />
                      </button>
                    </li>
                  ))}
                  {suggestions.length === 0 && <li className="muted text-sm">Nenhuma obrigatória disponível fora do plano.</li>}
                </ul>
                <p className="muted mt-1.5 text-[11px]">◔ = disponível se aprovado nas atuais. Oferta e horários não são considerados.</p>
              </div>
            </div>
          </div>
        </Card>

        {/* Períodos futuros */}
        <Card title="Períodos até a formatura" action={<span className="muted text-xs">{unallocated.length} obrigatórias ainda sem período</span>}>
          <div onPointerMove={trackLight} className="scroll-thin -mx-1 flex snap-x scroll-px-1 gap-3 overflow-x-auto px-1 pb-2">
            {cols.map((p) => {
              const codes = byP[p] ?? [];
              const load = loadOf(state, codes);
              const over = load.credits > s.loadWarning;
              return (
                <div key={p} data-luz={(p === np ? 'planejada' : p === s.currentPeriod ? 'cursando' : p > s.targetPeriods ? 'reprovada' : 'marca') satisfies Luz} className={cx('spot flex w-[280px] shrink-0 snap-start flex-col rounded-2xl border p-3 pointer-coarse:w-[min(320px,82vw)]', p > s.targetPeriods ? 'border-[var(--st-failed-border)]' : p === np ? 'border-[var(--st-planned-border)]' : p === s.currentPeriod ? 'border-[var(--st-progress-border)]' : 'border-transparent', p === np ? 'bg-[var(--st-planned-bg)]' : p === s.currentPeriod ? 'bg-[var(--st-progress-bg)]' : 'bg-[var(--surface-2)]')}>
                  <div className="mb-2 flex items-baseline justify-between">
                    <span className="font-semibold">
                      {p}º período{p === np && <span className="ml-1 text-xs font-medium text-[var(--st-planned-text)]">próximo</span>}
                      {p === s.currentPeriod && <span className="ml-1 text-xs font-medium text-[var(--st-progress-text)]">em andamento</span>}
                      {p > s.targetPeriods && <span className="ml-1 text-xs font-medium text-[var(--st-failed-text)]">após a meta</span>}
                    </span>
                    <span className={cx('tabular text-xs', over ? 'font-semibold text-[var(--st-failed-text)]' : 'muted')}>
                      {load.credits} cr · {load.hours} h
                    </span>
                  </div>
                  <Bar total={Math.max(s.preferredLoad, load.credits)} className="mb-2 h-1.5" segments={[{ value: load.credits, className: over ? 'bg-[var(--st-failed)]' : 'bg-[var(--st-planned)]' }]} />
                  {codes.length === 0 && <p className="muted py-3 text-center text-xs">Nada planejado ainda.</p>}
                  <ul className="mb-2 space-y-1.5">
                    {codes.map((code) => (
                      <PlanRow key={code} state={state} code={code} period={p} onOpen={() => select(code)} onRemove={() => plan(code, null)} onMove={(d) => plan(code, Math.max(np, p + d))} />
                    ))}
                  </ul>
                  <div className="mt-auto">
                    <AddCourse state={state} period={p} onAdd={(c) => plan(c, p)} />
                  </div>
                </div>
              );
            })}
          </div>
          {unallocated.length > 0 && (
            <div className="mt-3">
              <h3 className="mb-1.5 text-sm font-semibold">Obrigatórias ainda não alocadas</h3>
              <div className="flex flex-wrap gap-1.5">
                {unallocated.map((c) => (
                  <button key={c.code} onClick={() => select(c.code)} title={c.name} className="focus-ring press lift inline-flex items-center gap-1.5 rounded-lg border hairline px-2.5 py-1.5 text-xs pointer-coarse:min-h-11">
                    <span className="font-mono font-semibold">{c.code}</span>
                    <span className="muted">{c.credits}cr</span>
                    {availability(state, c.code).kind === 'bloqueada' && <Lock className="size-3 text-[var(--text-secondary)]" />}
                  </button>
                ))}
              </div>
            </div>
          )}
          <p className="muted mt-3 text-xs">As eletivas planejadas aparecem aqui quando recebem um período. A carga considera o seu limite pessoal ({s.loadWarning} cr) e a carga desejada ({s.preferredLoad} cr).</p>
        </Card>

        <div className="grid gap-5 xl:grid-cols-2 [&>*]:min-w-0">
          <Simulator />
          <CriticalPathCard />
        </div>
      </div>
      {advancing && <AdvanceWizard onClose={() => setAdvancing(false)} />}
    </div>
  );
}

// ───────────────────────── Simulador ─────────────────────────

function Simulator() {
  const { state, dispatch } = useStore();
  const [target, setTarget] = useState(state.settings.targetPeriods);
  const [assume, setAssume] = useState(true);
  const [failed, setFailed] = useState<string[]>([]);
  const [sandbox, setSandbox] = useState<AppState | null>(null);
  // o plano simulado é uma cópia: se os dados reais mudarem, ele é descartado para não ficar desatualizado
  useEffect(() => setSandbox(null), [state]);
  const base = sandbox ?? state;
  const enrolled = Object.entries(state.records).filter(([, r]) => r.status === 'cursando').map(([c]) => c);
  const scen = assume ? withCurrentApproved(base, failed) : base;
  const pace = assume ? paceAfterCurrent(base, target, failed) : paceNow(base, target);
  const o = overall(scen);
  const cp = criticalPath(scen, false);
  const np = nextPeriod(state);
  const planned = useMemo(() => plannedByPeriod(base), [base]);
  const plannedCodes = Object.entries(planned).flatMap(([p, cs]) => cs.map((c) => ({ c, p: Number(p) })));
  const periodsLeft = pace.periodsLeft;
  const feasible = cp.minPeriods <= periodsLeft;

  const move = (code: string, p: number | null) => setSandbox(reduce(clone(base), { type: 'planIn', code, period: p }));

  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          <FlaskConical className="size-5 text-[var(--primary-text)]" /> Simulador de cenários
        </span>
      }
      action={sandbox && <span className="rounded-full bg-[var(--primary-muted)] px-2 py-0.5 text-[11px] font-semibold text-[var(--primary-text)] ">plano simulado</span>}
    >
      <p className="muted mb-3 text-xs">Nada aqui altera seu histórico real até você aplicar explicitamente.</p>
      <div className="mb-3 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Meta de formatura" onKeyDown={moveInGroup}>
        {[10, 11, 12].map((t) => (
          <button key={t} role="radio" aria-checked={target === t} tabIndex={target === t || (t === 10 && ![10, 11, 12].includes(target)) ? 0 : -1} onClick={() => setTarget(t)} className={cx('focus-ring press rounded-lg border px-3 py-1.5 text-sm font-medium pointer-coarse:min-h-11', target === t ? 'border-transparent bg-[var(--primary)] text-white' : 'hairline lift')}>
            {t} períodos
          </button>
        ))}
        <label className="flex items-center gap-1.5 rounded-lg border hairline pl-2 text-sm focus-within:border-[var(--primary)]">
          Personalizada
          <NumberInput box="inline-block w-[74px] pointer-coarse:w-32" min={state.settings.currentPeriod} max={state.settings.maxPeriods} value={target} onChange={(e) => setTarget(Number(e.target.value) || target)} className="w-full bg-transparent py-1 outline-none pointer-coarse:min-h-11" aria-label="Meta personalizada" />
        </label>
      </div>
      <label className="mb-2 flex items-center gap-2 text-sm pointer-coarse:min-h-11">
        <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={assume} onChange={(e) => setAssume(e.target.checked)} />
        Supor aprovação nas disciplinas atuais ({enrolled.length})
      </label>
      {assume && (
        <div className="mb-3 flex flex-wrap gap-1.5">
          {enrolled.map((c) => (
            <button key={c} onClick={() => setFailed((f) => (f.includes(c) ? f.filter((x) => x !== c) : [...f, c]))} className={cx('focus-ring press rounded-lg border px-2 py-1 font-mono text-[11px] font-semibold pointer-coarse:min-h-10', failed.includes(c) ? 'border-[var(--st-failed)] bg-[var(--st-failed-bg)] text-[var(--st-failed-text)]' : 'hairline lift')} aria-pressed={failed.includes(c)} title="Clique para simular reprovação">
              {failed.includes(c) ? '✕ ' : ''}
              {c}
            </button>
          ))}
          <span className="muted self-center text-[11px]">← toque para simular reprovação</span>
        </div>
      )}

      <div onPointerMove={trackLight} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <SimStat label="Períodos restantes" value={String(periodsLeft)} />
        <SimStat label="Média de créditos" value={pace.avgCredits === null ? '—' : fmt(pace.avgCredits, 1)} />
        <SimStat label="Média de horas" value={pace.avgHours === null ? '—' : fmt(pace.avgHours, 0)} />
        <SimStat label="Cadeia mínima" value={`${cp.minPeriods} per.`} tone={feasible ? 'text-[var(--st-approved-text)]' : 'text-[var(--st-failed-text)]'} />
      </div>
      {pace.note && <p className="mt-2 text-xs text-[var(--st-failed-text)]">{pace.note}</p>}
      <p className={cx('mt-2 text-xs', feasible ? 'text-[var(--st-approved-text)] ' : 'text-[var(--st-failed-text)]')}>
        {feasible
          ? `Compatível com as dependências conhecidas: a cadeia mais longa exige ${cp.minPeriods} período(s).`
          : `Incompatível: a cadeia de pré-requisitos exige ao menos ${cp.minPeriods} períodos e restam ${periodsLeft}.`}{' '}
        Estimativa otimista (não considera oferta nem horários).
      </p>

      <h3 className="mb-1.5 mt-4 text-sm font-semibold">Pendências por categoria no cenário</h3>
      <div className="space-y-1.5">
        {Object.values(o.categories).map((c) => (
          <div key={c.id} className="flex items-center gap-2 text-xs">
            <span className="w-28 shrink-0 sm:w-32">{CATEGORY_INFO[c.id].short}</span>
            <Bar total={1} className="h-1.5" segments={[{ value: c.required.credits ? c.effective.credits / c.required.credits : c.effective.hours / c.required.hours, className: 'bg-[var(--st-approved)]' }]} />
            <span className="tabular muted w-24 shrink-0 text-right">{c.id === 'ace' ? `${c.remaining.hours} h` : `${c.remaining.credits} cr`} faltam</span>
          </div>
        ))}
      </div>

      <h3 className="mb-1.5 mt-4 text-sm font-semibold">Adiar ou antecipar (simulado)</h3>
      {plannedCodes.length === 0 && <p className="muted text-xs">Planeje disciplinas acima para simular mudanças de período.</p>}
      <ul className="max-h-56 space-y-1 overflow-y-auto scroll-thin">
        {plannedCodes.map(({ c, p }) => (
          <li key={c} className="flex items-center gap-2 text-sm">
            <span className="font-mono text-xs font-semibold">{c}</span>
            <span className="min-w-0 flex-1 text-xs leading-snug">{getCourse(state, c)?.name}</span>
            <SelectMenu
              compact
              label={`Período simulado de ${c}`}
              value={String(p)}
              options={periodRange(np, state.settings.maxPeriods).map((x) => ({ value: String(x), label: `${x}º` }))}
              onChange={(v) => move(c, Number(v))}
            />
          </li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap gap-2">
        {sandbox && (
          <>
            <Btn
              variant="primary"
              onClick={() => {
                if (!confirm('Aplicar o plano simulado (períodos planejados) ao seu planejamento real? O histórico acadêmico não é alterado.')) return;
                // copia apenas campos de planejamento; aprovadas/cursando permanecem intactas
                const plan = Object.fromEntries(Object.entries(sandbox.records).map(([k, r]) => [k, { status: r.status, plannedPeriod: r.plannedPeriod }]));
                dispatch({ type: 'applyPlan', plan, electives: sandbox.electives }, 'Plano simulado aplicado');
                setSandbox(null);
              }}
            >
              Aplicar plano simulado
            </Btn>
            <Btn variant="ghost" onClick={() => setSandbox(null)}>
              Descartar simulação
            </Btn>
          </>
        )}
        {target !== state.settings.targetPeriods && (
          <Btn onClick={() => dispatch({ type: 'updateSettings', patch: { targetPeriods: target } }, `Meta alterada para ${target} períodos`)}>Definir {target} períodos como meta</Btn>
        )}
      </div>
    </Card>
  );
}

function SimStat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div data-luz="neutra" className="spot rounded-xl bg-[var(--surface-2)] px-3 py-2">
      <div className={cx('tabular text-lg font-semibold', tone)}>{value}</div>
      <div className="muted text-[11px]">{label}</div>
    </div>
  );
}

// ───────────────────────── Caminho crítico ─────────────────────────

function CriticalPathCard() {
  const { state } = useStore();
  const { select } = useUiActions();
  const [assume, setAssume] = useState(true);
  const cp = useMemo(() => criticalPath(state, assume), [state, assume]);
  const s = state.settings;
  const left = s.targetPeriods - (assume ? s.currentPeriod : s.completedPeriods);
  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          <Route className="size-5 text-[var(--st-failed-text)]" /> Caminho crítico
        </span>
      }
    >
      <label className="mb-3 flex items-center gap-2 text-sm pointer-coarse:min-h-11">
        <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={assume} onChange={(e) => setAssume(e.target.checked)} />
        Considerar aprovação nas disciplinas atuais
      </label>
      <div onPointerMove={trackLight} data-luz="reprovada" className="spot rounded-xl bg-[var(--st-failed-bg)] p-3.5">
        <div className="text-sm">
          Estimativa otimista de períodos mínimos: <b className="tabular text-lg">{cp.minPeriods}</b> <span className="muted">(restam {left} até a meta)</span>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {cp.longestChain.map((c, i) => (
            <span key={c} className="flex items-center gap-1">
              {i > 0 && <ArrowRight className="size-3.5 opacity-50" />}
              <button onClick={() => select(c)} title={getCourse(state, c)?.name} className="focus-ring press rounded-lg bg-[var(--surface)] px-2 py-1 font-mono text-xs font-semibold shadow-sm hover:text-[var(--primary-text)] pointer-coarse:min-h-11">
                {c}
              </button>
            </span>
          ))}
        </div>
        <p className="muted mt-2 text-[11px]">Baseado apenas nas setas da grade (correquisitos podem ocorrer no mesmo período). Não considera oferta, horários nem regras institucionais não documentadas.</p>
      </div>
      <h3 className="mb-1.5 mt-4 text-sm font-semibold">Disciplinas que mais bloqueiam outras</h3>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="muted text-left text-xs">
              <th className="pb-1.5 font-medium">Disciplina</th>
              <th className="pb-1.5 pl-2 text-right font-medium max-sm:text-[11px]" title="Sequência mais longa a partir dela">Cadeia</th>
              <th className="pb-1.5 pl-2 text-right font-medium max-sm:text-[11px]">Diretas</th>
              <th className="pb-1.5 pl-2 text-right font-medium max-sm:text-[11px]">Indiretas</th>
              <th className="pb-1.5 pl-2 text-right font-medium max-sm:text-[11px]" title="Período relativo mais cedo possível">Início</th>
            </tr>
          </thead>
          <tbody>
            {cp.ranking.slice(0, 12).map((n) => (
              <tr key={n.code} className="border-t hairline transition-colors duration-150 hover:bg-[var(--wash)]">
                <td className="py-1.5">
                  <button onClick={() => select(n.code)} className="focus-ring flex flex-wrap items-center gap-x-1.5 rounded text-left hover:text-[var(--primary-text)] pointer-coarse:min-h-11">
                    {n.critical && <span className="size-1.5 rounded-full bg-[var(--st-failed)]" title="Crítica" />}
                    <span className="font-mono text-xs font-semibold">{n.code}</span>
                    <span className="text-xs">{getCourse(state, n.code)?.name}</span>
                    <StatusChip status={statusOf(state, n.code)} small />
                  </button>
                </td>
                <td className="tabular text-right">{n.chainFromHere}</td>
                <td className="tabular text-right">{n.directUnlocks.length}</td>
                <td className="tabular text-right">{n.allUnlocks.length}</td>
                <td className="tabular muted text-right">+{n.earliest}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted mt-2 text-[11px]">“Início +1” = pode ser cursada já no próximo período cursável.</p>
    </Card>
  );
}

// ───────────────────────── Avanço de período ─────────────────────────

export function AdvanceWizard({ onClose }: { onClose: () => void }) {
  const { state, dispatch } = useStore();
  const enrolled = Object.entries(state.records).filter(([, r]) => r.status === 'cursando').map(([c]) => c);
  const [res, setRes] = useState<Record<string, { result: 'aprovada' | 'reprovada'; grade?: number }>>(() => Object.fromEntries(enrolled.map((c) => [c, { result: 'aprovada' as const }])));
  const [inc, setInc] = useState(true);
  /** texto digitado por disciplina: só vira nota se for válido */
  const [gradeText, setGradeText] = useState<Record<string, string>>({});
  const parsed = Object.fromEntries(enrolled.map((c) => [c, parseGrade(gradeText[c] ?? '')]));
  const invalid = enrolled.filter((c) => !parsed[c].ok);
  const s = state.settings;
  return (
    <Modal
      open
      onClose={onClose}
      title={`Encerrar o ${s.currentPeriod}º período (${s.currentTerm})`}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose}>
            Cancelar
          </Btn>
          <Btn
            variant="primary"
            disabled={invalid.length > 0}
            onClick={() => {
              if (invalid.length) return;
              const results = Object.fromEntries(enrolled.map((c) => {
                const g = parsed[c];
                return [c, g.ok && g.value !== undefined ? { ...res[c], grade: g.value } : { result: res[c].result }];
              }));
              if (!confirm(`Confirmar o avanço para o ${s.currentPeriod + 1}º período? Os resultados informados serão registrados no histórico.`)) return;
              // planejadas NUNCA viram "cursando" automaticamente; fromTerm impede avanço em dobro
              dispatch({ type: 'advancePeriod', results, promote: [], incrementCompleted: inc, fromTerm: s.currentTerm }, `Avançou para o ${s.currentPeriod + 1}º período`);
              onClose();
            }}
          >
            Confirmar avanço
          </Btn>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        <div>
          <h3 className="mb-2 font-semibold">1. Resultado das disciplinas cursadas</h3>
          {enrolled.length === 0 && <p className="muted">Nenhuma disciplina em andamento.</p>}
          <ul className="space-y-1.5">
            {enrolled.map((c) => (
              <li key={c} className="flex items-center gap-2 border-b hairline pb-1.5 last:border-0">
                <span className="min-w-0 flex-1 text-xs leading-snug sm:flex sm:items-baseline sm:gap-2">
                  <span className="block font-mono font-semibold">{c}</span>
                  {getCourse(state, c)?.name}
                </span>
                <input aria-label={`Nota de ${c}`} aria-invalid={!parsed[c].ok} placeholder="nota" inputMode="decimal" className={cx('tabular w-16 rounded-lg border hairline bg-transparent px-2 py-1.5 text-center text-xs outline-none focus:border-[var(--primary)] pointer-coarse:min-h-11', !parsed[c].ok && 'border-[var(--st-failed-text)]')} value={gradeText[c] ?? ''} onChange={(e) => setGradeText((t) => ({ ...t, [c]: e.target.value }))} onBlur={() => { const g = parsed[c]; if (g.ok && g.value !== undefined) { const result = resultOf(g.value); setRes((r) => ({ ...r, [c]: { ...r[c], result } })); } }} />
                <SelectMenu
                  compact
                  label={`Resultado de ${c}`}
                  value={res[c]?.result ?? ''}
                  options={[
                    { value: 'aprovada', label: 'Aprovado' },
                    { value: 'reprovada', label: 'Reprovado' },
                  ]}
                  onChange={(result) => setRes((r) => ({ ...r, [c]: { ...r[c], result } }))}
                />
              </li>
            ))}
          </ul>
          {invalid.length > 0 && <p className="mt-2 text-xs text-[var(--st-failed-text)]">{(parsed[invalid[0]] as { error: string }).error} ({invalid.join(', ')})</p>}
        </div>
        <p className="muted text-xs">As disciplinas planejadas continuam planejadas (azuis). Marque cada uma como “cursando” na grade quando a inscrição for confirmada.</p>
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-0.5 size-4 accent-[var(--primary)]" checked={inc} onChange={(e) => setInc(e.target.checked)} />
          <span>
            Incrementar períodos integralizados ({s.completedPeriods} → {s.completedPeriods + 1})
            <span className="muted block text-xs">Confirme com o BOA: a UFRJ calcula períodos integralizados pela RES 10/2004, não por semestres transcorridos.</span>
          </span>
        </label>
        <p className="muted text-xs">ACE: atualize as atividades complementares na aba própria.</p>
      </div>
    </Modal>
  );
}
