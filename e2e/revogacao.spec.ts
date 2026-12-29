import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { diff } from '../src/domain/changes';
import type { AppState } from '../src/domain/types';
import { fakeSupabase, grid, loginAs, readState, sessionFor, type Fake } from './fake-supabase';

/**
 * dados apagados, decisões antigas e histórico desconhecido, com variações.
 * Contas SINTÉTICAS, Supabase FALSO. A ordem dos eventos é controlada: respostas seguras até serem soltas e abas "dormindo",
 * que não recebem nenhum aviso até acordar.
 */
const A = { email: 'conta-a@e2e.test', uid: '00000000-0000-4000-8000-00000000000a' };
const B = { email: 'conta-b@e2e.test', uid: '00000000-0000-4000-8000-00000000000b' };
type Quem = typeof A;
const K = { state: 'grade-ufrj-cs:state', meta: 'grade-ufrj-cs:sync', auth: 'grade-ufrj-cs:auth', stash: 'grade-ufrj-cs:pendencias:', prova: 'grade-ufrj-cs:sincronizou:', vinculo: 'grade-ufrj-cs:vinculo:', copia: 'grade-ufrj-cs:confirmado' };
type St = { records: Record<string, { status: string; grade?: number; notes?: string; attempts: unknown[] }>; settings: Record<string, unknown> };
let base: St;
const de = (quem: string, grade = 9): St => {
  const s = JSON.parse(JSON.stringify(base)) as St;
  s.records.EEL170 = { status: 'aprovada', grade, attempts: [], notes: `SEGREDO ${quem}` };
  return s;
};
const env = (state: unknown, owner: string, rev?: number | null, extra: object = {}) => JSON.stringify({ app: 'grade-ufrj-cs', schemaVersion: 1, savedAt: '2026-12-01T00:00:00Z', state, owner, ...(rev === undefined ? {} : { base: rev }), ...extra });
/** pendência registrada pelo app junto dos dados: sem ela, uma troca de valor antiga vira pergunta em vez de envio */
const pendente = (de: unknown, para: unknown) => ({ delta: diff(de as AppState, para as AppState) });
const meta = (uid: string, revision: number | null, dirty = false) => JSON.stringify({ userId: uid, revision, dirty, lastSyncedAt: '2026-12-01T00:00:00.000Z' });
const sessao = (q: Quem) => JSON.stringify(sessionFor(q.uid, q.email));
const status = (p: Page) => p.locator('button[aria-label^="Nuvem:"]').first();
const situacao = (p: Page, s: string | RegExp) => expect(status(p)).toHaveAttribute('aria-label', s, { timeout: 15_000 }); // a primeira conexão pode demorar com a máquina ocupada
const SYNC = 'Nuvem: Sincronizado';
const go = (p: Page, r: string) => p.evaluate((h) => (location.hash = `/${h}`), r);
const disco = (p: Page, k: string) => p.evaluate((x) => localStorage.getItem(x), k);
/** chaves do app cujo conteúdo traz a marca acadêmica de uma conta */
const guardam = (p: Page, marca: string) => p.evaluate((m) => Object.entries(localStorage).filter(([k, v]) => !k.startsWith('__') && v.includes(m)).map(([k]) => k), marca);
const nota = (s: unknown) => (s as St | null)?.records.EEL170.notes;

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

