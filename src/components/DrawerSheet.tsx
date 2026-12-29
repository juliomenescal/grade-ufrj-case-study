import { ArrowRightLeft, Plus, Search, Unlink } from 'lucide-react';
import { useMemo, useState } from 'react';
import { CATEGORY_INFO, DRAWERS, ELECTIVES } from '../data/curriculum';
import { drawerSummaries, getCourse, statusOf } from '../domain/engine';
import type { Status } from '../domain/types';
import { useOpenDrawer, useUiActions } from '../state/ui';
import { useStore } from '../state/store';
import { Bar, Btn, cx, iconBtn, inputCls, miniBtn, planTone, Sheet, StatusChip, trackLight, type Luz } from '../ui/kit';
import { SelectMenu } from '../ui/SelectMenu';
import { STATUS } from '../ui/status';
import { CustomCourseForm } from './CustomCourseForm';

const QUICK: Status[] = ['aprovada', 'cursando', 'planejada', 'pendente'];

export function DrawerSheet() {
  const { state, dispatch } = useStore();
  const drawer = useOpenDrawer();
  const { openDrawer, select } = useUiActions();
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const d = DRAWERS.find((x) => x.id === drawer);
  const sum = useMemo(() => drawerSummaries(state).find((x) => x.id === drawer), [state, drawer]);
  const candidates = useMemo(() => {
    if (!d) return [];
    const term = q.trim().toLowerCase();
    return ELECTIVES.filter((c) => c.category === d.category && !state.electives[c.code])
      .filter((c) => !term || c.code.toLowerCase().includes(term) || c.name.toLowerCase().includes(term))
      .slice(0, 40);
  }, [d, q, state.electives]);
  if (!d || !sum) return null;

  const siblings = DRAWERS.filter((x) => x.category === d.category && x.id !== d.id);
  // regra do motor: disciplina manual aprovada preenche a gaveta, mas só integraliza depois de reconhecida
  const unrecognized = state.customCourses.filter((c) => !c.recognized && sum.codes.includes(c.code) && statusOf(state, c.code) === 'aprovada').reduce((a, c) => a + c.credits, 0);
  const projected = sum.approved + sum.enrolled + sum.planned;
  const close = () => {
    openDrawer(null);
    setQ('');
    setAdding(false);
  };

  return (
    <Sheet open onClose={close} title={`${CATEGORY_INFO[d.category].label} — ${d.period}º período`} subtitle="Bloco recomendado da grade. A contabilização oficial é feita por categoria." wide>
      <div className="space-y-5">
        <div onPointerMove={trackLight} className="grid grid-cols-3 gap-2 text-center">
          <Metric label="Créditos aprovados" value={`${sum.approved}/${d.targetCredits}`} tone="text-[var(--st-approved-text)] " />
          <Metric label="Com cursando e planejadas" value={`${projected}/${d.targetCredits}`} tone="text-[var(--st-planned-text)] " />
          <Metric label="Faltam aprovar" value={`${Math.max(0, d.targetCredits - sum.approved)}`} />
        </div>
        <Bar
          total={Math.max(d.targetCredits, projected)}
          className="h-2.5"
          segments={[
            { value: sum.approved, className: 'bg-[var(--st-approved)]' },
            { value: sum.enrolled, className: 'bg-[var(--st-progress)]' },
            { value: sum.planned, className: 'bg-[var(--st-planned)]' },
          ]}
        />
        {unrecognized > 0 && <p className="muted text-xs">{unrecognized} cr aprovados aqui são de disciplina manual sem reconhecimento oficial: preenchem a gaveta, mas ainda não contam na integralização.</p>}
        {projected > d.targetCredits && <p className="text-xs text-[var(--st-progress-text)] ">Esta gaveta acomoda {projected - d.targetCredits} cr além da meta visual — os totais da categoria não são afetados.</p>}

        <ul className="space-y-2">
          {sum.codes.length === 0 && <li className="muted rounded-xl border border-dashed hairline p-4 text-center text-sm">Nenhuma disciplina nesta gaveta ainda.</li>}
          {sum.codes.map((code) => {
            const c = getCourse(state, code)!;
            const st = statusOf(state, code);
            const custom = state.customCourses.find((x) => x.code === code);
            return (
              <li key={code} className={cx('rounded-xl border p-3', STATUS[st].card)}>
                <div className="flex items-start gap-2">
                  <button className="focus-ring press min-w-0 flex-1 rounded-lg text-left" onClick={() => select(code)}>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-bold">{code}</span>
                      <StatusChip status={st} small />
                      {custom && <span className="rounded bg-[var(--surface-2)] px-1.5 text-[10px] font-semibold">{custom.recognized ? 'manual · reconhecida' : 'manual · não reconhecida'}</span>}
                    </div>
                    <div className="text-sm font-medium leading-snug">{c.name}</div>
                    <div className="tabular text-xs opacity-75">
                      {c.credits} créditos · {c.hours} h{state.records[code]?.grade !== undefined && ` · nota ${state.records[code].grade!.toLocaleString('pt-BR')}`}
                    </div>
                  </button>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {QUICK.map((s) => (
                    <button key={s} onClick={() => dispatch({ type: 'setStatus', code, status: s }, `${code} → ${STATUS[s].label}`)} aria-pressed={st === s} className={cx(miniBtn, 'border px-2 font-medium', st === s ? STATUS[s].chip + ' border-transparent' : 'hairline lift bg-[var(--surface)] text-[var(--text-primary)]')}>
                      {STATUS[s].label}
                    </button>
                  ))}
                  {siblings.length > 0 && (
                    <label className="ml-auto flex items-center gap-1 text-[11px]">
                      <ArrowRightLeft className="size-3.5 opacity-60" />
                      <SelectMenu
                        compact
                        label="Mover para gaveta"
                        placeholder="Mover…"
                        value=""
                        options={siblings.map((s) => ({ value: s.id, label: `${s.period}º período` }))}
                        onChange={(drawerId) => dispatch({ type: 'moveElective', code, drawerId }, `${code} movida para o ${DRAWERS.find((x) => x.id === drawerId)?.period}º período`)}
                      />
                    </label>
                  )}
                  <button className={cx(iconBtn, 'hover:text-[var(--st-failed-text)]')} title="Remover da gaveta" aria-label={`Remover ${code} da gaveta`} onClick={() => dispatch({ type: 'unlinkElective', code }, `${code} removida da gaveta`)}>
                    <Unlink className="size-4" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>

        {d.category !== 'livre' ? (
          <div>
            <h3 className="mb-2 text-sm font-semibold">Adicionar do catálogo ({CATEGORY_INFO[d.category].short})</h3>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 opacity-50" />
              <input className={cx(inputCls, 'pl-9')} placeholder="Buscar por código ou nome…" aria-label="Buscar no catálogo" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <ul className="mt-2 max-h-72 space-y-1 overflow-y-auto scroll-thin">
              {candidates.map((c) => (
                <li key={c.code} className="flex items-center gap-2 rounded-lg px-2 py-1.5 [contain-intrinsic-size:auto_44px] [content-visibility:auto] hover:bg-[var(--wash)]">
                  <span className="min-w-0 flex-1 text-sm leading-snug">
                    <span className="muted tabular block text-xs">
                      <b className="font-mono font-semibold text-[var(--text-primary)]">{c.code}</b> · {c.credits} cr · {c.hours} h
                    </span>
                    {c.name}
                  </span>
                  <button className={cx(miniBtn, planTone)} onClick={() => dispatch({ type: 'linkElective', code: c.code, drawerId: d.id, status: 'planejada' }, `${c.code} planejada nesta gaveta`)}>
                    Planejar
                  </button>
                  <button className={cx(iconBtn, 'lift border hairline pointer-coarse:size-10')} title="Adicionar sem planejar" onClick={() => dispatch({ type: 'linkElective', code: c.code, drawerId: d.id }, `${c.code} adicionada`)} aria-label={`Adicionar ${c.code}`}>
                    <Plus className="size-4" />
                  </button>
                </li>
              ))}
              {candidates.length === 0 && <li className="muted p-2 text-sm">Nenhuma disciplina encontrada.</li>}
            </ul>
          </div>
        ) : (
          <div>
            <p className="muted mb-2 text-sm">Livre escolha: cadastre disciplinas externas ao catálogo. Eletivas condicionadas/restritas excedentes podem ser destinadas aqui pelo painel da disciplina.</p>
            {adding ? (
              <CustomCourseForm drawerId={d.id} onDone={() => setAdding(false)} />
            ) : (
              <Btn variant="primary" onClick={() => setAdding(true)}>
                <Plus className="size-4" /> Cadastrar disciplina de livre escolha
              </Btn>
            )}
          </div>
        )}
      </div>
    </Sheet>
  );
}

function Metric({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    // aberta pela Minha Grade, a luz é a original de lá
    <div data-luz={/^#\/(?!grade)./.test(location.hash) ? ('neutra' satisfies Luz) : undefined} className="spot rounded-xl bg-[var(--surface-2)] px-2 py-2.5">
      <div className={cx('tabular text-lg font-semibold', tone)}>{value}</div>
      <div className="muted text-[11px]">{label}</div>
    </div>
  );
}
