import { expect, test, type Browser, type Page } from '@playwright/test';
import { fakeSupabase, grid, login, readState, type Fake } from './fake-supabase';

/**
 * Sincronização contra um Supabase FALSO com respostas controladas
 * (segurar, falhar, perder a resposta). Determinístico: nada depende da velocidade da rede.
 */
test.describe.configure({ mode: 'default' });
test.use({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });

let BASE: Record<string, unknown> | null = null;

const nuvem = (p: Page) => p.locator('button[aria-label^="Nuvem:"]');
const SYNCED = 'Nuvem: Sincronizado';
/** alteração local real (preferência salva no estado acadêmico sincronizado) */
const edit = (p: Page) => p.locator('[aria-label^="Ativar tema"]').first().click();
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const remoteState = (f: Fake) => f.remote?.state;

async function start(browser: Browser, extra: Partial<Fake> = {}) {
  const ctx = await browser.newContext();
  const f: Fake = { remote: { state: BASE, revision: 12 }, saves: [], failReads: 0, readDelayMs: 0, ...extra };
  await fakeSupabase(ctx, f);
  const p = await ctx.newPage();
  await p.goto('/');
  await login(p);
  await expect(grid(p)).toBeVisible();
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect(f.saves).toHaveLength(0); // aparelho novo: aplica a nuvem, não envia nada
  return { ctx, p, f };
}

test.beforeAll(async ({ browser }) => {
  // estado sintético válido: estado inicial do próprio app + 1 disciplina aprovada
  const ctx = await browser.newContext();
  const f: Fake = { remote: null, saves: [], failReads: 0, readDelayMs: 0 };
  await fakeSupabase(ctx, f);
  const p = await ctx.newPage();
  await p.goto('/');
  await login(p);
  await expect(grid(p)).toBeVisible();
  BASE = await readState(p);
  (BASE as { records: Record<string, { status: string }> }).records.EEL170.status = 'aprovada';
  await ctx.close();
});

test('alteração única: um envio, nuvem = aparelho, "Sincronizado" e nenhuma atividade depois', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  await edit(p);
  await expect(nuvem(p)).not.toHaveAttribute('aria-label', SYNCED); // pendente antes do envio
  await expect.poll(() => f.saves.length).toBe(1);
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect(same(remoteState(f), await readState(p))).toBe(true);
  const reads = f.reads;
  await p.waitForTimeout(3500); // sem alterações: nenhum envio/leitura adicional
  expect(f.saves).toHaveLength(1);
  expect(f.reads).toBe(reads);
  await ctx.close();
});

test('período e semestre: uma alteração, um envio com os dois, e o outro aparelho recebe o par', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  await p.goto('/#/config');
  const antes = (await readState(p)) as { settings: { currentPeriod: number; currentTerm: string; completedPeriods: number } };
  await p.getByRole('button', { name: 'Próximo semestre' }).tap();
  await expect.poll(() => f.saves.length).toBe(1);
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  const nas = (remoteState(f) as typeof antes).settings;
  expect(nas.currentPeriod).toBe(antes.settings.currentPeriod + 1);
  expect(nas.currentTerm).not.toBe(antes.settings.currentTerm);
  expect(nas.completedPeriods).toBe(antes.settings.completedPeriods);
  const mudou = (f.saves[0] as unknown as { p_changes: { p: string }[] }).p_changes.map((c) => c.p).filter((x) => x.startsWith('s/')).sort();
  expect(mudou).toEqual(['s/currentPeriod', 's/currentTerm']);
  const outro = await start(browser, { remote: f.remote });
  expect(same(await readState(outro.p), remoteState(f))).toBe(true);
  await p.waitForTimeout(2500);
  expect(f.saves).toHaveLength(1);
  await outro.ctx.close();
  await ctx.close();
});

test('RACE: alterações durante o save_state não são marcadas como sincronizadas e são enviadas em seguida', async ({ browser }) => {
  const { ctx, p, f } = await start(browser, { holdSaves: true });
  await edit(p); // A
  await expect.poll(() => f.held?.length ?? 0).toBe(1); // A em voo, resposta retida
  for (let i = 0; i < 3; i++) await edit(p); // B, C e D durante o envio (D ≠ A: alternar de volta ao que já foi enviado não gera envio)
  const local = await readState(p);
  f.holdSaves = false;
  f.held!.shift()!(); // confirma A (versão já antiga em relação ao aparelho)
  // a confirmação de A NÃO pode encerrar a sincronização: B/C seguem em um 2º envio (agrupados)
  await expect.poll(() => f.saves.length, { timeout: 8000 }).toBe(2);
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect(same(remoteState(f), local)).toBe(true);
  expect(same(await readState(p), local)).toBe(true); // nada local descartado
  await p.waitForTimeout(3000);
  expect(f.saves).toHaveLength(2);
  await ctx.close();
});

