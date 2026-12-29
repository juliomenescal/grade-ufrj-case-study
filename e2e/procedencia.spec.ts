import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { fakeSupabase, grid, loginAs, readMeta, readState, sessionFor, type Fake } from './fake-supabase';

/**
 * identidade, procedência e autorização valem no instante de cada operação, nunca por terem valido antes.
 * Contas SINTÉTICAS, Supabase FALSO.
 */
const A = { email: 'conta-a@e2e.test', uid: '00000000-0000-4000-8000-00000000000a' };
const B = { email: 'conta-b@e2e.test', uid: '00000000-0000-4000-8000-00000000000b' };
type Quem = typeof A;
const K = { state: 'grade-ufrj-cs:state', meta: 'grade-ufrj-cs:sync', auth: 'grade-ufrj-cs:auth', stash: 'grade-ufrj-cs:pendencias:', prova: 'grade-ufrj-cs:sincronizou:' };
type St = { records: Record<string, { status: string; grade?: number; notes?: string; attempts: unknown[] }>; settings: Record<string, unknown> };
let base: St;
const de = (quem: string, grade = 9): St => {
  const s = JSON.parse(JSON.stringify(base)) as St;
  s.records.EEL170 = { status: 'aprovada', grade, attempts: [], notes: `SEGREDO ${quem}` };
  return s;
};
const env = (state: unknown, owner: string, rev: number | null) => JSON.stringify({ app: 'grade-ufrj-cs', schemaVersion: 1, savedAt: '2026-12-01T00:00:00Z', state, owner, base: rev });
const meta = (uid: string, revision: number | null, dirty = false) => JSON.stringify({ userId: uid, revision, dirty, lastSyncedAt: '2026-12-01T00:00:00.000Z' });
const sessao = (q: Quem) => JSON.stringify(sessionFor(q.uid, q.email));
const status = (p: Page) => p.locator('button[aria-label^="Nuvem:"]').first();
const situacao = (p: Page, s: string | RegExp) => expect(status(p)).toHaveAttribute('aria-label', s);
const go = (p: Page, r: string) => p.evaluate((h) => (location.hash = `/${h}`), r);
const online = (p: Page) => p.evaluate(() => window.dispatchEvent(new Event('online')));
const disco = (p: Page, k: string) => p.evaluate((x) => localStorage.getItem(x), k);

test.beforeAll(async ({ browser }) => {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  await fakeSupabase(ctx, { remote: null, saves: [], failReads: 0, readDelayMs: 0 });
  const p = await ctx.newPage();
  await p.goto('/');
  await loginAs(p, 'aluno@e2e.test');
  await expect(grid(p)).toBeVisible();
  base = (await readState(p)) as St;
  await ctx.close();
});