/** aba que pode dormir: enquanto isso nenhum aviso (outra aba, retorno, rede) chega ao app */
const sono = () => {
  const w = window as unknown as { __dorme?: boolean };
  Object.defineProperty(window, 'BroadcastChannel', { value: undefined, configurable: true });
  for (const [alvo, tipos] of [[window, ['storage', 'pageshow', 'online', 'focus']], [document, ['visibilitychange']]] as const) for (const t of tipos) alvo.addEventListener(t, (e) => w.__dorme && e.stopImmediatePropagation(), true);
};
const dorme = (p: Page, d = true) => p.evaluate((x) => void ((window as unknown as { __dorme: boolean }).__dorme = x), d);
const acorda = async (p: Page) => {
  await dorme(p, false).catch(() => undefined); // a aba pode ter descoberto sozinha e recarregar neste instante
  await p.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow'))).catch(() => undefined); // pode recarregar na hora
};
async function abre(browser: Browser, store: Record<string, string> = {}, fake: Partial<Fake> = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  const f: Fake = { remote: null, saves: [], failReads: 0, readDelayMs: 0, accounts: { [A.email]: A.uid, [B.email]: B.uid }, remotes: { [A.uid]: { state: de('A'), revision: 12 }, [B.uid]: { state: de('B', 6), revision: 40 } }, ...fake };
  await fakeSupabase(ctx, f);
  await ctx.addInitScript(sono);
  await ctx.addInitScript((kv) => {
    if (localStorage.getItem('__montado')) return;
    localStorage.setItem('__montado', '1');
    for (const [k, v] of Object.entries(kv)) localStorage.setItem(k, v);
  }, store);
  return { ctx, f, p: await ctx.newPage() };
}
const comoA = (sujo = false, rev = 12, quem = 'A') => ({ [K.state]: env(de(quem), A.uid, rev, rev === 12 ? pendente(de('A'), de(quem)) : {}), [K.meta]: meta(A.uid, rev, sujo), [K.auth]: sessao(A) });
async function edita(p: Page, code = 'FIT112') {
  await go(p, 'grade');
  await p.locator(`[data-code="${code}"]`).click();
  await p.getByRole('radio', { name: 'Cursando' }).click();
  await p.keyboard.press('Escape');
}
async function sai(p: Page, apagar: boolean) {
  await go(p, 'conta');
  await p.getByRole('button', { name: 'Sair', exact: true }).click();
  await p.evaluate(() => void ((window as unknown as { __antes?: boolean }).__antes = true));
  await p.getByRole('button', { name: apagar ? 'Sair e apagar deste aparelho' : 'Sair e manter neste aparelho' }).click();
  if (apagar) await p.waitForFunction(() => !(window as unknown as { __antes?: boolean }).__antes && document.readyState === 'complete');
  await expect(p.getByRole('button', { name: 'Entrar' })).toBeVisible();
}
async function entra(p: Page, q: Quem) {
  await loginAs(p, q.email);
  await go(p, 'grade');
  await situacao(p, SYNC);
}
/** a aba antiga se descartou e reabriu (ao acordar, ou antes, se ela mesma descobriu a exclusão) */
const reabriu = (q: Page) => q.waitForFunction(() => !(window as unknown as { __antiga?: boolean }).__antiga && document.readyState === 'complete');
/** duas abas de A; a segunda editou FIT112, não conseguiu enviar e dormiu sem receber mais nenhum aviso */
async function duasAbas(browser: Browser, extra: Record<string, string> = {}) {
  const x = await abre(browser, { ...comoA(), ...extra });
  await x.p.goto('/');
  await situacao(x.p, SYNC);
  const q = await x.ctx.newPage();
  await q.goto('/');
  await situacao(q, SYNC);
  x.f.failReads = 99;
  await edita(q);
  await expect.poll(async () => (await disco(q, K.meta))?.includes('"dirty":true')).toBe(true);
  await dorme(q);
  await q.evaluate(() => void ((window as unknown as { __antiga?: boolean }).__antiga = true));
  return { ...x, q };
}

