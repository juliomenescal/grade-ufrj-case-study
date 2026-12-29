import { memo } from 'react';
import { ChevronRight, History, Info, Lock, Layers } from 'lucide-react';
import { CATEGORY_INFO } from '../data/curriculum';
import { getCourse, hasFailure, isBlocked, plannedPeriodOf, statusOf, type DrawerSummary } from '../domain/engine';
import type { AppState } from '../domain/types';
import { cx, Bar, hoverLift, type Luz } from '../ui/kit';
import { STATUS } from '../ui/status';

/** Quadradinho de disciplina (usado na grade e no modo por período). */
/** Dados derivados de um quadradinho (primitivos → comparáveis pelo React.memo). */
export function tileInfo(state: AppState, code: string) {
  const c = getCourse(state, code)!;
  const st = statusOf(state, code);
  return {
    code,
    name: c.name,
    credits: c.credits,
    triplet: c.triplet,
    st,
    blocked: isBlocked(state, code),
    failed: hasFailure(state, code) && st !== 'reprovada',
    future: st !== 'planejada' ? plannedPeriodOf(state, code) : undefined,
  };
}

type TileProps = ReturnType<typeof tileInfo> & { onSelect: (code: string) => void; dim?: boolean; focus?: 'self' | 'pre' | 'dep' | null; compact?: boolean };

export const CourseTile = memo(function CourseTile({ code, name, credits, triplet, st, blocked, failed, future, onSelect, dim, focus, compact }: TileProps) {
  const c = { name, credits, triplet };
  const onClick = () => onSelect(code);
  const s = STATUS[st];
  const Icon = s.icon;
  return (
    <button
      onClick={onClick}
      data-code={code}
      data-luz={compact ? ((st === 'pendente' ? 'marca' : st) satisfies Luz) : undefined}
      data-focus={focus ?? undefined}
      aria-label={`${code} ${c.name}, ${c.credits} créditos, ${s.label}${blocked ? ', bloqueada por requisito' : ''}`}
      className={cx(
        'focus-ring group relative flex h-full w-full flex-col rounded-xl border-[1.5px] text-left shadow-[0_1px_2px_rgba(15,23,42,.06)] transition-[opacity,translate,box-shadow] duration-150',
        hoverLift,
        s.card,
        compact && 'spot', // luz do cursor só por período, nunca na grade original
        compact ? 'p-3' : 'px-2 pb-1.5 pt-1.5',
        dim && 'opacity-25',
        focus === 'self' && 'ring-2 ring-[var(--primary)] ring-offset-2 ring-offset-[var(--bg)]',
        focus === 'pre' && 'ring-2 ring-[var(--brand-orchid)]',
        focus === 'dep' && 'ring-2 ring-[var(--brand-bright)]',
      )}
    >
      <div className="flex items-center gap-1">
        <span className={cx('font-mono font-bold tracking-tight', compact ? 'text-[13.5px]' : 'text-[13px]')}>{code}</span>
        <span className={cx('ml-auto inline-flex items-center gap-0.5 rounded-full py-px font-semibold', compact ? 'px-1.5 text-[10.5px]' : 'px-[5px] text-[10px]', s.chip)}>
          <Icon className="size-2.5" aria-hidden />
          {s.label}
        </span>
      </div>
      <div className={cx('mt-1 line-clamp-2 text-balance font-medium leading-tight', compact ? 'text-sm' : '-mb-0.5 -mr-0.5 pb-0.5 text-[13px] tracking-[-0.015em]')}>{c.name}</div>
      <div className="mt-auto flex items-center gap-1 pt-1">
        <span className="tabular truncate text-xs font-semibold opacity-90">
          {c.credits} cr{c.triplet && <span className="font-normal"> · {c.triplet}</span>}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          {blocked && <Lock className="size-3.5 text-[var(--text-secondary)] " aria-label="Bloqueada" />}
          {failed && <History className="size-3.5 text-[var(--st-failed-text)]" aria-label="Reprovação anterior" />}
          {future && <span className="rounded bg-[var(--st-planned-bg)] px-1 text-[10px] font-bold text-[var(--st-planned-text)] ">P{future}</span>}
          <Info className="size-3.5 opacity-30 transition group-hover:opacity-70" aria-hidden />
        </span>
      </div>
    </button>
  );
});