/** acusa, desde antes do app, qualquer marca que apareça no DOM (inclusive oculta) e guarda o último `resolve` do contexto */
const vigia = () => {
  const w = window as unknown as { __vistos: Set<string> };
  w.__vistos = new Set();
  new MutationObserver(() => {
    for (const m of document.documentElement.outerHTML.matchAll(/SEGREDO [AB]/g)) w.__vistos.add(m[0]);
    document.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>('textarea,input').forEach((e) => (e.value.match(/SEGREDO [AB]/g) ?? []).forEach((m) => w.__vistos.add(m)));
  }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
};
/** percorre a árvore do React EM USO: marcas presentes em qualquer contexto, propriedade ou estado de componente */
const memoria = async (p: Page) => {
  // a aba que cede o lugar recarrega: antes de o app montar não há o que ler
  await p.waitForFunction(() => Object.keys(document.getElementById('root') ?? {}).some((k) => k.startsWith('__reactContainer')));
  return p.evaluate(() => {
    const root = document.getElementById('root')!;
    const key = Object.keys(root).find((k) => k.startsWith('__reactContainer'))!;
    type F = { memoizedProps: Record<string, unknown> | null; memoizedState: { memoizedState: unknown; next: unknown } | null; child: F | null; sibling: F | null };
    const stack: Array<F | null> = [(root as unknown as Record<string, { stateNode: { current: F } }>)[key].stateNode.current];
    const achados = new Set<string>();
    const olha = (x: unknown) => {
      if (!x || typeof x !== 'object') return;
      try {
        for (const m of JSON.stringify(x, (k, v) => (k.startsWith('_') || k === 'stateNode' || k === 'return' || v instanceof Node ? undefined : v))?.matchAll(/SEGREDO [AB]/g) ?? []) achados.add(m[0]);
      } catch {
        /* cíclico: não é estado acadêmico */
      }
    };
    while (stack.length) {
      const f = stack.pop();
      if (!f) continue;
      const v = (f.memoizedProps as { value?: { state?: unknown } } | null)?.value;
      if (v?.state) olha(v.state);
      for (let h = f.memoizedState as { memoizedState?: unknown; next?: unknown } | null; h && typeof h === 'object' && 'next' in h; h = h.next as typeof h) olha(h.memoizedState);
      stack.push(f.child, f.sibling);
    }
    return [...achados].sort();
  });
};
const vistos = (p: Page) => p.evaluate(() => [...(window as unknown as { __vistos: Set<string> }).__vistos].sort());
/** guarda em `window` a função que a tela usaria AGORA para responder ao conflito, para ser chamada fora de hora */
const guardaResposta = (p: Page) =>
  p.evaluate(() => {
    const root = document.getElementById('root')!;
    const key = Object.keys(root).find((k) => k.startsWith('__reactContainer'))!;
    type F = { memoizedProps: { value?: { resolve?: unknown } } | null; child: F | null; sibling: F | null };
    const stack: Array<F | null> = [(root as unknown as Record<string, { stateNode: { current: F } }>)[key].stateNode.current];
    while (stack.length) {
      const f = stack.pop();
      if (!f) continue;
      const r = f.memoizedProps?.value?.resolve;
      if (r) return void ((window as unknown as { __antiga: unknown }).__antiga = r);
      stack.push(f.child, f.sibling);
    }
    throw new Error('resolve não encontrado');
  });
const chamaAntiga = (p: Page, escolha: 'nuvem' | 'dispositivo') => p.evaluate((e) => (window as unknown as { __antiga: (x: string) => Promise<void> }).__antiga(e), escolha);

/** registro do que o usuário mudou, gravado com os dados pela versão atual (sem ele, a pendência é de versão antiga e pergunta) */
const CURSANDO = (code: string) => [{ p: `r/${code}`, a: { status: 'pendente', attempts: [] }, b: { status: 'cursando', attempts: [] } }];
async function abre(browser: Browser, o: { store?: Record<string, string>; fake?: Partial<Fake> } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  const f: Fake = { remote: null, saves: [], failReads: 0, readDelayMs: 0, accounts: { [A.email]: A.uid, [B.email]: B.uid }, remotes: { [A.uid]: { state: de('A'), revision: 12 }, [B.uid]: { state: de('B', 6), revision: 40 } }, ...o.fake };
  await fakeSupabase(ctx, f);
  await ctx.addInitScript(vigia);
  await ctx.addInitScript((kv) => {
    if (localStorage.getItem('__montado')) return;
    localStorage.setItem('__montado', '1');
    for (const [k, v] of Object.entries(kv)) localStorage.setItem(k, v);
  }, o.store ?? {});
  return { ctx, f, p: await ctx.newPage() };
}
const comoA = (sujo = false, rev = 12) => ({ [K.state]: env(de('A'), A.uid, rev), [K.meta]: meta(A.uid, rev, sujo), [K.auth]: sessao(A) });
/** outra aba da mesma origem, sem o app: grava como a aba de outra conta gravaria (gera os eventos reais do navegador) */
async function outraAba(ctx: BrowserContext, p: Page) {
  const q = await ctx.newPage();
  const url = new URL('/outra-aba-vazia', p.url()).href;
  await q.route(url, (r) => r.fulfill({ contentType: 'text/html', body: '<html></html>' }));
  await q.goto(url);
  return (pares: Array<[string, string | null]>) => q.evaluate((xs) => xs.forEach(([k, v]) => (v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v))), pares);
}
const donosTrocados = (f: Fake) => f.saves.filter((s) => s.owner !== s.uid || JSON.stringify(s.p_state).includes(s.uid === A.uid ? 'SEGREDO B' : 'SEGREDO A'));
/** "apagar" recarrega a página: espera a nova, para não digitar na que está saindo */
async function apaga(p: Page) {
  await p.evaluate(() => ((window as unknown as { __antes?: boolean }).__antes = true));
  await p.getByRole('button', { name: 'Sair e apagar deste aparelho' }).click();
  await p.waitForFunction(() => !(window as unknown as { __antes?: boolean }).__antes && document.readyState === 'complete');
}
async function sai(p: Page, apagar = false) {
  await go(p, 'conta');
  await p.getByRole('button', { name: 'Sair', exact: true }).click();
  if (apagar) await apaga(p);
  else await p.getByRole('button', { name: 'Sair e manter neste aparelho' }).click();
  await expect(p.getByRole('button', { name: 'Entrar' })).toBeVisible();
}
async function edita(p: Page, code = 'FIT112') {
  await go(p, 'grade');
  await p.locator(`[data-code="${code}"]`).click();
  await p.getByRole('radio', { name: 'Cursando' }).click();
  await p.keyboard.press('Escape');
}

