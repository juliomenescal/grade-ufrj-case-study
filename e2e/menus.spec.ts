import { writeFileSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import { fakeSupabase, grid, login, readState, type Fake } from './fake-supabase';

/** Menus de seleção próprios (sem <select> nativo) e cartão de CR. Supabase FALSO, dados sintéticos. */
const PHONE: BrowserContextOptions = { viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
const DESKTOP: BrowserContextOptions = { viewport: { width: 1280, height: 800 } };
type Att = { id?: string; term: string; result: string; grade?: number };
type St = { records: Record<string, { status: string; grade?: number; approvedTerm?: string; attempts: Att[] }>; settings: { theme: string } };
let BASE: St;

test.beforeAll(async ({ browser }) => {
  const ctx = await browser.newContext();
  await fakeSupabase(ctx, { remote: null, saves: [], failReads: 0, readDelayMs: 0 });
  const p = await ctx.newPage();
  await p.goto('/');
  await login(p);
  await expect(grid(p)).toBeVisible();
  BASE = (await readState(p)) as St;
  Object.assign(BASE.records.EEL170, { status: 'aprovada', grade: 8 }); // 5 cr
  Object.assign(BASE.records.MAC118, { status: 'aprovada', grade: 5 }); // 6 cr
  await ctx.close();
});

async function start(browser: Browser, opts: BrowserContextOptions, theme: 'light' | 'dark' = 'light', mutate?: (s: St) => void) {
  const ctx = await browser.newContext(opts);
  const state = JSON.parse(JSON.stringify(BASE)) as St;
  state.settings.theme = theme;
  mutate?.(state);
  const f: Fake = { remote: { state, revision: 12 }, saves: [], failReads: 0, readDelayMs: 0 };
  await fakeSupabase(ctx, f);
  const p = await ctx.newPage();
  await p.goto('/');
  await login(p);
  await expect(grid(p)).toBeVisible();
  await expect(p.locator('button[aria-label^="Nuvem:"]').first()).toHaveAttribute('aria-label', 'Nuvem: Sincronizado');
  return { ctx, p, f };
}
const box = (p: Page, name: string) => p.getByRole('combobox', { name, exact: true });
const count = async (p: Page) => Number(/\((\d+)\)/.exec((await p.getByRole('heading', { name: /^Catálogo/ }).textContent())!)![1]);
/** contraste WCAG entre o texto e o fundo efetivo do elemento, medido em pixels convertidos pelo navegador */
const contrast = (p: Page, sel: string) =>
  p.locator(sel).first().evaluate((el) => {
    const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const rgb = (color: string) => {
      c.clearRect(0, 0, 1, 1);
      c.fillStyle = color;
      c.fillRect(0, 0, 1, 1);
      return [...c.getImageData(0, 0, 1, 1).data];
    };
    let bg: Element | null = el;
    while (bg && rgb(getComputedStyle(bg).backgroundColor)[3] < 255) bg = bg.parentElement;
    const lum = (v: number[]) => v.slice(0, 3).map((x) => ((x /= 255) <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)).reduce((a, x, i) => a + x * [0.2126, 0.7152, 0.0722][i], 0);
    const [a, b] = [lum(rgb(getComputedStyle(el).color)), lum(rgb(getComputedStyle(bg!).backgroundColor))].sort((x, y) => y - x);
    return (a + 0.05) / (b + 0.05);
  });

/** fundo efetivo (véus translúcidos compostos) e texto de uma opção, em rgb */
const paint = (p: Page, name: string) =>
  p.getByRole('option', { name, exact: true }).evaluate((el) => {
    const c = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })!;
    const up: Element[] = [];
    for (let e: Element | null = el; e; e = e.parentElement) up.unshift(e);
    const px = () => [...c.getImageData(0, 0, 1, 1).data].slice(0, 3);
    const fill = (v: string) => ((c.fillStyle = v), c.fillRect(0, 0, 1, 1), px());
    up.forEach((e) => fill(getComputedStyle(e).backgroundColor));
    return { bg: px(), text: fill(getComputedStyle(el).color) };
  });
const ratio = (x: number[], y: number[]) => {
  const l = (v: number[]) => v.map((n) => ((n /= 255) <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)).reduce((a, n, i) => a + n * [0.2126, 0.7152, 0.0722][i], 0);
  const [a, b] = [l(x), l(y)].sort((m, n) => n - m);
  return (a + 0.05) / (b + 0.05);
};

