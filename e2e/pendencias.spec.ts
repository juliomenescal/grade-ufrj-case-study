import { expect, test, type Browser, type Page } from '@playwright/test';
import { diff } from '../src/domain/changes';
import type { AppState } from '../src/domain/types';
import { fakeSupabase, grid, loginAs, readState, sessionFor, type Fake } from './fake-supabase';

/**
 * alterações offline da mesma conta em abas diferentes: sair, trocar de conta, acordar a aba antiga,
 * fechar, voltar e reconectar não perdem nenhuma. Contas SINTÉTICAS, Supabase FALSO, ordem dos eventos controlada: abas que
 * "dormem" não recebem aviso nenhum até acordar; `semEspaco` faz as gravações da aba falharem.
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
const semEspaco = (p: Page, sim = true) =>
  p.evaluate((x) => {
    const w = window as unknown as { __set?: typeof Storage.prototype.setItem };
    w.__set ??= Storage.prototype.setItem;
    Storage.prototype.setItem = x ? () => { throw new DOMException('cheio', 'QuotaExceededError'); } : w.__set;
  }, sim);
async function muda(p: Page, code: string, situacao: string) {
  await go(p, 'grade');
  await p.locator(`[data-code="${code}"]`).click();
  await p.getByRole('radio', { name: situacao }).click();
  await p.keyboard.press('Escape');
}
const sit = (s: unknown, ...cs: string[]) => cs.map((c) => (s as St | null)?.records[c]?.status);
const guardadas = (p: Page, q = A) => p.evaluate((k) => Object.entries(localStorage).filter(([x]) => x.startsWith(k)).map(([, v]) => JSON.parse(v).state), K.stash + q.uid);
const nuvem = (f: Fake) => f.remotes![A.uid]!.state;
/** duas abas de A sem nuvem; q dorme */
async function duas(browser: Browser) {
  const x = await abre(browser, comoA());
  await x.p.goto('/');
  await situacao(x.p, SYNC);
  const q = await x.ctx.newPage();
  await q.goto('/');
  await situacao(q, SYNC);
  Object.assign(x.f, { failReads: 999, failSaves: 999 });
  await q.evaluate(() => void ((window as unknown as { __antiga?: boolean }).__antiga = true));
  return { ...x, q };
}
const rede = (f: Fake) => Object.assign(f, { failReads: 0, failSaves: 0 });
/** q com uma edição que não coube no aparelho e que p nunca viu */
async function independentes(browser: Browser, deQ: [string, string], deP: [string, string]) {
  const x = await duas(browser);
  await dorme(x.q);
  await semEspaco(x.q);
  await muda(x.q, ...deQ);
  await muda(x.p, ...deP);
  await expect.poll(async () => sit(await readState(x.p), deP[0])).toEqual([deP[1].toLowerCase()]);
  await sai(x.p, false);
  rede(x.f);
  await entra(x.p, B);
  await semEspaco(x.q, false);
  await acorda(x.q);
  await reabriu(x.q);
  await expect.poll(async () => (await guardadas(x.p)).length).toBe(2);
  await x.q.close();
  await sai(x.p, false);
  return x;
}

for (const fechaAntes of [false, true])
  test(`a aba antiga acorda depois da troca de conta${fechaAntes ? ' e o app é fechado' : ''}; as duas edições sobrevivem e chegam à nuvem`, async ({ browser }) => {
    const { ctx, f, p, q } = await duas(browser);
    await muda(q, 'FIT112', 'Cursando');
    await expect.poll(async () => sit(await readState(p), 'FIT112')).toEqual(['cursando']);
    await dorme(q);
    await muda(p, 'MAC118', 'Cursando');
    await expect.poll(async () => sit(await readState(p), 'FIT112', 'MAC118')).toEqual(['cursando', 'cursando']);
    await sai(p, false);
    rede(f);
    await entra(p, B);
    expect((await guardadas(p)).map((s) => sit(s, 'FIT112', 'MAC118'))).toEqual([['cursando', 'cursando']]);
    await acorda(q);
    await reabriu(q);
    await situacao(q, SYNC); // agora é uma aba de B
    expect((await guardadas(p)).map((s) => sit(s, 'FIT112', 'MAC118'))).toEqual([['cursando', 'cursando']]);
    expect(f.saves.filter((s) => s.uid === B.uid)).toEqual([]);
    let r = p;
    await q.close();
    if (fechaAntes) {
      r = await ctx.newPage();
      await p.close();
      await r.goto('/');
      await situacao(r, SYNC);
    }
    await sai(r, false);
    await loginAs(r, A.email);
    await expect.poll(() => sit(nuvem(f), 'FIT112', 'MAC118')).toEqual(['cursando', 'cursando']);
    await situacao(r, SYNC);
    expect(sit(await readState(r), 'FIT112', 'MAC118')).toEqual(['cursando', 'cursando']);
    expect(await guardadas(r)).toEqual([]);
    await ctx.close();
  });

