import { expect, test } from '@playwright/test';
import { fakeSupabase, grid, login, readState, type Fake } from './fake-supabase';

/**
 * Porta de entrada + sincronização contra um Supabase FALSO (https://e2e.supabase.test, interceptado aqui).
 * Build igual ao publicado (sem seed pessoal). Nenhum dado real e nenhum acesso ao Supabase de produção.
 */
/** estado remoto sintético e válido: estado inicial do próprio app + 1 disciplina aprovada */
let REMOTE_STATE: { records: Record<string, { status: string }> } | null = null;

test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });

test('conta sem registro na nuvem + aparelho vazio: nunca cria registro vazio', async ({ browser }) => {
  const ctx = await browser.newContext();
  const f: Fake = { remote: null, saves: [], failReads: 0, readDelayMs: 0 };
  await fakeSupabase(ctx, f);
  const p = await ctx.newPage();
  await p.goto('/');
  await login(p);
  await expect(grid(p)).toBeVisible();
  await p.locator('[aria-label^="Ativar tema"]').first().click(); // grava o estado (só preferência visual)
  await p.waitForTimeout(2600); // além do atraso de envio (2 s)
  expect(f.saves).toHaveLength(0);
  const st = await readState(p);
  expect(st).not.toBeNull();
  REMOTE_STATE = JSON.parse(JSON.stringify(st));
  REMOTE_STATE!.records.EEL170.status = 'aprovada';
  await ctx.close();
});

test('primeiro acesso sem sessão: tela de login com ícone oficial, sem grade', async ({ browser }) => {
  const ctx = await browser.newContext();
  const f: Fake = { remote: { state: REMOTE_STATE, revision: 12 }, saves: [], failReads: 0, readDelayMs: 0 };
  await fakeSupabase(ctx, f);
  const p = await ctx.newPage();
  await p.goto('/');
  await expect(p.getByRole('button', { name: 'Entrar' })).toBeVisible();
  await expect(p.locator('img[alt="Grade UFRJ"]')).toHaveAttribute('src', /icons\/icon-192\.png$/);
  await expect(grid(p)).toHaveCount(0);
  await expect(p.getByRole('navigation')).toHaveCount(0);
  await ctx.close();
});

test('login em aparelho novo: carregando → dados da nuvem; persistência; logout preserva nuvem', async ({ browser }) => {
  const ctx = await browser.newContext();
  const f: Fake = { remote: { state: REMOTE_STATE, revision: 12 }, saves: [], failReads: 0, readDelayMs: 1200 };
  await fakeSupabase(ctx, f);
  const p = await ctx.newPage();
  await p.goto('/');
  await login(p);
  await expect(p.getByText('Carregando seus dados…')).toBeVisible();
  await expect(grid(p)).toHaveCount(0); // nunca uma grade vazia temporária
  await expect(grid(p)).toBeVisible();
  expect((await readState(p)).records.EEL170.status).toBe('aprovada');
  expect(f.saves).toHaveLength(0);

  // reabertura: sessão salva + dados locais → abre direto, sem login e sem tela de carregamento
  await p.reload();
  await expect(grid(p)).toBeVisible();
  await expect(p.getByRole('button', { name: 'Entrar' })).toHaveCount(0);

  // offline após autenticação: abre normalmente pelo service worker
  await p.evaluate(() => navigator.serviceWorker.ready);
  await p.waitForTimeout(500);
  await ctx.setOffline(true);
  await p.reload();
  await expect(grid(p)).toBeVisible();
  await ctx.setOffline(false);

  // logout (mantendo os dados): volta ao login; nada é enviado; dados locais preservados
  await p.goto('/#/conta');
  await p.getByRole('button', { name: 'Sair', exact: true }).click();
  await p.getByRole('button', { name: 'Sair e manter neste aparelho' }).click();
  await expect(p.getByRole('button', { name: 'Entrar' })).toBeVisible();
  expect(f.saves).toHaveLength(0);
  expect((await readState(p)).records.EEL170.status).toBe('aprovada');
  await p.reload();
  await expect(p.getByRole('button', { name: 'Entrar' })).toBeVisible();
  await ctx.close();
});

test('falha ao ler a nuvem em aparelho novo: mensagem e "Tentar novamente", nunca grade vazia', async ({ browser }) => {
  const ctx = await browser.newContext();
  const f: Fake = { remote: { state: REMOTE_STATE, revision: 12 }, saves: [], failReads: 1, readDelayMs: 0 };
  await fakeSupabase(ctx, f);
  const p = await ctx.newPage();
  await p.goto('/');
  await login(p);
  await expect(p.getByText('Não foi possível carregar seus dados')).toBeVisible();
  await expect(grid(p)).toHaveCount(0);
  await p.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(grid(p)).toBeVisible();
  expect(f.saves).toHaveLength(0);
  await ctx.close();
});

test('cabeçalho nítido (sem desfoque, superfície opaca) nos dois temas em 393×852', async ({ browser }) => {
  const ctx = await browser.newContext();
  const f: Fake = { remote: { state: REMOTE_STATE, revision: 12 }, saves: [], failReads: 0, readDelayMs: 0 };
  await fakeSupabase(ctx, f);
  const p = await ctx.newPage();
  await p.goto('/');
  await login(p);
  await expect(grid(p)).toBeVisible();
  for (let i = 0; i < 2; i++) {
    const s = await p.evaluate(() =>
      ['header', 'nav[aria-label="Principal"]:not(.hidden)'].map((sel) => {
        const el = [...document.querySelectorAll<HTMLElement>(sel)].find((e) => e.getBoundingClientRect().height > 0)!;
        const cs = getComputedStyle(el);
        return { blur: cs.backdropFilter, bg: cs.backgroundColor, h: el.getBoundingClientRect().height };
      }),
    );
    for (const x of s) {
      expect(x.blur === 'none' || x.blur === '').toBe(true);
      expect(x.bg).not.toMatch(/rgba\(.*,\s*0?\.\d+\)|\/ 0?\.\d+\)/); // sem transparência
    }
    await p.locator('[aria-label^="Ativar tema"]').first().click();
  }
  await ctx.close();
});
