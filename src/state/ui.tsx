import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

/**
 * Estado puramente de interface (painel/gaveta abertos), separado do estado acadêmico:
 * abrir ou fechar um painel não re-renderiza indicadores nem recalcula o motor acadêmico.
 */
interface UiState {
  selected: string | null;
  drawer: string | null;
}
interface UiActions {
  select: (code: string | null) => void;
  openDrawer: (id: string | null) => void;
}

const SelectedCtx = createContext<string | null>(null);
const DrawerCtx = createContext<string | null>(null);
const ActionsCtx = createContext<UiActions | null>(null);

export function UiProvider({ children }: { children: ReactNode }) {
  const [selected, select] = useState<string | null>(null);
  const [drawer, openDrawer] = useState<string | null>(null);
  const actions = useMemo<UiActions>(() => ({ select, openDrawer }), []);
  return (
    <ActionsCtx.Provider value={actions}>
      <SelectedCtx.Provider value={selected}>
        <DrawerCtx.Provider value={drawer}>{children}</DrawerCtx.Provider>
      </SelectedCtx.Provider>
    </ActionsCtx.Provider>
  );
}

/** Ações estáveis (não causam re-renderização). */
export function useUiActions() {
  const a = useContext(ActionsCtx);
  if (!a) throw new Error('UiProvider ausente');
  return a;
}
/** Disciplina selecionada (painel). */
export function useSelected(): UiState['selected'] {
  return useContext(SelectedCtx);
}
/** Gaveta aberta. */
export function useOpenDrawer(): UiState['drawer'] {
  return useContext(DrawerCtx);
}