// ───────────────────────── exclusão × abas antigas ─────────────────────────
for (const depois of ['ninguém entra', 'B entra', 'A volta', 'B entra, sai, e A volta'] as const)
  test(`exclusão · aba suspensa de A acorda depois (${depois}): nada do que ela tinha volta ao aparelho nem à nuvem`, async ({ browser }) => {
    const pendB = JSON.stringify({ state: de('B', 7), revision: 40 });
    const { ctx, f, p, q } = await duasAbas(browser, depois === 'ninguém entra' ? { [K.stash + B.uid]: pendB } : {});
    await sai(p, true);
    expect(await guardam(p, 'SEGREDO A')).toEqual([]);
    expect(await disco(p, K.vinculo + A.uid)).toBeNull();
    f.failReads = 0;
    if (depois.startsWith('B')) await entra(p, B);
    if (depois.includes('sai')) await sai(p, false);
    if (depois.includes('A volta')) await entra(p, A);
    await acorda(q);
    await reabriu(q);
    await expect(depois === 'ninguém entra' ? q.getByRole('button', { name: 'Entrar' }) : grid(q)).toBeVisible();
    if (depois !== 'ninguém entra') await situacao(q, SYNC);
    // nenhuma cópia em chave nenhuma traz a edição antiga de A
    const vivas = await q.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('grade-ufrj-cs:')));
    for (const [k, v] of vivas) expect(/SEGREDO A/.test(v) && /"FIT112":\s*\{\s*"status":\s*"cursando"/.test(v), k).toBe(false);
    if (!depois.includes('A volta')) expect(await guardam(q, 'SEGREDO A')).toEqual([]);
    expect(await disco(q, K.stash + A.uid)).toBeNull();
    expect(await disco(q, K.prova + A.uid)).toBe('12');
    if (depois === 'ninguém entra') expect(await disco(q, K.stash + B.uid)).toBe(pendB);
    expect(f.saves).toEqual([]);
    await ctx.close();
  });

test('exclusão · a aba antiga nem acorda: continua sendo usada, sem nenhum aviso, e a edição não é gravada', async ({ browser }) => {
  const { ctx, f, p, q } = await duasAbas(browser);
  await sai(p, true);
  f.failReads = 0;
  await entra(p, A);
  const antiga = (s: unknown) => (s as St).records.FIT112.status === 'cursando'; // a edição que a aba antiga trazia
  expect(antiga(await readState(p))).toBe(false);
  await q.bringToFront();
  // a própria sincronização da aba pode descobrir a exclusão no meio do gesto: o desfecho exigido é o mesmo
  await q.locator('[data-code="MAC118"]').click({ timeout: 5000 }).catch(() => undefined);
  await q.getByRole('radio', { name: 'Cursando' }).click({ timeout: 5000 }).catch(() => undefined);
  await reabriu(q); // a tentativa de gravar revela a exclusão: descarta e reabre com o que vale agora
  expect(antiga(await readState(q))).toBe(false);
  await q.reload(); // se o gesto caiu já na página nova, fecha o painel que ele abriu
  await situacao(q, /Sincronizado|Pendente|Sincronizando/);
  expect(antiga(await readState(q))).toBe(false);
  // e a conta segue normal nas duas abas
  await edita(q, 'IQG111');
  await expect.poll(() => (f.saves.at(-1)?.p_state as St | undefined)?.records.IQG111.status).toBe('cursando');
  expect(f.saves.filter((s) => antiga(s.p_state))).toEqual([]);
  await expect.poll(async () => ((await readState(p)) as St).records.IQG111.status).toBe('cursando');
  await ctx.close();
});

for (const qual of ['leitura', 'envio'] as const)
  test(`exclusão · resposta de ${qual} da aba antiga chega depois: não recria nada, nem com A de volta`, async ({ browser }) => {
    const { ctx, f, p } = await abre(browser, qual === 'envio' ? comoA(true, 12, 'A2') : comoA());
    const q = await ctx.newPage();
    if (qual === 'leitura') f.holdReads = true;
    else f.holdSaves = true;
    await q.goto('/');
    await expect.poll(() => (qual === 'leitura' ? f.heldReads : f.held)?.length ?? 0).toBe(1);
    await dorme(q);
    const presas = qual === 'leitura' ? f.heldReads! : f.held!;
    Object.assign(f, { holdReads: false, holdSaves: false });
    await p.goto('/');
    await expect(grid(p)).toBeVisible();
    if (qual === 'envio') await situacao(p, SYNC); // esta aba enviou a mesma pendência antes de sair
    const antes = f.saves.length;
    await sai(p, true);
    presas.forEach((solta) => solta());
    await q.waitForTimeout(300); // a resposta só pode ser processada pela própria aba; não há o que esperar no aparelho
    expect(await guardam(p, 'SEGREDO A')).toEqual([]);
    expect(await disco(p, K.meta).then((m) => m && JSON.parse(m).userId)).toBeFalsy();
    await loginAs(p, A.email);
    await go(p, 'grade');
    await situacao(p, SYNC);
    expect(f.saves.length).toBe(antes); // só o que já tinha saído antes da exclusão
    await ctx.close();
  });