// ───────────────────────── Grupo A · isolamento entre abas ─────────────────────────
const ORDENS: Record<string, string[]> = {
  'dados e metadata': [K.state, K.meta],
  'metadata antes dos dados': [K.meta, K.state],
  'só os dados': [K.state],
  'só a metadata': [K.meta],
  'dados, metadata e sessão': [K.state, K.meta, K.auth],
  'sessão primeiro': [K.auth, K.state, K.meta],
  'só a sessão': [K.auth],
};
for (const [nome, chaves] of Object.entries(ORDENS))
  test(`A · outra aba passa a B (${nome}): a aba de A nunca recebe, mostra nem envia dados de B; ninguém perde nada`, async ({ browser }) => {
    const { ctx, f, p } = await abre(browser, { store: comoA() });
    await p.goto('/');
    await situacao(p, 'Nuvem: Sincronizado');
    expect(await memoria(p)).toEqual(['SEGREDO A']); // a sonda enxerga o que está lá
    const pendenteB = de('B', 6);
    pendenteB.records.MAC118 = { status: 'cursando', attempts: [] };
    const valores: Record<string, string> = { [K.state]: JSON.stringify({ ...JSON.parse(env(pendenteB, B.uid, 40)), delta: CURSANDO('MAC118') }), [K.meta]: meta(B.uid, 40, true), [K.auth]: sessao(B) };
    const viraB = chaves.includes(K.auth);
    if (viraB) f.holdReads = true; // a leitura de B demora: o intervalo em que algo poderia aparecer
    const grava = await outraAba(ctx, p);
    await grava(chaves.map((k) => [k, valores[k]]));
    await p.waitForTimeout(900);
    const agora = await memoria(p);
    const dono = JSON.parse((await disco(p, K.state))!).owner;
    if (viraB) {
      expect(agora).not.toContain('SEGREDO A');
      if (dono !== B.uid) expect(agora).toEqual([]);
      f.holdReads = false;
      f.heldReads?.forEach((r) => r());
      await go(p, 'grade');
      await situacao(p, 'Nuvem: Sincronizado');
      await expect.poll(() => memoria(p).catch(() => [])).toEqual(['SEGREDO B']);
    } else {
      // a sessão continua sendo A: ela volta aos dados dela, vindos da nuvem, e os de B ficam guardados para B
      await situacao(p, 'Nuvem: Sincronizado');
      await expect.poll(() => memoria(p).catch(() => [])).toEqual(['SEGREDO A']);
      expect(await vistos(p)).not.toContain('SEGREDO B');
      if (chaves.includes(K.state) && chaves.includes(K.meta)) expect(JSON.parse((await disco(p, K.stash + B.uid))!).state.records.MAC118.status).toBe('cursando');
    }
    await p.waitForTimeout(2300);
    expect(donosTrocados(f)).toEqual([]);
    expect(f.saves.filter((s) => s.uid === A.uid)).toEqual([]);
    await ctx.close();
  });

test('A · edição de A que ainda não saiu quando outra aba entra em B: guardada para A e enviada só quando ela volta', async ({ browser }) => {
  const { ctx, f, p } = await abre(browser, { store: comoA(), fake: { failSaves: 99 } });
  await p.goto('/');
  await situacao(p, 'Nuvem: Sincronizado');
  await edita(p);
  const grava = await outraAba(ctx, p);
  await grava([[K.auth, sessao(B)], [K.state, env(de('B', 6), B.uid, 40)], [K.meta, meta(B.uid, 40)]]);
  await expect.poll(() => memoria(p).catch(() => [])).toEqual(['SEGREDO B']);
  const guardadas = await p.evaluate((k) => Object.entries(localStorage).filter(([x]) => x.startsWith(k)).map(([, v]) => v), K.stash + A.uid); // uma aba guarda em chave própria
  expect(guardadas.map((v) => JSON.parse(v).state.records.FIT112.status)).toEqual(['cursando']);
  f.failSaves = 0;
  f.saves.length = 0;
  await sai(p);
  await loginAs(p, A.email);
  await expect.poll(() => f.saves.length).toBe(1);
  expect(f.saves[0]).toMatchObject({ uid: A.uid, p_base_revision: 12 });
  expect((f.saves[0].p_state as St).records.FIT112.status).toBe('cursando');
  expect(donosTrocados(f)).toEqual([]);
  await ctx.close();
});

test('A · aba congelada que não recebeu nenhum aviso: confere ao reaparecer, antes de mostrar ou gravar', async ({ browser }) => {
  const { ctx, f, p } = await abre(browser, { store: comoA() });
  await p.goto('/');
  await situacao(p, 'Nuvem: Sincronizado');
  f.holdReads = true;
  // gravado de dentro da própria página: o navegador não gera evento para ela, como numa aba que estava suspensa
  await p.evaluate(([k, e, m, mv, a, av]) => {
    localStorage.setItem(k, e);
    localStorage.setItem(m, mv);
    localStorage.setItem(a, av);
    document.dispatchEvent(new Event('visibilitychange'));
  }, [K.state, env(de('B', 6), B.uid, 40), K.meta, meta(B.uid, 40), K.auth, sessao(B)]);
  await expect.poll(() => memoria(p).catch(() => ['recarregando'])).toEqual(['SEGREDO B']);
  expect(JSON.parse((await disco(p, K.state))!).owner).toBe(B.uid);
  await ctx.close();
});

test('A · gravação automática com o aviso ainda a caminho: nunca por cima dos dados da outra conta', async ({ browser }) => {
  const { ctx, f, p } = await abre(browser, { store: comoA() });
  await p.goto('/');
  await situacao(p, 'Nuvem: Sincronizado');
  await p.locator('[data-code="FIT112"]').click();
  await p.evaluate(([k, e, m, mv]) => {
    localStorage.setItem(k, e);
    localStorage.setItem(m, mv);
  }, [K.state, env(de('B', 6), B.uid, 40), K.meta, meta(B.uid, 40, true)]);
  await p.getByRole('radio', { name: 'Cursando' }).click(); // dispara a gravação de A
  // A continua com a sessão: as duas pendências sobrevivem, cada uma com a sua conta
  await expect.poll(() => f.saves.length).toBe(1);
  expect(f.saves[0]).toMatchObject({ uid: A.uid, p_base_revision: 12 });
  expect(donosTrocados(f)).toEqual([]);
  expect(await disco(p, K.stash + B.uid)).toContain('SEGREDO B');
  expect(await vistos(p)).not.toContain('SEGREDO B');
  await ctx.close();
});

