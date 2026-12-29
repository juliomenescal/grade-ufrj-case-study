import { useMemo } from 'react';
import { CATEGORY_INFO, OBLIGATORY } from '../data/curriculum';
import { CrChart } from '../components/CrChart';
import { accumulatedCr } from '../domain/cr';
import { getCourse, nextPeriod, overall, periodRange, plannedPeriodOf, withCurrentApproved } from '../domain/engine';
import { useUiActions } from '../state/ui';
import { useStore } from '../state/store';
import { Bar, Card, cx, Ring } from '../ui/kit';
import { DEMO } from '../sync/config';
import { fmt, pct } from '../ui/status';

export function ProgressPage() {
  const { state } = useStore();
  const { select } = useUiActions();
  const o = useMemo(() => overall(state), [state]);
  const cra = useMemo(() => accumulatedCr(state), [state]);
  const s = state.settings;
  const cats = Object.values(o.categories);

  // carga planejada por período futuro
  const np = nextPeriod(state);
  const periods = periodRange(np, Math.max(np, s.targetPeriods));
  const loads = periods.map((p) => ({
    p,
    credits: Object.keys(state.records).reduce((a, code) => (plannedPeriodOf(state, code) === p ? a + (getCourse(state, code)?.credits ?? 0) : a), 0),
  }));
  const proj = overall(withCurrentApproved(state));
  const need = Math.max(0, o.requiredCredits - proj.effectiveCredits) / Math.max(1, s.targetPeriods - s.currentPeriod);

  // linha de projeção: integralizados → atual → planejados acumulados → meta
  const points: { p: number; v: number; kind: 'real' | 'proj' | 'meta' }[] = [{ p: s.completedPeriods, v: o.effectiveCredits, kind: 'real' }];
  points.push({ p: s.currentPeriod, v: Math.min(o.requiredCredits, proj.effectiveCredits), kind: 'proj' });
  let acc = proj.effectiveCredits;
  for (const l of loads) {
    acc = Math.min(o.requiredCredits, acc + l.credits);
    points.push({ p: l.p, v: acc, kind: 'proj' });
  }

  const failures = Object.entries(state.records).flatMap(([code, r]) => r.attempts.filter((a) => a.result === 'reprovada').map((a) => ({ code, term: a.term, grade: a.grade, current: r.status })));
  const approvedOb = OBLIGATORY.filter((c) => state.records[c.code]?.status === 'aprovada');

  return (
    <div className="scroll-thin h-full overflow-y-auto">
      <div className="mx-auto max-w-[1300px] space-y-5 px-4 py-4 lg:px-6 lg:py-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Meu Progresso</h1>
          <p className="muted text-sm">
            {DEMO ? 'Situação de um estudante fictício, com as alterações que você fizer.' : `Situação calculada a partir do BOA de ${state.boaSnapshot.date.split('-').reverse().join('/')} e das suas alterações posteriores.`}
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-[auto_1fr]">
          <Card spot className="flex items-center justify-center gap-6">
            <Ring value={o.creditPct} size={140} stroke={13}>
              <span className="tabular text-2xl font-bold">{pct(o.creditPct)}</span>
              <span className="muted text-xs">créditos</span>
            </Ring>
            <Ring value={o.hoursPct} size={110} stroke={11} color="var(--brand-bright)">
              <span className="tabular text-lg font-bold">{pct(o.hoursPct)}</span>
              <span className="muted text-xs">horas</span>
            </Ring>
          </Card>
          <Card spot>
            <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
              <Big label="Créditos integralizados" v={fmt(o.effectiveCredits)} of={` / ${o.requiredCredits}`} />
              <Big label="Horas integralizadas" v={fmt(o.effectiveHours)} of={` / ${fmt(o.requiredHours)}`} />
              <Big label={cra.estimated && cra.value !== null ? 'CRA estimado' : 'CRA'} v={cra.rounded === null ? '—' : fmt(cra.rounded, 1)} of=" / 10" tone="text-[var(--primary-text)]" />
              <Big label="Períodos integralizados" v={`${s.completedPeriods}`} of={` / prazo ${s.maxPeriods}`} />
            </div>
            <div className="mt-4">
              <div className="muted mb-1 flex justify-between text-xs">
                <span>Créditos por situação</span>
                <span>{o.requiredCredits} exigidos</span>
              </div>
              <Bar
                total={o.requiredCredits}
                className="h-3.5"
                segments={[
                  { value: o.effectiveCredits, className: 'bg-[var(--st-approved)]', title: 'Aprovados' },
                  { value: o.enrolledCredits, className: 'bg-[var(--st-progress)]', title: 'Cursando' },
                  { value: o.plannedCredits, className: 'bg-[var(--st-planned)]', title: 'Planejados' },
                ]}
              />
              <div className="tabular mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                <Dot c="bg-[var(--st-approved)]" l={`Aprovados ${fmt(o.effectiveCredits)}`} />
                <Dot c="bg-[var(--st-progress)]" l={`Cursando ${fmt(o.enrolledCredits)}`} />
                <Dot c="bg-[var(--st-planned)]" l={`Planejados ${fmt(o.plannedCredits)}`} />
                <Dot c="bg-[var(--st-pending)]" l={`Pendentes ${fmt(Math.max(0, o.remainingCredits - o.enrolledCredits - o.plannedCredits))}`} />
              </div>
              {o.rawCredits !== o.effectiveCredits && <p className="mt-2 text-xs text-[var(--st-progress-text)] ">Bruto acumulado: {o.rawCredits} cr — {o.rawCredits - o.effectiveCredits} cr excedentes não aproveitados.</p>}
            </div>
          </Card>
        </div>

        <Card title="Evolução do rendimento acadêmico">
          <CrChart />
        </Card>

        <Card title="Integralização por categoria (equivalente à p. 10 do BOA)">
          <div className="focus-ring overflow-x-auto rounded-lg" tabIndex={0} role="region" aria-label="Integralização por categoria">
            <table className="tabular w-full min-w-[640px] text-sm" data-testid="summary-table">
              <thead>
                <tr className="muted border-b hairline text-right text-xs">
                  <th className="py-2 text-left font-medium">Categoria</th>
                  <th className="py-2 font-medium">Créd. exig.</th>
                  <th className="py-2 font-medium">Créd. cumpr.</th>
                  <th className="py-2 font-medium">Créd. rest.</th>
                  <th className="py-2 font-medium">Horas exig.</th>
                  <th className="py-2 font-medium">Horas cumpr.</th>
                  <th className="py-2 font-medium">Horas rest.</th>
                  <th className="w-36 py-2 pl-4 text-left font-medium">Progresso</th>
                </tr>
              </thead>
              <tbody className="text-right">
                {cats.map((c) => (
                  <tr key={c.id} className="border-b hairline transition-colors duration-150 hover:bg-[var(--wash)]">
                    <td className="py-2 text-left font-medium">{CATEGORY_INFO[c.id].label}</td>
                    <td>{c.required.credits}</td>
                    <td className="font-semibold text-[var(--st-approved-text)] ">{c.effective.credits}</td>
                    <td>{c.remaining.credits}</td>
                    <td>{c.required.hours}</td>
                    <td className="font-semibold text-[var(--st-approved-text)] ">{c.effective.hours}</td>
                    <td>{c.remaining.hours}</td>
                    <td className="pl-4">
                      <Bar total={c.required.credits || c.required.hours} segments={[{ value: c.required.credits ? c.effective.credits : c.effective.hours, className: 'bg-[var(--st-approved)]' }, { value: c.required.credits ? c.enrolled.credits : c.enrolled.hours, className: 'bg-[var(--st-progress)]' }]} />
                    </td>
                  </tr>
                ))}
                <tr className="border-t-2 hairline font-semibold">
                  <td className="py-2 text-left">Total</td>
                  <td>{o.requiredCredits}</td>
                  <td>{o.effectiveCredits}</td>
                  <td>{o.remainingCredits}</td>
                  <td>{o.requiredHours}</td>
                  <td>{o.effectiveHours}</td>
                  <td>{o.remainingHours}</td>
                  <td />
                </tr>
              </tbody>
            </table>
          </div>
          <p className="muted mt-2 text-xs">Créditos e horas são acompanhados separadamente — horas nunca são convertidas em créditos. Linha “Extensão” do BOA: exigência 0 / cumprido 0.</p>
        </Card>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Carga planejada por período">
            <LoadChart loads={loads} need={need} pref={s.preferredLoad} />
          </Card>
          <Card title="Projeção de integralização (créditos)">
            <ProjectionChart points={points} total={o.requiredCredits} target={s.targetPeriods} />
          </Card>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card title={`Histórico de reprovações (${failures.length + state.otherAttempts.length})`}>
            <ul className="space-y-0.5 text-sm">
              {failures.length + state.otherAttempts.length === 0 && <li className="muted">Nenhuma reprovação registrada.</li>}
              {failures.map((f, i) => (
                <li key={i} className="flex items-center gap-2">
                  <span className="tabular muted w-12 shrink-0 text-xs">{f.term}</span>
                  <CourseLink code={f.code} name={getCourse(state, f.code)?.name} onClick={() => select(f.code)} />
                  {f.grade !== undefined && <span className="tabular muted text-xs">{fmt(f.grade, 1)}</span>}
                  <span className={cx('shrink-0 text-xs font-medium', f.current === 'aprovada' ? 'text-[var(--st-approved-text)]' : 'text-[var(--st-failed-text)]')}>{f.current === 'aprovada' ? 'aprovada depois' : f.current}</span>
                </li>
              ))}
              {state.otherAttempts.map((f, i) => (
                <li key={`o${i}`} className="flex items-center gap-2 py-1">
                  <span className="tabular muted w-12 shrink-0 text-xs">{f.term}</span>
                  <span className="min-w-0 flex-1 px-1 leading-snug">
                    <span className="mr-1.5 font-mono text-xs font-semibold">{f.code}</span>
                    {f.name}
                    <span className="muted block text-xs">código fora da grade · sem equivalência registrada</span>
                  </span>
                  {f.grade !== undefined && <span className="tabular muted text-xs">{fmt(f.grade, 1)}</span>}
                </li>
              ))}
            </ul>
          </Card>
          <Card title={`Obrigatórias aprovadas (${approvedOb.length})`}>
            <ul className="grid grid-cols-1 gap-x-4 gap-y-0.5 text-sm sm:grid-cols-2">
              {approvedOb.map((c) => (
                <li key={c.code} className="flex items-center gap-2">
                  <CourseLink code={c.code} name={c.name} onClick={() => select(c.code)} />
                  <span className="tabular text-xs font-medium">{state.records[c.code].grade !== undefined ? fmt(state.records[c.code].grade!, 1) : '—'}</span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}

const Big = ({ label, v, of, tone }: { label: string; v: string; of?: string; tone?: string }) => (
  <div>
    <div className="muted text-xs font-medium">{label}</div>
    <div className={cx('tabular mt-0.5 text-2xl font-semibold tracking-tight', tone)}>
      {v}
      <span className="muted text-sm font-medium tracking-normal">{of}</span>
    </div>
  </div>
);
const CourseLink = ({ code, name, onClick }: { code: string; name?: string; onClick: () => void }) => (
  <button onClick={onClick} className="focus-ring press-row min-w-0 flex-1 rounded-lg px-1 py-1 text-left leading-snug hover:bg-[var(--wash)] hover:text-[var(--primary-text)] pointer-coarse:min-h-11">
    <span className="mr-1.5 font-mono text-xs font-semibold">{code}</span>
    {name}
  </button>
);
const Dot = ({ c, l }: { c: string; l: string }) => (
  <span className="inline-flex items-center gap-1.5">
    <span className={cx('size-2 rounded-full', c)} />
    {l}
  </span>
);

function LoadChart({ loads, need, pref }: { loads: { p: number; credits: number }[]; need: number; pref: number }) {
  const max = Math.max(need, pref, ...loads.map((l) => l.credits), 10) * 1.15;
  const H = 160;
  return (
    <div>
      <div className="relative flex h-[180px] items-end gap-3 border-b hairline px-2 pb-0">
        <div className="pointer-events-none absolute inset-x-0 z-10 border-t-2 border-dashed border-[var(--st-failed)]" style={{ bottom: (need / max) * H }} />
        <div className="pointer-events-none absolute inset-x-0 z-10 border-t-2 border-dotted border-[var(--text-secondary)]" style={{ bottom: (pref / max) * H }} />
        {loads.map((l) => (
          <div key={l.p} className="flex flex-1 flex-col items-center justify-end">
            <span className="tabular mb-1 text-xs font-semibold">{l.credits || ''}</span>
            <div className="w-full max-w-14 rounded-t-lg bg-[var(--st-planned)]" style={{ height: Math.max(2, (l.credits / max) * H) }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-3 px-2">
        {loads.map((l) => (
          <span key={l.p} className="muted flex-1 text-center text-xs">
            {l.p}º
          </span>
        ))}
      </div>
      <div className="tabular mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-5 border-t-2 border-dashed border-[var(--st-failed)]" aria-hidden /> Média necessária: <b>{fmt(need, 1)}</b>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-5 border-t-2 border-dotted border-[var(--text-secondary)]" aria-hidden /> Carga desejada: <b>{pref}</b>
        </span>
      </div>
      <p className="muted mt-2 text-xs">Créditos planejados em cada período futuro vs. média necessária para a meta (após aprovação nas atuais).</p>
    </div>
  );
}

/** o desenho encolhe no celular: o texto cresce na mesma proporção para continuar legível */
const AXIS = 'text-[17px] sm:text-[12px]';

function ProjectionChart({ points, total, target }: { points: { p: number; v: number; kind: string }[]; total: number; target: number }) {
  const W = 520;
  const H = 200;
  const P = 32;
  const minP = Math.min(...points.map((x) => x.p)) - 0.2;
  const maxP = Math.max(target, ...points.map((x) => x.p)) + 0.2;
  const x = (p: number) => P + ((p - minP) / (maxP - minP)) * (W - P * 2);
  const y = (v: number) => H - P - (v / total) * (H - P * 1.6);
  const path = points.map((pt, i) => `${i ? 'L' : 'M'}${x(pt.p)},${y(pt.v)}`).join(' ');
  const ideal = `M${x(points[0].p)},${y(points[0].v)} L${x(target)},${y(total)}`;
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Projeção de créditos por período">
        <line x1={P} x2={W - P} y1={y(total)} y2={y(total)} stroke="currentColor" strokeOpacity=".15" strokeDasharray="4 4" />
        <text x={P} y={y(total) - 5} className={AXIS} fill="var(--text-secondary)">
          {total} cr exigidos
        </text>
        <path d={ideal} stroke="var(--brand-orchid)" strokeOpacity=".55" strokeDasharray="5 5" fill="none" strokeWidth="1.5" />
        <path d={path} stroke="var(--primary)" fill="none" strokeWidth="2.5" />
        {points.map((pt, i) => (
          <g key={i}>
            <circle cx={x(pt.p)} cy={y(pt.v)} r={4.5} fill={pt.kind === 'real' ? 'var(--st-approved)' : 'var(--primary)'} />
            <text x={x(pt.p)} y={y(pt.v) - 9} className={AXIS} fontWeight="600" textAnchor="middle" fill="currentColor">
              {Math.round(pt.v)}
            </text>
            {pt.p !== target && (
              <text x={x(pt.p)} y={H - 10} className={AXIS} textAnchor="middle" fill="var(--text-secondary)">
                {pt.p}º
              </text>
            )}
          </g>
        ))}
        <text x={x(target)} y={H - 10} className={AXIS} fontWeight="600" textAnchor="middle" fill="var(--primary-text)">
          {target}º meta
        </text>
      </svg>
      <p className="muted text-xs">Verde = integralizado. Roxo = projeção (aprovação nas atuais + planejamento). Tracejado = ritmo necessário até a meta. Projeções não garantem conclusão.</p>
    </div>
  );
}
