import { CircleHelp, Columns3, History, Info, Lock, Network } from 'lucide-react';
import { useMemo, useState } from 'react';
import { DRAWERS, OBLIGATORY, PERIODS } from '../data/curriculum';
import { accumulatedCr } from '../domain/cr';
import { canClosePeriod, drawerSummaries, overall, paceAfterCurrent, paceNow } from '../domain/engine';
import { AdvanceWizard } from './PlanningPage';
import { CourseTile, DrawerTile, tileInfo } from '../components/CourseTile';
import { CurriculumGrid } from '../components/CurriculumGrid';
import { useUiActions } from '../state/ui';
import { useStore } from '../state/store';
import { Bar, cx, hoverLift, Modal, moveInGroup, Ring, segBtn, segCls, trackLight } from '../ui/kit';
import { fmt, pct, STATUS, STATUS_ORDER } from '../ui/status';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** CRA: mesma superfície dos demais indicadores (o destaque é só o valor em roxo); a explicação abre sob demanda */
function CrCard() {
  const { state } = useStore();
  const [info, setInfo] = useState(false);
  const cr = useMemo(() => accumulatedCr(state), [state]);
  const title = cr.estimated && cr.value !== null ? 'CRA estimado' : 'CRA';
  const missing = cr.missingFailures + cr.missingApprovals;
  const boa = state.boaSnapshot;
  return (
    <>
      <div className={cx(KPI.card, 'min-w-[126px]')} data-testid="cr">
        <div className="flex items-center justify-between gap-1">
          <div className={KPI.label}>{title}</div>
          <button onClick={() => setInfo(true)} aria-label="Como o CRA é calculado" aria-haspopup="dialog" className="focus-ring press relative -my-1 -mr-1.5 rounded-full p-1 text-[var(--primary-text)] after:absolute after:-inset-2.5 hover:bg-[var(--surface-2)]">
            <Info className="size-4" aria-hidden />
          </button>
        </div>
        <div className={cx(KPI.value, 'text-[var(--primary-text)]')}>
          <span>{cr.rounded === null ? '—' : fmt(cr.rounded, 1)}</span>
          <span className={KPI.unit}> / 10</span>
        </div>
        <Bar total={10} className="mt-2 h-1.5" segments={[{ value: cr.value ?? 0, className: 'brand-gradient' }]} label="CRA na escala de 0 a 10" />
        <div className={KPI.sub}>{cr.value === null ? 'sem notas registradas' : missing ? `${missing} sem nota` : `${cr.credits} cr com nota`}</div>
      </div>
      <Modal open={info} onClose={() => setInfo(false)} title={title === 'CRA' ? 'CRA: coeficiente de rendimento acumulado' : title}>
        <div className="space-y-3 text-sm leading-relaxed">
          <p>
            Média das notas finais de todas as tentativas, ponderada pelos créditos: <b>soma de nota × créditos ÷ soma dos créditos</b>.
          </p>
          <p>Entram aprovações e reprovações com nota, inclusive eletivas. Ficam de fora disciplinas em andamento ou planejadas, dispensas, trancamentos e atividades sem créditos.</p>
          {cr.value !== null && (
            <p>
              Cálculo atual: {fmt(cr.points, 1)} pontos ÷ {fmt(cr.credits)} créditos = <b>{fmt(cr.value, 4)}</b> ({plural(cr.counted, 'resultado', 'resultados')} com nota). Exibido com uma casa decimal, como no SIGA.
            </p>
          )}
          {missing > 0 && (
            <p className="rounded-xl bg-[var(--primary-muted)] p-3 text-[var(--text-primary)]">
              <b>Por que é uma estimativa?</b> Há {[cr.missingFailures > 0 && plural(cr.missingFailures, 'reprovação', 'reprovações'), cr.missingApprovals > 0 && plural(cr.missingApprovals, 'aprovação', 'aprovações')].filter(Boolean).join(' e ')} sem nota registrada. Elas não são tratadas como zero, então o valor pode diferir do CRA oficial
              {boa.cr > 0 && ` (${fmt(boa.cr, 1)} no BOA de ${boa.date.split('-').reverse().join('/')})`}.
            </p>
          )}
          <p className="muted text-xs">Regra: Resolução CEG 15/1971, arts. 9º a 11. O valor oficial é o do SIGA.</p>
        </div>
      </Modal>
    </>
  );
}