test('A · resposta de envio de A que chega depois de o aparelho passar a B: não mexe na metadata nem na cópia de B', async ({ browser }) => {
  const { ctx, f, p } = await abre(browser, { store: comoA(), fake: { holdSaves: true } });
  await p.goto('/');
  await situacao(p, 'Nuvem: Sincronizado');
  await edita(p);
  await expect.poll(() => f.held?.length ?? 0).toBe(1);
  const grava = await outraAba(ctx, p);
  await grava([[K.auth, sessao(B)], [K.state, env(de('B', 6), B.uid, 40)], [K.meta, meta(B.uid, 40)]]);
  f.holdSaves = false;
  f.held!.forEach((r) => r());
  await expect.poll(() => memoria(p).catch(() => [])).toEqual(['SEGREDO B']);
  await situacao(p, 'Nuvem: Sincronizado');
  expect(await readMeta(p)).toMatchObject({ userId: B.uid, revision: 40, dirty: false });
  expect(await disco(p, 'grade-ufrj-cs:confirmado')).not.toContain('SEGREDO A');
  await ctx.close();
});

test('A · mesma conta em duas abas: continua adotando na hora o que a outra gravou', async ({ browser }) => {
  const { ctx, f, p } = await abre(browser, { store: comoA() });
  await p.goto('/');
  await situacao(p, 'Nuvem: Sincronizado');
  const q = await ctx.newPage();
  await q.goto('/');
  await situacao(q, 'Nuvem: Sincronizado');
  await edita(q);
  await expect(p.locator('[data-code="FIT112"]')).toHaveAttribute('aria-label', /Cursando/);
  await expect.poll(() => f.saves.length).toBeGreaterThan(0);
  await p.waitForTimeout(2500);
  expect(f.remotes![A.uid]!.revision).toBeGreaterThan(12);
  await situacao(p, 'Nuvem: Sincronizado');
  await ctx.close();
});

test('A · reentrar na mesma conta usa o que está gravado agora, não a memória antiga desta aba', async ({ browser }) => {
  const { ctx, f, p } = await abre(browser, { store: comoA() });
  await p.goto('/');
  await situacao(p, 'Nuvem: Sincronizado');
  await sai(p);
  const grava = await outraAba(ctx, p); // outra aba de A editou e enviou enquanto esta estava na tela de entrada
  const novo = de('A');
  novo.records.MAC118 = { status: 'cursando', attempts: [] };
  f.remotes![A.uid] = { state: novo, revision: 13 };
  await grava([[K.state, env(novo, A.uid, 13)], [K.meta, meta(A.uid, 13)]]);
  f.holdReads = true;
  await loginAs(p, A.email);
  await go(p, 'grade');
  await expect(p.locator('[data-code="MAC118"]')).toHaveAttribute('aria-label', /Cursando/);
  await ctx.close();
});

test('A · o que A tinha aberto, digitado ou simulado não chega à tela de B', async ({ browser }, info) => {
  const { ctx, p } = await abre(browser, { store: comoA() });
  await p.goto('/');
  await situacao(p, 'Nuvem: Sincronizado');
  await go(p, 'config');
  const { writeFileSync } = await import('node:fs');
  const arquivo = info.outputPath('backup-a.json');
  writeFileSync(arquivo, JSON.stringify({ app: 'grade-ufrj-cs', state: de('A') }));
  await p.getByTestId('import-input').setInputFiles(arquivo);
  await expect(p.getByRole('button', { name: 'Substituir dados atuais' })).toBeVisible();
  const grava = await outraAba(ctx, p);
  await grava([[K.auth, sessao(B)], [K.state, env(de('B', 6), B.uid, 40)], [K.meta, meta(B.uid, 40)]]);
  await expect.poll(() => memoria(p).catch(() => [])).toEqual(['SEGREDO B']);
  await expect(p.getByRole('button', { name: 'Substituir dados atuais' })).toHaveCount(0);
  await ctx.close();
});

test('A · envelope de chave antiga, explicitamente de A, com metadata e sessão de B', async ({ browser }) => {
  const { ctx, f, p } = await abre(browser, { store: { 'grade-ufrj-cs-legado:state': env(de('A'), A.uid, 10), [K.meta]: meta(B.uid, 40), [K.auth]: sessao(B) } });
  await p.goto('/');
  await situacao(p, 'Nuvem: Sincronizado');
  expect(await memoria(p)).toEqual(['SEGREDO B']);
  expect(await vistos(p)).not.toContain('SEGREDO A');
  expect(await disco(p, 'grade-ufrj-cs-legado:state')).toContain('SEGREDO A'); // continua guardado
  expect(f.saves).toEqual([]);
  await ctx.close();
});

