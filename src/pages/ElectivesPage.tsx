import { AlertTriangle, Plus, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { CATEGORY_INFO, DRAWERS, ELECTIVES } from '../data/curriculum';
import { AREAS, areasOf } from '../domain/areas';
import { categoryTotals, drawerSummaries, getCourse, statusOf } from '../domain/engine';
import type { ElectiveCategoryId, Status } from '../domain/types';
import { DrawerTile } from '../components/CourseTile';
import { CustomCourseForm } from '../components/CustomCourseForm';
import { useUiActions } from '../state/ui';
import { useStore } from '../state/store';
import { Bar, Btn, Card, cx, hoverLift, inputCls, miniBtn, planTone, StatusChip, trackLight } from '../ui/kit';
import { SelectMenu } from '../ui/SelectMenu';
import { STATUS } from '../ui/status';

const CATS: ElectiveCategoryId[] = ['condicionada', 'restrita', 'livre'];
const CAT_OPTIONS = [{ value: '' as const, label: 'Todas as categorias' }, ...CATS.map((k) => ({ value: k, label: CATEGORY_INFO[k].label }))];
const AREA_OPTIONS = [{ value: '', label: 'Todas as áreas' }, ...AREAS.map((a) => ({ value: a.id as string, label: a.label }))];
const STATUS_OPTIONS = [{ value: '' as const, label: 'Todos os estados' }, ...(['aprovada', 'cursando', 'planejada', 'reprovada', 'pendente'] as const).map((s) => ({ value: s, label: STATUS[s].label }))];
const OCC_OPTIONS = [
  { value: '', label: 'Qualquer ocorrência' },
  { value: 'Inscrição Facultada', label: 'Inscrição Facultada' },
  { value: 'Inscrição Vedada', label: 'Inscrição Vedada' },
  { value: '—', label: 'Sem ocorrência' },
];

/** filtro em uso fica visível sem abrir o menu */
const mark = (v: string) => cx('max-sm:px-2.5 max-sm:text-[13px]', v && 'border-[var(--primary)]! bg-[var(--primary-muted)]! font-medium');

export function ElectivesPage() {
  const { state, dispatch } = useStore();
  const { select, openDrawer } = useUiActions();
  const totals = useMemo(() => categoryTotals(state), [state]);
  const drawers = useMemo(() => drawerSummaries(state), [state]);
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<'' | ElectiveCategoryId>('');
  const [area, setArea] = useState('');
  const [st, setSt] = useState<'' | Status>('');
  const [occ, setOcc] = useState('');
  const [adding, setAdding] = useState(false);

  const list = useMemo(() => {
    const term = q.trim().toLowerCase();
    const customs = state.customCourses.map((c) => getCourse(state, c.code)!);
    return [...ELECTIVES, ...customs].filter((c) => {
      if (cat && c.category !== cat) return false;
      if (term && !c.code.toLowerCase().includes(term) && !c.name.toLowerCase().includes(term)) return false;
      if (area && !areasOf(c.name).includes(area)) return false;
      if (st && statusOf(state, c.code) !== st) return false;
      if (occ && (state.occurrences[c.code] ?? '—') !== occ) return false;
      return true;
    });
  }, [q, cat, area, st, occ, state]);

  return (
    <div className="scroll-thin h-full overflow-y-auto">
      <div className="mx-auto max-w-[1400px] space-y-5 px-4 py-4 lg:px-6 lg:py-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Eletivas</h1>
          <p className="muted text-sm">Cada disciplina integraliza uma única categoria. A gaveta fica verde quando os créditos aprovados a preenchem.</p>
        </div>

        <div className="grid gap-3 md:grid-cols-3">
          {CATS.map((k) => {
            const t = totals[k];
            return (
              <Card key={k} spot className={cx('!p-4', hoverLift)}>
                <div className="flex items-baseline justify-between">
                  <h2 className="font-semibold">{CATEGORY_INFO[k].label}</h2>
                  <span className="tabular muted text-xs">{t.required.hours} h exigidas</span>
                </div>
                <div className="tabular mt-1 text-2xl font-semibold">
                  {t.effective.credits}
                  <span className="muted text-base font-medium"> / {t.required.credits} cr</span>
                  <span className={cx('ml-1.5 text-xs font-medium tracking-normal', t.remaining.credits ? 'muted' : 'text-[var(--st-approved-text)]')}>{t.remaining.credits ? 'integralizados' : 'requisito integralizado'}</span>
                </div>
                <Bar
                  total={Math.max(t.required.credits, t.approved.credits + t.enrolled.credits + t.planned.credits)}
                  className="my-2 h-2"
                  segments={[
                    { value: t.approved.credits, className: 'bg-[var(--st-approved)]', title: 'Aprovados' },
                    { value: t.enrolled.credits, className: 'bg-[var(--st-progress)]', title: 'Cursando' },
                    { value: t.planned.credits, className: 'bg-[var(--st-planned)]', title: 'Planejados' },
                  ]}
                />
                <dl className="tabular mt-3 grid grid-cols-3 gap-1 text-xs">
                  <div>
                    <dt className="muted">Cursando</dt>
                    <dd className="font-semibold">{t.enrolled.credits} cr</dd>
                  </div>
                  <div>
                    <dt className="muted">Planejados</dt>
                    <dd className="font-semibold">{t.planned.credits} cr</dd>
                  </div>
                  <div>
                    <dt className="muted">Faltam</dt>
                    <dd className="font-semibold">
                      {t.remaining.credits} cr · {t.remaining.hours} h
                    </dd>
                  </div>
                </dl>
                <div className="muted mt-1 text-xs">
                  {t.effective.hours} de {t.required.hours} h integralizadas · previsão: {t.projected.credits} cr
                </div>
                {t.excess.credits > 0 && (
                  <p className="mt-2 flex gap-1.5 rounded-lg bg-[var(--st-progress-bg)] p-2 text-xs text-[var(--st-progress-text)] ">
                    <AlertTriangle className="size-3.5 shrink-0" />
                    {t.excess.credits} cr excedentes (bruto {t.approved.credits}). Destinação possível: Livre escolha — registre o aproveitamento confirmado no painel da disciplina. Excedentes não abatem pendências de outras categorias.
                  </p>
                )}
                {t.pendingRecognition.credits > 0 && <p className="mt-2 text-xs text-[var(--text-secondary)] ">{t.pendingRecognition.credits} cr aprovados aguardam reconhecimento oficial e ainda não integralizam.</p>}
              </Card>
            );
          })}
        </div>

        <Card title="Gavetas da grade">
          <div onPointerMove={trackLight} className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {DRAWERS.map((d) => (
              <div key={d.id}>
                <div className="muted mb-1 text-[11px] font-medium">{d.period}º período</div>
                <div className="h-[112px]">
                  <DrawerTile d={drawers.find((x) => x.id === d.id)!} onClick={() => openDrawer(d.id)} compact />
                </div>
              </div>
            ))}
          </div>
        </Card>

        <Card
          title={`Catálogo (${list.length})`}
          action={
            <Btn onClick={() => setAdding((a) => !a)}>
              <Plus className="size-4" /> Livre escolha manual
            </Btn>
          }
        >
          {adding && (
            <div className="mb-4">
              <CustomCourseForm onDone={() => setAdding(false)} />
            </div>
          )}
          <div className="mb-3 grid grid-cols-2 gap-2 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-[2fr_1fr_1fr_1fr_1fr] [&>*]:min-w-0">
            <div className="relative col-span-2 lg:col-span-4 xl:col-span-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 opacity-50" />
              <input className={cx(inputCls, 'pl-9')} placeholder="Buscar por código ou nome…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar eletivas" />
            </div>
            <SelectMenu label="Categoria" value={cat} options={CAT_OPTIONS} onChange={setCat} className={mark(cat)} />
            <SelectMenu label="Área de interesse" value={area} options={AREA_OPTIONS} onChange={setArea} className={mark(area)} />
            <SelectMenu label="Estado" value={st} options={STATUS_OPTIONS} onChange={setSt} className={mark(st)} />
            <SelectMenu label="Ocorrência no BOA" value={occ} options={OCC_OPTIONS} onChange={setOcc} className={mark(occ)} />
          </div>
          <p className="muted mb-3 text-xs leading-relaxed">Áreas são filtros informais por palavra-chave. “Inscrição Facultada/Vedada” é a ocorrência registrada no BOA — não garante oferta nem indica reprovação. Pré-requisitos das eletivas não constam nos documentos.</p>
          <div className="relative overflow-x-auto">
            <table className="w-full text-sm sm:min-w-[720px]">
              <thead>
                <tr className="muted border-b hairline text-left text-xs max-sm:sr-only">
                  <th className="py-2 pl-2 font-medium">Código</th>
                  <th className="py-2 font-medium">Disciplina</th>
                  <th className="py-2 font-medium">Categoria</th>
                  <th className="py-2 text-right font-medium">Cr</th>
                  <th className="py-2 text-right font-medium">CH</th>
                  <th className="py-2 pl-3 font-medium">Estado</th>
                  <th className="py-2 font-medium">BOA</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody>
                {list.map((c) => {
                  const s = statusOf(state, c.code);
                  const linked = !!state.electives[c.code];
                  return (
                    <tr key={c.code} className="border-b hairline transition-colors duration-150 [contain-intrinsic-size:auto_38px] [content-visibility:auto] last:border-0 hover:bg-[var(--wash)] max-sm:[contain-intrinsic-size:auto_64px]">
                      <td className="py-1.5 pl-2 font-mono text-xs font-semibold max-sm:hidden">
                        <button onClick={() => select(c.code)} className="focus-ring rounded hover:text-[var(--primary-text)] pointer-coarse:min-h-10">
                          {c.code}
                        </button>
                      </td>
                      <td className="py-1.5 pr-2">
                        <button onClick={() => select(c.code)} className="focus-ring rounded text-left leading-snug hover:text-[var(--primary-text)] max-sm:min-h-11 pointer-coarse:min-h-11 pointer-coarse:w-full">
                          {/* celular: a linha vira um registro de duas alturas, sem rolagem lateral */}
                          <span className="muted tabular block text-[11px] sm:hidden">
                            <b className="font-mono font-semibold text-[var(--text-primary)]">{c.code}</b> · {c.credits} cr · {c.hours} h
                          </span>
                          {c.name}
                          <span className="muted flex flex-wrap items-center gap-x-1.5 gap-y-1 pt-0.5 text-[11px] sm:hidden">
                            {s !== 'pendente' && <StatusChip status={s} small />}
                            {CATEGORY_INFO[c.category].short}
                            {state.occurrences[c.code] && ` · ${state.occurrences[c.code]}`}
                          </span>
                        </button>
                        {c.custom && <span className="ml-1 rounded bg-[var(--surface-2)] px-1 text-[10px]">manual</span>}
                      </td>
                      <td className="muted py-1.5 text-xs max-sm:hidden">{CATEGORY_INFO[c.category].short}</td>
                      <td className="tabular py-1.5 text-right max-sm:hidden">{c.credits}</td>
                      <td className="tabular py-1.5 text-right max-sm:hidden">{c.hours}</td>
                      <td className="py-1.5 pl-3 max-sm:hidden">
                        <StatusChip status={s} small />
                      </td>
                      <td className="muted py-1.5 text-xs max-sm:hidden">{state.occurrences[c.code] ?? '—'}</td>
                      <td className="py-1.5 pl-2 pr-1 text-right">
                        {!linked ? (
                          <button onClick={() => dispatch({ type: 'linkElective', code: c.code, status: 'planejada' }, `${c.code} planejada`)} className={cx(miniBtn, planTone)}>
                            Planejar
                          </button>
                        ) : (
                          <button onClick={() => openDrawer(state.electives[c.code].drawerId)} className={cx(miniBtn, 'lift whitespace-nowrap border hairline')}>
                            Gaveta {DRAWERS.find((d) => d.id === state.electives[c.code].drawerId)?.period}º
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {list.length === 0 && <p className="muted rounded-xl border border-dashed hairline p-6 text-center text-sm">Nenhuma eletiva encontrada com essa busca e esses filtros.</p>}
        </Card>
      </div>
    </div>
  );
}
