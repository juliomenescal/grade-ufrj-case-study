import { expect, test, type Browser, type Page } from '@playwright/test';
import { fakeSupabase, grid, loginAs, readMeta, readState, type Fake } from './fake-supabase';

/**
 * operações assíncronas nunca atravessam contas. Duas contas SINTÉTICAS com nuvens independentes;
 * o Supabase falso identifica o usuário de cada requisição pelo token (como o RLS real).
 */
test.use({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });

const A = { email: 'conta-a@e2e.test', uid: '00000000-0000-4000-8000-00000000000a' };
const B = { email: 'conta-b@e2e.test', uid: '00000000-0000-4000-8000-00000000000b' };
type St = { records: Record<string, { status: string }>; settings: { theme: string } };
let A_STATE: St;
let B_STATE: St;
/** marcas de identidade: A aprovou EEL170; B aprovou MAC118 */
const isA = (s: unknown) => (s as St)?.records.EEL170.status === 'aprovada' && (s as St).records.MAC118.status !== 'aprovada';
const isB = (s: unknown) => (s as St)?.records.MAC118.status === 'aprovada' && (s as St).records.EEL170.status !== 'aprovada';
const nuvem = (p: Page) => p.locator('button[aria-label^="Nuvem:"]');
const SYNCED = 'Nuvem: Sincronizado';
const edit = (p: Page) => p.locator('[aria-label^="Ativar tema"]').first().click();
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

test.beforeAll(async ({ browser }) => {
  const ctx = await browser.newContext();
  const f: Fake = { remote: null, saves: [], failReads: 0, readDelayMs: 0 };
  await fakeSupabase(ctx, f);
  const p = await ctx.newPage();
  await p.goto('/');
  await loginAs(p, 'aluno@e2e.test');
  await expect(grid(p)).toBeVisible();
  const base = (await readState(p)) as St;
  A_STATE = JSON.parse(JSON.stringify(base));
  A_STATE.records.EEL170.status = 'aprovada';
  B_STATE = JSON.parse(JSON.stringify(base));
  B_STATE.records.MAC118.status = 'aprovada';
  await ctx.close();
});

async function start(browser: Browser, extra: Partial<Fake> = {}) {
  const ctx = await browser.newContext();
  const f: Fake = {
    remote: null,
    saves: [],
    failReads: 0,
    readDelayMs: 0,
    accounts: { [A.email]: A.uid, [B.email]: B.uid },
    remotes: { [A.uid]: { state: A_STATE, revision: 12 }, [B.uid]: { state: B_STATE, revision: 40 } },
    ...extra,
  };
  await fakeSupabase(ctx, f);
  const p = await ctx.newPage();
  await p.goto('/');
  await loginAs(p, A.email);
  await expect(grid(p)).toBeVisible();
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect(isA(await readState(p))).toBe(true);
  return { ctx, p, f };
}
async function logout(p: Page, keep = true) {
  await p.goto('/#/conta');
  await p.getByRole('button', { name: 'Sair', exact: true }).click();
  await p.getByRole('button', { name: keep ? 'Sair e manter neste aparelho' : 'Sair e apagar deste aparelho' }).click();
  await expect(p.getByRole('button', { name: 'Entrar' })).toBeVisible();
}
async function enterB(p: Page) {
  await loginAs(p, B.email);
  await expect.poll(async () => isB(await readState(p))).toBe(true);
  await p.goto('/#/');
  await expect(grid(p)).toBeVisible();
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
}
/** nenhuma escrita autenticada como B carregou dados de A; nenhuma escrita como A carregou dados de B */
const noCrossWrites = (f: Fake) => {
  for (const s of f.saves) {
    expect(s.owner, 'todo envio declara o dono = usuário do token').toBe(s.uid);
    if (s.uid === B.uid) expect(isA(s.p_state)).toBe(false);
    if (s.uid === A.uid) expect(isB(s.p_state)).toBe(false);
  }
};
const settle = (p: Page) => p.waitForTimeout(800);