test('exclusão · o envio da aba antiga só é respondido com A já de volta: a mesma conta, mas outra autorização; nada dele é gravado aqui', async ({ browser }) => {
  const { ctx, f, p } = await abre(browser, comoA(true, 12, 'ANTIGA'));
  const q = await ctx.newPage();
  f.holdSaves = true;
  await q.goto('/');
  await expect.poll(() => f.held?.length ?? 0).toBe(1);
  await dorme(q);
  f.holdSaves = false;
  f.failReads = 99; // a outra aba não chega a enviar a pendência
  await p.goto('/');
  await expect(grid(p)).toBeVisible();
  await sai(p, true);
  f.failReads = 0;
  await entra(p, A);
  expect(nota(await readState(p))).toBe('SEGREDO A');
  f.failReads = 99; // o envio chega à nuvem (saiu antes da exclusão); baixá-lo de lá depois seria legítimo e confundiria a prova
  f.held!.forEach((r) => r());
  await expect.poll(() => f.remotes![A.uid]!.revision).toBe(13);
  // a aba recebe a resposta, ou já descobriu a exclusão sozinha e se descartou: nos dois casos nada pode aparecer aqui
  await q.waitForTimeout(500);
  expect(await guardam(p, 'SEGREDO ANTIGA')).toEqual([]);
  expect(await disco(p, K.meta).then((m) => JSON.parse(m!).revision)).toBe(12);
  await ctx.close();
});

test('exclusão · outra aba apaga exatamente entre a conferência e a escrita: a gravação se desfaz', async ({ browser }) => {
  const { ctx, f, p } = await abre(browser, comoA());
  await p.goto('/');
  await situacao(p, SYNC);
  f.failReads = 99;
  await dorme(p);
  await p.evaluate(
    ([state, uid]) => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k: string, v: string) {
        if (k === state) {
          Storage.prototype.setItem = set;
          Object.keys(localStorage).filter((x) => x.startsWith('grade-ufrj-cs:') && !x.includes('sincronizou') && !x.endsWith('theme')).forEach((x) => localStorage.removeItem(x));
          localStorage.setItem('__apagou', uid);
        }
        set.call(this, k, v);
      };
    },
    [K.state, A.uid],
  );
  await edita(p).catch(() => undefined); // a aba se descarta no meio do gesto
  await expect(p.getByRole('button', { name: 'Entrar' })).toBeVisible();
  expect(await disco(p, '__apagou')).toBe(A.uid);
  expect(await guardam(p, 'SEGREDO A')).toEqual([]);
  await ctx.close();
});

test('exclusão interrompida (app fechado no meio): a abertura seguinte termina, preserva B e a conta volta pela nuvem', async ({ browser }) => {
  const v = (uid: string, g: string) => ({ vinculo: `${uid}#${g}` });
  const pendB = JSON.stringify({ ...v(B.uid, 'gB'), ...pendente(de('B', 6), de('B', 7)), state: de('B', 7), revision: 40 });
  const { ctx, f, p } = await abre(browser, {
    [K.state]: env(de('A', 3), A.uid, 11, v(A.uid, 'gA')),
    [`${K.state}:nao-verificado:1`]: env(de('A', 2), A.uid, 9, v(A.uid, 'gA')),
    [K.meta]: meta(A.uid, 11, true),
    [K.prova + A.uid]: '11',
    [K.stash + B.uid]: pendB,
    [K.vinculo + B.uid]: 'gB',
  });
  await p.goto('/');
  await expect(p.getByRole('button', { name: 'Entrar' })).toBeVisible();
  expect(await guardam(p, 'SEGREDO A')).toEqual([]);
  expect(await disco(p, K.stash + B.uid)).toBe(pendB);
  await entra(p, A);
  expect(((await readState(p)) as St).records.EEL170.grade).toBe(9); // o da nuvem, não o apagado
  expect(f.saves).toEqual([]);
  await sai(p, false);
  await loginAs(p, B.email);
  await expect.poll(() => f.saves.length).toBe(1);
  expect(f.saves[0]).toMatchObject({ uid: B.uid, p_base_revision: 40 });
  expect(nota(f.saves[0].p_state)).toBe('SEGREDO B');
  await ctx.close();
});