// ───────────────────────── Grupo B · conflitos e recuperação ─────────────────────────
/** A com alteração pendente sobre a revisão 10 e a nuvem na 12: pergunta aberta */
async function emConflito(browser: Browser, extra: Record<string, string> = {}) {
  const s = await abre(browser, { store: { ...comoA(true, 10), ...extra } });
  s.f.remotes![A.uid] = { state: de('A', 7), revision: 12 };
  await s.p.goto('/');
  await expect(s.p.getByRole('button', { name: 'Manter este dispositivo' })).toBeVisible();
  return s;
}
for (const escolha of ['dispositivo', 'nuvem'] as const)
  test(`B · conflito aberto e nuvem que esvazia (${escolha}): a pergunta some, e a resposta antiga chamada à força não envia nem aplica`, async ({ browser }) => {
    const { ctx, f, p } = await emConflito(browser);
    await guardaResposta(p);
    f.remotes![A.uid] = null;
    await online(p);
    await situacao(p, /suspenso/i);
    await expect(p.getByRole('button', { name: 'Manter este dispositivo' })).toHaveCount(0);
    const antes = await readState(p);
    for (let i = 0; i < 3; i++) await chamaAntiga(p, escolha);
    await edita(p); // o aparelho saudável segue editável
    await p.waitForTimeout(2600);
    expect(f.saves).toEqual([]);
    expect(f.remotes![A.uid]).toBeNull();
    expect((await readState(p)).records.EEL170).toEqual(antes.records.EEL170);
    await ctx.close();
  });
for (const escolha of ['Manter este dispositivo', 'Usar a versão da nuvem'])
  test(`B · a nuvem esvazia com a pergunta ainda na tela e o usuário clica "${escolha}": a condição é relida na hora do clique`, async ({ browser }) => {
    const { ctx, f, p } = await emConflito(browser);
    f.remotes![A.uid] = null; // o app ainda não sabe
    await p.getByRole('button', { name: escolha }).click();
    await situacao(p, /suspenso/i);
    await expect(p.getByRole('button', { name: escolha })).toHaveCount(0);
    await p.waitForTimeout(2500);
    expect(f.saves).toEqual([]);
    expect((await readState(p)).records.EEL170.grade).toBe(9);
    await ctx.close();
  });
test('B · a nuvem avança depois da pergunta: nada é enviado sobre a revisão antiga; pergunta de novo e só então envia', async ({ browser }) => {
  const { ctx, f, p } = await emConflito(browser);
  await guardaResposta(p);
  f.remotes![A.uid] = { state: de('A', 5), revision: 15 };
  await p.getByRole('button', { name: 'Manter este dispositivo' }).click();
  await expect(p.getByText('(revisão 15)')).toBeVisible();
  expect(f.saves).toEqual([]);
  await chamaAntiga(p, 'dispositivo'); // resposta à pergunta anterior não vale para esta
  expect(f.saves).toEqual([]);
  await p.getByRole('button', { name: 'Manter este dispositivo' }).click();
  await situacao(p, 'Nuvem: Sincronizado');
  expect(f.saves).toMatchObject([{ uid: A.uid, p_base_revision: 15 }]);
  await ctx.close();
});
test('B · resposta antiga chamada depois de trocar de conta: nenhum efeito', async ({ browser }) => {
  const { ctx, f, p } = await emConflito(browser);
  await guardaResposta(p);
  // a sessão encerra e B entra na mesma página, sem recarregar: a função antiga continua viva
  await p.evaluate(() => (location.hash = '/conta'));
  await p.evaluate((k) => localStorage.removeItem(k), K.auth);
  await chamaAntiga(p, 'dispositivo');
  await p.waitForTimeout(500);
  expect(f.saves).toEqual([]);
  await p.reload();
  await loginAs(p, B.email);
  await go(p, 'grade');
  await situacao(p, 'Nuvem: Sincronizado');
  expect(await memoria(p)).toEqual(['SEGREDO B']);
  expect(f.saves).toEqual([]);
  await ctx.close();
});
test('B · responder sem conexão ou com a leitura falhando: nada muda, o app segue utilizável e a pergunta volta', async ({ browser }) => {
  const { ctx, f, p } = await emConflito(browser);
  f.failReads = 1;
  await p.getByRole('button', { name: 'Manter este dispositivo' }).click();
  await situacao(p, /Erro/);
  expect(f.saves).toEqual([]);
  await ctx.setOffline(true);
  await p.getByRole('button', { name: 'Usar a versão da nuvem' }).click();
  await situacao(p, /Offline/);
  await edita(p);
  expect((await readState(p)).records.EEL170.grade).toBe(9);
  await ctx.setOffline(false);
  await expect(p.getByRole('button', { name: 'Usar a versão da nuvem' })).toBeVisible();
  await p.getByRole('button', { name: 'Usar a versão da nuvem' }).click();
  await situacao(p, 'Nuvem: Sincronizado');
  expect((await readState(p)).records.EEL170.grade).toBe(7);
  expect(f.saves).toEqual([]);
  await ctx.close();
});
test('B · conflito que deixou de existir (outro aparelho enviou o mesmo conteúdo): a pergunta fecha sozinha', async ({ browser }) => {
  const { ctx, f, p } = await emConflito(browser);
  f.remotes![A.uid] = { state: de('A'), revision: 13 };
  await online(p);
  await situacao(p, 'Nuvem: Sincronizado');
  await expect(p.getByRole('button', { name: 'Manter este dispositivo' })).toHaveCount(0);
  expect(f.saves).toEqual([]);
  await ctx.close();
});

