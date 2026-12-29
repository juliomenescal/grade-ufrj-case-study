import { CalendarClock, CheckCircle2, Circle, Clock3, XCircle, type LucideIcon } from 'lucide-react';
import type { Status } from '../domain/types';

export interface StatusStyle {
  label: string;
  icon: LucideIcon;
  /** cartão: fundo + borda + texto */
  card: string;
  chip: string;
  dot: string;
  bar: string;
  hex: string;
}

/** Estilos derivados dos tokens --st-* (index.css): mesmos componentes em ambos os temas. */
export const STATUS: Record<Status, StatusStyle> = {
  aprovada: {
    label: 'Aprovada',
    icon: CheckCircle2,
    card: 'bg-[var(--st-approved-bg)] border-[var(--st-approved-border)] text-[var(--st-approved-fg)]',
    chip: 'bg-[var(--st-approved-chip)] text-[var(--st-approved-chip-fg)]',
    dot: 'bg-[var(--st-approved)]',
    bar: 'bg-[var(--st-approved)]',
    hex: 'var(--st-approved)',
  },
  cursando: {
    label: 'Cursando',
    icon: Clock3,
    card: 'bg-[var(--st-progress-bg)] border-[var(--st-progress-border)] text-[var(--st-progress-fg)]',
    chip: 'bg-[var(--st-progress-chip)] text-[var(--st-progress-chip-fg)]',
    dot: 'bg-[var(--st-progress)]',
    bar: 'bg-[var(--st-progress)]',
    hex: 'var(--st-progress)',
  },
  planejada: {
    label: 'Planejada',
    icon: CalendarClock,
    card: 'bg-[var(--st-planned-bg)] border-[var(--st-planned-border)] text-[var(--st-planned-fg)]',
    chip: 'bg-[var(--st-planned-chip)] text-[var(--st-planned-chip-fg)]',
    dot: 'bg-[var(--st-planned)]',
    bar: 'bg-[var(--st-planned)]',
    hex: 'var(--st-planned)',
  },
  reprovada: {
    label: 'Reprovada',
    icon: XCircle,
    card: 'bg-[var(--st-failed-bg)] border-[var(--st-failed-border)] text-[var(--st-failed-fg)]',
    chip: 'bg-[var(--st-failed-chip)] text-[var(--st-failed-chip-fg)]',
    dot: 'bg-[var(--st-failed)]',
    bar: 'bg-[var(--st-failed)]',
    hex: 'var(--st-failed)',
  },
  pendente: {
    label: 'Pendente',
    icon: Circle,
    card: 'bg-[var(--st-pending-bg)] border-[var(--st-pending-border)] text-[var(--st-pending-fg)]',
    chip: 'bg-[var(--st-pending-chip)] text-[var(--st-pending-chip-fg)]',
    dot: 'bg-[var(--st-pending)]',
    bar: 'bg-[var(--st-pending)]',
    hex: 'var(--st-pending)',
  },
};

export const STATUS_ORDER: Status[] = ['aprovada', 'cursando', 'planejada', 'reprovada', 'pendente'];

/**
 * Formatação pt-BR sem Intl: o primeiro uso de Intl.NumberFormat carrega dados de localidade
 * (~100 ms em CPU lenta, medido). Saída idêntica para os números do app (milhar '.', decimal ',').
 */
export const fmt = (n: number, d = 0) => {
  const neg = n < 0;
  const [int, dec] = Math.abs(n).toFixed(d).split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return (neg && Number(Math.abs(n).toFixed(d)) !== 0 ? '-' : '') + grouped + (dec ? ',' + dec : '');
};
export const pct = (x: number, d = 1) => `${fmt(x * 100, d)}%`;
