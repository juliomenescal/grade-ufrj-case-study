import { expect, test, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import { fakeSupabase, grid, login, readState, type Fake } from './fake-supabase';

/** Experiência mobile (emulada no Chromium — não há WebKit instalado): toque sequencial, gestos e layout. */
const detail = (p: Page) => p.getByRole('radiogroup', { name: 'Estado acadêmico' });
const focused = (p: Page) => p.locator('[data-code][data-focus]');
const touchOpts: BrowserContextOptions = { viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };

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

test('toque: 1º destaca dependências, 2º abre, outro troca, vazio limpa — sem gravar nada', async ({ browser }) => {
  const { ctx, p, f } = await open(browser, touchOpts);
  await p.waitForTimeout(2500); // sincronização inicial concluída
  const before = JSON.stringify(await readState(p));
  const reads = f.reads;

  await grid(p).tap();
  await expect(grid(p)).toHaveAttribute('data-focus', 'self');
  await expect(p.locator('[data-code="EEL270"]')).toHaveAttribute('data-focus', 'dep');
  await expect(detail(p)).toHaveCount(0); // 1º toque não abre detalhes

  await p.locator('[data-code="MAC118"]').tap(); // outra disciplina: troca a seleção
  await expect(p.locator('[data-code="MAC118"]')).toHaveAttribute('data-focus', 'self');
  await expect(grid(p)).not.toHaveAttribute('data-focus', 'self');
  await expect(detail(p)).toHaveCount(0);

  await p.waitForTimeout(1500); // o 2º toque pode vir segundos depois (não é duplo toque)
  await p.locator('[data-code="MAC118"]').tap();
  await expect(detail(p)).toBeVisible();
  await p.getByRole('button', { name: 'Fechar' }).first().click();
  await expect(detail(p)).toHaveCount(0);
  await expect(focused(p)).toHaveCount(0); // fechar volta à visualização normal

  await grid(p).tap();
  await expect(grid(p)).toHaveAttribute('data-focus', 'self');
  // toque em área vazia da grade
  const pt = await p.evaluate(() => {
    const r = document.querySelector('[data-testid="grid-viewport"]')!.getBoundingClientRect();
    for (let y = r.top + 4; y < r.bottom; y += 6)
      for (let x = r.left + 4; x < r.right; x += 6) {
        const el = document.elementFromPoint(x, y);
        if (el && el.closest('[data-testid="grid-viewport"]') && !el.closest('button') && !el.closest('path')) return { x, y };
      }
    return null;
  });
  await p.touchscreen.tap(pt!.x, pt!.y);
  await expect(focused(p)).toHaveCount(0);

  // seleção visual não altera dados, não envia nem consulta a nuvem
  expect(JSON.stringify(await readState(p))).toBe(before);
  expect(f.saves).toHaveLength(0);
  expect(f.reads).toBe(reads);
  await ctx.close();
});

test('arrastar a grade e pinça não selecionam nem abrem detalhes; zoom continua funcionando', async ({ browser }) => {
  const { ctx, p } = await open(browser, touchOpts);
  const cdp = await ctx.newCDPSession(p);
  await p.mouse.move(1, 1); // o Chromium emulado mantém um cursor de mouse; fora da grade ele não gera hover
  const b = (await grid(p).boundingBox())!;
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  // arrasto de um dedo começando sobre uma disciplina
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + i * 20, y: y + i * 12 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  // pinça (dois dedos) sobre a disciplina
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }, { x: x + 30, y: y + 30, id: 2 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - 30, y: y - 30, id: 1 }, { x: x + 60, y: y + 60, id: 2 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await p.waitForTimeout(400);
  await expect(focused(p)).toHaveCount(0);
  await expect(detail(p)).toHaveCount(0);

  const pct = p.getByRole('button', { name: 'Aumentar zoom' }).locator('xpath=preceding-sibling::span[1]');
  const z0 = await pct.textContent(); // a pinça acima já levou ao zoom máximo
  await p.getByRole('button', { name: 'Diminuir zoom' }).tap();
  await expect(pct).not.toHaveText(z0!);
  await p.getByRole('button', { name: 'Ajustar à tela' }).tap();
  await p.getByRole('button', { name: 'Centralizar no período atual' }).tap();
  await expect(detail(p)).toHaveCount(0);
  await ctx.close();
});

test('desktop: hover destaca e clique abre (sem mudanças)', async ({ browser }) => {
  const { ctx, p } = await open(browser, { viewport: { width: 1440, height: 900 } });
  await grid(p).hover();
  await expect(grid(p)).toHaveAttribute('data-focus', 'self');
  await expect(p.locator('[data-code="EEL270"]')).toHaveAttribute('data-focus', 'dep');
  await grid(p).click();
  await expect(detail(p)).toBeVisible();
  await ctx.close();
});

for (const scheme of ['light', 'dark'] as const)
  test(`PWA iOS (regra standalone real + insets do 14 Pro) ${scheme}: conteúdo do cabeçalho fora da rampa de desfoque`, async ({ browser }) => {
    const { ctx, p } = await open(browser, { ...touchOpts, colorScheme: scheme });
    const base = await p.evaluate(() => document.querySelector('header')!.getBoundingClientRect().height);
    const m = await p.evaluate(() => {
      // o Chromium não casa (display-mode: standalone) nem @supports(-webkit-touch-callout): aplica a regra publicada à mão
      const find = (rules: CSSRuleList): CSSStyleRule | null => {
        for (const r of rules) {
          if (r instanceof CSSStyleRule && r.style.getPropertyValue('--edge-ramp').trim() !== '0px' && r.style.getPropertyValue('--edge-ramp')) return r;
          if ('cssRules' in r) { const f = find((r as CSSGroupingRule).cssRules); if (f) return f; }
        }
        return null;
      };
      const inStandalone = (r: CSSRule | null): boolean => !!r && ((r instanceof CSSMediaRule && r.conditionText.includes('standalone')) || inStandalone(r.parentRule));
      let rule: CSSStyleRule | null = null;
      for (const s of document.styleSheets) rule ??= find(s.cssRules);
      const root = document.documentElement.style;
      root.setProperty('--safe-top', '59px');
      root.setProperty('--safe-bottom', '34px');
      root.setProperty('--edge-ramp', rule!.style.getPropertyValue('--edge-ramp'));
      root.setProperty('--app-top', rule!.style.getPropertyValue('--app-top'));
      const hd = document.querySelector('header')!;
      // topo do que é VISÍVEL: ícone, ícones dos botões e letras (topo da caixa de linha + meia-entrelinha)
      const tops = [...hd.querySelectorAll('img, svg, span, p, h1')]
        .filter((e) => e.getBoundingClientRect().height > 0 && (e.tagName !== 'SPAN' && e.tagName !== 'P' && e.tagName !== 'H1' ? true : !!e.textContent?.trim()))
        .map((e) => {
          const r = e.getBoundingClientRect();
          if (e instanceof SVGElement || e instanceof HTMLImageElement) return r.top;
          const cs = getComputedStyle(e);
          return r.top + (parseFloat(cs.lineHeight) - parseFloat(cs.fontSize)) / 2;
        });
      const dbg = tops.map(Math.round);
      const nv = [...document.querySelectorAll('nav')].find((n) => n.getBoundingClientRect().height > 0 && n.getBoundingClientRect().top > 300)!;
      const gv = document.querySelector('[data-testid="grid-viewport"]')!.getBoundingClientRect();
      const zoom = document.querySelector('[aria-label="Aumentar zoom"]')!.parentElement!.getBoundingClientRect();
      return {
        scoped: inStandalone(rule),
        dbg,
        ramp: rule!.style.getPropertyValue('--edge-ramp').trim(),
        minTop: Math.min(...tops),
        hh: hd.getBoundingClientRect().height,
        hb: hd.getBoundingClientRect().bottom,
        bg: getComputedStyle(hd).backgroundColor,
        nb: nv.getBoundingClientRect().bottom,
        nt: nv.getBoundingClientRect().top,
        ih: innerHeight,
        gt: gv.top,
        gb: gv.bottom,
        zb: zoom.bottom,
      };
    });
    expect(m.scoped).toBe(true); // só vale no app instalado
    expect(m.ramp.replace(/\s/g, '')).toBe('min(16px,var(--safe-top))'); // acompanha a barra de status: 0 com o iPhone deitado
    expect(m.minTop, JSON.stringify(m.dbg)).toBeGreaterThanOrEqual(59 + 16); // conteúdo além do trecho forte da rampa (36, 28 e 24px validados no aparelho; 16px a confirmar)
    expect(m.minTop).toBeLessThanOrEqual(59 + 36); // sem exagero
    expect(m.hh).toBe(59 + 16 + 50); // faixa sólida contínua = o próprio fundo opaco do cabeçalho
    expect(m.bg).toMatch(/^rgb\(/);
    expect(base).toBe(50); // fora do standalone iOS (aqui sem inset) o cabeçalho segue igual
    expect(m.nb).toBe(m.ih); // navegação inferior intocada
    expect(m.gt).toBeGreaterThanOrEqual(m.hb);
    expect(m.gb).toBeLessThanOrEqual(m.nt + 0.5);
    expect(m.zb).toBeLessThanOrEqual(m.nt);
    await ctx.close();
  });

for (const [w, h] of [[375, 812], [393, 852], [430, 932]] as const)
  for (const scheme of ['light', 'dark'] as const)
    test(`layout ${w}×${h} ${scheme}: cabeçalho/navegação fixos, opacos e sem sobreposição`, async ({ browser }) => {
      const { ctx, p } = await open(browser, { ...touchOpts, viewport: { width: w, height: h }, colorScheme: scheme });
      const m = await p.evaluate(() => {
        const hd = document.querySelector('header')!;
        const nv = [...document.querySelectorAll('nav')].find((n) => n.getBoundingClientRect().height > 0 && n.getBoundingClientRect().top > 300)!;
        const gv = document.querySelector('[data-testid="grid-viewport"]')!.getBoundingClientRect();
        const zoom = document.querySelector('[aria-label="Aumentar zoom"]')!.parentElement!.getBoundingClientRect();
        const st = (e: Element) => getComputedStyle(e);
        return {
          pos: [st(hd).position, st(nv).position],
          blur: [st(hd).backdropFilter, st(nv).backdropFilter],
          bg: [st(hd).backgroundColor, st(nv).backgroundColor],
          hb: hd.getBoundingClientRect().bottom,
          nt: nv.getBoundingClientRect().top,
          nb: nv.getBoundingClientRect().bottom,
          gt: gv.top,
          gb: gv.bottom,
          zb: zoom.bottom,
          ih: innerHeight,
          hs: document.documentElement.scrollWidth > innerWidth,
        };
      });
      expect(m.pos).toEqual(['fixed', 'fixed']);
      for (const b of m.blur) expect(b === 'none' || b === '').toBe(true);
      for (const c of m.bg) expect(c).toMatch(/^rgb\(/); // opaco
      expect(m.nb).toBe(m.ih); // navegação encostada na base (a safe area fica dentro dela)
      expect(m.gt).toBeGreaterThanOrEqual(m.hb); // conteúdo não passa sob o cabeçalho
      expect(m.gb).toBeLessThanOrEqual(m.nt + 0.5); // nem sob a navegação
      expect(m.zb).toBeLessThanOrEqual(m.nt); // controles de zoom acessíveis
      expect(m.hs).toBe(false);
      await ctx.close();
    });
