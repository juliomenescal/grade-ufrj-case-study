import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { API, EMAIL, UID, fakeSupabase, grid, login, loginAs, readMeta, readState, sessionFor, type Fake } from './fake-supabase';

/**
 * recuperação persistente e integridade. Supabase FALSO, dados sintéticos. Regra comum a todos os grupos: um
 * estado provisório, ilegível ou não reconciliado nunca chega à nuvem nem substitui o que está no aparelho.
 */
test.describe.configure({ mode: 'default' });

type St = { records: Record<string, { status: string; grade?: number; attempts: unknown[] }>; settings: Record<string, unknown> };
const go = (p: Page, r: string) => p.evaluate((h) => (location.hash = `/${h}`), r);

/** aparelho sincronizado na revisão 10, com EEL170 aprovada (nota 9) */
async function synced(browser: Browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const f: Fake = { remote: null, saves: [], failReads: 0, readDelayMs: 0 };
  await fakeSupabase(ctx, f);
  const p = await ctx.newPage();
  await p.goto('/');
  await login(p);
  await expect(grid(p)).toBeVisible();
  const st = (await readState(p)) as St;
  st.records.EEL170 = { status: 'aprovada', grade: 9, attempts: [] };
  f.remote = { state: st, revision: 10 };
  await go(p, 'conta');
  await p.getByRole('button', { name: 'Sincronizar agora' }).click();
  await expect.poll(async () => ((await readState(p)) as St).records.EEL170.status).toBe('aprovada');
  await expect(p.locator('button[aria-label="Nuvem: Sincronizado"]').first()).toBeAttached();
  await go(p, 'grade');
  return { ctx, f, p, st };
}
const raw = (p: Page) => p.evaluate(() => localStorage.getItem('grade-ufrj-cs:state'));
const banner = (p: Page) => p.getByTestId('somente-leitura');
/** tenta marcar MAC118 como cursando pela interface; false se a grade não estiver disponível */
async function tryEdit(p: Page) {
  const tile = p.locator('[data-code="MAC118"]');
  if (!(await tile.isVisible().catch(() => false))) return false;
  await tile.click();
  await p.getByRole('radio', { name: 'Cursando' }).click();
  await p.keyboard.press('Escape');
  return true;
}

/** edição que PRECISA estar disponível */
async function edit(p: Page) {
  await expect(grid(p)).toBeVisible();
  expect(await tryEdit(p)).toBe(true);
}

const DAMAGE: Record<string, string | null> = {
  'JSON truncado': '{"app":"grade-ufrj-cs","schemaVersion":1,"state":{"records":{"EEL170":',
  'texto qualquer': '{broken',
  'estrutura inválida': JSON.stringify({ app: 'grade-ufrj-cs', schemaVersion: 1, state: { schemaVersion: 1, records: [] } }),
  'dados apagados (só a metadata restou)': null,
};
for (const [name, bad] of Object.entries(DAMAGE))
  for (const copy of [true, false])
    test(`A · ${name}, ${copy ? 'com' : 'sem'} cópia confiável: falha, três reaberturas e edição nunca tocam a nuvem`, async ({ browser }) => {
      const { ctx, f, p, st } = await synced(browser);
      const before = JSON.stringify(f.remote);
      await p.evaluate(
        ([v, keep]) => {
          if (!keep) localStorage.removeItem('grade-ufrj-cs:confirmado');
          if (v === null) localStorage.removeItem('grade-ufrj-cs:state');
          else localStorage.setItem('grade-ufrj-cs:state', v as string);
        },
        [bad, copy] as const,
      );
      f.failReads = 1;
      await p.reload();
      await p.waitForTimeout(400);
      f.holdReads = true;
      for (let i = 0; i < 3; i++) {
        await p.reload();
        await p.waitForTimeout(400);
        await tryEdit(p);
        expect(await raw(p)).toBe(bad); // o que estava no aparelho continua lá: é a marca da recuperação
      }
      f.holdReads = false;
      f.heldReads!.forEach((r) => r());
      await p.waitForTimeout(3500); // além do atraso do envio automático
      expect(f.saves.map((s) => [s.p_base_revision, (s.p_state as St).records.EEL170])).toEqual([]); // nenhuma gravação
      expect(JSON.stringify(f.remote)).toBe(before);
      await expect(grid(p)).toBeVisible();
      await expect(banner(p)).toHaveCount(0);
      expect(((await readState(p)) as St).records.EEL170).toEqual(st.records.EEL170);
      // de volta ao normal: uma edição legítima é enviada sobre a revisão 10
      await edit(p);
      await expect.poll(() => f.saves.length).toBe(1);
      expect(f.saves[0]).toMatchObject({ uid: UID, p_base_revision: 10 });
      expect((f.remote!.state as St).records.EEL170.grade).toBe(9);
      await ctx.close();
    });