test('RACE: o indicador nunca mostra "Sincronizado" enquanto a nuvem difere do aparelho', async ({ browser }) => {
  const { ctx, p, f } = await start(browser, { holdSaves: true });
  await edit(p);
  await expect.poll(() => f.held?.length ?? 0).toBe(1);
  await edit(p);
  // registra cada rótulo do indicador junto com o estado local no momento
  await p.evaluate(() => {
    const w = window as unknown as { __labels: string[] };
    w.__labels = [];
    const el = document.querySelector('button[aria-label^="Nuvem:"]')!;
    new MutationObserver(() => w.__labels.push(el.getAttribute('aria-label')!)).observe(el, { attributes: true, attributeFilter: ['aria-label'] });
  });
  f.held!.shift()!(); // confirma só a 1ª versão; a 2ª também fica retida
  await expect.poll(() => f.held?.length ?? 0, { timeout: 8000 }).toBe(1);
  // entre as duas confirmações a nuvem tem a versão antiga: "Sincronizado" seria falso
  const labels = await p.evaluate(() => (window as unknown as { __labels: string[] }).__labels);
  expect(labels).not.toContain(SYNCED);
  expect(same(remoteState(f), await readState(p))).toBe(false);
  f.holdSaves = false;
  f.held!.shift()!();
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect(same(remoteState(f), await readState(p))).toBe(true);
  await ctx.close();
});

test('falha durante o salvamento: "Erro", alteração preservada, reenvio ao reconectar', async ({ browser }) => {
  const { ctx, p, f } = await start(browser, { failSaves: 1 });
  await edit(p);
  await expect(nuvem(p)).toHaveAttribute('aria-label', 'Nuvem: Erro de sincronização');
  const local = await readState(p);
  expect(same(remoteState(f), local)).toBe(false);
  await p.evaluate(() => window.dispatchEvent(new Event('online'))); // reconexão
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect(f.saves).toHaveLength(2);
  expect(same(remoteState(f), local)).toBe(true);
  await ctx.close();
});

test('offline → online: fica "Offline", envia ao reconectar', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  await ctx.setOffline(true);
  await edit(p);
  await expect(nuvem(p)).toHaveAttribute('aria-label', 'Nuvem: Offline — será enviado depois');
  await p.waitForTimeout(2500);
  expect(f.saves).toHaveLength(0);
  await ctx.setOffline(false);
  await p.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect(same(remoteState(f), await readState(p))).toBe(true);
  await ctx.close();
});

test('app fechado durante o envio (gravado na nuvem, resposta perdida): reabre sem falso conflito', async ({ browser }) => {
  const { ctx, p, f } = await start(browser, { dropAfterCommit: 1 });
  await edit(p);
  await expect.poll(() => f.remote?.revision).toBe(13); // a nuvem gravou…
  await expect(nuvem(p)).toHaveAttribute('aria-label', 'Nuvem: Erro de sincronização'); // …mas o app não soube
  const local = await readState(p);
  await p.close();
  const p2 = await ctx.newPage();
  await p2.goto('/');
  await expect(grid(p2)).toBeVisible();
  await expect(nuvem(p2)).toHaveAttribute('aria-label', SYNCED); // conteúdo idêntico: reconhece, sem diálogo
  await expect(p2.getByText('Conflito')).toHaveCount(0);
  expect(same(await readState(p2), local)).toBe(true);
  expect(f.saves).toHaveLength(1);
  await ctx.close();
});

test('reabertura com alterações pendentes (feitas offline): envia ao abrir', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  await ctx.setOffline(true);
  await edit(p);
  const local = await readState(p);
  await p.close();
  await ctx.setOffline(false);
  const p2 = await ctx.newPage();
  await p2.goto('/');
  await expect(nuvem(p2)).toHaveAttribute('aria-label', SYNCED);
  expect(f.saves).toHaveLength(1);
  expect(same(remoteState(f), local)).toBe(true);
  await ctx.close();
});

test('dois aparelhos: versão confirmada antiga → conflito explícito, nada sobrescrito', async ({ browser }) => {
  const { ctx, p, f } = await start(browser, { holdSaves: true });
  await edit(p);
  await expect.poll(() => f.held?.length ?? 0).toBe(1);
  // outro aparelho grava enquanto este envio está em voo
  const other = JSON.parse(JSON.stringify(BASE)) as { records: Record<string, { status: string }> };
  other.records.EEL170.status = 'cursando';
  f.remote = { state: other, revision: 13 };
  f.holdSaves = false;
  f.held!.shift()!(); // RPC responde conflito (base 12 ≠ 13)
  await expect(nuvem(p)).not.toHaveAttribute('aria-label', SYNCED);
  await p.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(nuvem(p)).toHaveAttribute('aria-label', 'Nuvem: Conflito — escolha uma versão');
  expect(same(remoteState(f), other)).toBe(true); // nuvem intacta
  expect((await readState(p)).records.EEL170.status).toBe('aprovada'); // aparelho intacto
  await ctx.close();
});

test('logout com alterações pendentes (mantendo os dados) → novo login na mesma conta envia', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  await ctx.setOffline(true);
  await edit(p);
  const local = await readState(p);
  await p.goto('/#/conta');
  await p.getByRole('button', { name: 'Sair', exact: true }).click();
  await p.getByRole('button', { name: 'Sair e manter neste aparelho' }).click();
  await expect(p.getByRole('button', { name: 'Entrar' })).toBeVisible();
  await ctx.setOffline(false);
  await login(p);
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect(f.saves).toHaveLength(1);
  expect(same(remoteState(f), local)).toBe(true);
  await ctx.close();
});

test('inatividade de 30 s após sincronizar: nenhuma requisição', async ({ browser }) => {
  test.setTimeout(90_000);
  const { ctx, p, f } = await start(browser);
  await edit(p);
  await expect.poll(() => f.saves.length).toBe(1);
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  let requests = 0;
  p.on('request', () => requests++);
  await p.waitForTimeout(30_000);
  expect(requests).toBe(0);
  await ctx.close();
});