const DRAWER_TONE = {
  condicionada: 'border-[var(--primary)]',
  restrita: 'border-[var(--brand-bright)]',
  livre: 'border-[var(--brand-orchid)]',
} as const;

/**
 * Gaveta de eletivas: bloco "Optativas" da grade, clicável.
 * Concluída: verde das aprovadas quando só os créditos APROVADOS já cobrem a meta (cursando e planejadas não contam;
 * disciplina manual aprovada conta mesmo sem reconhecimento oficial — decisão do usuário).
 */
export function DrawerTile({ d, onClick, dim, compact }: { d: DrawerSummary; onClick: () => void; dim?: boolean; compact?: boolean; }) {
  const label = d.category === 'condicionada' ? 'Condicionada' : d.category === 'restrita' ? 'Restrita G1' : 'Livre escolha';
  const n = d.codes.length;
  const done = d.approved >= d.target;
  const passed = d.approvedCount > 0 && `${d.approvedCount} aprovada${d.approvedCount === 1 ? '' : 's'}`;
  const others = n - d.approvedCount;
  // na grade cabe uma linha só; nos cartões largos, o que cada crédito é
  const ahead = [d.enrolled > 0 && `${d.enrolled} cr cursando`, d.planned > 0 && `${d.planned} cr planejados`].filter(Boolean);
  const detail = !compact && ahead.length > 1 ? `${d.enrolled + d.planned} cr previstos` : ahead.join(' · ');
  const summary = passed ? [passed, compact ? detail : others > 0 && `${others} outra${others > 1 ? 's' : ''}`].filter(Boolean).join(' · ') : detail || 'Nenhuma aprovada';
  return (
    <button
      onClick={onClick}
      data-drawer={d.id}
      data-luz={compact ? ((done ? 'aprovada' : 'marca') satisfies Luz) : undefined}
      aria-label={`Gaveta ${label}, ${d.approved} de ${d.target} créditos aprovados${done ? ', créditos completos' : ''}, ${n} disciplina${n === 1 ? '' : 's'}`}
      className={cx(
        'focus-ring group relative flex h-full w-full flex-col rounded-xl border-[1.5px] text-left transition duration-150',
        hoverLift,
        done
          ? cx(STATUS.aprovada.card, 'shadow-[0_1px_2px_rgba(15,23,42,.06)]')
          : cx('border-dashed bg-[var(--surface)] hover:bg-[var(--wash)] active:bg-[var(--primary-muted)]', DRAWER_TONE[d.category]),
        compact && 'spot', // luz do cursor só fora da grade original
        compact ? 'p-3' : 'px-2 pb-1.5 pt-1.5',
        dim && 'opacity-25',
      )}
    >
      <div className="flex items-center gap-1">
        <Layers className="size-3.5 opacity-60" aria-hidden />
        <span className="truncate text-[12.5px] font-semibold tracking-tight">{label}</span>
        <ChevronRight className="ml-auto size-3.5 opacity-40 transition group-hover:translate-x-0.5 group-hover:opacity-80" aria-hidden />
      </div>
      <div className="tabular mt-1 text-[18px] font-semibold leading-none tracking-tight">
        {d.approved}
        <span className="text-[12.5px] font-medium opacity-85"> / {d.target} cr</span>
      </div>
      <Bar
        className="mt-1.5 h-1.5"
        total={Math.max(d.target, d.approved + d.enrolled + d.planned)}
        label="Progresso da gaveta"
        segments={[
          { value: d.approved, className: 'bg-[var(--st-approved)]', title: 'Aprovados' },
          { value: d.enrolled, className: 'bg-[var(--st-progress)]', title: 'Cursando' },
          { value: d.planned, className: 'bg-[var(--st-planned)]', title: 'Planejados' },
        ]}
      />
      <div className={cx('mt-auto pt-1 text-[11.5px] leading-tight', done ? 'opacity-90' : 'muted')}>
        {n === 0 ? 'Vazia — toque para adicionar' : summary}
      </div>
    </button>
  );
}

export const drawerTitle = (category: keyof typeof DRAWER_TONE, period: number) =>
  `${CATEGORY_INFO[category].label} — ${period}º período`;
