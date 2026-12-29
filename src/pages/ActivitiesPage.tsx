import { Info, Pencil, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ACE_CATALOG } from '../data/curriculum';
import { categoryTotals } from '../domain/engine';
import type { ActivityStatus, ComplementaryActivity } from '../domain/types';
import { useStore } from '../state/store';
import { NumberInput } from '../ui/campos';
import { Bar, Btn, Card, cx, Field, iconBtn, inputCls, Modal, Ring, trackLight } from '../ui/kit';
import { SelectMenu } from '../ui/SelectMenu';
import { fmt, pct } from '../ui/status';

const ACT: Record<ActivityStatus, { label: string; cls: string }> = {
  planejada: { label: 'Planejada', cls: 'bg-[var(--st-planned-chip)] text-white' },
  andamento: { label: 'Em andamento', cls: 'bg-[var(--st-progress-chip)] text-[var(--st-progress-chip-fg)]' },
  concluida: { label: 'Concluída · aguardando reconhecimento', cls: 'bg-[var(--primary)] text-white' },
  reconhecida: { label: 'Reconhecida oficialmente', cls: 'bg-[var(--st-approved-chip)] text-white' },
};

function categoryFor(name: string) {
  const n = name.toLowerCase();
  if (/inicia/.test(n)) return 'Pesquisa';
  if (/est[aá]gio/.test(n)) return 'Estágio';
  if (/monitoria/.test(n)) return 'Monitoria';
  if (/evento/.test(n)) return 'Eventos';
  if (/cult/.test(n)) return 'Cultura';
  if (/esport/.test(n)) return 'Esporte';
  if (/grupo de estudo/.test(n)) return 'Grupo de estudo';
  if (/interc/.test(n)) return 'Intercâmbio';
  if (/comunit|acessib|mes[aá]rio/.test(n)) return 'Comunidade';
  if (/j[uú]nior/.test(n)) return 'Empresa júnior';
  if (/competi/.test(n)) return 'Competição';
  if (/visita/.test(n)) return 'Visitas técnicas';
  if (/extens/.test(n)) return 'Extensão';
  return 'Outras';
}

const empty = (): ComplementaryActivity => ({ id: `act-${Date.now()}`, name: '', category: 'Outras', expectedHours: 0, completedHours: 0, recognizedHours: 0, status: 'planejada' });