for (const apagar of [false, true])
  test(`B · A sem pendências → B → A com a nuvem de A vazia (saindo ${apagar ? 'com "apagar"' : 'normalmente'}): nunca conta nova, em várias aberturas; volta quando a nuvem volta`, async ({ browser }) => {
    const { ctx, f, p } = await abre(browser);
    await p.goto('/');
    await loginAs(p, A.email);
    await situacao(p, 'Nuvem: Sincronizado');
    await sai(p, apagar);
    await loginAs(p, B.email);
    await go(p, 'grade');
    await situacao(p, 'Nuvem: Sincronizado');
    const chaves = await p.evaluate(() => Object.entries(localStorage).filter(([, v]) => v.includes('SEGREDO A')).map(([k]) => k));
    expect(chaves).toEqual([]); // nenhuma cópia dos dados de A é necessária: a prova é só a marca
    expect(await disco(p, K.prova + A.uid)).toBe('12');
    f.remotes![A.uid] = null;
    await sai(p);
    await loginAs(p, A.email);
    for (let i = 0; i < 3; i++) {
      await expect(p.getByText('Não foi possível carregar seus dados')).toBeVisible();
      await expect(grid(p)).toHaveCount(0);
      await p.reload();
    }
    expect(f.saves).toEqual([]);
    expect(f.remotes![A.uid]).toBeNull();
    f.remotes![A.uid] = { state: de('A'), revision: 12 };
    await p.reload();
    await go(p, 'grade');
    await situacao(p, 'Nuvem: Sincronizado');
    expect(await memoria(p)).toEqual(['SEGREDO A']);
    await ctx.close();
  });
const REGISTRO = /fica neste navegador só um registro técnico mínimo: o identificador interno da conta e o número da última versão confirmada pela nuvem, quando conhecido\./;
test('B · "Sair e apagar": avisa do registro mínimo, apaga só esta conta e preserva as pendências de outra', async ({ browser }) => {
  const pendB = JSON.stringify({ state: de('B', 6), revision: 40 });
  const { ctx, f, p } = await abre(browser, { store: { ...comoA(), [K.stash + B.uid]: pendB } });
  await p.goto('/');
  await situacao(p, 'Nuvem: Sincronizado');
  await go(p, 'conta');
  await p.getByRole('button', { name: 'Sair', exact: true }).click();
  const d = p.getByRole('dialog');
  await expect(d).toContainText(REGISTRO);
  await expect(d).toContainText('serve exclusivamente para proteger a integridade dos seus dados');
  await expect(d).not.toContainText('apagar agora as perderá');
  await apaga(p);
  await expect(p.getByRole('button', { name: 'Entrar' })).toBeVisible();
  const resto = await p.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([k]) => k.startsWith('grade-ufrj-cs:'))));
  expect(resto[K.prova + A.uid]).toBe('12'); // só um número
  expect(resto[K.stash + B.uid]).toBe(pendB);
  delete resto[K.stash + B.uid];
  expect(JSON.stringify(resto)).not.toMatch(/SEGREDO|@/);
  expect(Object.keys(resto).filter((k) => k.includes(A.uid))).toEqual([K.prova + A.uid]);
  expect(resto[K.auth]).toBeUndefined();
  // B entra: as alterações dela voltam e são enviadas só para ela
  await loginAs(p, B.email);
  await expect.poll(() => f.saves.length).toBe(1);
  expect(f.saves[0]).toMatchObject({ uid: B.uid, owner: B.uid, p_base_revision: 40 });
  expect(donosTrocados(f)).toEqual([]);
  await ctx.close();
});
test('B · pendências preservadas de B, com a nuvem de B vazia ou mais nova: nunca recriam nem sobrescrevem', async ({ browser }) => {
  const pendB = de('B', 6);
  pendB.records.FIT112 = { status: 'cursando', attempts: [] };
  const guardado = JSON.stringify({ state: pendB, revision: 40 });
  const { ctx, f, p } = await abre(browser, { store: { [K.stash + B.uid]: guardado, [K.prova + A.uid]: '12' } }); // como A deixou ao apagar
  f.remotes![B.uid] = null;
  await p.goto('/');
  await loginAs(p, B.email);
  await expect(p.getByText('Não foi possível carregar seus dados')).toBeVisible();
  expect(await disco(p, K.stash + B.uid)).toBe(guardado);
  f.remotes![B.uid] = { state: de('B', 7), revision: 41 }; // outro aparelho avançou
  await p.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(p.getByRole('button', { name: 'Manter este dispositivo' })).toBeVisible();
  expect(f.saves).toEqual([]);
  await ctx.close();
});
test('B · "Sair e apagar" com alterações não enviadas ou com a nuvem vazia: a confirmação avisa da perda antes', async ({ browser }) => {
  const { ctx, f, p } = await abre(browser, { store: comoA() });
  await p.goto('/');
  await situacao(p, 'Nuvem: Sincronizado');
  f.remotes![A.uid] = null;
  await edita(p);
  await situacao(p, /suspenso/i);
  await go(p, 'conta');
  await p.getByRole('button', { name: 'Sair', exact: true }).click();
  const d = p.getByRole('dialog');
  await expect(d).toContainText('Há alterações ainda não enviadas à nuvem');
  await expect(d).toContainText('a cópia deste aparelho pode ser a única');
  await expect(d).not.toContainText('continua na nuvem');
  await expect(d).toContainText(REGISTRO);
  await p.keyboard.press('Escape'); // desistir não apaga nada
  await expect(d).toHaveCount(0);
  expect(await disco(p, K.state)).toContain('SEGREDO A');
  expect(f.saves).toEqual([]);
  await ctx.close();
});
test('B · A com pendências guardadas e a nuvem de A vazia: continua bloqueado, com as pendências intactas, e as envia quando a nuvem volta', async ({ browser }) => {
  const guardado = de('A');
  guardado.records.FIT112 = { status: 'cursando', attempts: [] };
  const { ctx, f, p } = await abre(browser, { store: { [K.state]: env(de('B', 6), B.uid, 40), [K.meta]: meta(B.uid, 40), [K.auth]: sessao(A), [K.stash + A.uid]: JSON.stringify({ state: guardado, revision: 12, delta: CURSANDO('FIT112') }) } });
  f.remotes![A.uid] = null;
  await p.goto('/');
  await expect(p.getByText('Não foi possível carregar seus dados')).toBeVisible();
  await p.reload();
  await expect(p.getByText('Não foi possível carregar seus dados')).toBeVisible();
  expect(await disco(p, K.stash + A.uid)).toContain('SEGREDO A');
  expect(f.saves).toEqual([]);
  f.remotes![A.uid] = { state: de('A'), revision: 12 };
  await p.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect.poll(() => f.saves.length).toBe(1);
  expect(f.saves[0]).toMatchObject({ uid: A.uid, p_base_revision: 12 });
  await ctx.close();
});
test('B · conta realmente nova continua começando normalmente, inclusive depois de outra conta no mesmo aparelho', async ({ browser }) => {
  const { ctx, f, p } = await abre(browser, { store: comoA() });
  f.remotes![B.uid] = null;
  await p.goto('/');
  await situacao(p, 'Nuvem: Sincronizado');
  await sai(p);
  await loginAs(p, B.email);
  await edita(p);
  await expect.poll(() => f.saves.length).toBe(1);
  expect(f.saves[0]).toMatchObject({ uid: B.uid, p_base_revision: null });
  expect(donosTrocados(f)).toEqual([]);
  await ctx.close();
});
test('B · sem espaço para gravar os dados recebidos: não libera edição sobre algo que não foi gravado', async ({ browser }) => {
  const { ctx, f, p } = await abre(browser, { store: { [K.auth]: sessao(A) } });
  await ctx.addInitScript(() => {
    const orig = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k: string, v: string) {
      if ((window as unknown as { __cheio?: boolean }).__cheio !== false && k === 'grade-ufrj-cs:state') throw new DOMException('cheio', 'QuotaExceededError');
      return orig.call(this, k, v);
    };
  });
  await p.goto('/');
  await expect(p.getByText(/Não foi possível gravar neste aparelho/)).toBeVisible();
  await expect(grid(p)).toHaveCount(0);
  await p.evaluate(() => ((window as unknown as { __cheio?: boolean }).__cheio = false));
  await p.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(grid(p)).toHaveAttribute('aria-label', /Aprovada/);
  expect(f.saves).toEqual([]);
  await ctx.close();
});

