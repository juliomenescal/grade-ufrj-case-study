import { expect, test, type Browser, type Page } from '@playwright/test';
import { fakeSupabase, grid, loginAs, readMeta, readState, sessionFor, type Fake } from './fake-supabase';

/**
 * nenhum dado de uma conta chega à interface de outra, nem por um quadro. Duas contas SINTÉTICAS, Supabase FALSO.
 * A tem EEL170 aprovada (nota 9) e uma disciplina manual com nome marcado; B tem MAC118 aprovada.
 */
const A = { email: 'conta-a@e2e.test', uid: '00000000-0000-4000-8000-00000000000a' };
const B = { email: 'conta-b@e2e.test', uid: '00000000-0000-4000-8000-00000000000b' };
const MARK = 'SEGREDO DE A';
type St = { records: Record<string, { status: string; grade?: number; attempts: unknown[] }>; electives: Record<string, unknown>; customCourses: unknown[] };
const K = { state: 'grade-ufrj-cs:state', meta: 'grade-ufrj-cs:sync', copy: 'grade-ufrj-cs:confirmado', auth: 'grade-ufrj-cs:auth', stash: 'grade-ufrj-cs:pendencias:' };
let a: St;
let b: St;
const isA = (s: unknown) => JSON.stringify(s ?? '').includes(MARK);
const status = (p: Page) => p.locator('button[aria-label^="Nuvem:"]').first();
const SYNCED = 'Nuvem: Sincronizado';
const go = (p: Page, r: string) => p.evaluate((h) => (location.hash = `/${h}`), r);
const PAGES = ['grade', 'planejamento', 'eletivas', 'atividades', 'progresso', 'conta', 'config'];
const env = (state: unknown, extra: object) => JSON.stringify({ app: 'grade-ufrj-cs', schemaVersion: 1, savedAt: '2026-12-01T00:00:00Z', state, ...extra });
const meta = (o: object = {}) => JSON.stringify({ userId: A.uid, revision: 12, dirty: false, lastSyncedAt: '2026-12-01T00:00:00.000Z', ...o });

test.beforeAll(async ({ browser }) => {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  await fakeSupabase(ctx, { remote: null, saves: [], failReads: 0, readDelayMs: 0 });
  const p = await ctx.newPage();
  await p.goto('/');
  await loginAs(p, 'aluno@e2e.test');
  await expect(grid(p)).toBeVisible();
  const base = (await readState(p)) as St;
  a = JSON.parse(JSON.stringify(base));
  a.records.EEL170 = { status: 'aprovada', grade: 9, attempts: [] };
  a.customCourses.push({ code: 'ZZA100', name: MARK, credits: 4, hours: 60, recognized: true });
  a.records.ZZA100 = { status: 'aprovada', grade: 8, attempts: [] };
  a.electives.ZZA100 = { code: 'ZZA100', drawerId: 'livre-9', countsToward: 'livre' };
  b = JSON.parse(JSON.stringify(base));
  b.records.MAC118 = { status: 'aprovada', grade: 6, attempts: [] };
  await ctx.close();
});

