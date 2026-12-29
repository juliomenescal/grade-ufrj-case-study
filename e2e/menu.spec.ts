import { expect, test, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import { fakeSupabase, grid, login, type Fake } from './fake-supabase';

/** Menu lateral retrátil, cartões da grade e luz do cursor. Supabase FALSO, dados sintéticos. */
const NOTE: BrowserContextOptions = { viewport: { width: 1366, height: 768 } };
const PHONE: BrowserContextOptions = { viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
const PAGES = ['planejamento', 'eletivas', 'atividades', 'progresso', 'conta', 'config', 'grade'];

async function open(browser: Browser, opts: BrowserContextOptions) {
  const ctx = await browser.newContext(opts);
  const f: Fake = { remote: null, saves: [], failReads: 0, readDelayMs: 0 };
  await fakeSupabase(ctx, f);
  const p = await ctx.newPage();
  await p.goto('/');
  await login(p);
  await expect(grid(p)).toBeVisible();
  return { ctx, p, f };
}
const menu = (p: Page) => p.locator('#menu-lateral');
const width = (p: Page) => menu(p).evaluate((e) => Math.round(e.getBoundingClientRect().width));
const zoom = (p: Page) => p.getByRole('button', { name: 'Aumentar zoom' }).locator('xpath=preceding-sibling::span[1]');
const collapse = async (p: Page) => {
  await p.getByRole('button', { name: 'Recolher menu' }).click();
  await expect.poll(() => width(p)).toBe(68);
  await p.waitForTimeout(260); // fim da transição
};
/** posições dos cartões e das setas em coordenadas da própria grade (independem do zoom) */
const geometry = (p: Page) =>
  p.getByTestId('grid-viewport').evaluate((v) => JSON.stringify([[...v.querySelectorAll<HTMLElement>('[data-code],[data-drawer]')].map((e) => e.parentElement!.style.cssText), [...v.querySelectorAll('svg path')].map((e) => e.getAttribute('d'))]));

test('recolhe e expande pelo ícone, persiste ao reabrir e não grava nada na nuvem', async ({ browser }) => {
  const { ctx, p, f } = await open(browser, NOTE);
  await p.waitForTimeout(2500); // sincronização inicial concluída
  const saves = f.saves.length;
  expect(await width(p)).toBe(240);
  await collapse(p);
  const toggle = p.getByRole('button', { name: 'Expandir menu' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(menu(p).getByRole('link', { name: 'Minha Grade' })).toHaveAttribute('aria-current', 'page');
  for (const r of PAGES) {
    await menu(p).locator(`a[href="#/${r}"]`).click();
    expect(await width(p), r).toBe(68);
    expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), r).toBeLessThanOrEqual(0);
  }
  await p.reload();
  await expect(grid(p)).toBeVisible();
  expect(await width(p)).toBe(68);
  await p.getByRole('button', { name: 'Expandir menu' }).click();
  await expect.poll(() => width(p)).toBe(240);
  await p.waitForTimeout(1500);
  expect(f.saves.length).toBe(saves);
  await ctx.close();
});

test('ícones recolhidos: mesmo eixo e espaçamento; dica no mouse e no teclado', async ({ browser }) => {
  const { ctx, p } = await open(browser, NOTE);
  await collapse(p);
  const c = await menu(p).evaluate((n) =>
    [...n.querySelectorAll('ul svg')].map((s) => {
      const r = s.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }),
  );
  expect(new Set(c.map((i) => Math.round(i.x))).size).toBe(1);
  expect(Math.abs(c[0].x - 34)).toBeLessThanOrEqual(1); // centralizados no menu de 68px
  expect(new Set(c.slice(1).map((i, k) => Math.round(i.y - c[k].y))).size).toBe(1);

  const tip = p.locator('#menu-lateral .tip', { has: p.locator('a[href="#/eletivas"]') });
  const shown = () => tip.evaluate((e) => getComputedStyle(e, '::after').visibility + getComputedStyle(e, '::after').opacity);
  expect(await shown()).toBe('hidden0');
  await tip.hover();
  await expect.poll(shown).toBe('visible1');
  await p.mouse.move(700, 700);
  await expect.poll(shown).toBe('hidden0');
  await p.getByRole('button', { name: 'Expandir menu' }).focus();
  for (let i = 0; i < 3; i++) await p.keyboard.press('Tab');
  await expect(tip.locator('a')).toBeFocused();
  await expect.poll(shown).toBe('visible1');
  await p.keyboard.press('Enter');
  await expect(p.getByRole('heading', { name: 'Eletivas', level: 1 })).toBeVisible();
  await p.getByRole('button', { name: 'Expandir menu' }).focus();
  await p.keyboard.press('Enter'); // o ícone também funciona pelo teclado
  await expect.poll(() => width(p)).toBe(240);
  expect(await tip.evaluate((e) => getComputedStyle(e, '::after').display)).toBe('none');
  await ctx.close();
});

test('grade: no zoom automático acompanha a largura; zoom e rolagem do usuário não mudam; geometria intacta', async ({ browser }) => {
  const { ctx, p } = await open(browser, NOTE);
  const geo = await geometry(p);
  const v = p.getByTestId('grid-viewport');
  await expect(zoom(p)).toHaveText('62%');
  await collapse(p);
  await expect(zoom(p)).toHaveText('71%');
  expect(await v.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
  await p.getByRole('button', { name: 'Expandir menu' }).click();
  await expect(zoom(p)).toHaveText('62%');
  await p.waitForTimeout(260);
  for (let i = 0; i < 3; i++) await p.getByRole('button', { name: 'Aumentar zoom' }).click();
  await p.waitForTimeout(150);
  await v.evaluate((e) => e.scrollTo(230, 140));
  const z = await zoom(p).textContent();
  await collapse(p);
  await expect(zoom(p)).toHaveText(z!);
  expect(await v.evaluate((e) => [Math.round(e.scrollLeft), Math.round(e.scrollTop)])).toEqual([230, 140]);
  expect(await geometry(p)).toBe(geo);
  await grid(p).hover();
  await expect(p.locator('[data-code="EEL270"]')).toHaveAttribute('data-focus', 'dep');
  await ctx.close();
});

test('cartões da grade: nada cortado nem sobreposto, em qualquer situação e zoom', async ({ browser }) => {
  const { ctx, p } = await open(browser, NOTE);
  for (const s of ['reprovada', 'planejada']) {
    await p.evaluate((st) => {
      const k = 'grade-ufrj-cs:state';
      const e = JSON.parse(localStorage.getItem(k)!);
      const antes = { ...e.state.records };
      for (const c of document.querySelectorAll<HTMLElement>('[data-testid="grid-viewport"] [data-code]')) e.state.records[c.dataset.code!] = { status: st, attempts: [{ id: `t-${c.dataset.code}`, term: '2024/1', result: 'reprovada', grade: 3 }], ...(st === 'planejada' ? { plannedPeriod: 9 } : {}) };
      // registra como o app registraria: senão a diferença sem explicação abre a pergunta por cima da grade
      const d = new Map((e.delta ?? []).map((c: { p: string }) => [c.p, c]));
      for (const c of Object.keys(e.state.records)) d.set(`r/${c}`, { p: `r/${c}`, a: (d.get(`r/${c}`) as { a: unknown } | undefined)?.a ?? antes[c], b: e.state.records[c] });
      e.delta = [...d.values()];
      localStorage.setItem(k, JSON.stringify(e));
    }, s);
    await p.reload();
    await expect(grid(p)).toBeVisible();
    for (let i = 0; i < 2; i++) {
      const bad = await p.getByTestId('grid-viewport').evaluate((v) => {
        const out: string[] = [];
        const hit = (a: DOMRect, b: DOMRect) => a.right > b.left + 0.5 && b.right > a.left + 0.5;
        for (const t of v.querySelectorAll<HTMLElement>('[data-code]')) {
          const [top, name, base] = [...t.children] as HTMLElement[];
          if (name.scrollHeight > name.clientHeight + 1) out.push(`nome ${t.dataset.code}`);
          if (hit(top.children[0].getBoundingClientRect(), top.children[1].getBoundingClientRect())) out.push(`topo ${t.dataset.code}`);
          if (base.children[0].scrollWidth > base.children[0].clientWidth || hit(base.children[0].getBoundingClientRect(), base.children[1].getBoundingClientRect())) out.push(`base ${t.dataset.code}`);
          if (t.scrollHeight > t.clientHeight || name.getBoundingClientRect().bottom > base.getBoundingClientRect().top + 0.5) out.push(`altura ${t.dataset.code}`);
        }
        for (const d of v.querySelectorAll<HTMLElement>('[data-drawer]')) if (d.scrollHeight > d.clientHeight || d.children[0].children[1].scrollWidth > d.children[0].children[1].clientWidth) out.push(`gaveta ${d.dataset.drawer}`);
        return out;
      });
      expect(bad, `${s} ${await zoom(p).textContent()}`).toEqual([]);
      await p.getByRole('button', { name: 'Aumentar zoom' }).click();
      await p.waitForTimeout(150);
    }
  }
  await ctx.close();
});

test('luz do cursor: presente nos cartões escolhidos e ausente em campos, tabelas, gráficos e na grade', async ({ browser }) => {
  const { ctx, p } = await open(browser, NOTE);
  const min: Record<string, number> = { planejamento: 8, eletivas: 11, atividades: 1, progresso: 2, conta: 2, config: 4 };
  for (const [r, n] of Object.entries(min)) {
    await p.evaluate((h) => (location.hash = `/${h}`), r);
    await expect.poll(() => p.locator('main .spot').count(), { message: r }).toBeGreaterThanOrEqual(n);
    // exceção pedida pelo usuário: o painel de campos do topo das Configurações
    expect(await p.locator('main .spot:not(:has(#periodo-em-andamento))').locator('input:not([type=file]), textarea, table, [data-testid="cr-chart"]').count(), r).toBe(0);
    const card = p.locator('main .spot').first();
    await card.hover();
    const max = await card.evaluate((e) => getComputedStyle(e).getPropertyValue('--glow-max').trim());
    expect(parseInt(max), r).toBeGreaterThan(5);
    await expect.poll(() => card.evaluate((e) => getComputedStyle(e).getPropertyValue('--glow').trim()), { message: r }).toBe(max);
  }
  await p.evaluate(() => (location.hash = '/grade'));
  await expect(grid(p)).toBeVisible();
  expect(await p.getByTestId('grid-viewport').locator('.spot').count()).toBe(0);
  await ctx.close();
});

test('iPhone e telas de até 1279px: sem botão de recolher; navegação inferior intacta', async ({ browser }) => {
  const a = await open(browser, PHONE);
  await expect(menu(a.p)).toBeHidden();
  await expect(a.p.locator('nav[aria-label="Principal"]').last().getByRole('button')).toHaveCount(5);
  await a.ctx.close();
  const b = await open(browser, { ...PHONE, viewport: { width: 1180, height: 820 } }); // tablet deitado
  expect(await width(b.p)).toBe(68);
  await expect(b.p.getByRole('button', { name: /(Recolher|Expandir) menu/ })).toHaveCount(0);
  await b.ctx.close();
});
