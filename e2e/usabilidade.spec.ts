import { expect, test, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';

/** Zoom que acompanha a área, teclado e foco, indicadores, gavetas, contraste das setas e onda no WebKit. Situação fictícia, sem nuvem. */
const NOTE: BrowserContextOptions = { viewport: { width: 1366, height: 768 } };
const PHONE: BrowserContextOptions = { viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
const GRID_W = 1726;

async function open(browser: Browser, opts: BrowserContextOptions, hash = '', wave = false) {
  const ctx = await browser.newContext(opts);
  if (wave) await ctx.addInitScript(() => localStorage.setItem('grade-ufrj-cs-ui:fundo', 'onda'));
  const p = await ctx.newPage();
  await p.goto('/' + hash);
  await p.waitForSelector('main');
  return { ctx, p };
}
const go = async (p: Page, r: string) => {
  await p.evaluate((h) => (location.hash = `/${h}`), r);
  await p.waitForTimeout(150);
};
const view = (p: Page) => p.getByTestId('grid-viewport');
const zoom = (p: Page) => p.getByRole('button', { name: 'Aumentar zoom' }).locator('xpath=preceding-sibling::span[1]');
const pct = async (p: Page) => parseInt((await zoom(p).textContent())!);
/** a grade ocupa a largura sem sobrar rolagem lateral */
const fits = (p: Page) =>
  expect
    .poll(() =>
      view(p).evaluate((v) => {
        const used = v.querySelector<HTMLElement>(':scope > div')!.offsetWidth / v.clientWidth;
        return v.scrollWidth <= v.clientWidth && used > 0.97 ? 'largura inteira' : `sobra ${v.scrollWidth - v.clientWidth}, usa ${used.toFixed(2)}`;
      }),
    )
    .toBe('largura inteira');
const conteudo = (p: Page) => p.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem('grade-ufrj-cs:state') ?? '{}').state?.records));

test('zoom automático acompanha a janela e o menu, sem oscilar', async ({ browser }) => {
  const { ctx, p } = await open(browser, NOTE);
  await expect(zoom(p)).toHaveText('62%');
  for (const [w, h] of [[1920, 1080], [1100, 768], [1280, 720], [1440, 900], [1366, 768]]) {
    await p.setViewportSize({ width: w, height: h });
    await fits(p);
  }
  await expect(zoom(p)).toHaveText('62%'); // volta exata ao ponto de partida
  await p.getByRole('button', { name: 'Recolher menu' }).click();
  await p.waitForTimeout(260);
  await fits(p);
  // nada fica se ajustando depois de assentar
  const changes = await view(p).evaluate(async (v) => {
    let n = 0;
    const o = new MutationObserver((l) => (n += l.length));
    o.observe(v, { subtree: true, attributes: true, attributeFilter: ['style'] });
    await new Promise((r) => setTimeout(r, 600));
    o.disconnect();
    return n;
  });
  expect(changes).toBe(0);
  await ctx.close();
});

test('zoom e posição escolhidos pelo usuário não mudam com a janela, o menu ou a troca de página', async ({ browser }) => {
  const { ctx, p } = await open(browser, NOTE);
  for (let i = 0; i < 3; i++) await p.getByRole('button', { name: 'Aumentar zoom' }).click();
  const z = await pct(p);
  await view(p).evaluate((e) => e.scrollTo(230, 140));
  const at = () => view(p).evaluate((e) => [Math.round(e.scrollLeft), Math.round(e.scrollTop)]);
  await p.setViewportSize({ width: 1500, height: 800 });
  await p.waitForTimeout(120);
  expect([await pct(p), ...(await at())]).toEqual([z, 230, 140]);
  await p.getByRole('button', { name: 'Recolher menu' }).click();
  await p.waitForTimeout(260);
  expect([await pct(p), ...(await at())]).toEqual([z, 230, 140]);
  await go(p, 'progresso');
  await go(p, 'grade');
  expect([await pct(p), ...(await at())]).toEqual([z, 230, 140]);
  await ctx.close();
});