/** vigia ligada antes do app: acusa qualquer dado de A que apareça no DOM (texto, atributos, elementos ocultos), mesmo por um instante */
const watch = () => {
  const w = window as unknown as { __leaks: string[]; __watch: boolean };
  w.__leaks = [];
  const look = () => {
    if (!sessionStorage.getItem('__vigia')) return;
    const h = document.documentElement.outerHTML;
    if (h.includes('SEGREDO DE A') || h.includes('ZZA100')) w.__leaks.push('disciplina manual');
    if (/data-code="EEL170"[^>]*Aprovada|EEL170[^"]*Aprovada/.test(h)) w.__leaks.push('EEL170 aprovada');
  };
  new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
};
const guard = (p: Page, on: boolean) => p.evaluate((v) => (v ? sessionStorage.setItem('__vigia', '1') : sessionStorage.removeItem('__vigia')), on);
const leaks = (p: Page) => p.evaluate(() => [...new Set((window as unknown as { __leaks: string[] }).__leaks)]);
/** o estado acadêmico que o contexto do React entrega aos componentes contém dados de A? */
const inMemory = (p: Page) =>
  p.evaluate(() => {
    const root = document.getElementById('root')!;
    const key = Object.keys(root).find((k) => k.startsWith('__reactContainer'))!;
    type F = { memoizedProps: unknown; memoizedState: unknown; child: F | null; sibling: F | null };
    // a árvore EM USO (o contêiner pode apontar para a anterior, que o React só guarda para comparar)
    const stack: Array<F | null> = [(root as unknown as Record<string, { stateNode: { current: F } }>)[key].stateNode.current];
    let contexts = 0;
    while (stack.length) {
      const f = stack.pop();
      if (!f) continue;
      const v = (f.memoizedProps as { value?: { state?: unknown } } | null)?.value;
      if (v?.state) {
        contexts++;
        if (JSON.stringify(v.state).includes('SEGREDO DE A')) return 'contexto';
      }
      stack.push(f.child, f.sibling);
    }
    return contexts ? 'limpo' : 'sem contexto';
  });

async function start(browser: Browser, o: { store?: Record<string, string>; as?: typeof A | null; fake?: Partial<Fake> } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  const f: Fake = {
    remote: null,
    saves: [],
    failReads: 0,
    readDelayMs: 0,
    accounts: { [A.email]: A.uid, [B.email]: B.uid },
    remotes: { [A.uid]: { state: a, revision: 12 }, [B.uid]: { state: b, revision: 40 } },
    ...o.fake,
  };
  await fakeSupabase(ctx, f);
  await ctx.addInitScript(watch);
  await ctx.addInitScript((kv) => {
    if (localStorage.getItem('__montado')) return;
    localStorage.setItem('__montado', '1');
    for (const [k, v] of Object.entries(kv)) localStorage.setItem(k, v);
  }, { ...(o.as ? { [K.auth]: JSON.stringify(sessionFor(o.as.uid, o.as.email)) } : {}), ...o.store });
  return { ctx, f, p: await ctx.newPage() };
}
async function enterA(browser: Browser, fake: Partial<Fake> = {}) {
  const s = await start(browser, { fake });
  await s.p.goto('/');
  await loginAs(s.p, A.email);
  await expect(grid(s.p)).toHaveAttribute('aria-label', /Aprovada/);
  await expect(status(s.p)).toHaveAttribute('aria-label', SYNCED);
  return s;
}
async function logout(p: Page) {
  await go(p, 'conta');
  await p.getByRole('button', { name: 'Sair', exact: true }).click();
  await p.getByRole('button', { name: 'Sair e manter neste aparelho' }).click();
  await expect(p.getByRole('button', { name: 'Entrar' })).toBeVisible();
}
async function clean(p: Page) {
  for (const r of PAGES) await go(p, r);
  await expect(p.getByRole('navigation')).toHaveCount(0); // nenhuma página acadêmica montada
  await expect(p.getByRole('button', { name: /Exportar/ })).toHaveCount(0);
  expect(await inMemory(p)).toBe('limpo');
  expect(await leaks(p)).toEqual([]);
}
const crossed = (f: Fake) => f.saves.filter((s) => s.owner !== s.uid || (s.uid === B.uid && isA(s.p_state)) || (s.uid === A.uid && !isA(s.p_state)));

test('A · sai de A, entra B com a nuvem lenta: nada de A na tela, na memória ou na exportação', async ({ browser }) => {
  const { ctx, f, p } = await enterA(browser);
  expect(await inMemory(p)).toBe('contexto'); // a sonda enxerga os dados quando eles estão lá
  await logout(p);
  expect(await inMemory(p)).toBe('limpo'); // já na tela de entrada
  await guard(p, true);
  f.holdReads = true;
  await loginAs(p, B.email);
  await expect.poll(() => f.heldReads?.length ?? 0).toBe(1);
  await expect(p.getByText('Carregando seus dados…')).toBeVisible();
  await clean(p);
  expect(isA(await readState(p))).toBe(true); // guardados neste aparelho, só não acessíveis
  await p.reload();
  await expect(p.getByText('Carregando seus dados…')).toBeVisible();
  await clean(p);
  f.holdReads = false;
  f.heldReads!.forEach((r) => r());
  await go(p, 'grade');
  await expect(p.locator('[data-code="MAC118"]')).toHaveAttribute('aria-label', /Aprovada/);
  await expect(status(p)).toHaveAttribute('aria-label', SYNCED);
  await go(p, 'eletivas');
  await expect(p.getByText('Gavetas da grade')).toBeVisible();
  expect(await inMemory(p)).toBe('limpo');
  expect(await leaks(p)).toEqual([]);
  expect(isA(await readState(p))).toBe(false);
  await p.waitForTimeout(2600);
  expect(f.saves).toHaveLength(0);
  // e A volta a ver tudo o que é dela
  await guard(p, false);
  await go(p, 'grade');
  await logout(p);
  await loginAs(p, A.email);
  await expect.poll(async () => isA(await readState(p))).toBe(true);
  await ctx.close();
});

for (const [name, reply] of [
  ['falha de rede', 'abort'],
  ['erro do serviço', [500, '{"message":"falha"}']],
  ['autenticação recusada', [401, '{"code":"PGRST301","message":"JWT expired"}']],
  ['autorização recusada', [403, '{"code":"42501","message":"negado"}']],
  ['resposta malformada', [200, '{}']],
  ['dados inválidos', [200, JSON.stringify([{ state: { schemaVersion: 1 }, revision: 1, updated_at: '' }])]],
] as const)
  test(`B · B sem cópia local e ${name}: mensagem, nova tentativa e nada de A, em várias aberturas; as pendências de A sobrevivem`, async ({ browser }) => {
    const { ctx, f, p } = await start(browser, { store: { [K.state]: env(a, { owner: A.uid, base: 12 }), [K.meta]: meta({ dirty: true }) }, as: B });
    let broken = true;
    await ctx.route('**/rpc/load_state', (r) => (!broken ? r.fallback() : reply === 'abort' ? r.abort() : r.fulfill({ status: reply[0], contentType: 'application/json', body: reply[1] })));
    await p.goto('/');
    await guard(p, true);
    const disk = await p.evaluate((k) => localStorage.getItem(k), K.state);
    for (let i = 0; i < 3; i++) {
      await p.reload();
      await expect(p.getByText('Não foi possível carregar seus dados')).toBeVisible();
      await expect(grid(p)).toHaveCount(0);
    }
    await clean(p);
    expect(await p.evaluate((k) => localStorage.getItem(k), K.state)).toBe(disk);
    expect(await readMeta(p)).toMatchObject({ userId: A.uid, dirty: true });
    broken = false;
    await go(p, 'grade');
    await p.getByRole('button', { name: 'Tentar novamente' }).click();
    await expect(p.locator('[data-code="MAC118"]')).toHaveAttribute('aria-label', /Aprovada/);
    expect(await leaks(p)).toEqual([]);
    expect(await p.evaluate((k) => localStorage.getItem(k), K.stash + A.uid)).toContain(MARK); // guardadas para A
    await guard(p, false);
    await logout(p);
    await loginAs(p, A.email);
    await expect.poll(() => f.saves.filter((s) => s.uid === A.uid).length).toBe(1); // e enviadas só quando A volta
    expect(crossed(f)).toEqual([]);
    await ctx.close();
  });

test('C · edição de A ainda não enviada, saída imediata e entrada de B: o envio agendado nunca sai como B', async ({ browser }) => {
  const { ctx, f, p } = await enterA(browser);
  await p.locator('[data-code="FIT112"]').click();
  await p.getByRole('radio', { name: 'Cursando' }).click();
  await p.keyboard.press('Escape');
  await logout(p); // antes dos 2 s do envio automático
  await guard(p, true);
  await loginAs(p, B.email);
  await expect(status(p)).toHaveAttribute('aria-label', SYNCED);
  await p.keyboard.press('Control+z'); // o desfazer de A não atravessa
  await p.waitForTimeout(3000);
  expect(await leaks(p)).toEqual([]);
  expect(f.saves).toHaveLength(0);
  expect(f.remotes![B.uid]!.revision).toBe(40);
  await guard(p, false);
  await logout(p);
  await loginAs(p, A.email);
  await expect.poll(() => f.saves.length).toBe(1);
  expect(f.saves[0]).toMatchObject({ uid: A.uid, p_base_revision: 12 });
  expect((f.saves[0].p_state as St).records.FIT112.status).toBe('cursando');
  await ctx.close();
});

test('C · trocas rápidas com respostas fora de ordem: vale só a última conta', async ({ browser }) => {
  const { ctx, f, p } = await enterA(browser);
  f.holdReads = true;
  for (const who of [B, A, B, A, B]) {
    if (await p.getByRole('button', { name: 'Entrar' }).count()) void 0;
    else if (await p.getByRole('navigation').count()) await logout(p);
    else {
      await expect(p.getByText('Está demorando mais que o normal')).toHaveCount(0);
      await p.evaluate((k) => localStorage.removeItem(k), K.auth); // sessão encerrada por fora (outra aba)
      await p.reload();
    }
    await loginAs(p, who.email);
    await p.waitForTimeout(150);
  }
  await guard(p, true);
  f.holdReads = false;
  for (const release of f.heldReads!.reverse()) release();
  await go(p, 'grade');
  await expect(p.locator('[data-code="MAC118"]')).toHaveAttribute('aria-label', /Aprovada/);
  await p.waitForTimeout(2600);
  expect(await leaks(p)).toEqual([]);
  expect((await readMeta(p)).userId).toBe(B.uid);
  expect(isA(await readState(p))).toBe(false);
  expect(crossed(f)).toEqual([]);
  await ctx.close();
});

test('C · duas abas: B entra na segunda; a primeira deixa de ter os dados de A', async ({ browser }) => {
  const { ctx, f, p } = await enterA(browser);
  const q = await ctx.newPage();
  await q.goto('/');
  await expect(status(q)).toHaveAttribute('aria-label', SYNCED);
  await logout(q);
  await expect(p.getByRole('button', { name: 'Entrar' })).toBeVisible();
  expect(await inMemory(p)).toBe('limpo');
  f.holdReads = true;
  await guard(p, true);
  await loginAs(q, B.email);
  await expect.poll(() => f.heldReads?.length ?? 0).toBeGreaterThan(0);
  await p.waitForTimeout(500);
  expect(await leaks(p)).toEqual([]);
  expect(await inMemory(p)).toBe('limpo');
  f.holdReads = false;
  f.heldReads!.forEach((r) => r());
  await expect(status(q)).toHaveAttribute('aria-label', SYNCED);
  await p.waitForTimeout(1000);
  expect(await leaks(p)).toEqual([]);
  expect(f.saves).toHaveLength(0);
  await ctx.close();
});

test('D · mesma conta: abre na hora com a nuvem parada, edita offline, reabre e envia ao voltar', async ({ browser }) => {
  const { ctx, f, p } = await start(browser, { store: { [K.state]: env(a, { owner: A.uid, base: 12 }), [K.meta]: meta() }, as: A, fake: { holdReads: true } });
  await p.goto('/');
  await expect(grid(p)).toHaveAttribute('aria-label', /Aprovada/);
  await p.locator('[data-code="FIT112"]').click();
  await p.getByRole('radio', { name: 'Cursando' }).click();
  await p.keyboard.press('Escape');
  await p.reload();
  await expect(p.locator('[data-code="FIT112"]')).toHaveAttribute('aria-label', /Cursando/);
  f.holdReads = false;
  f.heldReads!.forEach((r) => r());
  await p.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => f.saves.length).toBeGreaterThan(0);
  expect(f.saves[0]).toMatchObject({ uid: A.uid, p_base_revision: 12 });
  expect(crossed(f)).toEqual([]);
  await ctx.close();
});

test('D · versão muito antiga (sem dono no envelope): sai, entra na mesma conta e o envio continua funcionando', async ({ browser }) => {
  const { ctx, f, p } = await start(browser, { store: { [K.state]: env(a, {}), [K.meta]: meta() } }); // sem sessão: tela de entrada
  await p.goto('/');
  await loginAs(p, A.email);
  await expect(status(p)).toHaveAttribute('aria-label', SYNCED);
  await p.locator('[data-code="FIT112"]').click();
  await p.getByRole('radio', { name: 'Cursando' }).click();
  await expect.poll(() => f.saves.length).toBe(1);
  expect(f.saves[0]).toMatchObject({ uid: A.uid, p_base_revision: 12 });
  await ctx.close();
});

for (const choice of ['nuvem', 'dispositivo', 'conta sem dados'] as const)
  test(`D · dados sem dono neste aparelho (${choice}): não aparecem antes de se saber de quem são`, async ({ browser }) => {
    const { ctx, f, p } = await start(browser, { store: { [K.state]: env(a, {}) }, as: B, fake: choice === 'conta sem dados' ? { remotes: {} } : {} });
    f.holdReads = true;
    await p.goto('/');
    await guard(p, true);
    await expect.poll(() => f.heldReads?.length ?? 0).toBe(1);
    await clean(p);
    f.holdReads = false;
    f.heldReads!.forEach((r) => r());
    if (choice === 'conta sem dados') {
      // procedência incerta nunca vira desta conta sozinha; só depois de o usuário dizer que é dele
      await expect(p.getByText('De quem são os dados deste aparelho?')).toBeVisible();
      await clean(p);
      await p.waitForTimeout(2600);
      expect(f.saves).toHaveLength(0);
      await guard(p, false);
      await p.getByRole('button', { name: 'São meus', exact: true }).click();
      await expect.poll(() => f.saves.length).toBe(1);
      expect(f.saves[0]).toMatchObject({ uid: B.uid, p_base_revision: null });
      return ctx.close();
    }
    await expect(p.getByText('Versões diferentes encontradas')).toBeVisible();
    await clean(p);
    expect(f.saves).toHaveLength(0);
    if (choice === 'dispositivo') await guard(p, false);
    await p.getByRole('button', { name: choice === 'nuvem' ? 'Usar a versão da nuvem' : 'Manter este dispositivo' }).click();
    await go(p, 'grade');
    await expect(status(p)).toHaveAttribute('aria-label', SYNCED);
    expect(isA(await readState(p))).toBe(choice === 'dispositivo');
    expect(await leaks(p)).toEqual([]);
    if (choice === 'nuvem') {
      expect(f.saves).toHaveLength(0);
      expect(await p.evaluate(() => Object.entries(localStorage).some(([k, v]) => k.includes(':nao-verificado:') && v.includes('SEGREDO DE A')))).toBe(true); // nada foi jogado fora
    } else expect(f.saves).toMatchObject([{ uid: B.uid, p_base_revision: 40 }]);
    await ctx.close();
  });

test('21 · recuperação pendente de A e entrada de B: a cópia íntegra de A não aparece; B recebe os dados dela e o ilegível fica guardado', async ({ browser }) => {
  const { ctx, f, p } = await enterA(browser);
  await p.evaluate((k) => localStorage.setItem(k, '{broken'), K.state);
  f.failReads = 1;
  await p.reload();
  await expect(p.getByTestId('somente-leitura')).toBeVisible(); // A vê a própria cópia
  await expect(p.getByText('falha simulada')).toBeVisible();
  await go(p, 'conta');
  await p.getByRole('button', { name: 'Sair', exact: true }).click();
  await expect(p.getByRole('button', { name: /apagar/ })).toHaveCount(0);
  await p.getByRole('button', { name: 'Sair e manter neste aparelho' }).click();
  await guard(p, true);
  f.failReads = 1;
  await loginAs(p, B.email);
  await expect(p.getByText('Não foi possível carregar seus dados')).toBeVisible();
  await clean(p);
  await p.reload();
  await go(p, 'grade');
  await expect(p.locator('[data-code="MAC118"]')).toHaveAttribute('aria-label', /Aprovada/);
  expect(await leaks(p)).toEqual([]);
  expect(f.saves).toHaveLength(0);
  expect(await p.evaluate(() => Object.entries(localStorage).some(([k, v]) => k.includes(':corrompido:') && v === '{broken'))).toBe(true);
  await ctx.close();
});
