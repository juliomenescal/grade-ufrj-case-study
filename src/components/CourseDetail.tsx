import { AlertTriangle, ArrowRight, CheckCircle2, CircleHelp, Clock3, Lock, Plus, Trash2, Unlink } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CATEGORY_INFO, DEPENDENTS, DRAWERS, isUnconfirmed } from '../data/curriculum';
import { availability, categoryTotals, getCourse, nextPeriod, periodRange, plannedPeriodOf, statusOf } from '../domain/engine';
import { reduce, type Action } from '../domain/actions';
import { latestFailure } from '../domain/cr';
import { parseGrade } from '../domain/grade';
import type { Attempt, ElectiveCategoryId, Status } from '../domain/types';
import { useSelected, useUiActions } from '../state/ui';
import { useStore } from '../state/store';
import { Btn, cx, Field, iconBtn, inputCls, Sheet, StatusChip, StatusPicker } from '../ui/kit';
import { SelectMenu } from '../ui/SelectMenu';
import { fmt, STATUS } from '../ui/status';

const AV = {
  concluida: { label: 'Concluída', cls: 'bg-[var(--st-approved-bg)] text-[var(--st-approved-text)] ', icon: CheckCircle2 },
  disponivel: { label: 'Disponível com aprovações já registradas', cls: 'bg-[var(--st-approved-bg)] text-[var(--st-approved-text)] ', icon: CheckCircle2 },
  condicional: { label: 'Disponível se você for aprovado nas disciplinas atuais', cls: 'bg-[var(--st-progress-bg)] text-[var(--st-progress-text)] ', icon: Clock3 },
  bloqueada: { label: 'Bloqueada por requisito', cls: 'bg-[var(--st-failed-bg)] text-[var(--st-failed-text)] ', icon: Lock },
  'nao-verificada': { label: 'Regra ainda não verificada', cls: 'bg-[var(--surface-2)] text-[var(--text-secondary)] ', icon: CircleHelp },
} as const;

/** campo de nota único: valida na saída; entrada inválida avisa e volta ao valor registrado */
function GradeInput({ label, value, onSave, className }: { label: string; value?: number; onSave: (g: number | undefined) => void; className?: string }) {
  const { notify } = useStore();
  const text = value !== undefined ? fmt(value, Number.isInteger(Math.round(value * 1000) / 100) ? 1 : 2) : '';
  return (
    <input
      aria-label={label}
      inputMode="decimal"
      className={cx('tabular rounded-lg border hairline bg-[var(--surface)] px-2 py-1 text-sm outline-none transition-colors hover:border-[var(--border-strong)] focus:border-[var(--primary)]', className)}
      defaultValue={text}
      key={text}
      placeholder="—"
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      onBlur={(e) => {
        if (e.target.value.trim() === text) return;
        const g = parseGrade(e.target.value);
        if (!g.ok) {
          notify(g.error, 'warn'); // nada é salvo; o campo volta à nota registrada
          e.target.value = text;
        } else if (g.value !== value) onSave(g.value);
      }}
    />
  );
}

