/**
 * Menu lateral recolhido: preferência só deste aparelho (não sincroniza e não é dado acadêmico).
 * Fica em <html data-menu="mini">: o CSS faz a troca inteira, sem renderizar as páginas.
 */
const KEY = 'grade-ufrj-cs-ui:menu'; // fora do prefixo dos dados acadêmicos, que são apagados ao sair da conta
export const MENU_FULL = 240;
export const MENU_MINI = 68;
/** avisa a grade, antes da transição, quantos pixels a área principal vai ganhar (ou perder) */
export const MENU_EVENT = 'grade-ufrj-cs-menu';

export const isMini = () => document.documentElement.dataset.menu === 'mini';

function apply(mini: boolean) {
  if (mini) document.documentElement.dataset.menu = 'mini';
  else delete document.documentElement.dataset.menu;
}

export function setMini(mini: boolean, currentWidth: number) {
  window.dispatchEvent(new CustomEvent<number>(MENU_EVENT, { detail: currentWidth - (mini ? MENU_MINI : MENU_FULL) }));
  apply(mini);
  try {
    localStorage.setItem(KEY, mini ? 'mini' : 'full');
  } catch {
    /* sem armazenamento: vale até fechar */
  }
}

// aplicado ao carregar o módulo, antes da primeira renderização: a página já abre no estado escolhido
try {
  apply(localStorage.getItem(KEY) === 'mini');
} catch {
  /* padrão: expandido */
}
