import { expect, test, type Browser, type Page } from '@playwright/test';
import { diff } from '../src/domain/changes';
import type { AppState } from '../src/domain/types';
import { fakeSupabase, grid, loginAs, readState, sessionFor, type Fake } from './fake-supabase';

/**
 * duas ou mais abas da mesma conta: nenhuma cobre em silêncio o que outra gravou. Conta SINTÉTICA, servidor
 * FALSO que confere a declaração de cada envio. Abas que "dormem" não recebem aviso nenhum; a corrida entre conferir e
 * gravar é montada à mão, no ponto exato.
 */
const A = { email: 'conta-a@e2e.test', uid: '00000000-0000-4000-8000-00000000000a' };
const K = { state: 'grade-ufrj-cs:state', meta: 'grade-ufrj-cs:sync', auth: 'grade-ufrj-cs:auth' };
const SYNC = 'Nuvem: Sincronizado';
type St = AppState;
let base: St;
const inicial = (): St => ({ ...structuredClone(base), records: { ...structuredClone(base.records), EEL170: { status: 'aprovada', grade: 9, attempts: [] } } });
const situacao = (p: Page, s: string | RegExp) => expect(p.locator('button[aria-label^="Nuvem:"]').first()).toHaveAttribute('aria-label', s, { timeout: 15_000 });
const go = (p: Page, r: string) => p.evaluate((h) => (location.hash = `/${h}`), r);
const st = async (p: Page, c: string) => ((await readState(p)) as St).records[c]?.status;
const envelope = (p: Page) => p.evaluate((k) => JSON.parse(localStorage.getItem(k)!), K.state);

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
const sono = () => {
  const w = window as unknown as { __dorme?: boolean };
  for (const [alvo, tipos] of [[window, ['storage', 'pageshow', 'online', 'focus']], [document, ['visibilitychange']]] as const) for (const t of tipos) alvo.addEventListener(t, (e) => w.__dorme && e.stopImmediatePropagation(), true);
};
const dorme = (p: Page, d = true) => p.evaluate((x) => void ((window as unknown as { __dorme: boolean }).__dorme = x), d);
const acorda = async (p: Page) => (await dorme(p, false), p.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow'))));

/** `n` abas de A, sincronizadas; `parado`: leituras falham, nada é enviado até `f.failReads = 0` */
async function abre(browser: Browser, n = 2, parado = true) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  const f: Fake = { remote: null, saves: [], failReads: 0, readDelayMs: 0, accounts: { [A.email]: A.uid }, remotes: { [A.uid]: { state: inicial(), revision: 12 } } };
  await fakeSupabase(ctx, f);
  await ctx.addInitScript(sono);
  await ctx.addInitScript(([k, v]) => localStorage.getItem(k) ?? localStorage.setItem(k, v), [K.auth, JSON.stringify(sessionFor(A.uid, A.email))]);
  const abas: Page[] = [];
  for (let i = 0; i < n; i++) {
    const p = await ctx.newPage();
    await p.goto('/');
    await situacao(p, SYNC);
    abas.push(p);
  }
  if (parado) f.failReads = 999;
  return { ctx, f, abas, p: abas[0], q: abas[1] };
}
async function muda(p: Page, code: string, para = 'Cursando') {
  await p.bringToFront();
  await go(p, 'grade');
  await p.locator(`[data-code="${code}"]`).click();
  await p.getByRole('radio', { name: para }).click();
  await p.keyboard.press('Escape');
  await expect(p.getByRole('dialog')).toHaveCount(0);
}
/** libera a nuvem e confere: aparelho = nuvem, tudo declarado, nenhuma pergunta */
async function fecha(f: Fake, p: Page) {
  f.failReads = 0;
  await p.evaluate(() => window.dispatchEvent(new Event('online')));
  await situacao(p, SYNC);
  await expect.poll(async () => diff(f.remotes![A.uid]!.state as St, (await readState(p)) as St)).toEqual([]);
  expect(f.saves.filter((s) => s.outcome !== 'saved' && s.outcome !== 'conflict').map((s) => s.outcome)).toEqual([]);
  expect((await envelope(p)).delta).toEqual([]);
}

test('disciplinas diferentes, com e sem aviso: as duas alterações ficam e vão num envio declarado', async ({ browser }) => {
  for (const aviso of [true, false]) {
    const { ctx, f, p, q } = await abre(browser);
    if (!aviso) await dorme(q);
    await muda(p, 'FIT112');
    await muda(q, 'MAC118'); // sem aviso, esta aba ainda acha que FIT112 está pendente
    await expect.poll(async () => [await st(q, 'FIT112'), await st(q, 'MAC118')]).toEqual(['cursando', 'cursando']);
    const e = await envelope(q);
    expect((e.delta as Array<{ p: string }>).map((c) => c.p).sort()).toEqual(['r/FIT112', 'r/MAC118']);
    if (!aviso) await acorda(q);
    await expect(q.locator('[data-code="FIT112"]')).toHaveAttribute('aria-label', /Cursando/);
    await expect(p.locator('[data-code="MAC118"]')).toHaveAttribute('aria-label', /Cursando/);
    await fecha(f, q);
    await ctx.close();
  }
});