test('1 · envio de A em andamento + logout: resposta ignorada; ao voltar para A, reconhece sem conflito', async ({ browser }) => {
  const { ctx, p, f } = await start(browser, { holdSaves: true });
  await edit(p);
  await expect.poll(() => f.held?.length ?? 0).toBe(1);
  const pending = await readState(p);
  await logout(p);
  const metaAtLogout = await readMeta(p);
  f.holdSaves = false;
  f.held!.shift()!(); // servidor grava A e responde depois da saída
  await settle(p);
  expect(await readMeta(p)).toEqual(metaAtLogout); // resposta antiga não mexeu em nada
  expect(f.remotes![A.uid]!.revision).toBe(13);
  await loginAs(p, A.email);
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  await expect(p.getByText('Conflito')).toHaveCount(0);
  expect(same(await readState(p), pending)).toBe(true);
  expect(f.saves).toHaveLength(1);
  noCrossWrites(f);
  await ctx.close();
});

test('2/3/8/10 · envio de A retido → login B → resposta de A chega; edição em B; volta A → B → A', async ({ browser }) => {
  const { ctx, p, f } = await start(browser, { holdSaves: true });
  await edit(p);
  await expect.poll(() => f.held?.length ?? 0).toBe(1);
  const aPending = await readState(p);
  await logout(p);
  f.holdSaves = false;
  await enterB(p); // B vê somente os dados de B
  f.held!.shift()!(); // resposta antiga de A chega com B ativo
  await settle(p);
  expect(isB(await readState(p))).toBe(true);
  expect((await readMeta(p)).userId).toBe(B.uid);
  expect((await readMeta(p)).revision).toBe(40); // revisão de A não "vazou" para B
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  // alteração em B: enviada como B, com dados de B
  await edit(p);
  await expect.poll(() => f.saves.filter((s) => s.uid === B.uid).length).toBe(1);
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect(same(f.remotes![B.uid]!.state, await readState(p))).toBe(true);
  // de volta a A: dados e pendências de A, nunca de B
  await logout(p);
  await loginAs(p, A.email);
  await expect.poll(async () => isA(await readState(p))).toBe(true);
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect(same(f.remotes![A.uid]!.state, aPending)).toBe(true);
  noCrossWrites(f);
  await ctx.close();
});

test('4 · falha de uma operação de A depois do login em B não afeta B', async ({ browser }) => {
  const { ctx, p, f } = await start(browser, { holdSaves: true });
  await edit(p);
  await expect.poll(() => f.held?.length ?? 0).toBe(1);
  await logout(p);
  f.holdSaves = false;
  await enterB(p);
  f.failSaves = 1;
  f.held!.shift()!(); // A falha agora
  await settle(p);
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED); // B não vira "Erro"
  await expect(p.getByText('falha simulada')).toHaveCount(0);
  expect(isB(await readState(p))).toBe(true);
  noCrossWrites(f);
  await ctx.close();
});

test('5 · leitura de A que chega depois da troca para B é ignorada', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  f.holdReads = true;
  await p.goto('/#/conta');
  await p.getByRole('button', { name: 'Sincronizar agora' }).click(); // leitura de A em andamento
  await expect.poll(() => f.heldReads?.length ?? 0).toBe(1);
  await logout(p);
  await loginAs(p, B.email);
  await expect.poll(() => f.heldReads?.length ?? 0).toBe(2); // leitura de B
  f.holdReads = false;
  f.heldReads![1](); // B primeiro
  await expect.poll(async () => isB(await readState(p))).toBe(true);
  await p.goto('/#/');
  await expect(grid(p)).toBeVisible();
  f.heldReads![0](); // resposta antiga de A
  await settle(p);
  expect(isB(await readState(p))).toBe(true);
  expect((await readMeta(p)).userId).toBe(B.uid);
  expect(f.saves).toHaveLength(0);
  await ctx.close();
});