test('ampliar mantém no lugar o ponto sob o cursor, já no primeiro quadro', async ({ browser }) => {
  const { ctx, p } = await open(browser, NOTE);
  const b = (await p.locator('[data-code="EEL525"]').boundingBox())!;
  const c = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  await p.mouse.move(c.x, c.y);
  const drift = await p.evaluate(async ({ x, y }) => {
    const v = document.querySelector('[data-testid="grid-viewport"]')!;
    const t = document.querySelector('[data-code="EEL525"]')!;
    let worst = 0;
    for (let i = 0; i < 12; i++) {
      v.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, ctrlKey: true, clientX: x, clientY: y, cancelable: true, bubbles: true }));
      await new Promise((r) => requestAnimationFrame(r));
      const q = t.getBoundingClientRect();
      worst = Math.max(worst, Math.abs(q.left + q.width / 2 - x), Math.abs(q.top + q.height / 2 - y));
    }
    return worst;
  }, c);
  expect(await pct(p)).toBeGreaterThan(100);
  expect(drift).toBeLessThan(4);
  await ctx.close();
});

test('Ajustar à tela continua ajustado quando a janela muda', async ({ browser }) => {
  const { ctx, p } = await open(browser, NOTE);
  await p.getByRole('button', { name: 'Ajustar à tela' }).click();
  for (const size of [{ width: 1700, height: 1000 }, { width: 1366, height: 700 }]) {
    await p.setViewportSize(size);
    await expect.poll(() => view(p).evaluate((v) => Math.max(v.scrollWidth - v.clientWidth, v.scrollHeight - v.clientHeight))).toBeLessThanOrEqual(0);
    await expect.poll(() => view(p).evaluate((v) => {
      const g = v.querySelector<HTMLElement>(':scope > div')!;
      return Math.max(g.offsetHeight / v.clientHeight, g.offsetWidth / v.clientWidth);
    })).toBeGreaterThan(0.97);
  }
  await ctx.close();
});

test('celular: girar mantém 75% e o período à vista; a página nunca rola de lado', async ({ browser }) => {
  const { ctx, p } = await open(browser, PHONE);
  const left = () => view(p).evaluate((v) => Math.round(v.scrollLeft));
  const start = await left();
  expect(start).toBeGreaterThan(0);
  await p.setViewportSize({ width: 852, height: 393 });
  await p.waitForTimeout(150);
  await expect(zoom(p)).toHaveText('75%');
  expect(await left()).toBe(Math.min(start, Math.round(GRID_W * 0.75 - 852)));
  await p.setViewportSize({ width: 393, height: 852 });
  await p.waitForTimeout(150);
  await expect(zoom(p)).toHaveText('75%');
  expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await ctx.close();
});

test('indicadores e filtros: nenhum texto cortado nas larguras de computador', async ({ browser }) => {
  const { ctx, p } = await open(browser, NOTE);
  for (const [w, h] of [[1024, 768], [1100, 768], [1280, 720], [1366, 768], [1440, 900], [1920, 1080], [2560, 1440]]) {
    await p.setViewportSize({ width: w, height: h });
    await go(p, 'grade');
    const kpi = await p.getByTestId('kpis').evaluate((k) =>
      [...k.children].flatMap((card) => {
        const lim = card.getBoundingClientRect().right - parseFloat(getComputedStyle(card).paddingRight) + 1;
        const out: string[] = [];
        const w = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
        for (let n = w.nextNode(); n; n = w.nextNode()) {
          const r = document.createRange();
          r.selectNodeContents(n);
          if (r.getBoundingClientRect().right > lim) out.push(n.textContent!);
        }
        return out;
      }),
    );
    expect(kpi, `${w}`).toEqual([]);
    await go(p, 'eletivas');
    expect(await p.locator('main [role=combobox] > span').evaluateAll((l) => l.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent)), `${w}`).toEqual([]);
  }
  await ctx.close();
});

