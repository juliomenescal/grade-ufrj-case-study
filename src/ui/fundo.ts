import './fundo.css';

/**
 * Fundo da aplicação: preferência só deste aparelho (não sincroniza e não é dado acadêmico).
 * Fica em <html data-fundo="onda">: o CSS faz a troca inteira, sem renderizar as páginas. Sem escolha, fundo original.
 */
const KEY = 'grade-ufrj-cs-ui:fundo'; // fora do prefixo dos dados acadêmicos, que são apagados ao sair da conta
const root = document.documentElement;

export const hasWave = () => root.dataset.fundo === 'onda';
/** a onda fica parada: movimento reduzido (ver fundo.css) */
export const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * WebKit (iPhone, iPad, Mac): o mesmo desenho, pintado uma vez numa tela pequena que a GPU amplia. A onda é difusa, então
 * a resolução baixa não aparece, e a camada em movimento cai de ~14 para 0,16 milhão de pixels no iPhone 14 Pro.
 * Mede 2,25 vmax: serve em pé e deitado, sem repintar ao girar.
 */
const WEBKIT = CSS.supports('-webkit-hyphens', 'none');
const TILE = 320;
const TALL = 280;
const layer = WEBKIT ? document.createElement('div') : null;
let art = '';
function paint() {
  const url = /^\s*url\((["']?)(.*)\1\)\s*$/s.exec(getComputedStyle(root).getPropertyValue('--onda'))?.[2]; // o desenho tem parênteses
  if (!layer || !url || url === art) return;
  art = url;
  const img = new Image();
  img.onload = () => {
    if (url !== art) return; // o tema mudou de novo enquanto carregava
    const c = document.createElement('canvas');
    c.width = TILE * 1.8;
    c.height = TALL;
    const g = c.getContext('2d');
    if (!g) return;
    for (const x of [0, TILE]) g.drawImage(img, x, 0, TILE, TALL);
    layer.replaceChildren(c);
    root.toggleAttribute('data-onda-tela', true); // só agora a camada em CSS pode sair
  };
  img.src = url;
}
const theme = new MutationObserver(paint);

// em segundo plano os navegadores já param de compor; aqui a pausa fica explícita
const pause = () => root.toggleAttribute('data-oculto', document.hidden);

function apply(on: boolean) {
  if (on) {
    root.dataset.fundo = 'onda';
    document.addEventListener('visibilitychange', pause);
    pause();
    if (layer) {
      layer.id = 'onda';
      layer.setAttribute('aria-hidden', 'true');
      document.body.prepend(layer);
      theme.observe(root, { attributeFilter: ['class'] });
      paint();
    }
  } else {
    delete root.dataset.fundo;
    document.removeEventListener('visibilitychange', pause);
    root.removeAttribute('data-oculto');
    root.removeAttribute('data-onda-tela');
    theme.disconnect();
    layer?.replaceChildren();
    layer?.remove();
    art = '';
  }
}

export function setWave(on: boolean) {
  apply(on);
  try {
    localStorage.setItem(KEY, on ? 'onda' : 'nenhum');
  } catch {
    /* sem armazenamento: vale até fechar */
  }
}

// aplicado ao carregar o módulo, antes da primeira renderização: a página já abre no fundo escolhido
try {
  apply(localStorage.getItem(KEY) === 'onda');
} catch {
  /* padrão: fundo original */
}
