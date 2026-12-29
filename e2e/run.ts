/**
 * Endereços e pastas de UMA execução dos testes de navegador.
 * Duas execuções simultâneas usam portas diferentes: `E2E_PORT=5273 npm run test:e2e`. As pastas acompanham a porta.
 */
const BASE = Number(process.env.E2E_PORT ?? 4273);
if (!Number.isInteger(BASE) || BASE < 1024 || BASE > 65_000) throw new Error('E2E_PORT inválida: use um número entre 1024 e 65000.');

export type Build = 'app' | 'auth' | 'demo';
export const port = (b: Build) => BASE + { app: 0, auth: 1, demo: 2 }[b];
export const origin = (b: Build) => `http://localhost:${port(b)}`;
export const outDir = (b: Build) => `dist-e2e-${b}-${BASE}`;
export const RESULTS = `test-results/${BASE}`;
