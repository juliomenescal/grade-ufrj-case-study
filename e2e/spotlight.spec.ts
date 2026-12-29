import { expect, test, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import { fakeSupabase, grid, login, readState, type Fake } from './fake-supabase';

/** Luz do cursor na cor do cartão inteiro (data-luz). Na grade original nada muda. Supabase FALSO, dados sintéticos. */
const DESKTOP: BrowserContextOptions = { viewport: { width: 1366, height: 900 } };
type St = { records: Record<string, unknown>; electives: Record<string, unknown>; customCourses: unknown[]; settings: Record<string, unknown> };

async function open(browser: Browser, opts: BrowserContextOptions, fundo = 'nenhum') {
  const ctx = await browser.newContext(opts);
  await ctx.addInitScript((v) => localStorage.setItem('grade-ufrj-cs-ui:fundo', v), fundo);
  const f: Fake = { remote: null, saves: [], failReads: 0, readDelayMs: 0 };
  await fakeSupabase(ctx, f);
  const p = await ctx.newPage();
  await p.goto('/');
  await login(p);
  await expect(grid(p)).toBeVisible();
  // gaveta de 2 cr concluída, outra só em parte, e obrigatórias planejadas no período em andamento e depois da meta
  const s = (await readState(p)) as St;
  for (const [code, drawer, cat] of [['TSA101', 'restrita-1', 'restrita'], ['TSA102', 'restrita-9', 'restrita']]) {
    s.customCourses.push({ code, name: `Eletiva ${code}`, credits: 2, hours: 30, recognized: true });
    s.electives[code] = { code, drawerId: drawer, countsToward: cat };
    s.records[code] = { status: 'aprovada', grade: 8, approvedTerm: '2030/1', attempts: [] };
  }
  Object.assign(s.settings, { completedPeriods: 5, currentPeriod: 6, targetPeriods: 8 });
  s.records.MAC118 = { status: 'planejada', plannedPeriod: 6, attempts: [] };
  s.records.FIT112 = { status: 'cursando', attempts: [] };
  s.records.FIS111 = { status: 'reprovada', attempts: [] };
  s.records.EEL170 = { status: 'planejada', plannedPeriod: 9, attempts: [] };
  f.remote = { state: s, revision: 50 };
  await go(p, 'conta');
  await p.getByRole('button', { name: 'Sincronizar agora' }).click();
  await expect.poll(async () => ((await readState(p)) as St).records).toEqual(s.records);
  return { ctx, p };
}
const go = async (p: Page, r: string) => {
  await p.evaluate((h) => (location.hash = `/${h}`), r);
  await p.waitForTimeout(150);
};
const spots = (p: Page, scope = 'main') => p.locator(`${scope} .spot`).evaluateAll((l) => l.map((e) => (e as HTMLElement).dataset.luz ?? null));
/** cor da luz e a do token esperado */
const color = (p: Page, sel: string) => p.locator(sel).first().evaluate((e) => [getComputedStyle(e).getPropertyValue('--luz').trim(), getComputedStyle(document.documentElement).getPropertyValue(`--luz-${(e as HTMLElement).dataset.luz}`).trim()]);

test('a luz segue a identidade do cartão inteiro, não a das barras dentro dele', async ({ browser }) => {
  const { ctx, p } = await open(browser, DESKTOP);
  await go(p, 'eletivas');
  await expect(p.locator('[data-drawer="restrita-1"]')).toHaveAttribute('data-luz', 'aprovada'); // concluída: verde
  await expect(p.locator('[data-drawer="restrita-9"]')).toHaveAttribute('data-luz', 'marca'); // barra parcialmente verde: segue roxa
  expect(new Set((await spots(p)).slice(0, 3))).toEqual(new Set(['marca']));

  await go(p, 'planejamento');
  // cada superfície com a luz da própria cor
  const pairs = await p.locator('main .spot').evaluateAll((l) => [...new Set(l.map((e) => `${/bg-\[var\(--(st-\w+|surface-2)/.exec(e.className)?.[1]}${/border-\[var\(--(st-failed)/.test(e.className) ? '+meta' : ''}:${(e as HTMLElement).dataset.luz}`))].sort());
  expect(pairs).toEqual(['st-failed:reprovada', 'st-planned:planejada', 'st-progress:cursando', 'surface-2+meta:reprovada', 'surface-2:marca', 'surface-2:neutra']);

  for (const r of ['progresso', 'conta', 'config', 'atividades']) {
    await go(p, r);
    expect(new Set(await spots(p)), r).toEqual(new Set(['marca']));
  }
  await ctx.close();
});

for (const fundo of ['nenhum', 'onda'])
  test(`cores e intensidade próprias em cada tema, sem render nem animação em repouso (fundo: ${fundo})`, async ({ browser }) => {
    const { ctx, p } = await open(browser, DESKTOP, fundo);
    await go(p, 'eletivas');
    const seen: string[] = [];
    for (const dark of [false, true]) {
      if (dark) await p.getByRole('button', { name: 'Ativar tema escuro' }).last().click();
      for (const id of ['restrita-1', 'restrita-9']) {
        const sel = `[data-drawer="${id}"]`;
        const [now, token] = await color(p, sel);
        expect(now).toBe(token);
        await p.locator(sel).hover();
        const max = await p.locator(sel).evaluate((e) => getComputedStyle(e).getPropertyValue('--glow-max').trim());
        await expect.poll(() => p.locator(sel).evaluate((e) => getComputedStyle(e).getPropertyValue('--glow').trim())).toBe(max);
        if (id === 'restrita-9') await expect(p.locator(`${sel} .muted`).first()).toHaveCSS('color', dark ? 'rgb(208, 197, 225)' : 'rgb(78, 71, 91)'); // texto de apoio reforçado sob a luz
        seen.push(`${now} ${max}`);
      }
    }
    expect(new Set(seen).size).toBe(4); // verde e roxo, com valores diferentes no claro e no escuro
    // a troca de tema sincroniza ~2 s depois e muda o botão da nuvem: espera terminar para observar só a luz
    await expect(p.locator('button[aria-label^="Nuvem:"]').first()).toHaveAttribute('aria-label', 'Nuvem: Sincronizado');
    const b = (await p.locator('[data-drawer="restrita-1"]').boundingBox())!;
    await p.evaluate(() => {
      const w = window as unknown as { __m: string[] };
      w.__m = [];
      new MutationObserver((l) => l.forEach((m) => w.__m.push(`${m.type}:${m.attributeName}`))).observe(document.getElementById('root')!, { subtree: true, childList: true, characterData: true, attributes: true });
    });
    for (let i = 0; i < 20; i++) await p.mouse.move(b.x + 10 + i * 4, b.y + 40);
    expect(new Set(await p.evaluate(() => (window as unknown as { __m: string[] }).__m))).toEqual(new Set(['attributes:style']));
    await p.mouse.move(3, 890);
    await expect.poll(() => p.evaluate(() => document.getAnimations().filter((a) => !(a as CSSAnimation).animationName?.startsWith('onda-')).length)).toBe(0);
    await ctx.close();
  });

test('Minha Grade: por período na cor do estado; grade original, indicadores e gaveta aberta por ela não mudam', async ({ browser }) => {
  const { ctx, p } = await open(browser, DESKTOP);
  await go(p, 'grade');
  expect(await spots(p)).toEqual(Array(6).fill(null));
  expect(await p.locator('.painel-grade .spot').count()).toBe(0); // grade original: nenhuma luz
  await p.getByTestId('cr').hover();
  const glow = () => p.getByTestId('cr').evaluate((e) => [getComputedStyle(e).getPropertyValue('--glow').trim(), getComputedStyle(e).backgroundImage.includes('220px')]);
  await expect.poll(glow).toEqual(['9%', true]);
  await p.locator('[data-drawer="restrita-1"]').click();
  expect(await spots(p, '[role=dialog]')).toEqual([null, null, null]);
  await p.keyboard.press('Escape');
  await p.getByRole('tab', { name: 'Por período' }).click();
  expect(await p.getByTestId('kpis').locator('.spot[data-luz]').count()).toBe(0);
  const seen = new Set<string>();
  for (const tab of await p.getByRole('tablist', { name: 'Período', exact: true }).getByRole('tab').all()) {
    await tab.click();
    const l = await p.locator('.painel-grade .spot').evaluateAll((els) =>
      els.map((e) => [(e as HTMLElement).dataset.luz!, /bg-\[var\(--st-(\w+)-bg\)\]/.exec(e.className)?.[1] ?? 'gaveta']),
    );
    expect(l.length).toBe(await p.locator('.painel-grade [data-code], .painel-grade [data-drawer]').count());
    l.forEach((x) => seen.add(x.join(':')));
  }
  expect([...seen].sort()).toEqual(['aprovada:approved', 'cursando:progress', 'marca:gaveta', 'marca:pending', 'planejada:planned', 'reprovada:failed']);
  await p.getByRole('tab', { name: 'Grade original' }).click();
  expect(await p.locator('.painel-grade .spot').count()).toBe(0);
  await go(p, 'eletivas');
  await p.locator('[data-drawer="restrita-1"]').click();
  expect(await spots(p, '[role=dialog]')).toEqual(['neutra', 'neutra', 'neutra']);
  await ctx.close();
});

test('sem luz no toque e com movimento reduzido', async ({ browser }) => {
  for (const opts of [
    { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true },
    { ...DESKTOP, reducedMotion: 'reduce' as const },
  ]) {
    const { ctx, p } = await open(browser, opts);
    await go(p, 'eletivas');
    expect(await p.locator('[data-drawer="restrita-1"]').evaluate((e) => getComputedStyle(e).backgroundImage)).toBe('none');
    await ctx.close();
  }
});