// ───────────────────────── Grupos C e D · validação combinada ─────────────────────────
test('C · valores enormes digitados na versão publicada: abre rápido em todas as telas, não envia, corrige aos poucos e volta ao normal', async ({ browser }) => {
  const s = de('A');
  Object.assign(s.settings, { completedPeriods: 5000, targetPeriods: 1e9, maxPeriods: 1e9 });
  const { ctx, f, p } = await abre(browser, { store: { [K.state]: JSON.stringify({ app: 'grade-ufrj-cs', schemaVersion: 1, state: s, owner: A.uid }), [K.meta]: meta(A.uid, 12, true), [K.auth]: sessao(A) } });
  const erros: string[] = [];
  p.on('pageerror', (e) => erros.push(e.message));
  await p.goto('/');
  await expect(grid(p)).toHaveAttribute('aria-label', /Aprovada/);
  await situacao(p, /Erro/);
  for (const r of ['planejamento', 'progresso', 'eletivas', 'config']) {
    const t = Date.now();
    await go(p, r);
    await expect(p.getByRole('navigation').first()).toBeVisible();
    await p.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
    expect(Date.now() - t, r).toBeLessThan(3000);
  }
  const campo = (n: string) => p.getByLabel(n, { exact: false }).first();
  await campo('Meta de conclusão').fill('2000000000');
  await expect(p.getByText(/Alteração não aplicada/).first()).toBeVisible(); // piorar não
  await campo('Meta de conclusão').fill('500'); // melhorar, mesmo sem chegar ao domínio, sim
  await expect(campo('Meta de conclusão')).toHaveValue('500');
  expect(f.saves).toEqual([]);
  await campo('Meta de conclusão').fill('10');
  await campo('Prazo máximo').fill('15');
  await p.waitForTimeout(2500);
  expect(f.saves).toEqual([]); // ainda resta um
  await campo('Períodos integralizados').fill('5');
  // a versão publicada não registrava o que mudou: válido outra vez, o usuário confirma uma única vez, vendo o que troca
  await expect(p.getByRole('dialog')).toContainText('remove ou troca na nuvem: configurações');
  expect(f.saves).toEqual([]);
  await p.getByRole('button', { name: 'Manter este dispositivo' }).click();
  await expect.poll(() => f.saves.length).toBe(1);
  expect((f.saves[0].p_state as St).settings).toMatchObject({ completedPeriods: 5, targetPeriods: 10, maxPeriods: 15 });
  expect(erros).toEqual([]);
  await ctx.close();
});
test('D · conflito com valor inválido neste aparelho: explica, libera a tela para corrigir e só então envia', async ({ browser }) => {
  const s = de('A');
  s.settings.targetPeriods = 150;
  const { ctx, f, p } = await emConflito(browser, { [K.state]: env(s, A.uid, 10) });
  await p.getByRole('button', { name: 'Manter este dispositivo' }).click();
  await situacao(p, /Erro/);
  await expect(p.getByRole('button', { name: 'Manter este dispositivo' })).toHaveCount(0);
  expect(f.saves).toEqual([]);
  await go(p, 'config');
  await p.getByLabel('Meta de conclusão', { exact: false }).first().fill('10');
  await p.getByRole('button', { name: 'Manter este dispositivo' }).click();
  await situacao(p, 'Nuvem: Sincronizado');
  expect(f.saves).toMatchObject([{ p_base_revision: 12 }]);
  await ctx.close();
});

