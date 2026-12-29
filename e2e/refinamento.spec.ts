import { expect, test, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import { fakeSupabase, grid, login, type Fake } from './fake-supabase';

/** Refinamento visual: microinterações, painéis, zoom e responsividade. Supabase FALSO, dados sintéticos. */
const PHONE: BrowserContextOptions = { viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
const DESKTOP: BrowserContextOptions = { viewport: { width: 1366, height: 768 } };
const PAGES = ['grade', 'planejamento', 'eletivas', 'atividades', 'progresso', 'conta', 'config'];

async function open(browser: Browser, opts: BrowserContextOptions) {
  const ctx = await browser.newContext(opts);
  const f: Fake = { remote: null, saves: [], failReads: 0, readDelayMs: 0 };
  await fakeSupabase(ctx, f);
  const p = await ctx.newPage();
  await p.goto('/');
  await login(p);
  await expect(grid(p)).toBeVisible();
  return { ctx, p };
}
const go = async (p: Page, r: string) => {
  await p.evaluate((h) => (location.hash = `/${h}`), r);
  await p.waitForTimeout(150);
};
const zoom = (p: Page) => p.getByRole('button', { name: 'Aumentar zoom' }).locator('xpath=preceding-sibling::span[1]');

test('os seis indicadores têm a mesma superfície, altura e alinhamento nos dois temas', async ({ browser }) => {
  const { ctx, p } = await open(browser, DESKTOP);
  for (const dark of [false, true]) {
    if (dark) await p.getByRole('button', { name: 'Ativar tema escuro' }).last().click();
    await p.mouse.move(5, 760);
    await p.waitForTimeout(350);
    const looks = await p.getByTestId('kpis').evaluate((k) =>
      [...k.children].map((e) => {
        const s = getComputedStyle(e);
        const r = e.getBoundingClientRect();
        return [s.backgroundColor, s.borderColor, s.borderRadius, s.padding, s.boxShadow, Math.round(r.top), Math.round(r.height)].join('|');
      }),
    );
    expect(looks).toHaveLength(6);
    expect(new Set(looks).size).toBe(1);
  }
  await ctx.close();
});

test('luz do cursor: só no cartão sob o mouse, sem renderizar conteúdo, e ausente no toque e com movimento reduzido', async ({ browser }) => {
  const { ctx, p } = await open(browser, DESKTOP);
  const card = p.getByTestId('cr');
  const glow = () => card.evaluate((e) => getComputedStyle(e).getPropertyValue('--glow').trim());
  expect(await glow()).toBe('0%');
  await p.evaluate(() => {
    const w = window as unknown as { __m: string[] };
    w.__m = [];
    new MutationObserver((l) => l.forEach((m) => w.__m.push(`${m.type}:${m.attributeName}`))).observe(document.getElementById('root')!, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  const b = (await card.boundingBox())!;
  for (let i = 0; i < 25; i++) await p.mouse.move(b.x + 10 + i * 3, b.y + 30);
  await expect.poll(glow).toBe('9%');
  expect(await card.evaluate((e) => e.style.getPropertyValue('--mx'))).not.toBe('');
  // a única mudança no DOM é a posição da luz no próprio cartão
  expect(new Set(await p.evaluate(() => (window as unknown as { __m: string[] }).__m))).toEqual(new Set(['attributes:style']));
  await p.mouse.move(5, 760);
  await expect.poll(glow).toBe('0%');
  expect(await p.evaluate(() => document.getAnimations().length)).toBe(0); // nada fica animando
  await p.emulateMedia({ reducedMotion: 'reduce' });
  await p.mouse.move(b.x + 20, b.y + 30);
  await p.waitForTimeout(300);
  expect(await card.evaluate((e) => getComputedStyle(e).backgroundImage)).toBe('none');
  await ctx.close();
  const t = await open(browser, PHONE);
  expect(await t.p.getByTestId('cr').evaluate((e) => getComputedStyle(e).backgroundImage)).toBe('none');
  await t.ctx.close();
});

test('painéis: Escape fecha só o de cima e o foco volta à origem', async ({ browser }) => {
  const { ctx, p } = await open(browser, DESKTOP);
  await go(p, 'eletivas');
  const drawer = p.locator('[data-drawer]').nth(1);
  await p.getByRole('button', { name: 'Planejar', exact: true }).first().click();
  await drawer.focus();
  await p.keyboard.press('Enter');
  const dialogs = p.getByRole('dialog');
  await expect(dialogs).toHaveCount(1);
  await dialogs.locator('li button.text-left').first().click(); // disciplina aberta por cima da gaveta
  await expect(dialogs).toHaveCount(2);
  await p.keyboard.press('Escape');
  await expect(dialogs).toHaveCount(1);
  await p.keyboard.press('Escape');
  await expect(dialogs).toHaveCount(0);
  await expect(drawer).toBeFocused();
  await ctx.close();
});

test('zoom: 75% no celular; o escolhido à mão vale ao trocar de página', async ({ browser }) => {
  const { ctx, p } = await open(browser, PHONE);
  await expect(zoom(p)).toHaveText('75%');
  await p.getByRole('button', { name: 'Aumentar zoom' }).tap();
  await expect(zoom(p)).toHaveText('90%');
  await go(p, 'progresso');
  await go(p, 'grade');
  await expect(zoom(p)).toHaveText('90%');
  await ctx.close();
});

test('notebook 1366×768: largura inteira e as sete linhas da grade visíveis', async ({ browser }) => {
  const { ctx, p } = await open(browser, DESKTOP);
  await expect(zoom(p)).toHaveText('62%');
  const m = await p.getByTestId('grid-viewport').evaluate((v) => {
    const r = v.getBoundingClientRect();
    return { bottom: r.bottom, right: r.right, last: Math.max(...[...v.querySelectorAll('[data-code]')].map((e) => e.getBoundingClientRect().bottom)), end: Math.max(...[...v.querySelectorAll('[data-code]')].map((e) => e.getBoundingClientRect().right)) };
  });
  expect(m.last).toBeLessThanOrEqual(m.bottom);
  expect(m.end).toBeLessThanOrEqual(m.right);
  await ctx.close();
});

test('legenda: em linha no computador; no celular, painel completo com estados e setas', async ({ browser }) => {
  const names = ['Reprovada', 'Reprovação anterior', 'Pré-requisito cumprido', 'Pré-requisito pendente', 'Correquisito'];
  const d = await open(browser, DESKTOP);
  for (const n of names) await expect(d.p.getByLabel('Legenda').getByText(n, { exact: true })).toBeVisible();
  await d.ctx.close();
  const { ctx, p } = await open(browser, PHONE);
  await p.getByRole('button', { name: 'Legenda' }).tap();
  for (const n of names) await expect(p.getByRole('dialog').getByText(n, { exact: true })).toBeVisible();
  await ctx.close();
});

for (const [name, opts] of [
  ['iPhone 14 Pro', PHONE],
  ['iPhone deitado', { ...PHONE, viewport: { width: 852, height: 393 } }],
  ['celular de 360 px', { ...PHONE, viewport: { width: 360, height: 740 } }],
  ['tablet', { ...PHONE, viewport: { width: 820, height: 1180 } }],
  ['notebook', DESKTOP],
] as const)
  test(`sem rolagem lateral involuntária em nenhuma página: ${name}`, async ({ browser }) => {
    const { ctx, p } = await open(browser, opts);
    for (const r of PAGES) {
      await go(p, r);
      expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), r).toBeLessThanOrEqual(0);
    }
    await ctx.close();
  });

test('toque: ações independentes do Planejamento e do catálogo têm pelo menos 40 px', async ({ browser }) => {
  const { ctx, p } = await open(browser, PHONE);
  await go(p, 'eletivas');
  await p.getByRole('button', { name: 'Planejar', exact: true }).first().tap();
  expect((await p.getByRole('button', { name: 'Planejar', exact: true }).first().boundingBox())!.height).toBeGreaterThanOrEqual(40);
  expect(await p.locator('table').evaluate((t) => t.scrollWidth - t.parentElement!.clientWidth)).toBeLessThanOrEqual(0);
  await go(p, 'planejamento');
  const list = p.getByTestId('next-period-list');
  for (const n of ['Adiar', /^Remover/]) {
    const b = (await list.getByRole('button', { name: n }).first().boundingBox())!;
    expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(44);
  }
  await expect(list.getByRole('button', { name: 'Antecipar' })).toHaveCount(0); // já é o período mais cedo
  await list.getByRole('button', { name: 'Adiar' }).first().tap();
  await expect(p.getByRole('button', { name: 'Antecipar' })).toHaveCount(1);
  await ctx.close();
});