// ───────────── aparelho montado direto no armazenamento (inclusive como versões anteriores o deixariam) ─────────────
const K = { state: 'grade-ufrj-cs:state', meta: 'grade-ufrj-cs:sync', copy: 'grade-ufrj-cs:confirmado', auth: 'grade-ufrj-cs:auth' };
let BASE: St;
test.beforeAll(async ({ browser }) => {
  const { ctx, st } = await synced(browser);
  BASE = st;
  await ctx.close();
});
const clone = (mut?: (s: St) => void) => {
  const s = JSON.parse(JSON.stringify(BASE)) as St;
  mut?.(s);
  return s;
};
const empty = () =>
  clone((s) => {
    for (const r of Object.values(s.records)) Object.assign(r, { status: 'pendente', grade: undefined, attempts: [] });
  });
const env = (state: unknown, extra: object = { owner: UID }) => JSON.stringify({ app: 'grade-ufrj-cs', schemaVersion: 1, savedAt: '2026-12-01T00:00:00Z', state, ...extra });
const META = { userId: UID, revision: 10, dirty: false, lastSyncedAt: '2026-12-01T00:00:00.000Z' };
async function device(browser: Browser, store: Record<string, string>, f: Partial<Fake> = {}, session: object = sessionFor(UID, EMAIL)) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  const fake: Fake = { remote: { state: clone(), revision: 10 }, saves: [], failReads: 0, readDelayMs: 0, ...f };
  await fakeSupabase(ctx, fake);
  await ctx.addInitScript((kv) => {
    if (localStorage.getItem('__montado')) return;
    localStorage.setItem('__montado', '1');
    for (const [k, v] of Object.entries(kv)) localStorage.setItem(k, v);
  }, { [K.auth]: JSON.stringify(session), ...store });
  return { ctx, f: fake, p: await ctx.newPage() };
}
/** gravações em `key` falham enquanto window.__cota estiver ligado (vale também nas próximas aberturas) */
const failWrites = (ctx: BrowserContext, key: string) =>
  ctx.addInitScript((k) => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, v) {
      if (key === k && sessionStorage.getItem('__cota')) throw new DOMException('cota simulada', 'QuotaExceededError');
      set.call(this, key, v);
    };
  }, key);
const quota = (p: Page, on: boolean) => p.evaluate((v) => (v ? sessionStorage.setItem('__cota', '1') : sessionStorage.removeItem('__cota')), on);
const noScreen = (p: Page) => expect(p.getByText('Não foi possível carregar seus dados')).toBeVisible();
const retry = (p: Page) => p.getByRole('button', { name: 'Tentar novamente' }).click();
const status = (p: Page) => p.locator('button[aria-label^="Nuvem:"]').first();
const SYNCED = 'Nuvem: Sincronizado';