test('mesma disciplina, uma aba sem ver a outra: fica a já gravada, e quem perdeu é avisado', async ({ browser }) => {
  const { ctx, f, p, q } = await abre(browser);
  await dorme(q);
  await muda(p, 'FIT112', 'Aprovada');
  await muda(q, 'FIT112', 'Cursando');
  await expect(q.getByText(/Duas abas alteraram ao mesmo tempo: FIT112/)).toBeVisible();
  expect(await st(q, 'FIT112')).toBe('aprovada');
  await expect(q.locator('[data-code="FIT112"]')).toHaveAttribute('aria-label', /Aprovada/); // a tela também
  await muda(q, 'FIT112', 'Reprovada'); // sabendo, altera de novo: vale
  expect(await st(q, 'FIT112')).toBe('reprovada');
  await acorda(q);
  await fecha(f, q);
  await ctx.close();
});

/** a próxima gravação dos dados nesta aba acontece logo DEPOIS de outra ter gravado `texto`, que ela não chegou a ver */
const atropela = (p: Page, texto: string) =>
  p.evaluate(
    ([k, t]) => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key: string, v: string) {
        if (key === k) {
          Storage.prototype.setItem = set;
          set.call(this, k, t);
        }
        set.call(this, key, v);
      };
    },
    [K.state, texto],
  );
/** como outra aba gravaria: sobre `e`, muda `code` */
const deOutra = (e: Record<string, unknown>, code: string, aba = 'outraaba') => {
  const s = structuredClone(e.state) as St;
  const ultima = [{ p: `r/${code}`, a: s.records[code], b: { ...s.records[code], status: 'cursando' } }];
  s.records[code] = ultima[0].b as never;
  const relogio = e.relogio as Record<string, number>;
  return JSON.stringify({ ...e, state: s, delta: [...(e.delta as unknown[]), ...ultima], ultima, aba, relogio: { ...relogio, [aba]: (relogio[aba] ?? 0) + 1 } }, null, 2);
};

for (const viva of [true, false])
  test(`corrida entre conferir e gravar: a gravação coberta volta, com a outra aba ${viva ? 'aberta' : 'já fechada'}`, async ({ browser }) => {
    const { ctx, f, p, q } = await abre(browser);
    if (viva) {
      // p grava FIT112; q, que ia gravar MAC118, passa por cima. p percebe pelo aviso que o disco não tem o que gravou
      const antes = await p.evaluate((k) => localStorage.getItem(k)!, K.state);
      await dorme(q);
      await muda(p, 'FIT112');
      const gravado = await p.evaluate((k) => localStorage.getItem(k)!, K.state);
      await q.evaluate(([k, t]) => localStorage.setItem(k, t), [K.state, antes]); // q ainda vê o disco de antes…
      await atropela(q, gravado); // … e só no instante de gravar o de p aparece
      await muda(q, 'MAC118');
    } else {
      const texto = deOutra(await envelope(q), 'FIT112');
      await atropela(q, texto);
      await muda(q, 'MAC118');
      // a outra aba gravou e fechou; o aviso dela chega depois de coberta
      await q.evaluate(([k, t]) => window.dispatchEvent(new StorageEvent('storage', { key: k, newValue: t, storageArea: localStorage })), [K.state, texto]);
    }
    const x = viva ? p : q;
    await expect.poll(async () => [await st(x, 'FIT112'), await st(x, 'MAC118')]).toEqual(['cursando', 'cursando']);
    if (viva) await acorda(q);
    await fecha(f, x);
    expect((f.remotes![A.uid]!.state as St).records.FIT112.status).toBe('cursando');
    expect((f.remotes![A.uid]!.state as St).records.MAC118.status).toBe('cursando');
    await ctx.close();
  });

test('uma aba envia enquanto a outra edita: nada se perde, e o que sobra sai depois, sobre a revisão nova', async ({ browser }) => {
  const { ctx, f, p, q } = await abre(browser, 2, false);
  await dorme(q);
  f.holdSaves = true;
  await muda(p, 'FIT112');
  await expect.poll(() => f.held?.length ?? 0).toBe(1);
  await dorme(p); // nem o aviso da outra aba chega durante o envio
  await muda(q, 'MAC118');
  f.holdSaves = false;
  f.held!.splice(0).forEach((r) => r());
  await acorda(p);
  await acorda(q);
  await expect.poll(async () => [(f.remotes![A.uid]!.state as St).records.FIT112.status, (f.remotes![A.uid]!.state as St).records.MAC118.status], { timeout: 15_000 }).toEqual(['cursando', 'cursando']);
  await fecha(f, q);
  await situacao(p, SYNC);
  expect(diff((await readState(p)) as St, (await readState(q)) as St)).toEqual([]);
  await ctx.close();
});

