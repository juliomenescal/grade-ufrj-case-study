import { expect, test, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import { fakeSupabase, grid, login, readState, type Fake } from './fake-supabase';

/** Fundo da aplicação: Sem efeito ou Gradiente dinâmico (só neste aparelho). Supabase FALSO. */
const DESKTOP: BrowserContextOptions = { viewport: { width: 1366, height: 768 } };
const PHONE: BrowserContextOptions = { viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
const TABLET: BrowserContextOptions = { ...PHONE, viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2 };
const KEY = 'grade-ufrj-cs-ui:fundo';

async function open(browser: Browser, opts: BrowserContextOptions, wave = false) {
  const ctx = await browser.newContext(opts);
  if (wave) await ctx.addInitScript((k) => localStorage.getItem(k) ?? localStorage.setItem(k, 'onda'), KEY);
  const f: Fake = { remote: null, saves: [], failReads: 0, readDelayMs: 0 };
  await fakeSupabase(ctx, f);
  const p = await ctx.newPage();
  await p.goto('/');
  await login(p);
  await expect(grid(p)).toBeVisible();
  return { ctx, p, f };
}
const go = (p: Page, r: string) => p.evaluate((h) => (location.hash = `/${h}`), r);
const option = (p: Page, name: 'Sem efeito' | 'Gradiente dinâmico') => p.getByRole('radiogroup', { name: 'Fundo da aplicação' }).getByRole('radio', { name });
/** animações da onda: [nome, estado, instante de início] */
const anims = (p: Page) => p.evaluate(() => document.getAnimations().filter((a) => (a as CSSAnimation).animationName?.startsWith('onda-')).map((a) => [(a as CSSAnimation).animationName, a.playState, Number(a.startTime)]));
/** tudo o que o efeito altera: camada, fundo e tokens */
const look = (p: Page) =>
  p.evaluate(() => {
    const r = getComputedStyle(document.documentElement);
    const bg = (s: string) => getComputedStyle(document.querySelector(s)!).backgroundColor;
    return [getComputedStyle(document.body, '::before').content, bg('body'), bg('#menu-lateral'), bg('main .surface.shadow-card'), ...['--text-secondary', '--edge-ok', '--edge-pending', '--onda', '--onda-p'].map((k) => r.getPropertyValue(k))];
  });

test('sem escolha: fundo original; as duas opções alternam na hora, sem recarregar nem tocar nos dados', async ({ browser }) => {
  const { ctx, p, f } = await open(browser, DESKTOP);
  await go(p, 'config');
  await expect(p.getByRole('radiogroup', { name: 'Fundo da aplicação' }).getByRole('radio')).toHaveCount(2);
  await expect(option(p, 'Sem efeito')).toHaveAttribute('aria-checked', 'true');
  expect(await anims(p)).toHaveLength(0);
  const original = await look(p);
  expect(original.slice(0, 3)).toEqual(['none', 'rgb(250, 247, 253)', 'rgb(255, 255, 255)']);
  await p.waitForTimeout(1500);
  const state = await readState(p);
  const saves = f.saves.length;
  await p.evaluate(() => ((window as unknown as { __same: boolean }).__same = true));

  await option(p, 'Gradiente dinâmico').click();
  await expect(option(p, 'Gradiente dinâmico')).toHaveAttribute('aria-checked', 'true');
  expect(await anims(p)).toHaveLength(2);
  expect((await look(p))[0]).toBe('""');
  await option(p, 'Sem efeito').click();
  expect(await anims(p)).toHaveLength(0);
  await expect.poll(() => look(p)).toEqual(original); // camada, superfícies e cores voltam exatamente
  expect(await p.evaluate(() => [...document.documentElement.attributes].map((a) => a.name).filter((n) => /fundo|oculto/.test(n)))).toEqual([]);

  expect(await p.evaluate(() => (window as unknown as { __same?: boolean }).__same)).toBe(true);
  await p.waitForTimeout(1500);
  expect(await readState(p)).toEqual(state);
  expect(f.saves).toHaveLength(saves);
  await ctx.close();
});

test('a escolha vale ao atualizar e ao reabrir, já na abertura', async ({ browser }) => {
  const { ctx, p } = await open(browser, DESKTOP);
  const on = (q: Page) => q.evaluate(() => document.documentElement.dataset.fundo);
  await go(p, 'config');
  await option(p, 'Gradiente dinâmico').click();
  await p.reload();
  await expect(option(p, 'Gradiente dinâmico')).toHaveAttribute('aria-checked', 'true');
  expect(await on(p)).toBe('onda');
  await p.close();
  const q = await ctx.newPage(); // aplicativo reaberto
  await q.goto('/');
  await expect(grid(q)).toBeVisible();
  expect(await on(q)).toBe('onda');
  await go(q, 'config');
  await option(q, 'Sem efeito').click();
  await q.reload();
  await expect(option(q, 'Sem efeito')).toHaveAttribute('aria-checked', 'true');
  expect(await on(q)).toBeUndefined();
  await ctx.close();
});

test('a onda não reinicia ao navegar, trocar o tema ou recolher o menu; a paleta segue o tema; o ciclo não tem emenda', async ({ browser }) => {
  const { ctx, p } = await open(browser, DESKTOP, true);
  const before = await anims(p);
  expect(before).toHaveLength(2);
  for (const r of ['planejamento', 'eletivas', 'atividades', 'progresso', 'conta', 'config', 'grade']) await go(p, r);
  await p.getByRole('button', { name: 'Recolher menu' }).click();
  await p.getByRole('button', { name: 'Expandir menu' }).click();
  const art = () => p.evaluate(() => getComputedStyle(document.body, '::before').backgroundImage);
  const light = await art();
  await p.getByRole('button', { name: 'Ativar tema escuro' }).last().click();
  await expect(p.locator('html')).toHaveClass(/dark/);
  expect(await art()).not.toBe(light);
  expect(await anims(p)).toEqual(before); // mesmo instante de início
  const [path, tile] = await p.evaluate(() => {
    const wave = document.getAnimations().find((a) => (a as CSSAnimation).animationName === 'onda-passa')!;
    const s = getComputedStyle(document.body, '::before');
    wave.pause();
    wave.currentTime = 0;
    const from = parseFloat(s.translate);
    wave.currentTime = 31_999.99;
    return [parseFloat(s.translate) - from, Math.max(innerWidth, innerHeight) * 1.25];
  });
  expect(Math.abs(path - tile)).toBeLessThanOrEqual(5);
  await ctx.close();
});

test('em segundo plano a onda pausa', async ({ browser }) => {
  const { ctx, p } = await open(browser, DESKTOP, true);
  const hide = (h: boolean) =>
    p.evaluate((v) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => v });
      document.dispatchEvent(new Event('visibilitychange'));
    }, h);
  await hide(true);
  expect((await anims(p)).map((a) => a[1])).toEqual(['paused', 'paused']);
  await hide(false);
  expect((await anims(p)).map((a) => a[1])).toEqual(['running', 'running']);
  await ctx.close();
});