test('B · recarregar e fechar no meio, três falhas seguidas e recuperação no fim', async ({ browser }) => {
  const { ctx, f, p } = await device(browser, { [K.state]: '{broken', [K.meta]: JSON.stringify(META) }, { failReads: 3 });
  await p.goto('/');
  await noScreen(p);
  await expect(p.getByText('as alterações permanecem bloqueadas')).toBeVisible();
  await retry(p);
  await expect.poll(() => f.reads).toBe(2);
  await noScreen(p);
  await p.reload();
  await expect.poll(() => f.reads).toBe(3);
  await noScreen(p);
  f.holdReads = true;
  await retry(p);
  await expect(p.getByText('Recuperando sua grade da nuvem…')).toBeVisible();
  await p.close(); // fechado com a leitura em andamento
  f.holdReads = false;
  const q = await ctx.newPage();
  await q.goto('/');
  await expect(status(q)).toHaveAttribute('aria-label', SYNCED);
  expect(((await readState(q)) as St).records.EEL170.grade).toBe(9);
  expect(await q.evaluate((k) => Object.keys(localStorage).filter((x) => x.startsWith(`${k}:corrompido:`)).map((x) => localStorage.getItem(x)), K.state)).toEqual(['{broken']); // uma cópia só
  expect(f.saves).toHaveLength(0);
  await ctx.close();
});

test('B · sem espaço para gravar os dados recuperados: continua pendente, nada substituído; depois conclui', async ({ browser }) => {
  const { ctx, f, p } = await device(browser, { [K.state]: '{broken', [K.meta]: JSON.stringify(META) }, { failReads: 1 });
  await failWrites(ctx, K.state);
  await p.goto('/');
  await noScreen(p);
  await quota(p, true);
  await retry(p);
  await expect(p.getByText('Não foi possível gravar os dados recuperados')).toBeVisible();
  expect(await raw(p)).toBe('{broken');
  expect(await readMeta(p)).toEqual(META);
  await quota(p, false);
  await retry(p);
  await expect(status(p)).toHaveAttribute('aria-label', SYNCED);
  expect(f.saves).toHaveLength(0);
  await ctx.close();
});

test('B · interrompido entre os dados e a metadata: na reabertura nada se perde nem vira conflito', async ({ browser }) => {
  const { ctx, f, p } = await device(browser, { [K.state]: '{broken', [K.meta]: JSON.stringify({ ...META, revision: 7 }) }, { failReads: 1 });
  await failWrites(ctx, K.meta);
  await p.goto('/');
  await noScreen(p);
  await quota(p, true);
  await retry(p);
  await expect(grid(p)).toBeVisible();
  expect((await readMeta(p)).revision).toBe(7); // a metadata ficou para trás
  await p.close();
  const q = await ctx.newPage(); // sessionStorage novo: gravações normais
  await q.goto('/');
  await expect(status(q)).toHaveAttribute('aria-label', SYNCED);
  await expect(q.getByText('Versões diferentes encontradas')).toHaveCount(0);
  expect((f.remote!.state as St).records.EEL170.grade).toBe(9);
  for (const s of f.saves) expect((s.p_state as St).records.EEL170.grade).toBe(9);
  await ctx.close();
});

for (const [name, meta] of [
  ['ausente', undefined],
  ['ilegível', '{nada'],
] as const)
  test(`B · metadata ${name} + dados ilegíveis: conservador, espera a nuvem`, async ({ browser }) => {
    const { ctx, f, p } = await device(browser, { [K.state]: '{broken', ...(meta ? { [K.meta]: meta } : {}) }, { failReads: 2 });
    await p.goto('/');
    await noScreen(p);
    await p.reload();
    await noScreen(p);
    await retry(p);
    await expect(status(p)).toHaveAttribute('aria-label', SYNCED);
    expect(((await readState(p)) as St).records.EEL170.grade).toBe(9);
    expect(f.saves).toHaveLength(0);
    await ctx.close();
  });