for (const theme of ['light', 'dark'] as const) {
  test(`destaque das opções, tema ${theme}: cursor, teclado, pressionada e selecionada se distinguem e continuam legíveis`, async ({ browser }) => {
    const { ctx, p } = await start(browser, DESKTOP, theme);
    await p.goto('/#/eletivas');
    const estado = box(p, 'Estado');
    await estado.click();
    const all = (await p.getByRole('option').allTextContents()).map((t) => t.trim());
    const [on, a, b, rest] = all; // a primeira é a selecionada
    const see = async (n: string) => (await p.waitForTimeout(160), paint(p, n));
    const plain = await see(rest);
    const selected = await see(on);
    const hovered = async (n: string) => (await p.getByRole('option', { name: n, exact: true }).hover(), see(n));
    const hover = await hovered(a);
    expect(ratio(hover.bg, plain.bg)).toBeGreaterThan(1.15); // no escuro era 1,01: invisível
    expect(await see(on)).not.toEqual(hover);
    expect(ratio(selected.bg, hover.bg)).toBeGreaterThan(1.08);
    await p.mouse.down();
    const press = await see(a);
    expect(press.bg).not.toEqual(hover.bg);
    await p.mouse.move(5, 400);
    await p.mouse.up();
    if (!(await p.getByRole('listbox').count())) await estado.click();
    const onHover = await hovered(on);
    for (const s of [plain, hover, press, selected, onHover]) expect(ratio(s.text, s.bg)).toBeGreaterThan(4.5);
    // teclado: mesmo destaque do cursor, mais o contorno; só uma opção destacada por vez
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('ArrowDown');
    expect((await see(b)).bg).toEqual(hover.bg);
    await expect(p.locator('[role=option][data-active]')).toHaveCount(1);
    await expect(p.getByRole('option', { name: b, exact: true })).toHaveCSS('outline-style', 'solid');
    await ctx.close();
  });

  test(`computador, tema ${theme}: teclado, clique, clique fora e contraste`, async ({ browser }) => {
    const { ctx, p } = await start(browser, DESKTOP, theme);
    await p.goto('/#/eletivas');
    expect(await p.locator('select').count()).toBe(0);
    const total = await count(p);
    const cat = box(p, 'Categoria');
    const list = p.getByRole('listbox');

    await cat.focus();
    await p.keyboard.press('ArrowDown'); // abre na opção atual
    await expect(list).toBeVisible();
    await expect(cat).toHaveAttribute('aria-expanded', 'true');
    await expect(p.getByRole('option', { selected: true })).toHaveText('Todas as categorias');
    await p.keyboard.press('End');
    await p.keyboard.press('Home');
    await p.keyboard.press('ArrowDown');
    const active = await cat.getAttribute('aria-activedescendant');
    const chosen = await p.locator(`[id="${active}"]`).textContent();
    await p.keyboard.press('Enter');
    await expect(list).toHaveCount(0);
    await expect(cat).toHaveText(chosen!);
    await expect(cat).toBeFocused();
    expect(await count(p)).toBeLessThan(total);

    await p.keyboard.press('Enter');
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('Escape'); // fecha sem alterar
    await expect(list).toHaveCount(0);
    await expect(cat).toHaveText(chosen!);
    await p.keyboard.press('t'); // busca por letra
    await p.keyboard.press('Enter');
    expect(await count(p)).toBe(total);

    await box(p, 'Ocorrência no BOA').click();
    await expect(p.getByRole('option')).toHaveCount(4);
    const r = (await list.boundingBox())!;
    expect(r.x).toBeGreaterThanOrEqual(0);
    expect(r.x + r.width).toBeLessThanOrEqual(1280);
    expect(r.y + r.height).toBeLessThanOrEqual(800);
    expect(await contrast(p, '[role=option][aria-selected=true]')).toBeGreaterThan(4.5);
    expect(await contrast(p, '[role=option][aria-selected=false]')).toBeGreaterThan(4.5);
    await p.mouse.click(5, 400); // fora
    await expect(list).toHaveCount(0);

    await box(p, 'Estado').click();
    await p.getByRole('option', { name: 'Aprovada' }).click();
    expect(await count(p)).toBe(0); // filtro inalterado: nenhuma eletiva aprovada na base sintética
    await ctx.close();
  });

  test(`iPhone 14 Pro, tema ${theme}: folha com toque confortável, nada cortado`, async ({ browser }) => {
    const { ctx, p } = await start(browser, PHONE, theme);
    await p.goto('/#/eletivas');
    for (const name of ['Categoria', 'Área de interesse', 'Estado', 'Ocorrência no BOA']) {
      const b = box(p, name);
      expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await b.tap();
      const opts = p.getByRole('option');
      await expect(opts.first()).toBeVisible();
      await p.waitForTimeout(250); // fim da animação de entrada
      await opts.last().scrollIntoViewIfNeeded();
      for (const o of [opts.last(), opts.nth(0)]) {
        await o.scrollIntoViewIfNeeded();
        const r = (await o.boundingBox())!;
        expect(r.height).toBeGreaterThanOrEqual(44);
        expect(r.x).toBeGreaterThanOrEqual(0);
        expect(r.x + r.width).toBeLessThanOrEqual(393);
        expect(r.y + r.height).toBeLessThanOrEqual(852);
      }
      await p.touchscreen.tap(196, 60); // toque fora
      await expect(p.getByRole('listbox')).toHaveCount(0);
    }
    const total = await count(p);
    await box(p, 'Categoria').tap();
    await p.getByRole('option').nth(1).tap();
    expect(await count(p)).toBeLessThan(total);
    expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(393);
    await ctx.close();
  });
}

