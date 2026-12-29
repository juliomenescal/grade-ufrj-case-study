/// <reference types="vitest" />
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'node:path';
import { seedSource, studentSeed } from './scripts/seed-source';
import { stampServiceWorker } from './scripts/stamp-sw.mjs';

/** Service worker: cada build leva a própria versão e a lista exata dos seus arquivos (ver public/sw.js). */
function serviceWorkerVersion(): Plugin {
  let out = '';
  return {
    name: 'service-worker-version',
    apply: 'build',
    configResolved: (c) => void (out = resolve(c.root, c.build.outDir)),
    closeBundle: () => void stampServiceWorker(out),
  };
}

/** os testes usam sempre a situação fixa, mesmo com SEED_SOURCE definida no terminal */
const source = (mode: string) => (process.env.VITEST ? 'fixture' : seedSource({ ...loadEnv(mode, process.cwd(), 'VITE_'), ...process.env }, mode));

export default defineConfig(({ mode }) => ({
  plugins: [studentSeed(source(mode), __dirname), react(), tailwindcss(), serviceWorkerVersion()],
  base: './',
  optimizeDeps: { entries: ['index.html'] },
  // --host para abrir no celular pela rede local
  server: { port: 5183 },
  preview: { port: 4183 },
  // os testes por sorteio são pesados: numa máquina ocupada passam dos 5 s padrão
  test: { globals: true, environment: 'node', testTimeout: 60_000, hookTimeout: 60_000, include: ['src/**/*.test.ts', 'supabase/**/*.test.ts'] },
}));