test('C · offline normal: edita, fecha, reabre e continua editando sem conexão; envia tudo ao voltar', async ({ browser }) => {
  const { ctx, f, p } = await device(browser, { [K.state]: env(clone(), { owner: UID, base: 10 }), [K.meta]: JSON.stringify(META) });
  let down = true;
  await ctx.route(`${API}/**`, (r) => (down ? r.abort('internetdisconnected') : r.fallback()));
  await p.goto('/');
  await edit(p);
  await expect.poll(async () => (await readMeta(p)).dirty).toBe(true);
  await p.close();
  const q = await ctx.newPage();
  await q.goto('/');
  await expect(q.locator('[data-code="MAC118"]')).toHaveAttribute('aria-label', /Cursando/);
  await expect(banner(q)).toHaveCount(0);
  await q.locator('[data-code="FIT112"]').click();
  await q.getByRole('radio', { name: 'Cursando' }).click();
  await q.keyboard.press('Escape');
  expect(f.saves).toHaveLength(0);
  down = false;
  await q.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(status(q)).toHaveAttribute('aria-label', SYNCED);
  const r = (f.remote!.state as St).records;
  expect([r.MAC118.status, r.FIT112.status, r.EEL170.grade]).toEqual(['cursando', 'cursando', 9]);
  expect(f.saves[0].p_base_revision).toBe(10);
  await ctx.close();
});

test('C · app fechado entre a metadata nova e os dados velhos: conflito explícito, nunca envio por cima', async ({ browser }) => {
  // a nuvem está na 11 (alterada em outro aparelho); aqui a metadata já diz 11, mas os dados ainda são os da 10
  const other = clone((s) => void (s.records.FIT112 = { status: 'aprovada', grade: 8, attempts: [] }));
  const { ctx, f, p } = await device(browser, { [K.state]: env(clone(), { owner: UID, base: 10 }), [K.meta]: JSON.stringify({ ...META, revision: 11 }) }, { remote: { state: other, revision: 11 }, holdReads: true });
  await p.goto('/');
  await edit(p);
  f.holdReads = false;
  f.heldReads!.forEach((r) => r());
  await expect(p.getByText('Versões diferentes encontradas')).toBeVisible();
  await p.waitForTimeout(2500);
  expect(f.saves).toHaveLength(0);
  expect((f.remote!.state as St).records.FIT112.grade).toBe(8);
  await ctx.close();
});

test('D · conectividade oscilando e cliques repetidos: uma leitura por vez, nenhum envio, recuperação única', async ({ browser }) => {
  const { ctx, f, p } = await device(browser, { [K.state]: '{broken', [K.meta]: JSON.stringify({ ...META, dirty: true }) }, { failReads: 1 });
  await p.goto('/');
  await noScreen(p);
  f.holdReads = true;
  await retry(p);
  await expect.poll(() => f.heldReads?.length ?? 0).toBe(1);
  await p.evaluate(() => {
    for (let i = 0; i < 10; i++) {
      window.dispatchEvent(new Event(i % 2 ? 'online' : 'offline'));
      document.dispatchEvent(new Event('visibilitychange'));
    }
  });
  await p.waitForTimeout(2600); // metadata dizia "pendente": nem assim um envio é agendado
  expect(f.heldReads).toHaveLength(1);
  f.holdReads = false;
  f.heldReads!.forEach((r) => r());
  await expect(grid(p)).toBeVisible();
  await expect(p.getByText('guardado em uma cópia')).toBeVisible();
  await p.waitForTimeout(2600);
  expect(f.saves).toHaveLength(0);
  await ctx.close();
});

test('D · duas abas recuperando: a leitura atrasada de uma não desfaz o que a outra já recuperou e enviou', async ({ browser }) => {
  const { ctx, f, p } = await device(browser, { [K.state]: '{broken', [K.meta]: JSON.stringify(META) });
  // a primeira leitura desta aba é a revisão 10 e só chega depois de a outra aba avançar para a 11
  let late = () => {};
  const wait = new Promise<void>((r) => (late = r));
  let asked = false;
  await p.route(
    '**/rpc/load_state',
    async (r) => {
      asked = true;
      await wait;
      await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ state: clone(), revision: 10, schema_version: 1, updated_at: '2026-12-01T00:00:00Z' }]) });
    },
    { times: 1 },
  );
  await p.goto('/');
  await expect.poll(() => asked).toBe(true);
  const q = await ctx.newPage();
  await q.goto('/');
  await expect(status(q)).toHaveAttribute('aria-label', SYNCED);
  await tryEdit(q);
  await expect.poll(() => f.saves.length).toBe(1);
  await expect(status(q)).toHaveAttribute('aria-label', SYNCED);
  late();
  await expect(grid(p)).toBeVisible();
  await p.waitForTimeout(2600);
  expect(((await readState(q)) as St).records.MAC118.status).toBe('cursando');
  expect((f.remote!.state as St).records.MAC118.status).toBe('cursando');
  expect((f.remote!.state as St).records.EEL170.grade).toBe(9);
  await ctx.close();
});