// anatomia única dos seis indicadores: rótulo, valor, barra (quando há progresso) e apoio.
// `@max-[1070px]`: a faixa (não a janela) ficou estreita, como a 1280 px com o menu aberto; compacta em vez de cortar
const KPI = {
  card: cx('surface shadow-card spot snap-start rounded-2xl px-4 py-2.5 lg:min-w-0 lg:px-4 lg:@max-[1070px]:px-2.5', hoverLift),
  label: 'muted text-xs font-medium whitespace-nowrap lg:@max-[1070px]:text-[11px] lg:@max-[1070px]:tracking-tight',
  value: 'tabular mt-1 whitespace-nowrap text-2xl font-semibold leading-none tracking-tight lg:@max-[1070px]:text-xl',
  unit: 'muted text-xs font-medium tracking-normal',
  sub: 'tabular muted mt-1 whitespace-nowrap text-[11px] leading-snug',
  lines: 'tabular muted mt-1.5 text-[11px] leading-snug',
};

export function KpiStrip() {
  const { state } = useStore();
  const o = useMemo(() => overall(state), [state]);
  const now = useMemo(() => paceNow(state), [state]);
  const after = useMemo(() => paceAfterCurrent(state), [state]);
  const ace = o.categories.ace;
  const s = state.settings;
  const card = cx(KPI.card, 'min-w-[200px]');
  return (
    <div className="lg:@container">
      <div onPointerMove={trackLight} className="scroll-thin -mx-4 -mt-1 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 pb-1 pt-1 short:hidden lg:mx-0 lg:grid lg:grid-cols-[1.25fr_.85fr_1.25fr_.95fr_1fr_1.2fr] lg:@max-[1070px]:grid-cols-[1.4fr_.8fr_1.25fr_.85fr_1fr_1.2fr] lg:overflow-visible lg:px-0" data-testid="kpis">
        {/* progresso geral */}
        <div className={cx(card, 'flex items-center gap-3 lg:@max-[1070px]:gap-2')}>
          <Ring value={o.creditPct} size={64} stroke={6.5}>
            <span className="tabular text-[13px] font-bold leading-none">{pct(o.creditPct)}</span>
          </Ring>
          <div className="min-w-0 flex-1">
            <div className={KPI.label}>Graduação</div>
            <div className={KPI.value}>
              {fmt(o.effectiveCredits)}
              <span className={KPI.unit}> / {o.requiredCredits} cr</span>
            </div>
            <Bar total={1} className="mt-2 h-1.5" segments={[{ value: o.hoursPct, className: 'brand-gradient' }]} label="Progresso em horas" />
            <div className={KPI.sub}>{pct(o.hoursPct)} das horas</div>
          </div>
        </div>
        <CrCard />
        {/* créditos restantes */}
        <div className={card}>
          <div className={KPI.label}>Créditos restantes</div>
          <div className={KPI.value}>
            {fmt(o.remainingCredits)}
            <span className="ml-2 text-xs font-medium tracking-normal text-[var(--st-approved-text)] lg:@max-[1070px]:ml-1 lg:@max-[1070px]:text-[11px] lg:@max-[1070px]:tracking-tight" title="Se for aprovado em todas as disciplinas que está cursando">
              → {fmt(after.remainingCredits)} após as atuais
            </span>
          </div>
          <Bar
            total={o.requiredCredits}
            className="mt-2 h-1.5"
            label="Créditos por estado"
            segments={[
              { value: o.effectiveCredits, className: 'bg-[var(--st-approved)]', title: 'Aprovados' },
              { value: o.enrolledCredits, className: 'bg-[var(--st-progress)]', title: 'Cursando' },
              { value: o.plannedCredits, className: 'bg-[var(--st-planned)]', title: 'Planejados' },
            ]}
          />
          <div className={KPI.sub}>
            {o.enrolledCredits} cursando · {o.plannedCredits} planejados
          </div>
        </div>
        {/* meta de formatura */}
        <div className={card}>
          <div className={KPI.label}>Meta de formatura</div>
          <div className={KPI.value}>
            {s.targetPeriods}º<span className={KPI.unit}> período</span>
          </div>
          <div className={KPI.lines}>
            {Math.max(0, s.targetPeriods - s.currentPeriod)} após o atual
            <br />
            prazo máximo: {s.maxPeriods}º
          </div>
        </div>
        {/* média necessária */}
        <div className={card} title="Créditos restantes divididos pelos períodos que faltam até a meta">
          <div className={KPI.label}>Média necessária</div>
          <div className={KPI.value}>
            {now.avgCredits === null ? '—' : fmt(now.avgCredits, 1)}
            <span className={KPI.unit}> cr/período</span>
          </div>
          <div className={KPI.lines}>
            {fmt(now.remainingCredits)} cr ÷ {now.periodsLeft} períodos
            <br />
            <span title="Se for aprovado em todas as disciplinas que está cursando">se aprovado: {after.avgCredits === null ? '—' : fmt(after.avgCredits, 1)}</span>
          </div>
        </div>
        {/* atividades complementares (horas) */}
        <div className={card}>
          <div className={KPI.label}>Atividades complementares</div>
          <div className={KPI.value}>
            {fmt(ace.effective.hours)}
            <span className={KPI.unit}> / {ace.required.hours} h</span>
          </div>
          <div className={KPI.lines}>
            {fmt(ace.remaining.hours)} h restantes
            <br />
            {fmt(ace.enrolled.hours)} h em andamento
          </div>
        </div>
      </div>
    </div>
  );
}