test('6 · rodada extra de A (edição durante o envio) não acontece depois da troca de conta', async ({ browser }) => {
  const { ctx, p, f } = await start(browser, { holdSaves: true });
  await edit(p);
  await expect.poll(() => f.held?.length ?? 0).toBe(1);
  await edit(p); // pendente → geraria 2ª rodada
  await logout(p);
  f.holdSaves = false;
  await enterB(p);
  f.held!.shift()!();
  await settle(p);
  await p.waitForTimeout(2500);
  expect(f.saves.filter((s) => s.uid === A.uid)).toHaveLength(1); // nenhuma 2ª escrita de A
  expect(f.saves.filter((s) => s.uid === B.uid)).toHaveLength(0); // nenhuma escrita como B
  noCrossWrites(f);
  await ctx.close();
});

test('7/9 · pendências de A guardadas na troca; conflito de A aparece só ao voltar para A', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  await ctx.setOffline(true);
  await edit(p); // pendência offline de A
  const aPending = await readState(p);
  await logout(p);
  await ctx.setOffline(false);
  // outro aparelho altera a nuvem de A enquanto isso
  const other = JSON.parse(JSON.stringify(A_STATE)) as St;
  other.records.FIT112 = { ...other.records.FIT112, status: 'aprovada' };
  f.remotes![A.uid] = { state: other, revision: 13 };
  await enterB(p);
  await expect(p.getByText('Conflito')).toHaveCount(0); // B não herda conflito de A
  expect(await p.evaluate((u) => !!localStorage.getItem(`grade-ufrj-cs:pendencias:${u}`), A.uid)).toBe(true);
  await logout(p);
  await loginAs(p, A.email);
  await expect(nuvem(p)).toHaveAttribute('aria-label', 'Nuvem: Conflito — escolha uma versão');
  expect(same(await readState(p), aPending)).toBe(true); // pendência de A recuperada, não descartada
  expect(same(f.remotes![A.uid]!.state, other)).toBe(true); // nuvem de A intacta
  noCrossWrites(f);
  await ctx.close();
});

test('11 · logout (em outra aba) durante a recuperação de dados ilegíveis: resposta posterior sem efeito', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  await p.evaluate(() => localStorage.setItem('grade-ufrj-cs:state', '{"corrompido":'));
  await p.evaluate(() => localStorage.removeItem('grade-ufrj-cs:confirmado')); // sem cópia confiável: tela de recuperação (com cópia: integridade.spec, grupo F)
  f.failReads = 1;
  await p.reload();
  await expect(p.getByText('Não foi possível carregar seus dados')).toBeVisible();
  const p2 = await ctx.newPage();
  await p2.goto('/#/conta');
  await expect(p2.getByRole('button', { name: 'Sair', exact: true })).toBeVisible();
  await expect(nuvem(p2)).toHaveAttribute('aria-label', SYNCED); // leitura própria da aba 2 já concluída
  f.holdReads = true;
  await p.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect.poll(() => f.heldReads?.length ?? 0).toBe(1);
  await logout(p2); // sessão encerrada (outra aba) enquanto a leitura de A está em voo
  await expect(p.getByRole('button', { name: 'Entrar' })).toBeVisible();
  const meta = await readMeta(p);
  const stored = await readState(p);
  f.holdReads = false;
  for (const release of f.heldReads!) release();
  await settle(p);
  await expect(p.getByRole('button', { name: 'Entrar' })).toBeVisible();
  await expect(grid(p)).toHaveCount(0);
  expect(await readMeta(p)).toEqual(meta); // resposta antiga sem efeito na meta
  expect(await readState(p)).toEqual(stored); // nem nos dados
  expect(f.saves).toHaveLength(0);
  await ctx.close();
});

test('12 · renovação de token da mesma conta não invalida a sincronização', async ({ browser }) => {
  const { ctx, p, f } = await start(browser, { sessionTtl: 20 });
  await p.reload(); // sessão perto de expirar → o cliente renova o token
  await expect.poll(() => f.refreshes ?? 0).toBeGreaterThan(0);
  await expect(grid(p)).toBeVisible();
  await edit(p);
  await expect.poll(() => f.saves.length).toBe(1);
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect(f.saves[0].uid).toBe(A.uid);
  expect(same(f.remotes![A.uid]!.state, await readState(p))).toBe(true);
  await ctx.close();
});

