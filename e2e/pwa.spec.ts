import { expect, test } from '@playwright/test';

// Sem dados pessoais: valida offline e armazenamento do service worker no build de produção.
test.describe('PWA / service worker', () => {
  test('offline já após a PRIMEIRA abertura e cache limitado a uma versão', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await page.waitForSelector('[data-code="EEL170"]');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForTimeout(500);
    expect(await page.evaluate(async () => (await caches.keys()).length)).toBe(1);
    const cached = await page.evaluate(async () => (await (await caches.open((await caches.keys())[0])).keys()).map((r) => new URL(r.url).pathname));
    expect(cached.some((p) => p.includes('/assets/') && p.endsWith('.js'))).toBe(true);
    expect(cached.some((p) => p.includes('/assets/') && p.endsWith('.css'))).toBe(true);
    // nenhuma resposta de outro domínio no cache
    const origins = await page.evaluate(async () => [...new Set((await (await caches.open((await caches.keys())[0])).keys()).map((r) => new URL(r.url).origin))]);
    expect(origins).toEqual([new URL(page.url()).origin]);

    await ctx.setOffline(true);
    await page.reload();
    await expect(page.locator('[data-code="EEL170"]')).toBeVisible();
    await ctx.close();
  });
});