test('exclusão · depois dela o uso normal continua: editar, enviar, trabalhar sem rede, fechar e reabrir', async ({ browser }) => {
  const { ctx, f, p } = await abre(browser, comoA());
  await p.goto('/');
  await situacao(p, SYNC);
  await sai(p, true);
  await entra(p, A);
  await edita(p);
  await expect.poll(() => f.saves.length).toBe(1);
  await situacao(p, SYNC);
  await ctx.setOffline(true);
  await edita(p, 'IQG111');
  await expect.poll(async () => ((await readState(p)) as St).records.IQG111.status).toBe('cursando');
  await p.close();
  await ctx.setOffline(false);
  f.failReads = 1;
  const r = await ctx.newPage();
  await r.goto('/');
  await expect(grid(r)).toBeVisible();
  expect(((await readState(r)) as St).records.IQG111.status).toBe('cursando');
  await r.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => f.saves.length).toBe(2);
  expect((f.saves[1].p_state as St).records.IQG111.status).toBe('cursando');
  await ctx.close();
});

// ───────────────────────── a decisão vale só para o que foi mostrado ─────────────────────────
const manter = (p: Page) => p.getByRole('button', { name: 'Manter este dispositivo' });
const usar = (p: Page) => p.getByRole('button', { name: 'Usar a versão da nuvem' });
/** página da mesma origem sem o app: grava como outra aba de A gravaria */
async function escritor(ctx: BrowserContext, p: Page) {
  const q = await ctx.newPage();
  await q.route('**/outra-aba-vazia', (r) => r.fulfill({ contentType: 'text/html', body: '<html></html>' }));
  await q.goto('/outra-aba-vazia');
  await p.bringToFront(); // aba escondida não anima: os cliques esperariam para sempre
  return (kv: Record<string, string>) => q.evaluate((o) => Object.entries(o).forEach(([k, v]) => localStorage.setItem(k, v)), kv);
}
async function conflito(browser: Browser) {
  const x = await abre(browser, comoA(true, 10, 'LOCAL'));
  const grava = await escritor(x.ctx, x.p); // antes do app: voltar a ele depois dispararia mais uma leitura
  await x.p.goto('/');
  await expect(manter(x.p)).toBeEnabled({ timeout: 15_000 });
  return { ...x, grava, outra: (quem: string, rev = 10) => grava({ [K.state]: env(de(quem), A.uid, rev), [K.meta]: meta(A.uid, rev, true) }) };
}
const segura = async (f: Fake, clique: () => Promise<void>) => {
  f.holdReads = true;
  f.heldReads = [];
  await clique();
  await expect.poll(() => f.heldReads!.length).toBe(1);
  return () => {
    f.holdReads = false;
    f.heldReads!.splice(0).forEach((r) => r());
  };
};
const MUDOU = /A situação mudou desde a pergunta/;

