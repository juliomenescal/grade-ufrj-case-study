import { expect, test, type Page } from '@playwright/test';

/** Setas próprias dos campos numéricos, seletor de semestre e ⓘ (src/ui/campos.tsx). Situação sintética, sem nuvem. */
const state = (p: Page) => p.evaluate(() => JSON.parse(localStorage.getItem('grade-ufrj-cs:state')!).state);
const seta = (p: Page, campo: string, dir: 1 | -1) => p.getByLabel(campo).locator('..').locator(`[data-passo="${dir}"]`);
const entrada = (p: Page, campo: string) => p.getByLabel(campo).and(p.locator('input'));
const abrir = async (p: Page, r = 'config') => {
  await p.goto(`/#/${r}`);
  await expect(p.getByRole('heading', { level: 1 })).toBeVisible();
};

test('setas: somam e subtraem, param no limite e a digitação continua valendo', async ({ page: p }) => {
  await abrir(p);
  const meta = p.getByLabel('Meta de conclusão');
  await meta.fill('12');
  await seta(p, 'Meta de conclusão', 1).click();
  await expect(meta).toHaveValue('13');
  await seta(p, 'Meta de conclusão', -1).click();
  await seta(p, 'Meta de conclusão', -1).click();
  await expect(meta).toHaveValue('11');
  await expect.poll(async () => (await state(p)).settings.targetPeriods).toBe(11);
  await meta.fill('1');
  await seta(p, 'Meta de conclusão', -1).click();
  await expect(meta).toHaveValue('1');
  await meta.fill('100');
  await seta(p, 'Meta de conclusão', 1).click();
  await expect(meta).toHaveValue('100');
  await meta.fill('5000'); // a validação de sempre
  await expect(p.getByText(/Alteração não aplicada/).first()).toBeVisible();
  await expect(meta).toHaveValue('100');
  await meta.press('ArrowDown');
  await expect(meta).toHaveValue('99');
});

test('segurar a seta com o mouse repete e soltar para', async ({ page: p }) => {
  await abrir(p);
  const carga = p.getByLabel('Carga desejada');
  await carga.fill('20');
  await seta(p, 'Carga desejada', 1).hover();
  await p.mouse.down();
  await expect.poll(async () => Number(await carga.inputValue())).toBeGreaterThan(23);
  await p.mouse.up();
  const v = await carga.inputValue();
  await p.waitForTimeout(300);
  await expect(carga).toHaveValue(v);
});

test('semestre: só pelas setas, na sequência cronológica, levando o período junto e nada mais', async ({ page: p }) => {
  await abrir(p);
  const nome = 'Semestre acadêmico atual';
  const sem = p.getByRole('spinbutton', { name: nome, exact: true });
  const antes = await state(p);
  const inicial = await sem.inputValue();
  await sem.click();
  await p.keyboard.type('2031/2'); // digitar, apagar ou colar não altera
  await p.keyboard.press('Backspace');
  await p.keyboard.press('Delete');
  await expect(sem).toHaveValue(inicial);
  await expect(sem).not.toBeEditable();
  const [ano, s] = inicial.split('/').map(Number);
  const adiante = (n: number) => { const k = ano * 2 + (s - 1) + n; return `${Math.floor(k / 2)}/${(k % 2) + 1}`; };
  for (const n of [1, 2, 3, 4]) {
    await p.getByRole('button', { name: 'Próximo semestre' }).click();
    await expect(sem).toHaveValue(adiante(n));
  }
  for (const n of [3, 2, 1, 0, -1]) {
    await p.getByRole('button', { name: 'Semestre anterior' }).click();
    await expect(sem).toHaveValue(adiante(n));
  }
  await sem.focus();
  await p.keyboard.press('ArrowUp');
  await p.keyboard.press('ArrowUp');
  await expect(sem).toHaveValue(adiante(1));
  await p.keyboard.press('ArrowDown');
  await expect(sem).toHaveValue(inicial);
  await expect(sem).toHaveAttribute('aria-valuetext', inicial);
  await expect.poll(async () => (await state(p)).settings.currentTerm).toBe(inicial);
  const depois = await state(p);
  expect(depois.settings).toEqual(antes.settings); // período de volta junto, integralizados intactos
  const semPlano = (x: { records: Record<string, { plannedPeriod?: number }> }) => Object.entries(x.records).map(([k, r]) => [k, { ...r, plannedPeriod: 0 }]);
  expect(semPlano(depois)).toEqual(semPlano(antes));
  expect({ ...depois, records: 0 }).toEqual({ ...antes, records: 0 });
});