test('painéis: têm nome e o Tab circula dentro deles', async ({ browser }) => {
  const { ctx, p } = await open(browser, NOTE);
  await p.locator('[data-code="EEL315"]').focus();
  await p.keyboard.press('Enter');
  const d = p.getByRole('dialog', { name: /EEL315.*Eletrônica I/ });
  await expect(d).toBeVisible();
  const inside = () => d.evaluate((e) => e.contains(document.activeElement));
  await p.keyboard.press('Shift+Tab');
  expect(await inside()).toBe(true);
  await p.keyboard.press('Tab'); // do último volta ao primeiro
  await expect(d.getByRole('button', { name: 'Fechar' })).toBeFocused();
  for (let i = 0; i < 40; i++) {
    await p.keyboard.press('Tab');
    expect(await inside()).toBe(true);
  }
  await p.keyboard.press('Escape');
  await expect(d).toHaveCount(0);
  await expect(p.locator('[data-code="EEL315"]')).toBeFocused();
  await p.getByRole('button', { name: 'Como o CRA é calculado' }).click();
  await expect(p.getByRole('dialog', { name: /CRA/ })).toBeVisible();
  await ctx.close();
});

test('setas nas opções: tema e fundo mudam na hora; no estado acadêmico só o foco anda', async ({ browser }) => {
  const { ctx, p } = await open(browser, NOTE, '#/config');
  const radio = (g: string, n: string) => p.getByRole('radiogroup', { name: g }).getByRole('radio', { name: n });
  await radio('Tema', 'Sistema').focus();
  await p.keyboard.press('ArrowLeft'); // dá a volta
  await expect(radio('Tema', 'Escuro')).toBeFocused();
  await expect(p.locator('html')).toHaveClass(/dark/);
  await p.keyboard.press('Home');
  await expect(radio('Tema', 'Sistema')).toHaveAttribute('aria-checked', 'true');
  await p.keyboard.press('Tab'); // uma parada por grupo
  await expect(radio('Fundo da aplicação', 'Sem efeito')).toBeFocused();
  await p.keyboard.press('ArrowRight');
  await expect(radio('Fundo da aplicação', 'Gradiente dinâmico')).toHaveAttribute('aria-checked', 'true');
  await go(p, 'grade');
  await p.locator('[data-code="EEL315"]').click();
  const antes = await conteudo(p);
  await radio('Estado acadêmico', 'Pendente').focus();
  await p.keyboard.press('ArrowLeft');
  await expect(radio('Estado acadêmico', 'Pendente')).toHaveAttribute('aria-checked', 'true');
  expect(await conteudo(p)).toBe(antes);
  const alvo = p.getByRole('radiogroup', { name: 'Estado acadêmico' }).locator(':focus');
  await expect(alvo).toHaveAttribute('aria-checked', 'false');
  await p.keyboard.press('Space');
  await expect(alvo).toHaveAttribute('aria-checked', 'true');
  await ctx.close();
});

test('gaveta: aprovado, previsto e o que falta aprovar são números diferentes', async ({ browser }) => {
  const { ctx, p } = await open(browser, NOTE);
  await p.locator('[data-drawer="condicionada-9"]').click(); // 0 aprovados, 4 cursando, meta 12
  const d = p.getByRole('dialog', { name: /9º período/ });
  const metric = (n: string) => d.getByText(n, { exact: true }).locator('xpath=preceding-sibling::div');
  await expect(metric('Créditos aprovados')).toHaveText('0/12');
  await expect(metric('Com cursando e planejadas')).toHaveText('4/12');
  await expect(metric('Faltam aprovar')).toHaveText('12');
  await ctx.close();
});