test('13 · autenticação expirada durante o envio: erro, pendência mantida, sem laço', async ({ browser }) => {
  const { ctx, p, f } = await start(browser, { expireSaves: 1 });
  await edit(p);
  await expect(nuvem(p)).toHaveAttribute('aria-label', 'Nuvem: Erro de sincronização');
  await p.waitForTimeout(4000);
  expect(f.saves).toHaveLength(1); // nenhuma repetição automática em laço
  expect((await readMeta(p)).dirty).toBe(true);
  expect(same(f.remotes![A.uid]!.state, A_STATE)).toBe(true);
  await ctx.close();
});

test('14 · "Sair e apagar" durante um envio: nada é recriado depois da resposta', async ({ browser }) => {
  const { ctx, p, f } = await start(browser, { holdSaves: true });
  await edit(p);
  await expect.poll(() => f.held?.length ?? 0).toBe(1);
  await logout(p, false);
  f.held!.shift()!();
  await settle(p);
  await expect(p.getByRole('button', { name: 'Entrar' })).toBeVisible();
  // nenhum dado ou vínculo de A sobrevive/é recriado (o app recém-aberto só tem o estado inicial vazio)
  const left = await p.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('grade-ufrj-cs:')).map((k) => [k, localStorage.getItem(k)])));
  expect(isA(JSON.parse(left['grade-ufrj-cs:state'] ?? 'null')?.state)).toBe(false);
  expect(JSON.parse(left['grade-ufrj-cs:sync'] ?? 'null')?.userId ?? null).toBeNull();
  expect(Object.keys(left).some((k) => k.includes('pendencias') || k.includes('backup'))).toBe(false);
  await ctx.close();
});

// ---- achados da revisão independente ----

test('R1 · desfazer depois da troca de conta não traz os dados de A de volta (nem os envia a B)', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  await logout(p);
  await enterB(p);
  await p.keyboard.press('Control+z');
  await p.waitForTimeout(3000); // tempo do envio automático após alteração
  expect(isB(await readState(p))).toBe(true);
  expect(f.saves.filter((s) => s.uid === B.uid)).toHaveLength(0);
  expect(isA(f.remotes![B.uid]!.state)).toBe(false);
  noCrossWrites(f);
  await ctx.close();
});

test('R2 · nota reparada viaja com as pendências de A: ao voltar para A, a nota válida da nuvem é mantida', async ({ browser }) => {
  const a8 = JSON.parse(JSON.stringify(A_STATE));
  a8.records.EEL170.grade = 8;
  const { ctx, p, f } = await start(browser, {
    remotes: { [A.uid]: { state: a8, revision: 12 }, [B.uid]: { state: B_STATE, revision: 40 } },
  });
  await logout(p);
  await p.evaluate(() => {
    const env = JSON.parse(localStorage.getItem('grade-ufrj-cs:state')!);
    env.state.records.EEL170.grade = null; // nota gravada inválida por versão antiga
    localStorage.setItem('grade-ufrj-cs:state', JSON.stringify(env));
    const m = JSON.parse(localStorage.getItem('grade-ufrj-cs:sync')!);
    localStorage.setItem('grade-ufrj-cs:sync', JSON.stringify({ ...m, dirty: true }));
  });
  await p.reload(); // reparo no carregamento → marca da conta A
  await enterB(p); // pendências de A guardadas (com a marca)
  await logout(p);
  await loginAs(p, A.email);
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect((f.remotes![A.uid]!.state as { records: Record<string, { grade?: number }> }).records.EEL170.grade).toBe(8);
  expect(((await readState(p)) as { records: Record<string, { grade?: number }> }).records.EEL170.grade).toBe(8);
  for (const s of f.saves.filter((x) => x.uid === A.uid)) expect((s.p_state as { records: Record<string, { grade?: number }> }).records.EEL170.grade).toBe(8);
  noCrossWrites(f);
  await ctx.close();
});