test('período digitado ou nas setas recalcula o semestre; persiste ao reabrir e o encerramento avança um só', async ({ page: p }) => {
  await abrir(p);
  const per = entrada(p, 'Período em andamento');
  const sem = p.getByRole('spinbutton', { name: 'Semestre acadêmico atual', exact: true });
  const { currentPeriod: n, completedPeriods: feitos, currentTerm: t0 } = (await state(p)).settings;
  const [ano, s] = t0.split('/').map(Number);
  const em = (d: number) => { const k = ano * 2 + (s - 1) + d; return `${Math.floor(k / 2)}/${(k % 2) + 1}`; };
  await seta(p, 'Período em andamento', 1).click();
  await expect(per).toHaveValue(`${n + 1}`);
  await expect(sem).toHaveValue(em(1));
  await seta(p, 'Período em andamento', -1).click();
  await expect(sem).toHaveValue(t0);
  await per.selectText();
  await p.keyboard.type('12', { delay: 30 }); // tecla a tecla, passando por "1"
  await expect(sem).toHaveValue(em(12 - n));
  await per.fill('5000'); // recusado por inteiro: nenhum dos dois muda
  await expect(p.getByText(/Alteração não aplicada/).first()).toBeVisible();
  await expect(per).toHaveValue('12');
  await expect(sem).toHaveValue(em(12 - n));
  await per.fill('1');
  await p.getByRole('button', { name: 'Semestre anterior' }).click(); // não existe período 0
  await expect(sem).toHaveValue(em(1 - n));
  await expect(per).toHaveValue('1');
  await per.fill(`${n}`);
  await expect.poll(async () => (await state(p)).settings).toMatchObject({ currentPeriod: n, currentTerm: t0, completedPeriods: feitos });
  await p.reload();
  await expect(per).toHaveValue(`${n}`);
  await expect(sem).toHaveValue(t0);
  await abrir(p, 'planejamento');
  p.on('dialog', (d) => d.accept());
  await p.getByRole('button', { name: /Avançar período/ }).first().click();
  await p.getByRole('dialog').getByRole('button', { name: 'Confirmar avanço' }).click();
  await expect.poll(async () => (await state(p)).settings).toMatchObject({ currentPeriod: n + 1, currentTerm: em(1) });
});

test('ⓘ: abre com o cursor, com o teclado e fecha com Escape', async ({ page: p }) => {
  await abrir(p);
  const dica = p.getByRole('tooltip');
  await p.getByRole('button', { name: 'O que é: Períodos integralizados' }).hover();
  await expect(dica).toContainText('conforme o seu BOA');
  await p.mouse.move(5, 5);
  await expect(dica).toHaveCount(0);
  await p.getByLabel('Períodos integralizados', { exact: true }).focus();
  await p.keyboard.press('Tab');
  await expect(dica).toContainText('período temporal atual');
  await p.keyboard.press('Escape');
  await expect(dica).toHaveCount(0);
});

for (const width of [320, 393])
  test(`toque em ${width} px: alvos confortáveis, valor inteiro à vista, dica dentro da tela`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width, height: 852 }, hasTouch: true, isMobile: true });
    const p = await ctx.newPage();
    await abrir(p);
    for (const c of ['Período em andamento', 'Semestre acadêmico atual', 'Prazo máximo']) {
      const b = (await seta(p, c, 1).boundingBox())!;
      expect(b.height).toBeGreaterThanOrEqual(42);
      expect(b.width).toBeGreaterThanOrEqual(width < 375 ? 35 : 39);
      expect(await entrada(p, c).evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
    }
    const campo = entrada(p, 'Período em andamento');
    const n = Number(await campo.inputValue());
    await seta(p, 'Período em andamento', 1).tap();
    await expect(campo).toHaveValue(`${n + 1}`);
    await expect(campo).not.toBeFocused(); // o teclado do aparelho não abre
    const i = p.getByRole('button', { name: 'O que é: Período em andamento' });
    await i.tap();
    const d = (await p.getByRole('tooltip').boundingBox())!;
    expect(d.x).toBeGreaterThanOrEqual(0);
    expect(d.x + d.width).toBeLessThanOrEqual(width);
    await i.tap();
    await expect(p.getByRole('tooltip')).toHaveCount(0);
    expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    await ctx.close();
  });

test('atividades, livre escolha e meta personalizada usam as mesmas setas', async ({ page: p }) => {
  await abrir(p, 'atividades');
  await p.getByRole('button', { name: 'Registrar atividade' }).first().click();
  await p.getByLabel('Horas previstas').fill('30');
  await seta(p, 'Horas previstas', 1).click();
  await expect(p.getByLabel('Horas previstas')).toHaveValue('31');
  await p.keyboard.press('Escape');
  await abrir(p, 'eletivas');
  await p.getByRole('button', { name: 'Livre escolha manual' }).click();
  await p.getByLabel('Créditos', { exact: true }).fill('12');
  await seta(p, 'Créditos', 1).first().click();
  await expect(p.getByLabel('Créditos', { exact: true })).toHaveValue('12');
  await p.keyboard.press('Escape');
  await abrir(p, 'planejamento');
  const meta = p.getByLabel('Meta personalizada');
  const n = Number(await meta.inputValue());
  await seta(p, 'Meta personalizada', 1).click();
  await expect(meta).toHaveValue(`${n + 1}`);
});