for (const always of [false, true])
  test(`D · leitura com revisão mais antiga que a dos dados ${always ? '(sempre): conflito explícito' : '(uma resposta atrasada): lê de novo e segue'}`, async ({ browser }) => {
    const now = clone((s) => void (s.records.MAC118.status = 'cursando'));
    const { ctx, f, p } = await device(browser, { [K.state]: env(now, { owner: UID, base: 11 }), [K.meta]: JSON.stringify({ ...META, revision: 11 }) }, { remote: { state: now, revision: 11 } });
    let reads = 0;
    await p.route('**/rpc/load_state', (r) => (++reads === 1 || always ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ state: clone(), revision: 10, schema_version: 1, updated_at: '2026-12-01T00:00:00Z' }]) }) : r.fallback()));
    await p.goto('/');
    if (always) await expect(p.getByText('Versões diferentes encontradas')).toBeVisible();
    else await expect(status(p)).toHaveAttribute('aria-label', SYNCED);
    await p.waitForTimeout(1500);
    expect(reads).toBe(2); // uma releitura, sem laço
    expect(((await readState(p)) as St).records.MAC118.status).toBe('cursando');
    expect(f.saves).toHaveLength(0);
    await ctx.close();
  });

test('D · sessão vencida durante a recuperação: renova e conclui; sem rede para renovar, explica e aceita nova tentativa', async ({ browser }) => {
  const { ctx, f, p } = await device(browser, { [K.state]: '{broken', [K.meta]: JSON.stringify(META) }, {}, sessionFor(UID, EMAIL, -60));
  let down = true;
  await ctx.route('**/auth/v1/token**', (r) => (down ? r.abort() : r.fallback()));
  await p.goto('/');
  await expect(p.getByRole('button', { name: 'Tentar novamente' })).toBeVisible({ timeout: 45_000 });
  expect(await raw(p)).toBe('{broken');
  down = false;
  await retry(p);
  await expect(status(p)).toHaveAttribute('aria-label', SYNCED, { timeout: 45_000 });
  expect(((await readState(p)) as St).records.EEL170.grade).toBe(9);
  expect(f.saves).toHaveLength(0);
  await ctx.close();
});

test('E · conta nova: só a lista vazia de uma leitura bem-sucedida libera a grade', async ({ browser }) => {
  const { ctx, f, p } = await device(browser, {}, { remote: null, failReads: 1 });
  await p.goto('/');
  await noScreen(p);
  await expect(p.getByText('as alterações permanecem bloqueadas')).toHaveCount(0); // aparelho novo não fala em recuperação
  expect(await raw(p)).toBeNull(); // nenhuma grade provisória gravada
  await retry(p);
  await expect(grid(p)).toBeVisible();
  await p.reload(); // e continua utilizável, mesmo com a nuvem fora
  await edit(p);
  await expect.poll(() => f.saves.length).toBe(1);
  expect(f.saves[0].p_base_revision).toBeNull();
  await ctx.close();
});

for (const [name, body, code] of [
  ['corpo nulo', 'null', 200],
  ['objeto no lugar da lista', '{}', 200],
  ['linha sem estado', '[{"revision":3}]', 200],
  ['linha nula', '[null]', 200],
  ['página HTML', '<html></html>', 200],
  ['403', '{"code":"42501","message":"negado"}', 403],
] as const)
  test(`E · resposta estranha (${name}) nunca vale como "conta sem dados"`, async ({ browser }) => {
    const { ctx, f, p } = await device(browser, { [K.meta]: JSON.stringify(META) });
    await p.route('**/rpc/load_state', (r) => r.fulfill({ status: code, contentType: 'application/json', body }));
    await p.goto('/');
    await noScreen(p);
    await p.reload();
    await noScreen(p);
    expect(await raw(p)).toBeNull();
    expect(f.saves).toHaveLength(0);
    await ctx.close();
  });

