import { writeFileSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { EMAIL, UID, fakeSupabase, grid, login, readMeta, readState, sessionFor, type Fake } from './fake-supabase';

/** fronteiras: nada inválido substitui dado válido, quebra a tela ou chega à nuvem. Supabase FALSO, dados sintéticos. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const K = { state: 'grade-ufrj-cs:state', meta: 'grade-ufrj-cs:sync', auth: 'grade-ufrj-cs:auth' };
let BASE: Any;
const status = (p: Page) => p.locator('button[aria-label^="Nuvem:"]').first();
const SYNCED = 'Nuvem: Sincronizado';
const go = (p: Page, r: string) => p.evaluate((h) => (location.hash = `/${h}`), r);
const env = (state: unknown, extra: object = {}) => JSON.stringify({ app: 'grade-ufrj-cs', schemaVersion: 1, savedAt: '2026-12-01T00:00:00Z', state, ...extra });
const mut = (f: (s: Any) => void) => {
  const s = JSON.parse(JSON.stringify(BASE));
  f(s);
  return s;
};
const META = { userId: UID, revision: 10, dirty: false, lastSyncedAt: '2026-12-01T00:00:00.000Z' };

test.beforeAll(async ({ browser }) => {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  await fakeSupabase(ctx, { remote: null, saves: [], failReads: 0, readDelayMs: 0 });
  const p = await ctx.newPage();
  await p.goto('/');
  await login(p);
  await expect(grid(p)).toBeVisible();
  BASE = await readState(p);
  BASE.records.EEL170 = { status: 'aprovada', grade: 9, attempts: [] };
  await ctx.close();
});
async function device(browser: Browser, store: Record<string, string>, f: Partial<Fake> = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  const fake: Fake = { remote: { state: BASE, revision: 10 }, saves: [], failReads: 0, readDelayMs: 0, ...f };
  await fakeSupabase(ctx, fake);
  await ctx.addInitScript((kv) => {
    if (localStorage.getItem('__montado')) return;
    localStorage.setItem('__montado', '1');
    for (const [k, v] of Object.entries(kv)) localStorage.setItem(k, v);
  }, { [K.auth]: JSON.stringify(sessionFor(UID, EMAIL)), ...store });
  const p = await ctx.newPage();
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  return { ctx, f: fake, p, errors };
}
const healthy = (browser: Browser, f: Partial<Fake> = {}, m: object = {}) => device(browser, { [K.state]: env(BASE, { owner: UID, base: 10 }), [K.meta]: JSON.stringify({ ...META, ...m }) }, f);
const everything = (p: Page) => p.evaluate(() => JSON.stringify(Object.entries(localStorage).filter(([k]) => !/auth|device/.test(k)).sort()));
async function plan(p: Page) {
  await go(p, 'grade');
  await p.locator('[data-code="MAC118"]').click();
  await p.getByRole('radio', { name: 'Cursando' }).click();
  await p.keyboard.press('Escape');
}

test('E/F/G/H · importar arquivos inválidos: mensagem clara e NADA muda (dados, pendências, revisão, preferências, nuvem)', async ({ browser }, info) => {
  const { ctx, f, p, errors } = await healthy(browser, { failSaves: 99 });
  await p.goto('/');
  await expect(status(p)).toHaveAttribute('aria-label', SYNCED);
  await plan(p); // alteração pendente de envio
  await expect(status(p)).toHaveAttribute('aria-label', 'Nuvem: Erro de sincronização');
  await go(p, 'config');
  const before = await everything(p);
  const sent = f.saves.length;
  const alert = p.getByRole('alert');
  const files: Array<[string, string, RegExp]> = [
    ['tentativa nula', env(mut((s) => (s.records.EEL170.attempts = [null]))), /Tentativa acadêmica inválida: EEL170, tentativa 1/],
    ['versão negativa', env(mut((s) => (s.schemaVersion = -1))), /formato deste backup não é suportado/],
    ['versão futura', env(mut((s) => (s.schemaVersion = 9))), /mais nova/],
    ['período negativo', env(mut((s) => (s.settings.currentPeriod = -7))), /Período em andamento/],
    ['carga negativa', env(mut((s) => (s.settings.preferredLoad = -20))), /Carga desejada/],
    ['créditos negativos', env(mut((s) => s.customCourses.push({ code: 'ZZ1', name: 'x', credits: -4, hours: 60, recognized: true }))), /Créditos inválidos: ZZ1/],
    ['horas negativas', env(mut((s) => s.customCourses.push({ code: 'ZZ1', name: 'x', credits: 4, hours: -60, recognized: true }))), /Carga horária inválida: ZZ1/],
    ['nota impossível', env(mut((s) => (s.records.EEL170.grade = 11))), /Nota inválida: EEL170/],
    ['eletiva inexistente', env(mut((s) => (s.electives.NADA = { code: 'NADA', drawerId: 'livre-9', countsToward: 'livre' }))), /Eletiva desconhecida: NADA/],
    ['chave perigosa', env(BASE).replace('"records":{', '"records":{"__proto__":{"status":"aprovada","attempts":[]},'), /não permitido/],
    ['JSON truncado', env(BASE).slice(0, 500), /JSON válido/],
    ['parcial', env({ schemaVersion: 1, records: BASE.records }), /E mais/],
    ['arquivo enorme', ' '.repeat(4_000_001), /grande demais/],
  ];
  for (const [name, text, msg] of files) {
    const path = info.outputPath('backup.json');
    writeFileSync(path, text);
    await p.getByTestId('import-input').setInputFiles(path);
    await expect(alert, name).toContainText(msg);
    await expect(alert).toContainText('seus dados atuais continuam iguais');
    await expect(p.getByRole('dialog')).toHaveCount(0); // nem chega à confirmação
    expect(await everything(p), name).toBe(before);
  }
  expect(f.saves).toHaveLength(sent);
  expect(f.remote).toEqual({ state: BASE, revision: 10 });
  expect(errors).toEqual([]);
  // um backup válido do nome antigo do app limpa o aviso e segue para a confirmação
  const ok = info.outputPath('ok.json');
  writeFileSync(ok, JSON.stringify({ app: 'grade-ufrj-cs-legado', schemaVersion: 1, savedAt: '', state: mut((s) => (s.records.FIT112 = { status: 'reprovada', attempts: [{ term: '2024/1', result: 'reprovada' }] })) }));
  await p.getByTestId('import-input').setInputFiles(ok);
  await expect(alert).toHaveCount(0);
  await p.getByRole('button', { name: 'Substituir dados atuais' }).click();
  expect((await readState(p)).records.FIT112.status).toBe('reprovada');
  await ctx.close();
});

test('J · armazenamento local com estrutura inválida (antes quebrava a tela): recupera da nuvem, sem erro', async ({ browser }) => {
  const { ctx, f, p, errors } = await device(browser, { [K.state]: env(mut((s) => (s.records.EEL170.attempts = [null])), { owner: UID, base: 10 }), [K.meta]: JSON.stringify(META) }, { failReads: 1 });
  await p.goto('/#/progresso');
  await expect(p.getByText('Não foi possível carregar seus dados')).toBeVisible();
  await p.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(status(p)).toHaveAttribute('aria-label', SYNCED);
  expect((await readState(p)).records.EEL170.grade).toBe(9);
  expect(f.saves).toHaveLength(0);
  expect(errors).toEqual([]);
  await ctx.close();
});

test('J · nuvem com dados inválidos: aparelho saudável segue editando sem enviar; aparelho novo não abre grade vazia; a nuvem fica como está', async ({ browser }) => {
  const bad = mut((s) => (s.records.EEL170.attempts = [null]));
  const { ctx, f, p, errors } = await healthy(browser, { remote: { state: bad, revision: 11 } });
  await p.goto('/');
  await expect(status(p)).toHaveAttribute('aria-label', 'Nuvem: Erro de sincronização');
  await expect(grid(p)).toHaveAttribute('aria-label', /Aprovada/);
  await plan(p);
  await p.waitForTimeout(3000);
  expect((await readState(p)).records.MAC118.status).toBe('cursando');
  await go(p, 'conta');
  await expect(p.getByText(/Dados da nuvem inválidos/)).toBeVisible();
  expect(f.saves).toHaveLength(0);
  expect(f.remote).toEqual({ state: bad, revision: 11 });
  await ctx.close();
  const novo = await device(browser, {}, { remote: { state: bad, revision: 11 } });
  await novo.p.goto('/');
  await expect(novo.p.getByText('Não foi possível carregar seus dados')).toBeVisible();
  await expect(grid(novo.p)).toHaveCount(0);
  expect(await novo.p.evaluate((k) => localStorage.getItem(k), K.state)).toBeNull();
  expect(novo.f.saves).toHaveLength(0);
  expect([...errors, ...novo.errors]).toEqual([]);
  await novo.ctx.close();
});

test('J · valor fora do domínio que a própria tela permitia: abre, não envia, diz o que corrigir e volta ao normal', async ({ browser }) => {
  const old = mut((s) => (s.settings.preferredLoad = -20));
  const { ctx, f, p } = await device(browser, { [K.state]: env(old, { owner: UID }), [K.meta]: JSON.stringify({ ...META, dirty: true }) }, { remote: { state: old, revision: 10 } });
  await p.goto('/#/conta');
  await expect(p.getByText(/Carga desejada: use um número de 0 a 1000/)).toBeVisible();
  expect(f.saves).toHaveLength(0);
  await go(p, 'config');
  const load = p.getByLabel('Carga desejada');
  await load.fill('27');
  await expect(status(p)).toHaveAttribute('aria-label', SYNCED);
  expect(f.saves).toHaveLength(1);
  // e a tela não deixa mais entrar
  await p.getByLabel('Prazo máximo').fill('5000');
  await expect(p.getByText(/Alteração não aplicada/)).toBeVisible();
  expect((await readState(p)).settings.maxPeriods).toBe(BASE.settings.maxPeriods);
  await ctx.close();
});

for (const pending of [false, true])
  test(`III · aparelho saudável, nuvem inesperadamente vazia (${pending ? 'com' : 'sem'} alterações pendentes): segue editável, envio suspenso, nada recriado`, async ({ browser }) => {
    const { ctx, f, p } = await healthy(browser, { remote: null }, { dirty: pending });
    await p.goto('/');
    await expect(status(p)).toHaveAttribute('aria-label', 'Nuvem: Envio suspenso');
    await expect(p.getByText('o envio ficou suspenso')).toBeVisible();
    await expect(grid(p)).toHaveAttribute('aria-label', /Aprovada/);
    await plan(p);
    await p.waitForTimeout(2800);
    await expect(status(p)).toHaveAttribute('aria-label', 'Nuvem: Envio suspenso');
    await p.reload(); // sobrevive à reabertura, com a edição
    await expect(status(p)).toHaveAttribute('aria-label', 'Nuvem: Envio suspenso');
    await expect(p.locator('[data-code="MAC118"]')).toHaveAttribute('aria-label', /Cursando/);
    await go(p, 'conta');
    await expect(p.getByText('Você pode continuar usando e editando a grade')).toBeVisible();
    const reads = f.reads!;
    await p.getByRole('button', { name: 'Sincronizar agora' }).click();
    await expect.poll(() => f.reads).toBe(reads + 1);
    await expect(p.getByRole('button', { name: /recriar|sobrescrever|substituir/i })).toHaveCount(0);
    expect(f.saves).toHaveLength(0);
    expect(f.remote).toBeNull();
    f.remote = { state: BASE, revision: 10 }; // a nuvem volta: o que estava pendente segue, sobre a revisão certa
    await p.getByRole('button', { name: 'Sincronizar agora' }).click();
    // a pendência inicial deste cenário é do formato antigo, sem registro do que mudou: espera a confirmação
    if (pending) await p.getByRole('button', { name: 'Manter este dispositivo' }).click();
    await expect(status(p)).toHaveAttribute('aria-label', SYNCED);
    expect(f.saves).toMatchObject([{ p_base_revision: 10 }]);
    await ctx.close();
  });

test('III · conta nova (nunca sincronizada): o primeiro envio continua automático', async ({ browser }) => {
  const { ctx, f, p } = await device(browser, {}, { remote: null });
  await p.goto('/');
  await expect(grid(p)).toBeVisible();
  await plan(p);
  await expect.poll(() => f.saves.length).toBe(1);
  expect(f.saves[0].p_base_revision).toBeNull();
  await expect(status(p)).toHaveAttribute('aria-label', SYNCED);
  await ctx.close();
});

test('21 · backup inválido ou válido durante a recuperação: nada muda', async ({ browser }, info) => {
  const { ctx, f, p } = await healthy(browser);
  await p.goto('/');
  await expect(status(p)).toHaveAttribute('aria-label', SYNCED);
  await p.evaluate((k) => localStorage.setItem(k, '{broken'), K.state);
  f.failReads = 99;
  await p.reload();
  await expect(p.getByTestId('somente-leitura')).toBeVisible();
  await expect(p.getByText('falha simulada')).toBeVisible();
  await go(p, 'config');
  const before = await everything(p);
  for (const text of [env(mut((s) => (s.records.EEL170.attempts = [null]))), env(mut((s) => (s.records.MAC118.status = 'aprovada')))]) {
    const path = info.outputPath('b.json');
    writeFileSync(path, text);
    await p.getByTestId('import-input').setInputFiles(path);
    const go2 = p.getByRole('button', { name: 'Substituir dados atuais' });
    if (await go2.isVisible().catch(() => false)) await go2.click();
    await p.waitForTimeout(200);
    expect(await everything(p)).toBe(before);
  }
  expect((await readMeta(p)).dirty).toBe(false);
  expect(f.saves).toHaveLength(0);
  await ctx.close();
});
