import { expect, test, type Browser, type BrowserContextOptions, type Locator, type Page } from '@playwright/test';
import { fakeSupabase, grid, login, type Fake } from './fake-supabase';

/** Elevação sob o cursor (hoverLift): a dos cartões da grade, repetida nos indicadores do topo. Supabase FALSO. */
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
/** deslocamento, sombra (as duas camadas da elevação; na grade há também o anel de foco), transform e rotate */
const look = (l: Locator) => l.evaluate((e) => [getComputedStyle(e).translate, getComputedStyle(e).boxShadow.split(/, (?=rgb)/).slice(-2).join(), getComputedStyle(e).transform, getComputedStyle(e).rotate]);
const raised = async (p: Page, l: Locator) => {
  await l.hover();
  await p.waitForTimeout(450);
  return look(l);
};
const eletivas = (p: Page) => p.locator('main section.spot');

for (const width of [1366, 1920, 900])
  test(`nove indicadores sobem como os cartões da grade, sem mexer no layout (${width}px)`, async ({ browser }) => {
    const { ctx, p } = await open(browser, { viewport: { width, height: 800 } });
    const model = await raised(p, p.locator('[data-code="MAC118"]'));
    expect(model[0]).toBe('0px -1px');
    expect(model.slice(2)).toEqual(['none', 'none']); // nada de rotação nem perspectiva
    for (const [route, list, n] of [['grade', p.getByTestId('kpis').locator(':scope > .spot'), 6], ['eletivas', eletivas(p), 3]] as const) {
      await p.evaluate((h) => (location.hash = `/${h}`), route);
      await p.mouse.move(1, 799);
      await expect(list).toHaveCount(n);
      await p.waitForTimeout(450);
      const boxes = () => list.evaluateAll((l) => l.map((e) => [(e as HTMLElement).offsetLeft, (e as HTMLElement).offsetTop, (e as HTMLElement).offsetWidth, (e as HTMLElement).offsetHeight].join()));
      const before = await boxes();
      const rest = await look(list.first());
      expect(rest[0]).toBe('none');
      for (let i = 0; i < n; i++) {
        expect(await raised(p, list.nth(i))).toEqual(model);
        expect(await boxes()).toEqual(before);
      }
      await p.mouse.move(1, 799);
      await p.waitForTimeout(450);
      expect(await look(list.first())).toEqual(rest);
      // a borda de cima não é cortada pela faixa rolável
      if (route === 'grade') expect(await p.getByTestId('kpis').evaluate((k) => (k.children[0] as HTMLElement).getBoundingClientRect().top - k.getBoundingClientRect().top)).toBeGreaterThanOrEqual(1);
    }
    await ctx.close();
  });

test('sem elevação no toque; com movimento reduzido nada se desloca', async ({ browser }) => {
  const t = await open(browser, { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true });
  await t.p.getByText('Meta de formatura').tap();
  expect((await look(t.p.getByTestId('cr')))[0]).toBe('none');
  await t.ctx.close();
  const r = await open(browser, { viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' });
  expect((await raised(r.p, r.p.getByTestId('cr')))[0]).toBe('none');
  await r.ctx.close();
});