test('a aba guarda a sua cópia mesmo que os dados gravados já a contenham: outra aba pode trocá-los logo em seguida', async ({ browser }) => {
  const { ctx, f, p, q } = await duas(browser);
  await muda(q, 'FIT112', 'Cursando');
  await expect.poll(async () => sit(await readState(p), 'FIT112')).toEqual(['cursando']);
  f.holdReads = true; // só a sessão muda: a troca de conta, que também guardaria, não chega a acontecer
  await p.close();
  const z = await ctx.newPage();
  await z.goto('/icons/icon-192.png');
  await z.evaluate(([k, v]) => localStorage.setItem(k, v), [K.auth, sessao(B)]);
  await reabriu(q);
  expect((await guardadas(z)).map((s) => sit(s, 'FIT112'))).toEqual([['cursando']]);
  await ctx.close();
});

test('edições independentes, uma delas nunca gravada: as duas versões ficam guardadas e se somam na volta', async ({ browser }) => {
  const { ctx, f, p } = await independentes(browser, ['FIT112', 'Cursando'], ['MAC118', 'Cursando']);
  await loginAs(p, A.email);
  await expect.poll(() => sit(nuvem(f), 'FIT112', 'MAC118')).toEqual(['cursando', 'cursando']);
  await situacao(p, SYNC);
  expect(nota(nuvem(f))).toBe('SEGREDO A');
  expect(await guardadas(p)).toEqual([]);
  await ctx.close();
});

for (const escolha of ['Manter a que está aqui', 'Usar a da outra aba'] as const)
  test(`mesma disciplina, valores diferentes: pergunta, resiste a recarregar e a ficar sem rede, e nada sai antes (${escolha})`, async ({ browser }) => {
    const { ctx, f, p } = await independentes(browser, ['MAC118', 'Reprovada'], ['MAC118', 'Cursando']);
    const antes = f.saves.length;
    await loginAs(p, A.email);
    const dialogo = p.getByRole('dialog').filter({ hasText: 'Alterações diferentes em duas abas' });
    for (let i = 0; i < 2; i++) {
      await expect(dialogo).toContainText('MAC118');
      await expect(dialogo).toContainText('Cursando');
      await expect(dialogo).toContainText('Reprovada');
      await situacao(p, 'Nuvem: Conflito — escolha uma versão');
      await p.waitForTimeout(2300);
      expect(f.saves.length).toBe(antes);
      expect((await guardadas(p)).length).toBe(1); // a outra versão continua no aparelho
      await p.reload();
    }
    await expect(dialogo).toBeVisible();
    f.failReads = 999;
    await p.reload();
    await situacao(p, /Erro|Pendente|Alterações/);
    await expect(status(p)).not.toHaveAttribute('aria-label', SYNC);
    f.failReads = 0;
    await p.reload();
    await dialogo.getByRole('button', { name: escolha }).click();
    const vale = escolha.startsWith('Manter') ? 'cursando' : 'reprovada';
    await expect.poll(() => sit(nuvem(f), 'MAC118')).toEqual([vale]);
    await situacao(p, SYNC);
    expect(sit(await readState(p), 'MAC118')).toEqual([vale]);
    expect(await guardadas(p)).toEqual([]);
    await p.reload();
    await situacao(p, SYNC);
    await expect(dialogo).toHaveCount(0);
    await ctx.close();
  });

/** pendência de A guardada por uma aba, no formato do app */
const versao = (aba: string, n: number, code: string, since = 0) => {
  const s = de('A');
  const x = JSON.parse(JSON.stringify(s)) as St;
  x.records[code] = { ...x.records[code], status: 'cursando', attempts: [] };
  const d = diff(s as unknown as AppState, x as unknown as AppState);
  return { [`${K.stash}${A.uid}#${aba}.${n}`]: JSON.stringify({ state: x, revision: 12, delta: d, relogio: { [aba]: n }, aba, feitas: { since, items: [{ n, d }] } }) };
};
test('a contagem de abas gravada com os dados de OUTRA conta não faz uma versão parecer já incluída', async ({ browser }) => {
  // os dados em uso são de B e herdaram a contagem da aba "p", que antes gravou em A
  const { ctx, f, p } = await abre(browser, { [K.state]: env(de('B', 6), B.uid, 40, { delta: [], relogio: { p: 5 } }), [K.meta]: meta(B.uid, 40), [K.auth]: sessao(A), ...versao('a', 1, 'FIT112'), ...versao('p', 5, 'MAC118') });
  await p.goto('/');
  await expect.poll(() => sit(nuvem(f), 'FIT112', 'MAC118')).toEqual(['cursando', 'cursando']);
  await situacao(p, SYNC);
  expect(await guardadas(p)).toEqual([]);
  await ctx.close();
});