test('desfazer numa aba depois de a outra mudar: não leva embora o que a outra fez', async ({ browser }) => {
  const { ctx, f, p, q } = await abre(browser);
  await dorme(p);
  await muda(p, 'FIT112');
  await muda(q, 'MAC118');
  await p.bringToFront();
  await p.keyboard.press('Control+z'); // p ainda não viu MAC118
  await expect.poll(() => st(p, 'FIT112')).toBe('pendente');
  expect(await st(p, 'MAC118')).toBe('cursando');
  await acorda(p);
  await fecha(f, p);
  await ctx.close();
});

test('edita e fecha na hora; a outra aba, dormindo, edita depois: as duas ficam', async ({ browser }) => {
  const { ctx, f, p, q } = await abre(browser);
  await dorme(q);
  await muda(p, 'FIT112');
  await p.close({ runBeforeUnload: false });
  await muda(q, 'IQG111');
  await expect.poll(async () => [await st(q, 'FIT112'), await st(q, 'IQG111')]).toEqual(['cursando', 'cursando']);
  await acorda(q);
  await fecha(f, q);
  await ctx.close();
});

test('aba da versão publicada grava por cima (sem registro): o que esta aba fez volta, e a diferença sem explicação vira pergunta', async ({ browser }) => {
  const { ctx, f, p, q } = await abre(browser);
  await muda(p, 'FIT112');
  // a versão antiga grava o que ELA tinha em memória, com uma nota trocada, sem nenhum dos campos novos
  const s = inicial();
  s.records.EEL170.grade = 6;
  await q.evaluate(([k, t]) => localStorage.setItem(k, t), [K.state, JSON.stringify({ app: 'grade-ufrj-cs', schemaVersion: 1, savedAt: '2026-12-27T00:00:00Z', state: s, owner: A.uid })]);
  await expect.poll(() => st(p, 'FIT112')).toBe('cursando');
  f.failReads = 0;
  await p.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(p.getByRole('dialog')).toContainText('EEL170 (nota)');
  expect(f.saves).toEqual([]);
  await p.getByRole('button', { name: 'Usar a versão da nuvem' }).click();
  await situacao(p, SYNC);
  expect(((await readState(p)) as St).records.EEL170.grade).toBe(9);
  await ctx.close();
});

const [de, ate] = (process.env.SORTEIOS ?? '1-3').split('-').map(Number);
for (let semente = de; semente <= ate; semente++)
  test(`sorteio ${semente}: três abas editando, dormindo, desfazendo e reabrindo; tudo converge e nada some sem aviso`, async ({ browser }) => {
    test.setTimeout(90_000);
    let x = semente * 7919;
    const r = (n: number) => (x = (x * 48271) % 2147483647) % n;
    const { ctx, f, abas } = await abre(browser, 3);
    const avisos: string[] = [];
    const vigia = (p: Page) => p.exposeFunction('__aviso', (t: string) => void avisos.push(t)).then(() => p.evaluate(() => new MutationObserver(() => document.body.innerText.match(/Duas abas alteraram ao mesmo tempo: [^.]+/g)?.forEach((t) => (window as unknown as { __aviso: (t: string) => void }).__aviso(t))).observe(document.body, { subtree: true, childList: true })));
    for (const p of abas) await vigia(p);
    const CODES = ['FIT112', 'MAC118', 'IQG111', 'FIS111'];
    const ROTULO: Record<string, string> = { Cursando: 'cursando', Aprovada: 'aprovada', Planejada: 'planejada' };
    const pedidos: Array<{ code: string; para: string }> = [];
    for (let i = 0; i < 9; i++) {
      const p = abas[r(3)];
      const o = r(10);
      if (o < 6) {
        const code = CODES[r(4)];
        const para = Object.keys(ROTULO)[r(3)];
        await muda(p, code, para);
        pedidos.push({ code, para: ROTULO[para] });
      } else if (o < 8) await dorme(p);
      else await acorda(p);
    }
    for (const p of abas) await acorda(p);
    await fecha(f, abas[0]);
    for (const p of abas) await expect.poll(async () => diff((await readState(p)) as St, f.remotes![A.uid]!.state as St)).toEqual([]);
    const nuvem = (f.remotes![A.uid]!.state as St).records;
    // o último pedido de cada disciplina está na nuvem, ou o usuário foi avisado de que aquela disciplina ficou com outro valor
    for (const code of CODES) {
      const ultimo = pedidos.filter((x) => x.code === code).at(-1);
      if (ultimo && nuvem[code].status !== ultimo.para) expect(avisos.join(' | '), `${code}: pedido ${ultimo.para}, ficou ${nuvem[code].status}`).toContain(code);
      if (!ultimo) expect(nuvem[code].status).toBe('pendente');
    }
    expect(nuvem.EEL170.grade).toBe(9);
    await ctx.close();
  });