test('R5 · leitura de A respondida com o token de B (corrida de troca de conta) nunca remove a proteção do reparo', async ({ browser }) => {
  const a8 = JSON.parse(JSON.stringify(A_STATE));
  a8.records.EEL170.grade = 8;
  const { ctx, p, f } = await start(browser, {
    remotes: { [A.uid]: { state: a8, revision: 12 }, [B.uid]: { state: B_STATE, revision: 40 } },
  });
  await p.evaluate(() => {
    const env = JSON.parse(localStorage.getItem('grade-ufrj-cs:state')!);
    env.state.records.EEL170.grade = null; // nota gravada inválida → reparo protegido
    localStorage.setItem('grade-ufrj-cs:state', JSON.stringify(env));
    const m = JSON.parse(localStorage.getItem('grade-ufrj-cs:sync')!);
    localStorage.setItem('grade-ufrj-cs:sync', JSON.stringify({ ...m, dirty: true }));
  });
  f.readAsUid = B.uid; // o servidor vê a leitura como B (RLS esconde a linha de A)
  await p.reload();
  await expect(grid(p)).toBeVisible();
  await p.waitForTimeout(2500);
  const grade = () => (f.remotes![A.uid]!.state as { records: Record<string, { grade?: number }> }).records.EEL170.grade;
  expect(grade()).toBe(8);
  for (const s of f.saves) expect((s.p_state as { records: Record<string, { grade?: number }> }).records.EEL170.grade).toBe(8);
  await expect(nuvem(p)).not.toHaveAttribute('aria-label', SYNCED);
  const prot = () => p.evaluate(() => (JSON.parse(localStorage.getItem('grade-ufrj-cs:state')!).repair ?? []).length);
  expect(await prot()).toBe(1);
  // corrida encerrada: a leitura correta reconcilia e a nota 8 volta
  f.readAsUid = undefined;
  await p.goto('/#/conta');
  await p.getByRole('button', { name: 'Sincronizar agora' }).click();
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect(grade()).toBe(8);
  expect(((await readState(p)) as { records: Record<string, { grade?: number }> }).records.EEL170.grade).toBe(8);
  noCrossWrites(f);
  await ctx.close();
});

test('R3 · duas abas: troca de conta na aba 1 → a aba 2 nunca envia dados de A para B', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  const p2 = await ctx.newPage();
  await p2.goto('/');
  await expect(grid(p2)).toBeVisible();
  await logout(p);
  await enterB(p);
  await settle(p2);
  await p2.goto('/#/');
  await expect(grid(p2)).toBeVisible();
  await edit(p2); // edição na aba 2, já como B
  await expect.poll(() => f.saves.filter((s) => s.uid === B.uid).length).toBeGreaterThan(0);
  await settle(p2);
  expect(isB(f.remotes![B.uid]!.state)).toBe(true);
  noCrossWrites(f);
  await ctx.close();
});

test('R4 · troca de conta com falha ao gravar os dados: não troca; nada de A vai para B; nada se perde', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  await ctx.addInitScript(() => {
    const orig = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k: string, v: string) {
      const rx = localStorage.getItem('e2e:falha');
      if (rx && new RegExp(rx).test(k)) throw new DOMException('cota simulada', 'QuotaExceededError');
      return orig.call(this, k, v);
    };
  });
  await p.evaluate(() => navigator.serviceWorker.ready); // sem isso, recarregar sem rede só funciona se ele já tiver instalado
  await ctx.setOffline(true);
  await p.reload();
  await expect(grid(p)).toBeVisible();
  await edit(p); // pendência de A
  const aPending = await readState(p);
  await ctx.setOffline(false);
  await logout(p);
  await p.evaluate(() => localStorage.setItem('e2e:falha', '^grade-ufrj-cs:state$'));
  await loginAs(p, B.email);
  await expect(p.getByRole('button', { name: 'Entrar' })).toBeVisible();
  expect(f.saves.filter((s) => s.uid === B.uid)).toHaveLength(0);
  expect(same(await readState(p), aPending)).toBe(true); // dados de A intactos no aparelho
  await p.evaluate(() => localStorage.removeItem('e2e:falha'));
  await p.reload();
  await enterB(p); // agora troca normalmente
  noCrossWrites(f);
  await logout(p);
  await loginAs(p, A.email);
  await expect.poll(async () => same(await readState(p), aPending)).toBe(true); // pendências de A recuperadas
  noCrossWrites(f);
  await ctx.close();
});
