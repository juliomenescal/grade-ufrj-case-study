import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';

/**
 * Interface sem nuvem, sobre a situação FICTÍCIA de fixtures/student-fixture.json (totais conferidos à mão em
 * src/domain/engine.sintetico.test.ts). Substitui os roteiros que dependiam do BOA pessoal; as capturas ficam só na
 * pasta de resultados do teste.
 */
const KEY = 'grade-ufrj-cs:state';
async function fresh(page: Page, hash = '') {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/' + hash);
  await page.reload(); // só a âncora mudou: garante uma abertura limpa
  await page.waitForSelector('main');
}
const salvo = (page: Page) => page.evaluate((k) => localStorage.getItem(k), KEY);
/** só o conteúdo (a data de gravação muda a cada abertura) */
const conteudo = async (page: Page) => JSON.stringify(JSON.parse((await salvo(page))!).state);
const sobra = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const exporta = async (page: Page) => {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Exportar backup/ }).click()]);
  expect(dl.suggestedFilename()).toMatch(/^grade-ufrj-cs-backup-.*\.json$/);
  return JSON.parse(readFileSync(await dl.path(), 'utf8'));
};

test.describe('funcional (1440x900)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('indicadores iniciais', async ({ page }) => {
    await fresh(page);
    const k = page.getByTestId('kpis');
    await expect(k).toContainText('28,7%');
    await expect(k).toContainText('68 / 237 cr');
    await expect(k).toContainText('169');
  });
  test('EEL315 → Planejada atualiza o indicador e persiste', async ({ page }) => {
    await fresh(page);
    await page.locator('[data-code="EEL315"]').first().click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('EEL315');
    await dlg.getByRole('radiogroup', { name: 'Estado acadêmico' }).getByRole('radio', { name: 'Planejada' }).click();
    await expect(page.getByTestId('kpis')).toContainText('3 planejados');
    expect(JSON.parse((await salvo(page))!).state.records.EEL315.status).toBe('planejada');
    await page.reload();
    await expect(page.getByTestId('kpis')).toContainText('3 planejados');
  });
  test('gaveta condicionada-8 mostra 8/12', async ({ page }) => {
    await fresh(page);
    await page.locator('[data-drawer="condicionada-8"]').first().click();
    await expect(page.getByRole('dialog')).toContainText('8/12');
  });
  test('busca no catálogo de eletivas', async ({ page }) => {
    await fresh(page, '#/eletivas');
    await page.getByLabel('Buscar eletivas').fill('Redes Neurais');
    await expect(page.getByText('EEL817').first()).toBeVisible();
    await expect(page.getByText('CPE721').first()).toBeVisible();
    await expect(page.getByText('COE714')).toHaveCount(0);
    await page.getByLabel('Buscar eletivas').fill('zzzz-nada');
    await expect(page.getByText('CPE721')).toHaveCount(0);
  });
  test('ACE mostra as 405 h exigidas', async ({ page }) => {
    await fresh(page, '#/atividades');
    await expect(page.locator('main')).toContainText('405');
  });
  test('exportar baixa JSON válido; importação inválida é rejeitada sem tocar nos dados', async ({ page }, info) => {
    await fresh(page, '#/config');
    const e = await exporta(page);
    expect(e.app).toBe('grade-ufrj-cs');
    expect(e.state.records.EEL170.status).toBe('aprovada');
    const { boaSnapshot: _b, ...parcial } = e.state;
    const antes = await conteudo(page);
    const erros: string[] = [];
    page.on('pageerror', (x) => erros.push(x.message));
    const casos = { malformado: '{"foo": 1', estado: JSON.stringify({ app: 'grade-ufrj-cs', state: { schemaVersion: 1, records: { X: { status: 'xyz', attempts: [] } } } }), parcial: JSON.stringify({ ...e, state: parcial }) };
    for (const [nome, texto] of Object.entries(casos)) {
      const f = info.outputPath(`${nome}.json`);
      writeFileSync(f, texto);
      await page.getByTestId('import-input').setInputFiles(f);
      await expect(page.getByText(/Backup rejeitado/).last()).toBeVisible();
      await expect(page.getByRole('button', { name: /Substituir dados atuais/ })).toHaveCount(0);
      expect(await conteudo(page), nome).toBe(antes);
      await page.reload(); // cada caso parte sem avisos anteriores, e o app reabre inteiro
      await page.waitForSelector('main');
    }
    expect(erros).toEqual([]);
  });
  test('simulador não altera dados reais', async ({ page }) => {
    await fresh(page, '#/planejamento');
    const registros = async () => JSON.stringify(JSON.parse((await salvo(page))!).state.records);
    const antes = await registros();
    const boxes = page.locator('main input[type=checkbox]');
    const n = Math.min(await boxes.count(), 5);
    expect(n).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) await boxes.nth(i).click({ force: true });
    await page.waitForTimeout(600);
    expect(await registros()).toBe(antes);
  });
});