/** o BOA omite acentos: só vale mostrar o nome oficial quando ele é de fato diferente */
const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function CourseDetail() {
  const { state, dispatch } = useStore();
  const selected = useSelected();
  const { select } = useUiActions();
  const code = selected;
  const c = code ? getCourse(state, code) : undefined;
  const rec = code ? state.records[code] : undefined;
  const [notes, setNotes] = useState('');
  const [term, setTerm] = useState(state.settings.currentTerm);
  useEffect(() => setNotes(rec?.notes ?? ''), [code]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!code || !c) return null;

  const st = statusOf(state, code);
  const av = availability(state, code);
  const A = AV[av.kind];
  const deps = DEPENDENTS[code] ?? [];
  const link = state.electives[code];
  const custom = state.customCourses.find((x) => x.code === code);
  const np = nextPeriod(state);
  const planned = plannedPeriodOf(state, code);
  const futurePeriods = periodRange(np, state.settings.maxPeriods);
  const occurrence = state.occurrences[code];
  const elCat = c.category !== 'obrigatoria' ? (c.category as ElectiveCategoryId) : null;
  const totals = elCat ? categoryTotals(state)[elCat] : null;

  const setAttemptGrade = (index: number, expect: Attempt, grade?: number) =>
    dispatch({ type: 'setAttemptGrade', code, index, expect, grade }, `Nota de ${code} em ${expect.term} ${grade === undefined ? 'removida' : 'registrada'}`);
  /** nota final confirmada: o redutor define a situação; o aviso diz o que mudou e oferece desfazer */
  const setFinalGrade = (grade: number | undefined) => {
    if (grade === undefined && lastFailed?.grade !== undefined) return setAttemptGrade(failedAt, lastFailed);
    const a: Action = { type: 'setGrade', code, grade };
    const after = statusOf(reduce(state, a), code);
    dispatch(a, after !== st ? `${code} → ${STATUS[after].label} (nota ${fmt(grade!, 1)})` : grade !== undefined && planned ? `Nota de ${code} registrada; a disciplina continua planejada` : undefined);
  };
  // em disciplina reprovada, a nota do topo É a da última reprovação: uma só informação, guardada na tentativa
  const failedAt = st === 'reprovada' && rec ? latestFailure(rec.attempts) : -1;
  const lastFailed = failedAt >= 0 ? rec!.attempts[failedAt] : undefined;

  const setStatus = (s: Status) => dispatch({ type: 'setStatus', code, status: s }, `${code} → ${STATUS[s].label}`);
  const Req = ({ x, kind }: { x: string; kind: 'pre' | 'co' }) => {
    const ok = statusOf(state, x) === 'aprovada';
    const cond = av.conditional.includes(x) || av.coreqSimultaneous.includes(x);
    return (
      <button onClick={() => select(x)} className="focus-ring press lift flex w-full items-center gap-2 rounded-lg border hairline px-2.5 py-2 text-left text-sm pointer-coarse:min-h-11">
        <span className={cx('size-2 shrink-0 rounded-full', ok ? 'bg-[var(--st-approved)]' : cond ? 'bg-[var(--st-progress)]' : 'bg-[var(--st-failed)]')} />
        <span className="font-mono text-xs font-semibold">{x}</span>
        <span className="min-w-0 flex-1 leading-snug">{getCourse(state, x)?.name}</span>
        {isUnconfirmed(x, code) && (
          <span className="rounded bg-[var(--st-progress-bg)] px-1.5 text-[10px] font-semibold text-[var(--st-progress-text)]" title="Seta reconstruída da imagem da grade; confirmar no SIGA">
            a confirmar no SIGA
          </span>
        )}
        {kind === 'co' && <span className="rounded bg-[var(--primary-muted)] px-1.5 text-[10px] font-semibold text-[var(--primary-text)] ">correquisito</span>}
        <StatusChip status={statusOf(state, x)} small />
      </button>
    );
  };

  return (
    <Sheet
      open
      onClose={() => select(null)}
      title={
        <>
          <span className="mb-1.5 flex items-center gap-2">
            <span className="font-mono text-sm font-bold">{code}</span>
            <StatusChip status={st} />
          </span>
          <span className="block text-xl">{c.name}</span>
        </>
      }
      subtitle={plain(c.name) !== plain(c.officialName) ? `No BOA: ${c.officialName}` : undefined}
    >
      <div className="space-y-5">
        <div>
          <div className="mb-2 text-xs font-medium muted">Estado acadêmico — um toque para alterar</div>
          <StatusPicker value={st} onChange={setStatus} />
          {st === 'planejada' && <p className="muted mt-1.5 text-xs">{planned === state.settings.currentPeriod ? `Planejada para o período em andamento (${planned}º) — marque “cursando” quando a inscrição for confirmada.` : `Planejada para o próximo período (${np}º).`}</p>}
        </div>

        <div className="flex items-center justify-between gap-4 rounded-xl border hairline py-2.5 pl-3.5 pr-2.5">
          <div className="min-w-0">
            <div className="text-sm font-semibold">{st === 'reprovada' ? 'Nota da última reprovação' : 'Nota final'}</div>
            <p className="muted text-xs leading-snug">{st === 'planejada' ? 'A disciplina continua planejada ao registrar a nota.' : 'De 0 a 10. A partir de 5,0, aprovada; abaixo, reprovada.'}</p>
          </div>
          <GradeInput key={code} label="Nota" className="h-11 w-[84px] shrink-0 text-center text-lg font-semibold" value={lastFailed?.grade ?? rec?.grade} onSave={setFinalGrade} />
        </div>

        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-xl bg-[var(--surface-2)] p-3.5 text-sm">
          <Fact k="Categoria" v={custom ? 'Livre escolha (manual)' : CATEGORY_INFO[c.category].label} />
          <Fact k="Créditos" v={`${c.credits}${c.triplet ? ` (${c.triplet})` : ''}`} />
          <Fact k="Carga horária" v={`${c.hours} h`} />
          <Fact k="Período recomendado" v={c.recommendedPeriod ? `${c.recommendedPeriod}º` : link ? `Gaveta ${DRAWERS.find((d) => d.id === link.drawerId)?.period}º` : '—'} />
          <Fact k="Ocorrência no BOA" v={occurrence ?? (st === 'cursando' ? 'Cursando' : '—')} hint={occurrence ? 'Informativa: não garante oferta nem indica reprovação.' : undefined} />
        </dl>

        <div className={cx('rounded-xl p-3.5', A.cls)}>
          <div className="flex items-center gap-2 text-sm font-semibold">
            <A.icon className="size-4" />
            {A.label}
          </div>
          {av.reasons.length > 0 && (
            <ul className="mt-1.5 space-y-0.5 text-[13px] opacity-90">
              {av.reasons.map((r) => (
                <li key={r}>• {r}</li>
              ))}
            </ul>
          )}
        </div>

        {(c.prerequisites.length > 0 || c.corequisites.length > 0) && (
          <div>
            <h3 className="mb-2 text-sm font-semibold">Requisitos</h3>
            <div className="space-y-1.5">
              {c.prerequisites.map((x) => (
                <Req key={x} x={x} kind="pre" />
              ))}
              {c.corequisites.map((x) => (
                <Req key={x} x={x} kind="co" />
              ))}
            </div>
          </div>
        )}

        {deps.length > 0 && (
          <div>
            <h3 className="mb-2 flex items-center gap-1.5 text-sm font-semibold">
              Desbloqueia <ArrowRight className="size-3.5" />
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {deps.map((d) => (
                <button key={d.code} onClick={() => select(d.code)} className="focus-ring press lift inline-flex items-center gap-1.5 rounded-lg border hairline px-2.5 py-1.5 text-left text-xs pointer-coarse:min-h-11">
                  <span className="font-mono font-semibold">{d.code}</span>
                  <span>{getCourse(state, d.code)?.name}</span>
                  {d.type === 'co' && <span className="text-[var(--primary-text)] ">(co)</span>}
                </button>
              ))}
            </div>
          </div>
        )}

        {st !== 'aprovada' && st !== 'cursando' && (
          <Field label="Planejar para o período" hint="Azul na grade = próximo período. Períodos posteriores recebem a etiqueta P8, P9…">
            <SelectMenu
              label="Planejar para o período"
              value={planned ? String(planned) : ''}
              options={[
                { value: '', label: 'Não planejada' },
                ...futurePeriods.map((p) => ({ value: String(p), label: `${p}º período${p === np ? ' (próximo)' : ''}${p > state.settings.targetPeriods ? ' — após a meta' : ''}` })),
              ]}
              onChange={(v) => dispatch({ type: 'planIn', code, period: v ? Number(v) : null }, v ? `${code} planejada para o ${v}º período` : `${code} removida do planejamento`)}
            />
          </Field>
        )}

        {link && elCat && totals && (
          <div className="space-y-3 rounded-xl border hairline p-3.5">
            <h3 className="text-sm font-semibold">Gaveta e contabilização</h3>
            <Field label="Gaveta (organização visual)">
              <SelectMenu
                label="Gaveta (organização visual)"
                value={link.drawerId}
                options={DRAWERS.filter((d) => d.category === link.countsToward).map((d) => ({ value: d.id, label: `${CATEGORY_INFO[d.category].label} — ${d.period}º período (${d.targetCredits} cr)` }))}
                onChange={(drawerId) => dispatch({ type: 'moveElective', code, drawerId }, `${code} movida`)}
              />
            </Field>
            <p className="muted text-xs">
              Conta para: <b>{CATEGORY_INFO[link.countsToward].label}</b>. Cada disciplina é contabilizada em um único requisito.
            </p>
            {elCat !== 'livre' && !custom && (
              <div className="text-xs">
                {link.countsToward === elCat ? (
                  totals.excess.credits > 0 && st === 'aprovada' ? (
                    <div className="rounded-lg bg-[var(--st-progress-bg)] p-2.5 text-[var(--st-progress-text)] ">
                      <AlertTriangle className="mr-1 inline size-3.5" />
                      {CATEGORY_INFO[elCat].label} tem {totals.excess.credits} cr excedentes. O BOA prevê que excedentes de outros grupos podem integrar a Livre escolha.
                      <Btn className="mt-2 w-full" onClick={() => dispatch({ type: 'setCountsToward', code, target: 'livre' }, `${code} registrada como aproveitamento em Livre escolha`)}>
                        Registrar aproveitamento confirmado em Livre escolha
                      </Btn>
                    </div>
                  ) : null
                ) : (
                  <Btn className="w-full" onClick={() => dispatch({ type: 'setCountsToward', code, target: elCat }, `${code} voltou a contar em ${CATEGORY_INFO[elCat].short}`)}>
                    Desfazer aproveitamento (voltar a contar em {CATEGORY_INFO[elCat].short})
                  </Btn>
                )}
              </div>
            )}
            {custom && (
              <label className="flex items-center gap-2 text-sm pointer-coarse:min-h-11">
                <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={custom.recognized} onChange={(e) => dispatch({ type: 'updateCustom', code, patch: { recognized: e.target.checked } })} />
                Aproveitamento reconhecido oficialmente para integralização
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              <Btn variant="ghost" onClick={() => dispatch({ type: 'unlinkElective', code }, `${code} removida da gaveta`)}>
                <Unlink className="size-4" /> Remover da gaveta
              </Btn>
              {custom && (
                <Btn
                  variant="ghost"
                  className="text-[var(--st-failed-text)]"
                  onClick={() => {
                    if (confirm(`Excluir a disciplina manual ${code}?`)) {
                      dispatch({ type: 'removeCustom', code }, `${code} excluída`);
                      select(null);
                    }
                  }}
                >
                  <Trash2 className="size-4" /> Excluir disciplina manual
                </Btn>
              )}
            </div>
          </div>
        )}
        {!link && elCat && (
          <Btn variant="primary" className="w-full" onClick={() => dispatch({ type: 'linkElective', code }, `${code} adicionada à gaveta`)}>
            <Plus className="size-4" /> Adicionar a uma gaveta de {CATEGORY_INFO[elCat].short}
          </Btn>
        )}

        <div>
          <h3 className="mb-2 text-sm font-semibold">Histórico de tentativas</h3>
          {(rec?.attempts.length ?? 0) === 0 && !rec?.approvedTerm && <p className="muted text-sm">Nenhuma reprovação registrada.</p>}
          <ul className="space-y-1.5">
            {rec?.attempts.map((a, i) => (
              <li key={i} className="flex items-center gap-2 rounded-lg border hairline py-1 pl-2.5 pr-1 text-sm">
                <span className={cx('size-2 shrink-0 rounded-full', a.result === 'reprovada' ? 'bg-[var(--st-failed)]' : 'bg-[var(--st-approved)]')} />
                <span className="tabular font-medium">{a.term}</span>
                <span className="muted">{a.result === 'reprovada' ? 'Reprovação' : 'Aprovação'}</span>
                <label className="muted ml-auto flex items-center gap-1.5 text-xs">
                  nota
                  <GradeInput key={`${code}-${a.id ?? i}`} label={`Nota da ${a.result === 'reprovada' ? 'reprovação' : 'aprovação'} em ${a.term}`} className="w-16 text-center text-[var(--text-primary)] pointer-coarse:min-h-11" value={a.grade} onSave={(g) => setAttemptGrade(i, a, g)} />
                </label>
                <button className={cx(iconBtn, 'hover:bg-[var(--st-failed-bg)] hover:text-[var(--st-failed-text)]')} aria-label="Remover tentativa" title="Remover tentativa" onClick={() => confirm('Remover este registro do histórico?') && dispatch({ type: 'removeAttempt', code, index: i })}>
                  <Trash2 className="size-4" />
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex gap-2">
            <span className="w-28 shrink-0">
              <input className={inputCls} value={term} onChange={(e) => setTerm(e.target.value)} aria-label="Semestre" placeholder="2026/2" />
            </span>
            <Btn className="whitespace-nowrap" onClick={() => dispatch({ type: 'addAttempt', code, term, result: 'reprovada' }, `Reprovação em ${term} registrada`)}>
              <Plus className="size-4" /> Registrar reprovação
            </Btn>
          </div>
        </div>

        <Field label="Observações pessoais">
          <textarea className={cx(inputCls, 'min-h-20')} value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== (rec?.notes ?? '') && dispatch({ type: 'setNotes', code, notes })} placeholder="Professor, horários, dicas…" />
        </Field>
      </div>
    </Sheet>
  );
}

function Fact({ k, v, hint }: { k: string; v: string; hint?: string }) {
  return (
    <div className="min-w-0">
      <dt className="muted text-xs">{k}</dt>
      <dd className="font-medium" title={hint}>
        {v}
      </dd>
      {hint && <dd className="muted text-[11px] leading-tight">{hint}</dd>}
    </div>
  );
}