for (const escolha of ['dispositivo', 'nuvem'] as const)
  for (const aviso of [true, false])
    test(`decisão (${escolha}) · outra aba muda os dados locais durante a releitura, ${aviso ? 'com' : 'sem'} aviso: nada é enviado nem trocado; pergunta de novo`, async ({ browser }) => {
      const { ctx, f, p, outra } = await conflito(browser);
      const solta = await segura(f, () => (escolha === 'dispositivo' ? manter(p) : usar(p)).click());
      if (!aviso) await dorme(p);
      await outra('OUTRA ABA'); // mesma conta e mesma revisão-base: só o conteúdo difere
      // o navegador leva um instante para mostrar a uma aba o que outra gravou; antes disso, sairia o conteúdo mostrado
      await expect.poll(() => disco(p, K.state)).toContain('OUTRA ABA');
      solta();
      await expect(p.getByText(MUDOU)).toBeVisible();
      await expect(manter(p)).toBeEnabled();
      expect(f.saves).toEqual([]);
      expect(await disco(p, K.state)).toContain('SEGREDO OUTRA ABA'); // o que a outra aba gravou continua lá
      expect(f.remotes![A.uid]!.revision).toBe(12);
      if (!aviso) {
        await dorme(p, false);
        await outra('OUTRA ABA'); // o aviso chega enfim
        await p.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow')));
      }
      // a nova resposta, agora sobre o conteúdo novo, vale para ele e só para ele
      await expect(async () => {
        if (f.saves.length === 0) await manter(p).click({ timeout: 1000 });
        await expect.poll(() => f.saves.length, { timeout: 1500 }).toBe(1);
      }).toPass();
      expect(f.saves[0]).toMatchObject({ uid: A.uid, p_base_revision: 12 });
      expect(nota(f.saves[0].p_state)).toBe('SEGREDO OUTRA ABA');
      await situacao(p, SYNC);
      await ctx.close();
    });

test('decisão · dados mudados e desfeitos durante a releitura: é o mesmo conteúdo, e sai exatamente ele', async ({ browser }) => {
  const { ctx, f, p, outra } = await conflito(browser);
  const solta = await segura(f, () => manter(p).click());
  await outra('OUTRA ABA');
  await outra('LOCAL');
  await p.waitForTimeout(100);
  solta();
  await expect.poll(() => f.saves.length).toBe(1);
  expect(nota(f.saves[0].p_state)).toBe('SEGREDO LOCAL');
  await situacao(p, SYNC);
  await ctx.close();
});

for (const escolha of ['dispositivo', 'nuvem'] as const)
  test(`decisão (${escolha}) · a nuvem muda de conteúdo com a MESMA revisão: a resposta não vale`, async ({ browser }) => {
    const { ctx, f, p } = await conflito(browser);
    f.remotes![A.uid] = { state: de('REFEITA', 5), revision: 12 };
    await (escolha === 'dispositivo' ? manter(p) : usar(p)).click();
    await expect(p.getByText(MUDOU)).toBeVisible();
    await expect(usar(p)).toBeEnabled();
    expect(f.saves).toEqual([]);
    expect(await disco(p, K.state)).toContain('SEGREDO LOCAL');
    await usar(p).click();
    await situacao(p, SYNC);
    expect(nota(await readState(p))).toBe('SEGREDO REFEITA');
    await ctx.close();
  });

test('decisão · outra aba muda os dados com o envio já a caminho: sai o escolhido, e o outro conteúdo volta a perguntar em vez de ir atrás', async ({ browser }) => {
  const { ctx, f, p, outra } = await conflito(browser);
  f.holdSaves = true;
  await manter(p).click();
  await expect.poll(() => f.held?.length ?? 0).toBe(1);
  await outra('OUTRA ABA');
  await p.waitForTimeout(200);
  f.holdSaves = false;
  f.held!.forEach((r) => r());
  await expect(manter(p)).toBeEnabled();
  await p.waitForTimeout(2500); // mais que o atraso do envio automático
  expect(f.saves.map((s) => nota(s.p_state))).toEqual(['SEGREDO LOCAL']);
  expect(f.remotes![A.uid]!.revision).toBe(13);
  expect(await disco(p, K.state)).toContain('SEGREDO OUTRA ABA');
  await usar(p).click();
  await situacao(p, SYNC);
  expect(nota(await readState(p))).toBe('SEGREDO LOCAL');
  await ctx.close();
});

