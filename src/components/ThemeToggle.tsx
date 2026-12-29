import { Moon, Sun } from 'lucide-react';
import { useStore } from '../state/store';
import { cx } from '../ui/kit';

/**
 * Alternância rápida claro ↔ escuro (cabeçalho). Usa o mesmo sistema de temas do app:
 * grava 'light' ou 'dark' em settings.theme (persistido e sincronizado). "Automático" fica em Ajustes.
 */
export function ThemeToggle({ className }: { className?: string }) {
  const { dispatch, dark } = useStore();
  const next = dark ? 'light' : 'dark';
  const label = dark ? 'Ativar tema claro' : 'Ativar tema escuro';
  const Icon = dark ? Sun : Moon;
  return (
    <button
      type="button"
      onClick={() => dispatch({ type: 'updateSettings', patch: { theme: next } })}
      aria-label={label}
      title={label}
      className={cx('focus-ring press grid size-10 shrink-0 place-items-center rounded-xl text-[var(--text-secondary)] pointer-coarse:w-11 hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]', className)}
    >
      {/* key força a microinteração de entrada ao trocar o ícone */}
      <Icon key={next} className="anim-theme size-5" aria-hidden />
    </button>
  );
}