export function ActivitiesPage() {
  const { state, dispatch } = useStore();
  const ace = useMemo(() => categoryTotals(state).ace, [state]);
  const [edit, setEdit] = useState<ComplementaryActivity | null>(null);
  const [q, setQ] = useState('');
  const req = ace.required.hours;
  const recog = ace.effective.hours;
  const awaiting = ace.pendingRecognition.hours;
  const ongoing = ace.enrolled.hours;
  const plannedH = ace.planned.hours;
  const projected = Math.min(req, recog + awaiting + ongoing + plannedH);
  const catalog = ACE_CATALOG.filter((a) => !q || a.code.toLowerCase().includes(q.toLowerCase()) || a.name.toLowerCase().includes(q.toLowerCase()));

  return (
    <div className="scroll-thin h-full overflow-y-auto">
      <div className="mx-auto max-w-[1200px] space-y-5 px-4 py-4 lg:px-6 lg:py-6">
        <div className="flex flex-wrap items-end justify-between gap-3 lg:pr-14">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Atividades Complementares</h1>
            <p className="muted text-sm">Escolha Restrita — Grupo ACE · {req} horas exigidas · 0 créditos (horas não são convertidas em créditos)</p>
          </div>
          <Btn variant="primary" onClick={() => setEdit(empty())}>
            <Plus className="size-4" /> Registrar atividade
          </Btn>
        </div>

        <Card spot>
          <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
            <div className="flex items-center gap-4 sm:block">
              <Ring value={recog / req} size={120} stroke={11}>
                <span className="tabular text-2xl font-bold leading-none tracking-tight">{fmt(recog)}</span>
                <span className="muted mt-1 text-xs">de {req} h</span>
              </Ring>
              <p className="text-sm sm:hidden">
                <b className="tabular block text-xl font-semibold">{pct(recog / req)}</b>
                <span className="muted">reconhecidas oficialmente</span>
              </p>
            </div>
            <div className="flex-1 space-y-3">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                {[
                  ['Reconhecidas', recog, 'bg-[var(--st-approved)]'],
                  ['Aguardando', awaiting, 'bg-[var(--primary)]'],
                  ['Em andamento', ongoing, 'bg-[var(--st-progress)]'],
                  ['Planejadas', plannedH, 'bg-[var(--st-planned)]'],
                  ['Restantes', ace.remaining.hours, 'border hairline bg-[var(--surface-2)]'],
                  ['Exigidas', req, ''],
                ].map(([l, v, dot]) => (
                  <div key={l as string}>
                    <div className="muted flex items-center gap-1.5 text-xs">
                      {/* mesma cor do trecho correspondente na barra abaixo */}
                      {dot && <span className={cx('size-2 rounded-full', dot as string)} aria-hidden />}
                      {l}
                    </div>
                    <div className={cx('tabular mt-0.5 text-xl font-semibold tracking-tight', !v && 'text-[var(--text-secondary)]')}>
                      {fmt(v as number)}
                      <span className="muted text-xs font-medium tracking-normal"> h</span>
                    </div>
                  </div>
                ))}
              </div>
              <Bar
                total={req}
                className="h-2.5"
                segments={[
                  { value: recog, className: 'bg-[var(--st-approved)]', title: 'Reconhecidas' },
                  { value: awaiting, className: 'bg-[var(--primary)]', title: 'Aguardando reconhecimento' },
                  { value: ongoing, className: 'bg-[var(--st-progress)]', title: 'Em andamento' },
                  { value: plannedH, className: 'bg-[var(--st-planned)]', title: 'Planejadas' },
                ]}
              />
              <p className="text-sm">
                Progresso oficial: <b>{pct(recog / req)}</b>. Projeção se tudo for reconhecido integralmente: <b className="tabular">{fmt(projected)} / {req} h</b> — {req - projected > 0 ? <span>faltariam {fmt(req - projected)} h</span> : 'requisito atingido'}.
              </p>
              <p className="muted flex gap-1.5 text-xs">
                <Info className="size-3.5 shrink-0" /> Projeções não equivalem a reconhecimento oficial. Apenas horas reconhecidas entram na integralização. O BOA registra a linha “Extensão” separadamente, com exigência 0 h — as horas de uma atividade de extensão não são presumidas como suficientes para outros requisitos.
              </p>
            </div>
          </div>
        </Card>

        <Card title="Minhas atividades">
          {state.activities.length === 0 && <p className="muted rounded-xl border border-dashed hairline p-5 text-center text-sm">Nenhuma atividade registrada. Escolha uma no catálogo abaixo ou use “Registrar atividade”.</p>}
          <ul onPointerMove={trackLight} className="space-y-2">
            {state.activities.map((a) => (
              <li key={a.id} data-luz="marca" className="spot flex items-start gap-2 rounded-xl border hairline p-3 sm:items-center">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    {a.code && <span className="font-mono text-xs font-bold">{a.code}</span>}
                    <span className="font-medium">{a.name}</span>
                    <span className={cx('rounded-full px-2 py-0.5 text-[11px] font-semibold', ACT[a.status].cls)}>{ACT[a.status].label}</span>
                  </div>
                  <div className="muted tabular mt-1 text-xs leading-relaxed">
                    {a.category} · previstas {a.expectedHours} h · realizadas {a.completedHours} h · reconhecidas {a.recognizedHours} h{a.startDate && ` · início ${a.startDate}`}
                    {a.endDate && ` · fim ${a.endDate}`}
                  </div>
                  {a.notes && <div className="muted mt-0.5 text-xs italic">{a.notes}</div>}
                </div>
                <button className={iconBtn} onClick={() => setEdit(a)} title="Editar" aria-label={`Editar ${a.name}`}>
                  <Pencil className="size-4" />
                </button>
                <button className={cx(iconBtn, 'hover:bg-[var(--st-failed-bg)] hover:text-[var(--st-failed-text)]')} title="Excluir" aria-label={`Excluir ${a.name}`} onClick={() => confirm(`Excluir a atividade "${a.name}"?`) && dispatch({ type: 'removeActivity', id: a.id }, 'Atividade excluída')}>
                  <Trash2 className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        </Card>

        <Card title={`Catálogo ACE do BOA (${ACE_CATALOG.length})`}>
          <input className={cx(inputCls, 'mb-3')} placeholder="Buscar atividade…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar atividade ACE" />
          <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
            {catalog.map((a) => {
              const used = state.activities.some((x) => x.code === a.code);
              return (
                <button
                  key={a.code}
                  disabled={used}
                  onClick={() => setEdit({ ...empty(), code: a.code, name: a.name, category: categoryFor(a.name), expectedHours: a.hours })}
                  title={used ? 'Já registrada' : `Registrar ${a.name}`}
                  className="focus-ring press lift flex items-center gap-2 rounded-lg border hairline px-2.5 py-2 text-left text-sm pointer-coarse:min-h-11 disabled:opacity-50"
                >
                  <span className="font-mono text-xs font-semibold">{a.code}</span>
                  <span className="min-w-0 flex-1 leading-snug">{a.name}</span>
                  <span className="tabular muted shrink-0 text-xs">{a.hours} h</span>
                  {!used && <Plus className="size-3.5 shrink-0 opacity-60" />}
                </button>
              );
            })}
          </div>
          {catalog.length === 0 && <p className="muted rounded-xl border border-dashed hairline p-5 text-center text-sm">Nenhuma atividade do catálogo corresponde à busca.</p>}
        </Card>
      </div>
      {edit && <ActivityForm value={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function ActivityForm({ value, onClose }: { value: ComplementaryActivity; onClose: () => void }) {
  const { dispatch } = useStore();
  const [a, setA] = useState(value);
  const num = (k: 'expectedHours' | 'completedHours' | 'recognizedHours') => (e: { target: { value: string } }) => setA({ ...a, [k]: Math.max(0, Number(e.target.value) || 0) });
  const txt = (k: keyof ComplementaryActivity) => (e: { target: { value: string } }) => setA({ ...a, [k]: e.target.value });
  const invalid = !a.name.trim() || a.recognizedHours > Math.max(a.completedHours, a.recognizedHours);
  return (
    <Modal
      open
      onClose={onClose}
      title={value.name ? 'Editar atividade' : 'Registrar atividade'}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose}>
            Cancelar
          </Btn>
          <Btn
            variant="primary"
            disabled={invalid}
            onClick={() => {
              dispatch({ type: 'upsertActivity', activity: a }, 'Atividade salva');
              onClose();
            }}
          >
            Salvar
          </Btn>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <div className="col-span-2">
          <Field label="Nome da atividade">
            <input className={inputCls} value={a.name} onChange={txt('name')} />
          </Field>
        </div>
        <Field label="Código acadêmico">
          <input className={inputCls} value={a.code ?? ''} onChange={txt('code')} placeholder="EEWK01" />
        </Field>
        <Field label="Categoria">
          <input className={inputCls} value={a.category} onChange={txt('category')} />
        </Field>
        <div className="col-span-2">
          <Field label="Estado">
            <SelectMenu label="Estado" value={a.status} options={Object.entries(ACT).map(([k, v]) => ({ value: k as ActivityStatus, label: v.label }))} onChange={(status) => setA({ ...a, status })} />
          </Field>
        </div>
        <Field label="Horas previstas">
          <NumberInput min={0} max={100000} value={a.expectedHours} onChange={num('expectedHours')} />
        </Field>
        <Field label="Horas realizadas">
          <NumberInput min={0} max={100000} value={a.completedHours} onChange={num('completedHours')} />
        </Field>
        <Field label="Horas reconhecidas oficialmente" hint="Somente estas contam para as 405 h.">
          <NumberInput min={0} max={100000} value={a.recognizedHours} onChange={num('recognizedHours')} />
        </Field>
        <Field label="Comprovante (referência)">
          <input className={inputCls} value={a.proofRef ?? ''} onChange={txt('proofRef')} placeholder="pasta/arquivo" />
        </Field>
        <Field label="Início">
          <input className={inputCls} type="date" value={a.startDate ?? ''} onChange={txt('startDate')} />
        </Field>
        <Field label="Conclusão">
          <input className={inputCls} type="date" value={a.endDate ?? ''} onChange={txt('endDate')} />
        </Field>
        <div className="col-span-2">
          <Field label="Observações">
            <textarea className={cx(inputCls, 'min-h-16')} value={a.notes ?? ''} onChange={txt('notes')} />
          </Field>
        </div>
      </div>
    </Modal>
  );
}