test('decisão · o envio falha, outra aba muda os dados e o usuário clica de novo: a escolha antiga não cobre o conteúdo novo', async ({ browser }) => {
  const { ctx, f, p, outra } = await conflito(browser);
  f.failSaves = 1;
  await manter(p).click();
  await expect.poll(() => f.saves.length).toBe(1);
  await expect(manter(p)).toBeEnabled();
  await outra('OUTRA ABA');
  await p.waitForTimeout(100);
  await manter(p).click();
  await expect(p.getByText(MUDOU)).toBeVisible();
  expect(f.saves.map((s) => nota(s.p_state))).toEqual(['SEGREDO LOCAL']); // só a primeira tentativa, que falhou
  expect(f.remotes![A.uid]!.revision).toBe(12);
  await ctx.close();
});

test('decisão · sessão da mesma conta renovada durante a releitura continua valendo; apagada em outra aba, não', async ({ browser }) => {
  for (const apaga of [false, true]) {
    const { ctx, f, p, grava } = await conflito(browser);
    const solta = await segura(f, () => manter(p).click());
    if (apaga) await p.evaluate(([k, v]) => [k, v].forEach((x) => localStorage.removeItem(x)), [K.vinculo + A.uid, K.state]);
    else await grava({ [K.auth]: JSON.stringify(sessionFor(A.uid, A.email, 7200)) });
    solta();
    if (!apaga) {
      await expect.poll(() => f.saves.length).toBe(1);
      expect(nota(f.saves[0].p_state)).toBe('SEGREDO LOCAL');
    } else {
      await p.waitForTimeout(500);
      expect(f.saves).toEqual([]);
    }
    await ctx.close();
  }
});

// ───────────────────────── histórico de revisão desconhecida ─────────────────────────
for (const [nome, m] of [['ilegível', '{quebrada'], ['ausente', null], ['com revisão ilegal', JSON.stringify({ userId: A.uid, revision: '12', dirty: true })]] as const)
  test(`histórico · dados antigos de A sem revisão, metadata ${nome}, nuvem vazia: sair e apagar não transforma A em conta nova`, async ({ browser }) => {
    const { ctx, f, p } = await abre(browser, { [K.state]: env(de('A'), A.uid), ...(m === null ? {} : { [K.meta]: m }), [K.auth]: sessao(A) }, { remotes: { [A.uid]: null, [B.uid]: null } });
    await p.goto('/');
    await situacao(p, /suspenso/i);
    await edita(p);
    await p.waitForTimeout(2300); // atraso do envio automático
    expect(f.saves).toEqual([]);
    await sai(p, true);
    expect(await guardam(p, 'SEGREDO A')).toEqual([]);
    expect(await disco(p, K.prova + A.uid)).toBe('desconhecida');
    await loginAs(p, A.email);
    for (let i = 0; i < 2; i++) {
      await expect(p.getByText('Não foi possível carregar seus dados')).toBeVisible();
      await expect(grid(p)).toHaveCount(0); // nada a editar, logo nada a gravar nem enviar
      await p.reload();
    }
    await p.getByRole('button', { name: 'Tentar novamente' }).click();
    await expect(p.getByText('Não foi possível carregar seus dados')).toBeVisible();
    expect(f.saves).toEqual([]);
    expect(f.remotes![A.uid]).toBeNull();
    // a nuvem volta a responder: tudo normal, e a marca passa a ter a revisão de verdade
    f.remotes![A.uid] = { state: de('A'), revision: 12 };
    await p.getByRole('button', { name: 'Tentar novamente' }).click();
    await go(p, 'grade');
    await situacao(p, SYNC);
    expect(await disco(p, K.prova + A.uid)).toBe('12');
    // conta B, sem relação com o indício de A, é nova de verdade e funciona
    await sai(p, true);
    await loginAs(p, B.email);
    await go(p, 'grade');
    await expect(grid(p)).toBeVisible();
    await edita(p);
    await expect.poll(() => f.saves.length).toBe(1);
    expect(f.saves[0]).toMatchObject({ uid: B.uid, p_base_revision: null });
    await ctx.close();
  });