test('E · nuvem sem resposta: explica a demora, desiste sozinha e aceita nova tentativa', async ({ browser }) => {
  const { ctx, f, p } = await device(browser, { [K.meta]: JSON.stringify(META) }, { holdReads: true });
  await p.clock.install();
  await p.goto('/');
  await expect.poll(() => f.heldReads?.length ?? 0).toBe(1);
  await p.clock.runFor(11_000);
  await expect(p.getByText('Está demorando mais que o normal')).toBeVisible();
  await p.clock.runFor(10_000);
  await expect(p.getByText('A nuvem demorou demais para responder')).toBeVisible();
  f.holdReads = false;
  await retry(p);
  await expect(grid(p)).toBeVisible();
  expect(f.saves).toHaveLength(0);
  await ctx.close();
});

// decisão operacional: nuvem "vazia" + prova de sincronização anterior = inconsistência, nunca conta nova
for (const [name, local] of [
  ['dados ilegíveis', '{broken'],
  ['dados apagados', null],
] as const)
  for (const copy of [true, false])
    test(`E · nuvem vazia em aparelho que já sincronizou (${name}, ${copy ? 'com' : 'sem'} cópia): bloqueado, tudo preservado, sem opção de recomeçar`, async ({ browser }) => {
      const { ctx, f, p } = await synced(browser);
      const cloud = f.remote;
      await p.evaluate(
        ([v, keep]) => {
          if (!keep) localStorage.removeItem('grade-ufrj-cs:confirmado');
          if (v === null) localStorage.removeItem('grade-ufrj-cs:state');
          else localStorage.setItem('grade-ufrj-cs:state', v);
        },
        [local, copy] as const,
      );
      f.remote = null; // leitura bem-sucedida, lista vazia
      const all = () => p.evaluate(() => JSON.stringify(Object.entries(localStorage).filter(([k]) => !/auth|theme|device/.test(k)).sort()));
      const says = p.getByText('É uma inconsistência, não a confirmação de uma perda');
      await p.reload();
      await expect(says).toBeVisible();
      const kept = await all();
      for (let i = 0; i < 3; i++) {
        const reads = f.reads!;
        await retry(p);
        await expect.poll(() => f.reads).toBeGreaterThan(reads);
        await expect(says).toBeVisible();
        await p.reload();
        await expect(says).toBeVisible();
      }
      if (copy) {
        await expect(grid(p)).toHaveAttribute('aria-label', /Aprovada/);
        await tryEdit(p);
        await go(p, 'config');
        await expect(p.getByRole('button', { name: 'Importar backup' })).toBeDisabled();
        await expect(p.getByRole('button', { name: 'Restaurar BOA…' })).toBeDisabled();
        await go(p, 'conta');
        await p.getByRole('button', { name: 'Sair', exact: true }).click();
        await expect(p.getByRole('button', { name: 'Sair e manter neste aparelho' })).toBeVisible();
        await expect(p.getByText('os dados deste aparelho serão mantidos')).toBeVisible();
        await p.keyboard.press('Escape');
      } else {
        await expect(grid(p)).toHaveCount(0);
        await expect(p.getByRole('button')).toHaveText(['Tentar novamente', 'Sair']);
      }
      await expect(p.getByRole('button', { name: /apagar|recome|reinici|manter este dispositivo/i })).toHaveCount(0);
      await p.waitForTimeout(2600);
      expect(await all()).toBe(kept);
      expect(f.saves).toHaveLength(0);
      expect(f.remote).toBeNull();
      // a nuvem volta a entregar os dados: recupera normalmente
      f.remote = cloud;
      await go(p, 'grade');
      await retry(p);
      await expect(status(p)).toHaveAttribute('aria-label', SYNCED);
      expect(((await readState(p)) as St).records.EEL170.grade).toBe(9);
      expect(f.saves).toHaveLength(0);
      await ctx.close();
    });

