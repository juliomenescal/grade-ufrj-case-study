import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';
import './ui/fundo';
import { StoreProvider, useStore } from './state/store';
import { ErrorBoundary } from './ErrorBoundary';
import { CloudProvider } from './sync/CloudSync';
import { UiProvider } from './state/ui';

/** remontadas a cada troca do que está liberado: nada digitado, aberto ou simulado por uma conta chega à outra */
function Screens() {
  return (
    <UiProvider key={useStore().view}>
      <App />
    </UiProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <StoreProvider>
      <CloudProvider>
        <Screens />
      </CloudProvider>
    </StoreProvider>
  </ErrorBoundary>,
);

// PWA: service worker apenas no build de produção
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => undefined));
}
