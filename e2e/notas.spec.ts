import { expect, test, type Browser, type Page } from '@playwright/test';
import { fakeSupabase, grid, login, readState, type Fake } from './fake-supabase';

/** Notas na interface publicada (Supabase FALSO, dados sintéticos). */
test.use({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });

let BASE: Record<string, unknown> | null = null;
type St = { records: Record<string, { status: string; grade?: number | null }>; settings: { currentPeriod: number } };

test.beforeAll(async ({ browser }) => {
  const ctx = await browser.newContext();
  const f: Fake = { remote: null, saves: [], failReads: 0, readDelayMs: 0 };
  await fakeSupabase(ctx, f);
  const p = await ctx.newPage();
  await p.goto('/');
  await login(p);
  await expect(grid(p)).toBeVisible();
  BASE = await readState(p);
  (BASE as unknown as St).records.EEL170.status = 'aprovada';
  await ctx.close();
});

async function start(browser: Browser) {
  const ctx = await browser.newContext();
  const f: Fake = { remote: { state: BASE, revision: 12 }, saves: [], failReads: 0, readDelayMs: 0 };
  await fakeSupabase(ctx, f);
  const p = await ctx.newPage();
  await p.goto('/');
  await login(p);
  await expect(grid(p)).toBeVisible();
  await expect(p.locator('button[aria-label^="Nuvem:"]')).toHaveAttribute('aria-label', 'Nuvem: Sincronizado');
  return { ctx, p, f };
}
const openDetail = async (p: Page, code: string) => {
  await p.locator(`[data-code="${code}"]`).tap();
  await p.locator(`[data-code="${code}"]`).tap();
  await expect(p.getByRole('radiogroup', { name: 'Estado acadêmico' })).toBeVisible();
};
const st = async (p: Page) => (await readState(p)) as St;

test('detalhes: nota fora da escala é recusada com aviso e não é salva; vírgula decimal aceita', async ({ browser }) => {
  const { ctx, p } = await start(browser);
  await openDetail(p, 'EEL170');
  const nota = p.getByLabel('Nota', { exact: true });
  for (const [bad, msg] of [['11', 'entre 0 e 10'], ['abc', 'de 0 a 10'], ['-1', 'de 0 a 10']]) {
    await nota.fill(bad);
    await nota.blur();
    await expect(p.getByText(msg).last()).toBeVisible();
    await expect(nota).toHaveValue('');
    expect((await st(p)).records.EEL170.grade).toBeUndefined();
  }
  await nota.fill('7,5');
  await nota.blur();
  await expect.poll(async () => (await st(p)).records.EEL170.grade).toBe(7.5);
  await nota.fill('0');
  await nota.blur();
  await expect.poll(async () => (await st(p)).records.EEL170).toMatchObject({ status: 'reprovada', attempts: [{ grade: 0 }] }); // zero é nota, não ausência
  await expect(nota).toHaveValue('0,0');
  await p.reload();
  await expect(grid(p)).toBeVisible();
  expect((await st(p)).records.EEL170).toMatchObject({ status: 'reprovada', attempts: [{ grade: 0 }] });
  await ctx.close();
});

test('cadastro manual: nota inválida bloqueia "Salvar" com mensagem; nota 10 é salva', async ({ browser }) => {
  const { ctx, p } = await start(browser);
  await p.goto('/#/eletivas');
  await p.getByRole('button', { name: 'Livre escolha manual' }).click();
  await p.getByLabel('Código').fill('LIV900');
  await p.getByLabel('Nome').fill('Disciplina sintética');
  const nota = p.getByLabel('Nota (opcional)');
  const salvar = p.getByRole('button', { name: 'Salvar' });
  await nota.fill('12');
  await expect(p.getByText('A nota deve estar entre 0 e 10.')).toBeVisible();
  await expect(salvar).toBeDisabled();
  await nota.fill('7,5,1');
  await expect(p.getByText(/use um número de 0 a 10/)).toBeVisible();
  await expect(salvar).toBeDisabled();
  await nota.fill('10');
  await expect(salvar).toBeEnabled();
  await salvar.click();
  await expect.poll(async () => (await st(p)).records.LIV900?.grade).toBe(10);
  await ctx.close();
});

test('encerramento de período: nota inválida impede confirmar; válida é registrada', async ({ browser }) => {
  const { ctx, p } = await start(browser);
  await openDetail(p, 'MAC118');
  await p.getByRole('radiogroup', { name: 'Estado acadêmico' }).getByRole('radio', { name: /Cursando/ }).click();
  await p.getByRole('button', { name: 'Fechar' }).first().click();
  const before = (await st(p)).settings.currentPeriod;
  await p.goto('/#/planejamento');
  await p.getByRole('button', { name: 'Avançar período' }).click();
  const nota = p.getByLabel('Nota de MAC118');
  const confirmar = p.getByRole('button', { name: 'Confirmar avanço' });
  await nota.fill('-1');
  await expect(p.getByText(/0 a 10.*\(MAC118\)/)).toBeVisible();
  await expect(confirmar).toBeDisabled();
  await nota.fill('9,5');
  await expect(confirmar).toBeEnabled();
  p.once('dialog', (d) => void d.accept());
  await confirmar.click();
  await expect.poll(async () => (await st(p)).settings.currentPeriod).toBe(before + 1);
  expect((await st(p)).records.MAC118).toMatchObject({ status: 'aprovada', grade: 9.5 });
  await ctx.close();
});

test('estado antigo com nota inválida (null): abre com o histórico, avisa e não descarta nada', async ({ browser }) => {
  const { ctx, p } = await start(browser);
  await p.evaluate(() => {
    const env = JSON.parse(localStorage.getItem('grade-ufrj-cs:state')!);
    env.state.records.EEL170.grade = null; // NaN de versões anteriores
    localStorage.setItem('grade-ufrj-cs:state', JSON.stringify(env));
  });
  await p.reload();
  await expect(grid(p)).toBeVisible();
  await expect(p.getByText(/Nota inválida removida de EEL170/)).toBeVisible();
  const s = await st(p);
  expect(s.records.EEL170.status).toBe('aprovada');
  expect('grade' in s.records.EEL170).toBe(false);
  expect(await p.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('grade-ufrj-cs:state:original:')))).toBe(true);
  await ctx.close();
});

test('armazenamento ilegível em aparelho já sincronizado: nunca mostra grade vazia; recupera da nuvem', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  await p.evaluate(() => localStorage.setItem('grade-ufrj-cs:state', '{"corrompido":'));
  await p.evaluate(() => localStorage.removeItem('grade-ufrj-cs:confirmado')); // sem cópia confiável: tela de recuperação (com cópia: integridade.spec, grupo F)
  // offline: erro explícito em vez de uma grade substituta
  await p.evaluate(() => navigator.serviceWorker.ready);
  await ctx.setOffline(true);
  await p.reload();
  await expect(p.getByText('Não foi possível carregar seus dados')).toBeVisible();
  await expect(grid(p)).toHaveCount(0);
  // online: dados da nuvem aplicados, nada enviado
  await ctx.setOffline(false);
  await p.evaluate(() => window.dispatchEvent(new Event('online'))); // reconexão (ou o botão "Tentar novamente")
  await expect(grid(p)).toBeVisible();
  expect((await st(p)).records.EEL170.status).toBe('aprovada');
  expect(f.saves).toHaveLength(0);
  expect(await p.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('grade-ufrj-cs:state:corrompido:')))).toBe(true);
  await ctx.close();
});
