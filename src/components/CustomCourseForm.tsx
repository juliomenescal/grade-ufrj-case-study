import { useState } from 'react';
import { COURSE_INDEX } from '../data/curriculum';
import { parseGrade } from '../domain/grade';
import type { Status } from '../domain/types';
import { useStore } from '../state/store';
import { NumberInput } from '../ui/campos';
import { Btn, Field, inputCls } from '../ui/kit';
import { SelectMenu } from '../ui/SelectMenu';

/** Cadastro manual de disciplina de livre escolha fora do catálogo do BOA. */
export function CustomCourseForm({ drawerId, onDone }: { drawerId?: string; onDone: () => void }) {
  const { state, dispatch } = useStore();
  const [f, setF] = useState({ code: '', name: '', credits: '4', hours: '60', status: 'planejada' as Status, grade: '', term: '', notes: '', recognized: false });
  const code = f.code.trim().toUpperCase();
  const dup = !!code && (COURSE_INDEX[code] || state.customCourses.some((c) => c.code === code));
  const grade = parseGrade(f.grade);
  const valid = code && f.name.trim() && Number(f.credits) > 0 && Number(f.hours) > 0 && !dup && grade.ok;
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <form
      className="grid grid-cols-2 gap-3 rounded-xl border hairline p-3.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        dispatch(
          {
            type: 'addCustom',
            course: { code, name: f.name.trim(), credits: Number(f.credits), hours: Number(f.hours), term: f.term || undefined, notes: f.notes || undefined, recognized: f.recognized },
            status: f.status,
            grade: grade.ok ? grade.value : undefined,
            drawerId,
          },
          `${code} cadastrada em Livre escolha`,
        );
        onDone();
      }}
    >
      <Field label="Código">
        <input className={inputCls} value={f.code} onChange={set('code')} placeholder="ABC123" required />
      </Field>
      <Field label="Estado">
        <SelectMenu
          label="Estado"
          value={f.status}
          options={[
            { value: 'aprovada', label: 'Aprovada' },
            { value: 'cursando', label: 'Cursando' },
            { value: 'planejada', label: 'Planejada (próximo período)' },
            { value: 'pendente', label: 'Pendente' },
          ]}
          onChange={(status) => setF({ ...f, status })}
        />
      </Field>
      <div className="col-span-2">
        <Field label="Nome">
          <input className={inputCls} value={f.name} onChange={set('name')} required />
        </Field>
      </div>
      <Field label="Créditos">
        <NumberInput min={1} max={12} value={f.credits} onChange={set('credits')} />
      </Field>
      <Field label="Carga horária (h)">
        <NumberInput min={1} value={f.hours} onChange={set('hours')} />
      </Field>
      <Field label="Nota (opcional)">
        <input className={inputCls} inputMode="decimal" value={f.grade} onChange={set('grade')} placeholder="0 a 10" aria-invalid={!grade.ok} />
        {!grade.ok && <span className="mt-1 block text-xs text-[var(--st-failed-text)]">{grade.error}</span>}
      </Field>
      <Field label="Período cursado">
        <input className={inputCls} value={f.term} onChange={set('term')} placeholder="2026/2" />
      </Field>
      <div className="col-span-2">
        <Field label="Observações">
          <input className={inputCls} value={f.notes} onChange={set('notes')} />
        </Field>
      </div>
      <label className="col-span-2 flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-0.5 size-4 accent-[var(--primary)]" checked={f.recognized} onChange={(e) => setF({ ...f, recognized: e.target.checked })} />
        <span>
          Aproveitamento curricular confirmado oficialmente
          <span className="muted block text-xs">Sem confirmação, os créditos aparecem como "aguardando reconhecimento" e não entram na integralização.</span>
        </span>
      </label>
      {dup && <p className="col-span-2 text-xs text-[var(--st-failed-text)]">Este código já existe.</p>}
      <div className="col-span-2 flex justify-end gap-2">
        <Btn variant="ghost" onClick={onDone}>
          Cancelar
        </Btn>
        <Btn variant="primary" type="submit" disabled={!valid}>
          Salvar
        </Btn>
      </div>
    </form>
  );
}