for (const [name, opts] of [
  ['celular', PHONE],
  ['tablet', TABLET],
] as const)
  test(`${name}: as mesmas duas opções; onda na metade do ritmo; barras opacas e nada transborda`, async ({ browser }) => {
    const { ctx, p } = await open(browser, opts);
    await go(p, 'config');
    await option(p, 'Gradiente dinâmico').tap();
    expect(await anims(p)).toHaveLength(2);
    expect(await p.evaluate(() => getComputedStyle(document.body, '::before').animationTimingFunction)).toBe('steps(320), steps(16)');
    const solid = await p.evaluate(() => ['header', 'nav.fixed'].map((s) => getComputedStyle(document.querySelector(s)!).backgroundColor));
    expect(solid).toEqual(['rgb(255, 255, 255)', 'rgb(255, 255, 255)']);
    for (const r of ['config', 'grade']) {
      await go(p, r);
      expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    }
    await go(p, 'config');
    for (const n of ['Sem efeito', 'Gradiente dinâmico'] as const) expect((await option(p, n).boundingBox())!.height).toBeGreaterThanOrEqual(36);
    await ctx.close();
  });

test('movimento reduzido: a onda aparece parada e a tela explica', async ({ browser }) => {
  const { ctx, p } = await open(browser, { ...DESKTOP, reducedMotion: 'reduce' }, true);
  expect((await look(p))[0]).toBe('""');
  expect(await anims(p)).toHaveLength(0);
  await go(p, 'config');
  await expect(p.getByText('a onda aparece parada')).toBeVisible();
  await ctx.close();
});