const TELAS = [
  { nome: '1920', width: 1920, height: 1080, mobile: false },
  { nome: '1366', width: 1366, height: 768, mobile: false },
  { nome: 'tablet768', width: 768, height: 1024, mobile: false },
  { nome: 'iphone390', width: 390, height: 844, mobile: true },
];
for (const t of TELAS)
  for (const tema of ['Claro', 'Escuro'] as const)
    test.describe(`telas ${t.nome} ${tema}`, () => {
      test.use({ viewport: { width: t.width, height: t.height }, isMobile: t.mobile, hasTouch: t.mobile, deviceScaleFactor: t.mobile ? 3 : 1 });
      test('sem rolagem lateral nem erros em todas as páginas', async ({ page }, info) => {
        const erros: string[] = [];
        page.on('pageerror', (e) => erros.push(e.message));
        const confere = async (nome: string) => {
          await page.waitForTimeout(250);
          await page.screenshot({ path: info.outputPath(`${nome}.png`) });
          expect.soft(await sobra(page), `rolagem lateral em ${nome}`).toBeLessThanOrEqual(1);
        };
        await fresh(page, '#/config');
        await page.getByRole('radiogroup', { name: 'Tema' }).getByRole('radio', { name: tema }).click();
        expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(tema === 'Escuro');
        await page.goto('/#/grade');
        await confere('grade');
        for (const [nome, alvo] of [['painel', '[data-code="EEL315"]'], ['gaveta', '[data-drawer="condicionada-8"]']]) {
          await page.locator(alvo).first().click();
          await expect(page.getByRole('dialog')).toBeVisible();
          await confere(nome);
          await page.keyboard.press('Escape');
          await expect(page.getByRole('dialog')).toHaveCount(0);
        }
        if (t.width < 1000) {
          await page.getByRole('tab', { name: 'Por período' }).click();
          await page.getByRole('tab', { name: /^4º/ }).click();
          await confere('periodo');
        }
        for (const r of ['planejamento', 'progresso', 'eletivas', 'atividades', 'conta']) {
          await page.goto(`/#/${r}`);
          await page.waitForSelector('main');
          await confere(r);
        }
        expect(erros).toEqual([]);
      });
    });

test('tema salvo vale desde o primeiro quadro, e a alternância rápida persiste', async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem('grade-ufrj-cs:theme')) localStorage.setItem('grade-ufrj-cs:theme', 'dark');
    document.addEventListener('DOMContentLoaded', () => ((window as unknown as { __primeiro: string }).__primeiro = document.documentElement.className));
  });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/#/grade');
  expect(await page.evaluate(() => (window as unknown as { __primeiro: string }).__primeiro)).toContain('dark');
  await page.waitForSelector('main');
  const escuro = () => page.evaluate(() => document.documentElement.classList.contains('dark'));
  const antes = await escuro();
  await page.locator('button[aria-label^="Ativar tema"]:visible').first().click();
  await expect.poll(escuro).toBe(!antes);
  expect(await page.evaluate(() => localStorage.getItem('grade-ufrj-cs:theme'))).toBe(antes ? 'light' : 'dark');
});
