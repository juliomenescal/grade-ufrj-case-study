import { defineConfig } from '@playwright/test';
import { origin, outDir, port, RESULTS, type Build } from './e2e/run';

// PW_CHROMIUM: caminho de um Chromium já instalado (opcional; senão, `npx playwright install chromium`)
const executablePath = process.env.PW_CHROMIUM || undefined;

const CI = !!process.env.CI;
const VITE = 'node node_modules/vite/bin/vite.js';
/** variáveis vazias desativam a nuvem, mesmo que exista um .env.local */
const NO_CLOUD = { VITE_SUPABASE_URL: '', VITE_SUPABASE_PUBLISHABLE_KEY: '' };
const server = (b: Build, env: Record<string, string>) => ({
  command: `${VITE} build --outDir ${outDir(b)} && ${VITE} preview --outDir ${outDir(b)} --port ${port(b)} --strictPort`,
  url: origin(b),
  reuseExistingServer: false,
  env,
  timeout: 120_000,
});

export default defineConfig({
  testDir: 'e2e',
  timeout: 30_000,
  fullyParallel: false,
  outputDir: RESULTS,
  forbidOnly: CI,
  // sem repetição automática: todo teste aprovado passou na primeira tentativa
  retries: 0,
  reporter: CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    launchOptions: executablePath ? { executablePath } : {},
    screenshot: 'only-on-failure',
    trace: CI ? 'retain-on-failure' : 'off',
  },
  projects: [
    // demo: o que um visitante abre, com o estudante fictício do repositório
    { name: 'demo', testMatch: /demo\.spec/, use: { baseURL: origin('demo') } },
    // app: situação SINTÉTICA embutida (e2e/fixtures/student-fixture.json) e nuvem desativada (sem porta de login) — comportamento da interface
    { name: 'app', testIgnore: [/(demo|auth|mobile|sync|notas|contas|reparo|menus|situacao|recuperacao|atualizacao|refinamento|menu|gavetas|fundo|spotlight|elevacao|integridade|isolamento|validacao|procedencia|revogacao|abas|servidor|pendencias)\.spec/], use: { baseURL: origin('app') } },
    // auth: build igual ao publicado (sem seed) com Supabase FALSO interceptado nos testes — porta de entrada e sincronização
    { name: 'auth', testMatch: /(auth|mobile|sync|notas|contas|reparo|menus|situacao|recuperacao|atualizacao|refinamento|menu|gavetas|fundo|spotlight|elevacao|integridade|isolamento|validacao|procedencia|revogacao|abas|servidor|pendencias)\.spec/, use: { baseURL: origin('auth') } },
  ],
  // build e servidor numa só linha de processos `node`, sem npx no meio, para o encerramento alcançar todos
  webServer: [
    server('demo', { SEED_SOURCE: 'demo', ...NO_CLOUD }),
    // situação fixa dos testes
    server('app', { SEED_SOURCE: 'fixture', ...NO_CLOUD }),
    // nunca acessa o Supabase real: domínio .test inexistente, respondido por page.route nos testes
    server('auth', { SEED_SOURCE: 'empty', VITE_SUPABASE_URL: 'https://e2e.supabase.test', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_e2e' }),
  ],
});