test('ordem que não dá para provar, em mais de um item: cada um tem a sua escolha, nenhuma vem marcada, e escolher um não descarta o outro', async ({ browser }) => {
  const { ctx, f, p } = await abre(browser, { [K.state]: env(de('B', 6), B.uid, 40), [K.meta]: meta(B.uid, 40), [K.auth]: sessao(A), ...versao('a', 1, 'FIT112'), ...versao('p', 5, 'MAC118', 4) }); // faltam as gravações 1 a 4 de "p"
  await p.goto('/');
  const dialogo = p.getByRole('dialog').filter({ hasText: 'Alterações diferentes em duas abas' });
  const aplicar = dialogo.getByRole('button', { name: 'Aplicar escolhas' });
  await expect(aplicar).toBeDisabled();
  await dialogo.getByRole('radiogroup', { name: 'FIT112' }).getByText('Aqui: Cursando').click();
  await expect(aplicar).toBeDisabled();
  await dialogo.getByRole('radiogroup', { name: 'MAC118' }).getByText('Na outra aba: Cursando').click();
  expect(f.saves).toEqual([]);
  await aplicar.click();
  await expect.poll(() => sit(nuvem(f), 'FIT112', 'MAC118')).toEqual(['cursando', 'cursando']);
  await situacao(p, SYNC);
  expect(await guardadas(p)).toEqual([]);
  await ctx.close();
});

test('sem espaço para gravar a conciliação: a versão guardada não é apagada e a situação não é "Sincronizado"; com espaço, conclui', async ({ browser }) => {
  const { ctx, f, p } = await abre(browser, comoA());
  await p.goto('/');
  await situacao(p, SYNC);
  await go(p, 'conta');
  const z = await ctx.newPage();
  await z.goto('/icons/icon-192.png');
  await semEspaco(p);
  await z.evaluate((kv) => Object.entries(kv).forEach(([k, v]) => localStorage.setItem(k, v)), versao('z', 1, 'FIT112')); // outra aba guarda; esta é avisada
  await expect.poll(() => sit(nuvem(f), 'FIT112')).toEqual(['cursando']); // em memória já está incluída, e é enviada
  await p.waitForTimeout(500);
  expect(await guardadas(z)).toHaveLength(1);
  await expect(status(p)).not.toHaveAttribute('aria-label', SYNC);
  await semEspaco(p, false);
  await p.getByRole('button', { name: 'Sincronizar agora' }).click();
  await situacao(p, SYNC);
  expect(await guardadas(z)).toEqual([]);
  expect(sit(await readState(p), 'FIT112')).toEqual(['cursando']);
  await ctx.close();
});

test('aba antiga sem espaço ao acordar: não reabre, e a versão guardada pela outra continua intacta até chegar à nuvem', async ({ browser }) => {
  const { ctx, f, p, q } = await duas(browser);
  await dorme(q);
  await semEspaco(q);
  await muda(q, 'FIT112', 'Cursando');
  await muda(p, 'MAC118', 'Cursando');
  await expect.poll(async () => sit(await readState(p), 'MAC118')).toEqual(['cursando']);
  await sai(p, false);
  rede(f);
  await entra(p, B);
  const antes = await guardadas(p);
  await acorda(q);
  await q.waitForTimeout(800);
  expect(await q.evaluate(() => (window as unknown as { __antiga?: boolean }).__antiga)).toBe(true); // guarda em memória o que não coube
  expect(await guardadas(p)).toEqual(antes);
  await q.close();
  await sai(p, false);
  await loginAs(p, A.email);
  await expect.poll(() => sit(nuvem(f), 'MAC118')).toEqual(['cursando']);
  await situacao(p, SYNC);
  await ctx.close();
});

test('"Sair e apagar" com versões guardadas à parte: avisa, remove todas as de A e nada volta', async ({ browser }) => {
  const { ctx, f, p } = await independentes(browser, ['MAC118', 'Reprovada'], ['MAC118', 'Cursando']);
  await loginAs(p, A.email);
  await situacao(p, 'Nuvem: Conflito — escolha uma versão');
  const antes = f.saves.length;
  await p.evaluate(() => localStorage.removeItem('grade-ufrj-cs:auth')); // a pergunta cobre a tela: sai como se fosse por outra aba
  await p.reload();
  await expect(p.getByRole('button', { name: 'Entrar' })).toBeVisible();
  f.failReads = 999;
  await loginAs(p, A.email);
  await situacao(p, /Erro|Alterações/);
  await sai(p, true);
  expect(await guardadas(p)).toEqual([]);
  expect(await guardam(p, 'SEGREDO A')).toEqual([]);
  expect(await disco(p, K.prova + A.uid)).toBe('12');
  f.failReads = 0;
  await entra(p, A);
  expect(sit(await readState(p), 'MAC118')).not.toEqual(['reprovada']);
  expect(f.saves.length).toBe(antes);
  await ctx.close();
});