// ───────────────────────── adversarial: ordens sorteadas em duas abas ─────────────────────────
// SORTEIOS=7-30 roda outras sementes
const [de_, ate] = (process.env.SORTEIOS ?? '1-6').split('-').map(Number);
for (const semente of Array.from({ length: ate - de_ + 1 }, (_, i) => de_ + i))
  test(`D · sorteio ${semente}: trocas de conta, edições, nuvem oscilando e recargas em duas abas; nada cruza nem é recriado`, async ({ browser }) => {
    test.setTimeout(60_000);
    let z = semente * 7919;
    const r = () => ((z = (z * 48271) % 2147483647) / 2147483647);
    const { ctx, f, p } = await abre(browser, { store: comoA() });
    const q = await ctx.newPage();
    const abas = [p, q];
    for (const x of abas) await x.goto('/');
    for (const x of abas) x.setDefaultTimeout(900), x.setDefaultNavigationTimeout(10_000); // passo impossível naquele momento: segue
    const passos: string[] = [];
    // contas cujos dados este aparelho já mostrou. Uma nuvem que some ANTES disso é indistinguível de conta nova para o
    // cliente (limitação reservada ao servidor); depois disso, nunca pode ser recriada
    const vistas = new Set<string>([A.uid]);
    const recriadas = () => f.saves.slice(conferidos).filter((s) => s.p_base_revision === null && vistas.has(s.uid));
    let conferidos = 0;
    const cofre: Record<string, NonNullable<Fake['remotes']>[string]> = {};
    for (let i = 0; i < 22; i++) {
      const x = abas[Math.floor(r() * 2)];
      const passo = Math.floor(r() * 8);
      passos.push(`${abas.indexOf(x)}:${passo}`);
      const calmo = <T,>(y: Promise<T>) => y.catch(() => undefined); // a outra aba pode ter recarregado esta no meio
      if (passo <= 1) await calmo(edita(x, r() < 0.5 ? 'FIT112' : 'MAC118').then(() => undefined));
      if (passo === 2) {
        const para = r() < 0.5 ? A : B;
        await calmo(x.evaluate(([k, v]) => localStorage.setItem(k, v), [K.auth, sessao(para)]));
        await calmo(x.reload());
      }
      if (passo === 3) await calmo(x.reload());
      if (passo === 4) f.failReads = 1;
      if (passo === 5) await calmo(online(x));
      if (passo === 6) {
        const u = r() < 0.5 ? A.uid : B.uid;
        if (f.remotes![u]) (cofre[u] = f.remotes![u]), (f.remotes![u] = null);
        else if (!f.remotes![u]) f.remotes![u] = cofre[u];
      }
      if (passo === 7) for (const n of ['Manter este dispositivo', 'Usar a versão da nuvem']) if (r() < 0.5) await calmo(x.getByRole('button', { name: n }).click({ timeout: 300 }));
      await x.waitForTimeout(Math.floor(r() * 500));
      expect(recriadas(), passos.join(' ')).toEqual([]);
      conferidos = f.saves.length;
      const aparecidas = new Set<string>();
      for (const y of abas) {
        const quem = await calmo(y.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null')?.user?.id as string, K.auth));
        const m = await calmo(memoria(y));
        if (m) for (const c of [A, B]) if (m.includes(`SEGREDO ${c === A ? 'A' : 'B'}`)) aparecidas.add(c.uid);
        if (quem && m) expect(m.filter((t) => t !== `SEGREDO ${quem === A.uid ? 'A' : 'B'}`), passos.join(' ')).toEqual([]);
      }
      aparecidas.forEach((u) => vistas.add(u));
    }
    expect(donosTrocados(f), passos.join(' ')).toEqual([]);
    expect(recriadas(), passos.join(' ')).toEqual([]);
    for (const u of [A.uid, B.uid]) expect(!vistas.has(u) || (f.remotes![u] ?? cofre[u])!.revision >= (u === A.uid ? 12 : 40), passos.join(' ')).toBe(true);
    await ctx.close();
  });