test('página ainda rolando ao clicar: o menu continua aberto, junto ao botão e inteiro na tela', async ({ browser }) => {
  const { ctx, p } = await start(browser, { viewport: { width: 1024, height: 600 } });
  await p.goto('/#/eletivas');
  const area = box(p, 'Área de interesse');
  await area.click(); // o clique rola a página até o botão: a rolagem chega depois da abertura
  const list = p.getByRole('listbox');
  await expect(list).toBeVisible();
  await p.evaluate(() => window.scrollBy(0, 40));
  await p.waitForTimeout(300);
  await expect(list).toBeVisible();
  const [b, l] = [(await area.boundingBox())!, (await list.boundingBox())!];
  expect(Math.min(Math.abs(l.y - (b.y + b.height)), Math.abs(b.y - (l.y + l.height)))).toBeLessThan(10);
  expect(l.y).toBeGreaterThanOrEqual(0);
  expect(l.y + l.height).toBeLessThanOrEqual(600);
  await p.getByRole('option').nth(2).click();
  await expect(list).toHaveCount(0);
  await ctx.close();
});

test('menu dentro do painel de detalhes: Escape fecha só o menu; escolha é aplicada', async ({ browser }) => {
  const { ctx, p } = await start(browser, DESKTOP);
  await p.locator('[data-code="EEL270"]').click();
  const plan = box(p, 'Planejar para o período');
  await plan.click();
  await p.keyboard.press('Escape');
  await expect(p.getByRole('listbox')).toHaveCount(0);
  await expect(plan).toBeVisible();
  await plan.click();
  await p.getByRole('option', { name: /^4º período/ }).click();
  await expect(plan).toHaveText(/^4º período/);
  await p.keyboard.press('Escape');
  await expect(plan).toHaveCount(0);
  await ctx.close();
});

test('CRA: edição, desfazer, importação e sincronização atualizam na hora; nada novo é gravado', async ({ browser }, info) => {
  const { ctx, p, f } = await start(browser, PHONE);
  const card = p.getByTestId('cr');
  await expect(card).toContainText(/^CRA(?! est)/);
  await expect(card).toContainText('6,4'); // (8×5 + 5×6) / 11
  const setGrade = async (v: string) => {
    await p.locator('[data-code="EEL170"]').tap();
    await p.locator('[data-code="EEL170"]').tap();
    const nota = p.getByLabel('Nota', { exact: true });
    await nota.fill(v);
    await nota.blur();
    await p.getByRole('button', { name: 'Fechar' }).click();
    await p.locator('main').tap({ position: { x: 2, y: 2 } });
  };
  await setGrade('10');
  await expect(card).toContainText('7,3');
  await p.getByRole('button', { name: 'Desfazer' }).first().click();
  await expect(card).toContainText('6,4');

  const env = await p.evaluate(() => JSON.parse(localStorage.getItem('grade-ufrj-cs:state')!));
  env.state.records.EEL170.grade = 0;
  delete env.owner;
  const file = info.outputPath('backup.json');
  writeFileSync(file, JSON.stringify(env));
  await p.goto('/#/config');
  await p.getByTestId('import-input').setInputFiles(file);
  await p.getByRole('button', { name: /Substituir dados atuais/ }).click();
  await p.goto('/#/grade');
  await expect(card).toContainText('2,7');
  await expect(p.locator('button[aria-label^="Nuvem:"]').first()).toHaveAttribute('aria-label', 'Nuvem: Sincronizado');

  // outro aparelho grava uma aprovação sem nota: recebida pela sincronização existente
  const other = JSON.parse(JSON.stringify(f.remote!.state)) as St;
  Object.assign(other.records.EEL170, { grade: 9 });
  Object.assign(other.records.FIS111, { status: 'aprovada' });
  f.remote = { state: other, revision: f.remote!.revision + 1 };
  await p.goto('/#/conta');
  await p.getByRole('button', { name: 'Sincronizar agora' }).click();
  await p.goto('/#/grade');
  await expect(card).toContainText('6,8'); // (9×5 + 5×6) / 11: ausência de nota não é zero
  await expect(card).toContainText('CRA estimado');
  await expect(card).toContainText('1 sem nota');
  for (const s of f.saves) expect(Object.keys(s.p_state as object).sort()).toEqual(Object.keys(BASE).sort());

  await card.getByRole('button', { name: 'Como o CRA é calculado' }).tap();
  await expect(p.getByRole('dialog')).toContainText('Por que é uma estimativa?');
  await p.keyboard.press('Escape');
  await expect(p.getByRole('dialog')).toHaveCount(0);
  await ctx.close();
});