test('F · somente leitura: mostra a cópia, bloqueia todos os caminhos de alteração e volta ao normal', async ({ browser }, info) => {
  const { ctx, f, p } = await synced(browser);
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.evaluate(() => localStorage.setItem('grade-ufrj-cs:state', '{broken'));
  f.failReads = 99;
  await p.reload();
  await expect(banner(p)).toContainText('alterações estão bloqueadas');
  await expect(grid(p)).toHaveAttribute('aria-label', /Aprovada/); // a cópia, não uma grade vazia
  const kept = await raw(p);
  const meta = await readMeta(p);

  await tryEdit(p); // detalhes da disciplina
  await expect(p.getByText('Alterações bloqueadas enquanto recuperamos sua grade.').first()).toBeVisible();
  await p.keyboard.press('Control+z');
  await go(p, 'eletivas');
  await p.getByRole('button', { name: 'Planejar', exact: true }).first().click();
  await go(p, 'planejamento');
  await go(p, 'config');
  await p.locator('input[type=number]').nth(2).fill('9');
  const file = info.outputPath('b.json');
  (await import('node:fs')).writeFileSync(file, env(empty(), {}));
  await p.getByTestId('import-input').setInputFiles(file);
  await p.getByRole('button', { name: 'Substituir dados atuais' }).click();
  await expect(p.getByRole('button', { name: 'Importar backup' })).toBeDisabled();
  await expect(p.getByRole('button', { name: 'Restaurar BOA…' })).toBeDisabled();
  await p.getByRole('radio', { name: 'Escuro' }).click(); // aparência continua livre
  await expect(p.locator('html')).toHaveClass(/dark/);
  for (const r of ['grade', 'planejamento', 'eletivas', 'atividades', 'progresso', 'conta', 'config']) {
    await go(p, r);
    await expect(banner(p)).toBeVisible();
  }
  await go(p, 'grade');
  await p.getByRole('tab', { name: 'Por período' }).click();
  await p.getByRole('tab', { name: 'Grade original' }).click();
  await expect(grid(p)).toHaveAttribute('aria-label', /Aprovada/);
  await expect(p.locator('[data-code="MAC118"]')).toHaveAttribute('aria-label', /Pendente/);
  await p.waitForTimeout(2600);
  expect(await raw(p)).toBe(kept);
  expect(await readMeta(p)).toEqual(meta);
  expect(f.saves).toHaveLength(0);

  await p.reload();
  await expect(banner(p)).toBeVisible(); // a recuperação não é esquecida
  await expect(p.locator('html')).toHaveClass(/dark/); // nem o tema
  await expect(banner(p)).toContainText('falha simulada'); // a tentativa da abertura já terminou
  f.failReads = 0;
  await banner(p).getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(banner(p)).toHaveCount(0);
  await edit(p);
  await expect.poll(() => f.saves.length).toBe(1);
  expect((f.remote!.state as St).records).toMatchObject({ EEL170: { grade: 9 }, MAC118: { status: 'cursando' } });
  expect(errors).toEqual([]);
  await ctx.close();
});

test('F · cópia alterada ou de outra conta nunca é exibida; sair a retira da tela', async ({ browser }) => {
  const { ctx, f, p } = await synced(browser);
  const good = await p.evaluate((k) => localStorage.getItem(k)!, K.copy);
  f.failReads = 99;
  for (const bad of [good.replace('aprovada', 'cursando'), good.slice(0, -40), good.replace(UID, UID.replace('e2', 'e3'))]) {
    await p.evaluate(([k, v]) => (localStorage.setItem('grade-ufrj-cs:state', '{broken'), localStorage.setItem(k, v)), [K.copy, bad]);
    await p.reload();
    await noScreen(p);
    await expect(grid(p)).toHaveCount(0);
  }
  await p.evaluate(([k, v]) => localStorage.setItem(k, v), [K.copy, good]);
  await p.reload();
  await expect(banner(p)).toBeVisible();
  await go(p, 'conta');
  await p.getByRole('button', { name: 'Sair', exact: true }).click();
  await p.getByRole('button', { name: 'Sair e manter neste aparelho' }).click();
  await expect(p.getByRole('button', { name: 'Entrar' })).toBeVisible();
  await loginAs(p, EMAIL);
  await expect(banner(p)).toBeVisible(); // a mesma conta volta a ver a cópia dela (outra conta: isolamento.spec)
  expect(f.saves).toHaveLength(0);
  await ctx.close();
});

