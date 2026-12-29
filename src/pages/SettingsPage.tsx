import { CircleOff, Download, Monitor, Moon, RotateCcw, Sun, Upload, Waves } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { diff, losses } from '../domain/changes';
import { parseBackup, serialize } from '../domain/persistence';
import { fingerprint } from '../sync/logic';
import { Losses } from './AccountPage';
import { linkPeriod, parseTerm, stepTerm } from '../domain/term';
import { MAX_TEXT } from '../domain/validate';
import { buildInitialState, HAS_SEED } from '../domain/seed';
import type { AcademicSettings, AppState } from '../domain/types';
import { useStore } from '../state/store';
import { DEMO } from '../sync/config';
import { useCloud } from '../sync/CloudSync';
import { InfoTip, NumberInput, TermInput } from '../ui/campos';
import { hasWave, setWave, still } from '../ui/fundo';
import { Btn, Card, cx, Field, inputCls, Modal, moveInGroup, segBtn, segCls } from '../ui/kit';

/** versão em EXECUÇÃO (nome do arquivo que está rodando, não o que o service worker já baixou). Como conferir: docs/reliability.md */
const VERSION = /index-([\w-]{8})\.js/.exec(import.meta.url)?.[1];

export function SettingsPage() {
  const { state, dispatch } = useStore();
  const cloud = useCloud();
  const s = state.settings;
  const file = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ state: AppState; seal: string } | null>(null);
  const [rejected, setRejected] = useState<string[]>([]);
  const [reset, setReset] = useState(false);
  const [typed, setTyped] = useState('');
  const [wave, setWaveUi] = useState(hasWave);
  const gone = useMemo(() => (pending ? losses(diff(state, pending.state)) : []), [pending, state]);
  const upd = (patch: Partial<AcademicSettings>) => dispatch({ type: 'updateSettings', patch });
  const num = (k: keyof AcademicSettings, patch = (v: number): Partial<AcademicSettings> => ({ [k]: v })) => (e: { target: { value: string } }) => {
    const v = Number(e.target.value);
    if (Number.isFinite(v) && e.target.value !== '') upd(patch(v));
  };
  /** o semestre anda com o período; um valor antigo fora do formato só volta a ser um semestre, sem mexer no período */
  const stepSemester = (dir: 1 | -1) => {
    if (!parseTerm(s.currentTerm)) return upd({ currentTerm: stepTerm(s.currentTerm, dir) });
    const to = s.currentPeriod + dir;
    if (to >= 1 && to <= 100) upd(linkPeriod(s, to));
  };

  const exportJson = () => {
    const blob = new Blob([serialize(state)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `grade-ufrj-cs-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  return (
    <div className="scroll-thin h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-5 px-4 py-4 lg:px-6 lg:py-6">
        <h1 className="text-2xl font-semibold tracking-tight">Configurações</h1>

        <Card spot title="Situação acadêmica">
          <div className="grid grid-cols-2 items-start gap-x-3 gap-y-4 sm:grid-cols-3">
            <Field
              id="periodos-integralizados"
              label="Períodos integralizados"
              hint="Conforme o BOA (RES 10/2004)."
              aside={
                <InfoTip about="Períodos integralizados">
                  Quantidade de períodos contabilizados academicamente conforme o seu BOA. Esse indicador não corresponde necessariamente à quantidade de períodos da grade curricular com todas as disciplinas aprovadas.
                </InfoTip>
              }
            >
              <NumberInput id="periodos-integralizados" min={0} max={100} value={s.completedPeriods} onChange={num('completedPeriods')} />
            </Field>
            <Field
              id="periodo-em-andamento"
              label="Período em andamento"
              hint="Coluna temporal atual."
              aside={
                <InfoTip about="Período em andamento">
                  Indica o período temporal atual da sua trajetória acadêmica, utilizado como referência para a organização da grade e o planejamento dos próximos períodos.
                </InfoTip>
              }
            >
              <NumberInput id="periodo-em-andamento" min={1} max={100} value={s.currentPeriod} onChange={num('currentPeriod', (v) => linkPeriod(s, v))} />
            </Field>
            <div className="max-[374px]:col-span-2">
              <Field id="semestre-atual" label="Semestre acadêmico atual">
                <TermInput id="semestre-atual" value={s.currentTerm} onStep={stepSemester} up={s.currentPeriod < 100} down={s.currentPeriod > 1} />
              </Field>
            </div>
          </div>
          <h3 className="mb-3 mt-5 border-t hairline pt-4 text-[15px] font-semibold tracking-tight">Metas e carga</h3>
          <div className="grid grid-cols-2 items-start gap-x-3 gap-y-4">
            <Field label="Meta de conclusão" hint="Em períodos.">
              <NumberInput min={1} max={100} value={s.targetPeriods} onChange={num('targetPeriods')} />
            </Field>
            <Field label="Prazo máximo" hint="Em períodos, conforme o BOA.">
              <NumberInput min={1} max={100} value={s.maxPeriods} onChange={num('maxPeriods')} />
            </Field>
            <Field label="Carga desejada" hint="Créditos por período.">
              <NumberInput min={1} max={1000} value={s.preferredLoad} onChange={num('preferredLoad')} />
            </Field>
            <Field label="Aviso de carga alta" hint="Limite pessoal em créditos; não é regra institucional.">
              <NumberInput min={1} max={1000} value={s.loadWarning} onChange={num('loadWarning')} />
            </Field>
          </div>
        </Card>

        <Card spot title="Aparência">
          <h3 className="muted mb-1.5 text-xs font-medium">Tema</h3>
          <div className={cx(segCls, 'flex w-full max-[374px]:flex-wrap sm:inline-flex sm:w-auto')} role="radiogroup" aria-label="Tema" onKeyDown={moveInGroup}>
            {(
              [
                ['system', 'Sistema', Monitor],
                ['light', 'Claro', Sun],
                ['dark', 'Escuro', Moon],
              ] as const
            ).map(([v, l, I]) => (
              <button key={v} role="radio" aria-checked={s.theme === v} tabIndex={s.theme === v ? 0 : -1} onClick={() => upd({ theme: v })} className={cx(segBtn(s.theme === v), 'flex-1')}>
                <I className="size-4" /> {l}
              </button>
            ))}
          </div>
          <h3 className="muted mb-1.5 mt-4 text-xs font-medium">Fundo da aplicação</h3>
          <div className={cx(segCls, 'flex w-full max-[374px]:flex-wrap sm:inline-flex sm:w-auto')} role="radiogroup" aria-label="Fundo da aplicação" onKeyDown={moveInGroup}>
            {(
              [
                [false, 'Sem efeito', CircleOff],
                [true, 'Gradiente dinâmico', Waves],
              ] as const
            ).map(([v, l, I]) => (
              <button
                key={l}
                role="radio"
                aria-checked={wave === v}
                tabIndex={wave === v ? 0 : -1}
                onClick={() => {
                  setWave(v);
                  setWaveUi(v);
                }}
                className={cx(segBtn(wave === v), 'flex-1 whitespace-nowrap')}
              >
                <I className="size-4" /> {l}
              </button>
            ))}
          </div>
          <p className="muted mt-2 text-xs">{wave && still() ? 'Vale só neste aparelho. Com “Reduzir movimento” ativo no sistema, a onda aparece parada.' : 'Vale só neste aparelho.'}</p>
        </Card>

        <Card spot title="Dados e backups">
          <p className="muted mb-3 text-sm">
            {cloud.configured
              ? 'Seus dados ficam salvos neste dispositivo e são sincronizados com a nuvem da sua conta. O backup é uma cópia extra em arquivo, que você guarda onde quiser.'
              : 'Os dados ficam salvos apenas neste dispositivo, sem sincronização automática. Para levá-los a outro aparelho, exporte um backup e importe lá.'}
          </p>
          <div className="grid gap-2 sm:flex sm:flex-wrap">
            <Btn onClick={exportJson}>
              <Download className="size-4" /> Exportar backup (JSON)
            </Btn>
            <Btn onClick={() => file.current?.click()} disabled={!!cloud.readOnly}>
              <Upload className="size-4" /> Importar backup
            </Btn>
            <input
              ref={file}
              type="file"
              accept="application/json,.json"
              className="hidden"
              data-testid="import-input"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                setRejected([]);
                if (!f) return;
                // tudo é conferido antes de qualquer confirmação; recusado, nada do que existe muda
                try {
                  if (f.size > 4 * MAX_TEXT) return setRejected(['Arquivo grande demais para ser um backup do Grade UFRJ.']); // nem lê
                  const { state: st, errors } = parseBackup(await f.text());
                  if (st) setPending({ state: st, seal: fingerprint(st) }); // só este conteúdo, o que foi conferido, pode ser aplicado
                  else setRejected(errors);
                } catch {
                  setRejected(['Não foi possível ler o arquivo.']);
                }
              }}
            />
          </div>
          {rejected.length > 0 && (
            <div role="alert" className="mt-3 rounded-lg border border-[var(--st-failed-border)] bg-[var(--st-failed-bg)] px-3 py-2.5 text-sm text-[var(--st-failed-fg)]">
              <p className="font-semibold">Backup rejeitado</p>
              <p>Nada foi importado e seus dados atuais continuam iguais.</p>
              <ul className="mt-1.5 list-disc space-y-0.5 pl-5">
                {rejected.slice(0, 5).map((m, i) => (
                  <li key={i}>{m}</li>
                ))}
              </ul>
              {rejected.length > 5 && <p className="mt-1">E mais {rejected.length - 5}.</p>}
            </div>
          )}
        </Card>

        <Card spot title={DEMO ? 'Recomeçar a demonstração' : 'Restaurar situação inicial do BOA'}>
          <p className="muted mb-3 text-sm">{DEMO ? 'Descarta as suas alterações e volta ao estudante fictício. Os dados desta demonstração ficam só neste navegador.' : `Substitui todas as suas alterações pela situação registrada no BOA de ${state.boaSnapshot.date.split('-').reverse().join('/') || '—'}. Exporte um backup antes.`}</p>
          {!HAS_SEED && <p className="mb-3 text-sm text-[var(--st-progress-text)]">Esta versão não traz uma situação inicial: a restauração começa vazia.</p>}
          <Btn variant="danger" onClick={() => setReset(true)} disabled={!!cloud.readOnly}>
            <RotateCcw className="size-4" /> {DEMO ? 'Recomeçar…' : 'Restaurar BOA…'}
          </Btn>
        </Card>

        <p className="muted px-2 text-center text-xs leading-relaxed">
          <b className="font-semibold">Grade UFRJ</b> · Engenharia Eletrônica e de Computação
          <br />
          Ferramenta acadêmica pessoal e não oficial. Não substitui o SIGA nem valida matrícula.
          {VERSION && (
            <>
              <br />
              Versão {VERSION}
            </>
          )}
        </p>
      </div>

      <Modal
        open={!!pending}
        onClose={() => setPending(null)}
        title="Importar backup?"
        footer={
          <>
            <Btn variant="ghost" onClick={() => setPending(null)}>
              Cancelar
            </Btn>
            <Btn
              variant="primary"
              onClick={() => {
                dispatch({ type: 'replace', ...pending! }, 'Backup importado');
                setPending(null);
              }}
            >
              Substituir dados atuais
            </Btn>
          </>
        }
      >
        <p className="text-sm">O backup é válido. Importá-lo substituirá todos os dados atuais deste dispositivo (é possível desfazer logo em seguida).</p>
        <Losses items={gone} lead="Isto será removido ou trocado:" />
      </Modal>

      <Modal
        open={reset}
        onClose={() => setReset(false)}
        title="Restaurar situação inicial"
        footer={
          <>
            <Btn variant="ghost" onClick={() => setReset(false)}>
              Cancelar
            </Btn>
            <Btn
              variant="danger"
              disabled={typed.trim().toUpperCase() !== 'RESTAURAR'}
              onClick={() => {
                const initial = buildInitialState();
                dispatch({ type: 'replace', state: initial, seal: fingerprint(initial) }, 'Situação do BOA restaurada');
                setReset(false);
                setTyped('');
              }}
            >
              Restaurar
            </Btn>
          </>
        }
      >
        <p className="mb-3 text-sm">Todas as alterações, planejamentos e atividades registradas serão substituídos. Digite <b>RESTAURAR</b> para confirmar.</p>
        <input className={inputCls} value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Confirmação" />
      </Modal>
    </div>
  );
}