test('tentativa anterior de disciplina aprovada: editar a nota atualiza CRA e gráfico, sincroniza e desfaz', async ({ browser }) => {
  const { ctx, p, f } = await start(browser, PHONE, 'light', (s) => {
    s.records.EEL170.approvedTerm = '2030/1';
    Object.assign(s.records.MAC118, { approvedTerm: '2030/2', attempts: [{ term: '2030/0', result: 'reprovada' }, { id: 'fixo', term: '2030/1', result: 'reprovada', grade: 3 }] });
  });
  const remote = () => (f.remote!.state as St).records.MAC118;
  const card = p.getByTestId('cr');
  await expect(card).toContainText('CRA estimado');
  await p.locator('[data-code="MAC118"]').tap();
  await p.locator('[data-code="MAC118"]').tap();
  const nota = p.getByLabel('Nota da reprovação em 2030/0');
  await nota.fill('12');
  await nota.blur();
  await expect(p.getByText('entre 0 e 10').last()).toBeVisible();
  await expect(nota).toHaveValue('');
  await nota.fill('2');
  await nota.blur();
  await expect.poll(() => remote().attempts[0].grade).toBe(2); // sincronizado
  expect(remote()).toMatchObject({ status: 'aprovada', grade: 5, attempts: [{ term: '2030/0', result: 'reprovada', grade: 2 }, { id: 'fixo', term: '2030/1', result: 'reprovada', grade: 3 }] });
  await expect(p.getByLabel('Nota', { exact: true })).toHaveValue('5,0');
  await p.getByRole('dialog').getByRole('button', { name: 'Fechar' }).click();
  await expect(card).toContainText('4,3'); // (8×5 + 5×6 + 2×6 + 3×6) / 23
  await expect(card).not.toContainText('estimado');

  await p.goto('/#/progresso');
  const chart = p.getByTestId('cr-chart');
  await chart.scrollIntoViewIfNeeded();
  await expect(chart.getByRole('button', { name: '2030/0: CR 2,0, CRA 2,0' })).toBeVisible();
  await chart.getByRole('button', { name: '2030/1: CR 5,3, CRA 4,1' }).tap();
  await expect(p.getByTestId('cr-detail')).toContainText('2030/1 · CR 5,3 · CRA 4,1 · 11 cr com nota');
  await chart.getByRole('button', { name: 'CR por período' }).tap();
  await expect(chart.getByRole('button', { name: '2030/2: CR 5,0, CRA 4,3' })).toBeVisible();
  expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(393);

  await p.goto('/#/grade');
  await p.getByRole('button', { name: 'Desfazer' }).first().click();
  await expect(card).toContainText('CRA estimado');
  await expect.poll(() => remote().attempts[0].grade).toBeUndefined();
  expect(remote().attempts[1].grade).toBe(3);
  await ctx.close();
});

test('desfazer a primeira edição após sincronizar: chega à nuvem, sobrevive à recarga e fica igual nos dois lados', async ({ browser }) => {
  const { ctx, p, f } = await start(browser, PHONE);
  const cloud = p.locator('button[aria-label^="Nuvem:"]').first();
  const grade = () => (f.remote!.state as St).records.EEL170.grade;
  const before = JSON.parse(JSON.stringify(f.remote!.state)) as St;
  const rev = f.remote!.revision;
  await p.locator('[data-code="EEL170"]').tap();
  await p.locator('[data-code="EEL170"]').tap();
  const nota = p.getByLabel('Nota', { exact: true });
  await nota.fill('10');
  await nota.blur();
  await expect.poll(grade).toBe(10);
  await p.getByRole('dialog').getByRole('button', { name: 'Fechar' }).click();
  await expect(cloud).toHaveAttribute('aria-label', 'Nuvem: Sincronizado');
  await p.getByRole('button', { name: 'Desfazer' }).first().click();
  await expect.poll(grade).toBe(8);
  await expect(cloud).toHaveAttribute('aria-label', 'Nuvem: Sincronizado');
  expect(f.remote!.revision).toBe(rev + 2); // uma gravação por ação, sem repetição
  expect((f.remote!.state as St).records).toEqual(before.records);
  expect(((await readState(p)) as St).records).toEqual(before.records);
  await p.reload();
  await expect(p.getByTestId('cr')).toContainText('6,4');
  await expect(cloud).toHaveAttribute('aria-label', 'Nuvem: Sincronizado');
  expect(((await readState(p)) as St).records).toEqual((f.remote!.state as St).records);
  expect(f.remote!.revision).toBe(rev + 2);
  await ctx.close();
});