test('G · versão anterior, sincronizada: abre editável sem esperar a nuvem', async ({ browser }) => {
  const { ctx, f, p } = await device(browser, { [K.state]: env(clone()), [K.meta]: JSON.stringify(META) }, { holdReads: true });
  await p.goto('/');
  await edit(p);
  f.holdReads = false;
  await expect.poll(() => f.heldReads!.length).toBe(1);
  f.heldReads!.forEach((r) => r());
  await expect(status(p)).toHaveAttribute('aria-label', SYNCED);
  expect(f.saves.map((s) => s.p_base_revision)).toEqual([10]);
  await ctx.close();
});

test('G · versão anterior com alterações offline pendentes: preservadas, e enviadas depois da confirmação', async ({ browser }) => {
  const mine = clone((s) => void (s.records.MAC118.status = 'cursando'));
  const { ctx, f, p } = await device(browser, { [K.state]: env(mine), [K.meta]: JSON.stringify({ ...META, dirty: true }) });
  await p.goto('/');
  await expect(p.getByRole('dialog')).toContainText('acrescenta ou atualiza na nuvem: MAC118');
  expect(f.saves).toEqual([]); // sem registro do que mudou, nada sai sozinho
  await p.getByRole('button', { name: 'Manter este dispositivo' }).click();
  await expect(status(p)).toHaveAttribute('aria-label', SYNCED);
  expect(f.saves).toHaveLength(1);
  expect((f.remote!.state as St).records).toMatchObject({ EEL170: { grade: 9 }, MAC118: { status: 'cursando' } });
  await ctx.close();
});

for (const edited of [false, true])
  test(`G · aparelho já afetado pela versão anterior (grade vazia ${edited ? 'com uma edição' : 'intacta'}): não edita nem envia; volta da nuvem`, async ({ browser }) => {
    const ghost = empty();
    if (edited) ghost.records.MAC118.status = 'cursando'; // estado parcial, mas não vazio
    const { ctx, f, p } = await device(
      browser,
      { [K.state]: env(ghost), [`${K.state}:corrompido:${Date.parse('2026-12-10')}`]: '{broken', [K.meta]: JSON.stringify({ ...META, dirty: edited }) },
      { failReads: 1 },
    );
    await p.goto('/');
    await noScreen(p);
    await p.reload();
    await expect(status(p)).toHaveAttribute('aria-label', SYNCED);
    await p.waitForTimeout(2600);
    expect(((await readState(p)) as St).records.EEL170.grade).toBe(9);
    expect(f.saves).toHaveLength(0);
    expect(await p.evaluate((k) => Object.keys(localStorage).some((x) => x.startsWith(`${k}:nao-verificado:`)), K.state)).toBe(true); // o que havia foi guardado
    await ctx.close();
  });

test('G · cópia ilegível antiga, já resolvida por uma sincronização posterior: não bloqueia ninguém', async ({ browser }) => {
  const { ctx, f, p } = await device(browser, { [K.state]: env(clone()), [`${K.state}:corrompido:${Date.parse('2026-11-01')}`]: '{broken', [K.meta]: JSON.stringify(META) }, { failReads: 99 });
  await p.goto('/');
  await edit(p);
  await expect.poll(async () => (await readMeta(p)).dirty).toBe(true);
  expect(f.saves).toHaveLength(0);
  await ctx.close();
});