for (const wave of [false, true])
  for (const scheme of ['light', 'dark'] as const)
    test(`setas da grade com pelo menos 3:1 (${scheme}${wave ? ', gradiente' : ''})`, async ({ browser }) => {
      const { ctx, p } = await open(browser, { ...NOTE, colorScheme: scheme }, '', wave);
      const low = await p.evaluate(() => {
        const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
        const lum = (k: string) => {
          c.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(k);
          c.fillRect(0, 0, 1, 1);
          const [r, g, b] = [...c.getImageData(0, 0, 1, 1).data].map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const out: string[] = [];
        for (const e of ['--edge-ok', '--edge-pending', '--edge-co', '--edge-focus'])
          for (const b of ['--surface', '--background', '--surface-2', '--primary-muted']) {
            const [x, y] = [lum(e), lum(b)].sort((m, n) => n - m);
            if ((x + 0.05) / (y + 0.05) < 3) out.push(`${e} em ${b}: ${((x + 0.05) / (y + 0.05)).toFixed(2)}`);
          }
        return out;
      });
      expect(low).toEqual([]);
      expect(await view(p).evaluate((v) => [...v.querySelectorAll('svg g > path')].filter((e) => e.getAttribute('stroke-opacity')).length)).toBe(0);
      await ctx.close();
    });

test('luz do cursor: com movimento reduzido, mover o mouse não faz trabalho nenhum', async ({ browser }) => {
  const { ctx, p } = await open(browser, { ...NOTE, reducedMotion: 'reduce' });
  const b = (await p.getByTestId('cr').boundingBox())!;
  for (let i = 0; i < 10; i++) await p.mouse.move(b.x + 10 + i * 4, b.y + 30);
  expect(await p.locator('.spot[style*="--mx"]').count()).toBe(0);
  await p.emulateMedia({ reducedMotion: 'no-preference' }); // a preferência vale na hora
  await expect(async () => {
    await p.mouse.move(b.x + 20, b.y + 34);
    await p.mouse.move(b.x + 24, b.y + 36);
    await expect(p.getByTestId('cr')).toHaveAttribute('style', /--mx/, { timeout: 100 });
  }).toPass({ timeout: 5000 });
  await ctx.close();
});

test('celular: alvos de toque de 44 px nas opções, no zoom e nas caixas de seleção', async ({ browser }) => {
  const { ctx, p } = await open(browser, PHONE);
  /** distância vertical em que o toque ainda acerta o controle */
  const tall = (sel: string) =>
    p.locator(`${sel}:visible`).first().evaluate((e) => {
      e.scrollIntoView({ block: 'center' });
      const own = e.closest('label') ?? e;
      const r = own.getBoundingClientRect();
      const x = r.left + r.width / 2;
      let n = 0;
      for (let y = r.top - 12; y < r.bottom + 12; y++) if (own.contains(document.elementFromPoint(x, y))) n++;
      return n;
    });
  expect(await tall('[role=tab]')).toBeGreaterThanOrEqual(44);
  expect(await tall('[aria-label="Aumentar zoom"]')).toBeGreaterThanOrEqual(44);
  await go(p, 'config');
  expect(await tall('[aria-label="Tema"] [role=radio]')).toBeGreaterThanOrEqual(44);
  await go(p, 'planejamento');
  expect(await tall('input[type=checkbox]')).toBeGreaterThanOrEqual(44);
  await ctx.close();
});

test('WebKit: onda animada numa única tela pequena; segue o tema, pausa ao fundo e some ao desligar', async ({ browser, browserName }) => {
  test.skip(browserName !== 'webkit', 'caminho exclusivo do WebKit (iPhone, iPad e Mac)');
  const { ctx, p } = await open(browser, { ...PHONE, colorScheme: 'light' }, '#/config', true);
  const canvas = p.locator('#onda canvas');
  await expect(canvas).toHaveCount(1);
  const m = () => p.evaluate(() => ({ a: document.getAnimations().filter((x) => (x as CSSAnimation).animationName?.startsWith('onda-')).map((x) => [(x as CSSAnimation).animationName, x.playState]).sort(), css: getComputedStyle(document.body, '::before').display }));
  expect(await m()).toEqual({ a: [['onda-balanca', 'running'], ['onda-corre', 'running']], css: 'none' });
  expect(await canvas.evaluate((c: HTMLCanvasElement) => c.width * c.height)).toBeLessThan(200_000);
  const cor = () => canvas.evaluate((c: HTMLCanvasElement) => [...c.getContext('2d')!.getImageData(200, 140, 1, 1).data].join());
  const clara = await cor();
  await p.getByRole('radio', { name: 'Escuro' }).tap();
  await expect.poll(cor).not.toBe(clara);
  const hide = (h: boolean) => p.evaluate((v) => (Object.defineProperty(document, 'hidden', { configurable: true, get: () => v }), document.dispatchEvent(new Event('visibilitychange')), 0), h);
  await hide(true);
  expect((await m()).a.map((x) => x[1])).toEqual(['paused', 'paused']);
  await hide(false);
  expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await p.getByRole('radio', { name: 'Sem efeito' }).tap();
  await expect(p.locator('#onda')).toHaveCount(0);
  expect((await m()).a).toEqual([]);
  await ctx.close();
});