const ARROWS = [
  ['var(--edge-ok)', undefined, 'Pré-requisito cumprido'],
  ['var(--edge-pending)', undefined, 'Pré-requisito pendente'],
  ['var(--edge-co)', '4 3', 'Correquisito'],
] as const;

/** Legenda completa (estados, marcas e setas): em linha a partir de tablets; no celular, dentro de um painel. */
export function Legend({ list }: { list?: boolean }) {
  const item = cx('inline-flex items-center', list ? 'gap-3' : 'gap-1.5 whitespace-nowrap');
  return (
    <div className={cx(list ? 'grid gap-3.5 text-sm' : 'hidden flex-wrap items-center gap-x-3.5 gap-y-1.5 text-[11.5px] sm:flex lg:max-[1360px]:gap-x-2 lg:max-[1360px]:text-[11px] lg:max-[1360px]:tracking-tight short:hidden')} role="group" aria-label="Legenda">
      {STATUS_ORDER.map((st) => {
        const S = STATUS[st];
        return (
          <span key={st} className={item}>
            <span className={cx('grid place-items-center rounded', list ? 'size-6' : 'size-4', S.chip)}>
              <S.icon className={list ? 'size-3.5' : 'size-2.5'} aria-hidden />
            </span>
            {S.label}
          </span>
        );
      })}
      <span className={item}>
        <span className={cx('grid place-items-center', list && 'size-6')}>
          <Lock className={cx('text-[var(--text-secondary)]', list ? 'size-4' : 'size-3.5')} aria-hidden />
        </span>
        Bloqueada
      </span>
      <span className={item}>
        <span className={cx('grid place-items-center', list && 'size-6')}>
          <History className={cx('text-[var(--st-failed-text)]', list ? 'size-4' : 'size-3.5')} aria-hidden />
        </span>
        Reprovação anterior
      </span>
      {ARROWS.map(([color, dash, text]) => (
        <span key={text} className={item}>
          <svg width={list ? 24 : 20} height="6" aria-hidden>
            <line x1="0" y1="3" x2="24" y2="3" stroke={color} strokeWidth="2" strokeDasharray={dash} />
          </svg>
          {text}
        </span>
      ))}
    </div>
  );
}

