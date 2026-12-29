import { Component, type ReactNode } from 'react';
import { STORAGE_KEY, effectiveEnvelope } from './domain/persistence';
import { dataOwner, keepProof, sessionUid } from './domain/identity';
import { CLOUD_CONFIGURED } from './sync/config';

/**
 * Descarta a cópia local (guardando-a como `:corrompido:`) SEM liberar escrita na nuvem: a metadata de sincronização
 * passa a "revisão desconhecida + pendente", então a próxima sincronização com dados na nuvem abre CONFLITO explícito
 * em vez de enviar a situação inicial por cima da nuvem (a proteção de reparo some junto com a cópia descartada).
 * `lastRevision` mantém a prova de que este aparelho já sincronizou (ver syncedBefore em recovery.ts).
 * Qualquer falha de gravação → nada é removido.
 */
export function discardLocalData(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>, raw: string, now = Date.now()): boolean {
  try {
    storage.setItem(`${STORAGE_KEY}:corrompido:${now}`, raw);
    const m = JSON.parse(storage.getItem('grade-ufrj-cs:sync') ?? 'null');
    if (m && typeof m === 'object') storage.setItem('grade-ufrj-cs:sync', JSON.stringify({ ...m, revision: null, lastRevision: m.revision ?? m.lastRevision, dirty: true }));
    storage.removeItem(STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

/** Rede de segurança: se a interface falhar, oferece salvar os dados brutos antes de qualquer reset. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    const raw = (() => {
      try {
        // os dados brutos só são oferecidos à conta comprovadamente dona deles
        const owner = dataOwner(localStorage);
        if (CLOUD_CONFIGURED && (owner === null || owner !== sessionUid(localStorage))) return '';
        return effectiveEnvelope(localStorage)?.text ?? '';
      } catch {
        return '';
      }
    })();
    const download = () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([raw], { type: 'application/json' }));
      a.download = 'grade-ufrj-cs-dados-brutos.json';
      a.click();
    };
    const reset = () => {
      if (!confirm('Descartar os dados salvos deste dispositivo e recarregar a situação inicial do BOA? Baixe os dados brutos antes.')) return;
      try {
        if (keepProof(localStorage)) discardLocalData(localStorage, raw);
      } catch {
        /* armazenamento indisponível: nada removido */
      }
      location.reload();
    };
    return (
      <div style={{ maxWidth: 520, margin: '15vh auto', padding: 24, fontFamily: 'system-ui', lineHeight: 1.5 }}>
        <h1 style={{ fontSize: 22 }}>Algo deu errado</h1>
        <p>A interface encontrou um erro: <code>{this.state.error.message}</code>. Seus dados não foram apagados.</p>
        <p>
          <button onClick={() => location.reload()}>Recarregar</button>{' '}
          {raw && (
            <>
              <button onClick={download}>Baixar dados brutos</button> <button onClick={reset}>Restaurar situação do BOA…</button>
            </>
          )}
        </p>
      </div>
    );
  }
}
