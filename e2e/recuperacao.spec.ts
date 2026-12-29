import { expect, test, type Browser, type Page } from '@playwright/test';
import { EMAIL, SESSION, UID, fakeSupabase, grid, readMeta, readState, sessionFor, type Fake } from './fake-supabase';

/** Recuperação da nuvem quando o módulo do Supabase (ou a renovação da sessão) falha na abertura. Supabase FALSO. */
test.describe.configure({ mode: 'default' });
test.use({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

const nuvem = (p: Page) => p.locator('button[aria-label^="Nuvem:"]');
const edit = (p: Page) => p.locator('[aria-label^="Ativar tema"]').first().click();
const volta = (p: Page) => p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
let BASE: unknown;

/** aparelho já autenticado e sincronizado; `block` controla o módulo da nuvem (fora do service worker) */
async function device(browser: Browser, session: object = SESSION) {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const f: Fake = { remote: { state: BASE, revision: 12 }, saves: [], failReads: 0, readDelayMs: 0 };
  await fakeSupabase(ctx, f);
  await ctx.addInitScript(
    ([state, sess, uid]) => {
      if (localStorage.getItem('grade-ufrj-cs:state')) return;
      localStorage.setItem('grade-ufrj-cs:state', JSON.stringify({ app: 'grade-ufrj-cs', schemaVersion: 1, savedAt: '2026-12-01T00:00:00Z', state, owner: uid }));
      localStorage.setItem('grade-ufrj-cs:sync', JSON.stringify({ userId: uid, revision: 12, dirty: false, lastSyncedAt: '2026-12-01T00:00:00Z' }));
      localStorage.setItem('grade-ufrj-cs:auth', JSON.stringify(sess));
    },
    [BASE, session, UID] as const,
  );
  const net = { block: true, tries: 0 };
  await ctx.route(/\/assets\/[^/]+\.js$/, async (r) => {
    // o módulo da nuvem é o único .js carregado sob demanda (não referenciado pelo HTML)
    if (r.request().url().endsWith(net_entry)) return r.continue();
    net.tries++;
    return net.block ? r.abort() : r.continue();
  });
  return { ctx, f, net, p: await ctx.newPage() };
}
let net_entry = '';

test.beforeAll(async ({ browser, baseURL }) => {
  net_entry = /assets\/(index-[^"]+\.js)/.exec(await (await fetch(baseURL!)).text())![1];
  const ctx = await browser.newContext();
  const f: Fake = { remote: null, saves: [], failReads: 0, readDelayMs: 0 };
  await fakeSupabase(ctx, f);
  await ctx.addInitScript((s) => localStorage.setItem('grade-ufrj-cs:auth', JSON.stringify(s)), SESSION);
  const p = await ctx.newPage();
  await p.goto('/');
  await expect(grid(p)).toBeVisible();
  BASE = await readState(p);
  (BASE as { records: Record<string, { status: string }> }).records.EEL170.status = 'aprovada';
  await ctx.close();
});

test('módulo falha na abertura: indicador de erro, edição guardada, e ao voltar ao app tudo é enviado sem recarregar', async ({ browser }) => {
  const { ctx, f, net, p } = await device(browser);
  const erros: string[] = [];
  p.on('pageerror', (e) => erros.push(String(e)));
  await p.goto('/');
  await expect(grid(p)).toBeVisible(); // o app funciona sem a nuvem
  await expect(nuvem(p)).toHaveAttribute('aria-label', 'Nuvem: Erro de sincronização');
  await p.waitForTimeout(3000);
  expect(net.tries).toBe(1); // sem laço nem polling
  await edit(p);
  await expect.poll(() => net.tries).toBe(2); // uma única tentativa por alteração
  await p.waitForTimeout(3000);
  expect(net.tries).toBe(2);
  expect((await readMeta(p)).dirty).toBe(true);
  expect(f.saves).toHaveLength(0);

  net.block = false;
  await Promise.all([volta(p), volta(p), p.evaluate(() => window.dispatchEvent(new Event('online')))]); // sinais simultâneos
  await expect(nuvem(p)).toHaveAttribute('aria-label', 'Nuvem: Sincronizado');
  expect(net.tries).toBe(3); // uma só inicialização
  expect(f.saves).toHaveLength(1);
  expect(f.saves[0]).toMatchObject({ uid: UID, owner: UID, p_base_revision: 12 });
  expect((await readMeta(p)).dirty).toBe(false);
  expect(JSON.stringify(f.remote!.state)).toBe(JSON.stringify(await readState(p)));
  expect(erros).toEqual([]);
  await ctx.close();
});

test('módulo falha e a rede volta sem evento do navegador: a próxima edição reconecta e envia', async ({ browser }) => {
  const { ctx, f, net, p } = await device(browser);
  await p.goto('/');
  await expect(nuvem(p)).toHaveAttribute('aria-label', 'Nuvem: Erro de sincronização');
  net.block = false;
  await edit(p);
  await expect.poll(() => f.saves.length).toBe(1);
  await expect(nuvem(p)).toHaveAttribute('aria-label', 'Nuvem: Sincronizado');
  await ctx.close();
});

test('nuvem alterada por outro aparelho enquanto o módulo falhava: conflito explícito, nada sobrescrito', async ({ browser }) => {
  const { ctx, f, net, p } = await device(browser);
  await p.goto('/');
  await expect(grid(p)).toBeVisible();
  await edit(p);
  const outro = JSON.parse(JSON.stringify(BASE));
  outro.records.MAC118.status = 'aprovada';
  f.remote = { state: outro, revision: 13 };
  net.block = false;
  await volta(p);
  await expect(p.getByText('Versões diferentes encontradas')).toBeVisible();
  expect(f.saves).toHaveLength(0);
  expect(f.remote.revision).toBe(13);
  await ctx.close();
});

test('sair com o módulo indisponível: volta ao login e nada reconecta depois', async ({ browser }) => {
  const { ctx, f, net, p } = await device(browser);
  await p.goto('/#/conta');
  await p.waitForTimeout(500);
  await p.evaluate(() => localStorage.removeItem('grade-ufrj-cs:auth')); // sessão encerrada em outra aba
  net.block = false;
  await volta(p);
  await expect(p.getByRole('button', { name: 'Entrar' })).toBeVisible();
  expect(f.reads ?? 0).toBe(0);
  expect(f.saves).toHaveLength(0);
  await ctx.close();
});

test('login com o módulo indisponível: mensagem e nova tentativa no mesmo formulário', async ({ browser }) => {
  const { ctx, net, p } = await device(browser);
  await p.goto('/');
  await p.evaluate(() => localStorage.removeItem('grade-ufrj-cs:auth'));
  await p.reload();
  const entrar = async () => {
    await p.getByLabel('E-mail').fill(EMAIL);
    await p.getByLabel('Senha').fill('senha-de-teste');
    await p.getByRole('button', { name: 'Entrar' }).click();
  };
  await entrar();
  await expect(p.getByText('Sem conexão com a nuvem. Tente novamente.')).toBeVisible();
  net.block = false;
  await entrar();
  await expect(grid(p)).toBeVisible();
  await ctx.close();
});

test('sessão vencida e renovação sem rede na abertura: ao voltar ao app renova e sincroniza', async ({ browser }) => {
  const { ctx, f, net, p } = await device(browser, sessionFor(UID, EMAIL, -60));
  net.block = false;
  let semRede = true;
  await ctx.route('**/auth/v1/token**', (r) => (semRede ? r.abort() : r.fallback()));
  await p.goto('/');
  await expect(grid(p)).toBeVisible();
  await edit(p);
  await p.waitForTimeout(1500);
  expect(f.saves).toHaveLength(0);
  semRede = false;
  await volta(p);
  await expect(nuvem(p)).toHaveAttribute('aria-label', 'Nuvem: Sincronizado', { timeout: 15_000 });
  expect(f.saves).toHaveLength(1);
  expect((await readMeta(p)).dirty).toBe(false);
  await ctx.close();
});

test('leitura da nuvem falha e a rede volta em seguida: tenta de novo sem esperar o intervalo mínimo', async ({ browser }) => {
  const { ctx, f, net, p } = await device(browser);
  net.block = false;
  f.failReads = 1;
  await p.goto('/');
  await expect(nuvem(p)).toHaveAttribute('aria-label', 'Nuvem: Erro de sincronização');
  await p.waitForTimeout(2500);
  expect(f.reads).toBe(1); // sem repetição automática em laço
  await p.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(nuvem(p)).toHaveAttribute('aria-label', 'Nuvem: Sincronizado');
  expect(f.reads).toBe(2);
  await ctx.close();
});