function PeriodView() {
  const { state } = useStore();
  const { select, openDrawer } = useUiActions();
  const [p, setP] = useState(Math.min(10, state.settings.currentPeriod));
  const drawers = drawerSummaries(state);
  const courses = OBLIGATORY.filter((c) => c.layout!.col === p).sort((a, b) => a.layout!.row - b.layout!.row);
  const ds = DRAWERS.filter((d) => d.period === p);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="scroll-thin flex gap-1.5 overflow-x-auto px-4 pb-3 lg:px-6" role="tablist" aria-label="Período" onKeyDown={moveInGroup}>
        {PERIODS.map((n) => {
          const cnt = OBLIGATORY.filter((c) => c.layout!.col === n);
          const done = cnt.filter((c) => state.records[c.code]?.status === 'aprovada').length;
          return (
            <button key={n} role="tab" aria-selected={p === n} tabIndex={p === n ? 0 : -1} onClick={() => setP(n)} className={cx('focus-ring press flex min-w-14 shrink-0 flex-col items-center rounded-xl border px-2.5 py-1.5', p === n ? 'border-transparent bg-[var(--primary)] text-white' : 'hairline lift bg-[var(--surface)]')}>
              <span className="text-sm font-semibold">{n}º</span>
              <span className="tabular text-[11px] opacity-85">
                {done}/{cnt.length}
              </span>
            </button>
          );
        })}
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 pb-6 lg:px-6">
        <div onPointerMove={trackLight} className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
          {courses.map((c) => (
            <div key={c.code} className="h-[108px]">
              <CourseTile {...tileInfo(state, c.code)} onSelect={select} compact />
            </div>
          ))}
          {ds.map((d) => (
            <div key={d.id} className="h-[108px]">
              <DrawerTile d={drawers.find((x) => x.id === d.id)!} onClick={() => openDrawer(d.id)} compact />
            </div>
          ))}
        </div>
        {courses.length + ds.length === 0 && <p className="muted p-6 text-center text-sm">Nenhuma disciplina neste período.</p>}
      </div>
    </div>
  );
}

export function GridPage() {
  const { state, dispatch } = useStore();
  const view = state.settings.gridView;
  const setView = (v: 'grid' | 'period') => dispatch({ type: 'updateSettings', patch: { gridView: v } });
  const closable = canClosePeriod(state);
  const [advancing, setAdvancing] = useState(false);
  const [legend, setLegend] = useState(false);
  const tabs = (
    <div className={segCls} role="tablist" aria-label="Modo de visualização" onKeyDown={moveInGroup}>
      {(
        [
          ['grid', 'Grade original', Network],
          ['period', 'Por período', Columns3],
        ] as const
      ).map(([v, l, I]) => (
        <button key={v} role="tab" aria-selected={view === v} tabIndex={view === v ? 0 : -1} onClick={() => setView(v)} className={segBtn(view === v)}>
          <I className="size-4" aria-hidden />
          {l}
        </button>
      ))}
    </div>
  );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="space-y-2 px-4 pt-2.5 short:pt-2 sm:space-y-3 sm:pt-3 lg:space-y-2.5 lg:px-6 lg:pt-3.5">
        <div className="hidden items-center justify-between gap-4 pr-14 lg:flex">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Minha Grade</h1>
            <p className="muted text-sm">
              {state.settings.currentPeriod}º período em andamento ({state.settings.currentTerm}) · toque em uma disciplina para ver detalhes e alterar o estado
            </p>
          </div>
          {tabs}
        </div>
        <KpiStrip />
        {closable && (
          <div className="flex items-center gap-3 rounded-xl border border-[var(--primary)]/30 bg-[var(--primary-muted)] px-3 py-2 text-sm">
            <span className="min-w-0 flex-1">Resultados do {state.settings.currentPeriod}º período registrados. O período pode ser encerrado.</span>
            <button onClick={() => setAdvancing(true)} className="focus-ring press shrink-0 rounded-lg bg-[var(--primary)] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[var(--primary-hover)] pointer-coarse:min-h-11">
              Encerrar período
            </button>
          </div>
        )}
        {advancing && <AdvanceWizard onClose={() => setAdvancing(false)} />}
        <div className="flex items-center justify-between gap-2 pb-1.5 sm:flex-wrap sm:pb-2 short:flex-nowrap short:pb-1.5">
          <div className="lg:hidden">{tabs}</div>
          <button onClick={() => setLegend(true)} aria-haspopup="dialog" className="focus-ring press muted inline-flex min-h-11 items-center gap-1 rounded-lg px-1 text-[13px] font-medium active:bg-[var(--surface-2)] sm:hidden short:inline-flex">
            <CircleHelp className="size-4" aria-hidden /> Legenda
          </button>
          <Legend />
        </div>
        <Modal open={legend} onClose={() => setLegend(false)} title="Legenda">
          <Legend list />
        </Modal>
      </div>
      <div className="painel-grade min-h-0 flex-1 lg:mx-6 lg:mb-3 lg:overflow-hidden lg:rounded-2xl lg:border lg:border-[var(--border)] lg:bg-[var(--surface)]">
        {view === 'grid' ? <CurriculumGrid /> : <PeriodView />}
      </div>
    </div>
  );
}
