import { writeFileSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { fakeSupabase, grid, login, readMeta, readState, type Fake } from './fake-supabase';

/**
 * remoção AUTOMÁTICA de nota inválida (reparo) nunca vira exclusão na nuvem.
 * Dados sintéticos; Supabase falso. Nuvem: EEL170 aprovada nota 8; MAC118 reprovada com tentativa nota 3.
 */
test.use({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });

type Rec = { status: string; grade?: number | null; attempts: Array<{ term: string; result: string; grade?: number | null }> };
type St = { records: Record<string, Rec>; settings: { theme: string } };
let REMOTE: St;
const nuvem = (p: Page) => p.locator('button[aria-label^="Nuvem:"]');
const SYNCED = 'Nuvem: Sincronizado';
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

test.beforeAll(async ({ browser }) => {
  const ctx = await browser.newContext();
  const f: Fake = { remote: null, saves: [], failReads: 0, readDelayMs: 0 };
  await fakeSupabase(ctx, f);
  const p = await ctx.newPage();
  await p.goto('/');
  await login(p);
  await expect(grid(p)).toBeVisible();
  REMOTE = (await readState(p)) as St;
  REMOTE.records.EEL170 = { ...REMOTE.records.EEL170, status: 'aprovada', grade: 8 };
  REMOTE.records.MAC118 = { ...REMOTE.records.MAC118, status: 'reprovada', attempts: [{ term: '2026/1', result: 'reprovada', grade: 3 }] };
  await ctx.close();
});

/** aparelho sincronizado com a nuvem (rev 12); em seguida o armazenamento local é adulterado como em versões antigas */
async function start(browser: Browser, remote: St = REMOTE, extra: Partial<Fake> = {}) {
  const ctx = await browser.newContext();
  const f: Fake = { remote: { state: clone(remote), revision: 12 }, saves: [], failReads: 0, readDelayMs: 0, ...extra };
  await fakeSupabase(ctx, f);
  const p = await ctx.newPage();
  await p.goto('/');
  await login(p);
  await expect(grid(p)).toBeVisible();
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  return { ctx, p, f };
}
/** grava no aparelho um estado com nota inválida (NaN → null) e, opcionalmente, alterações offline legítimas pendentes */
async function corrupt(p: Page, opts: { attempt?: boolean; legit?: boolean; dirty?: boolean } = {}) {
  await p.evaluate((o) => {
    const env = JSON.parse(localStorage.getItem('grade-ufrj-cs:state')!);
    env.state.records.EEL170.grade = null;
    if (o.attempt) env.state.records.MAC118.attempts[0].grade = 99;
    if (o.legit) {
      // alteração do usuário: gravada junto com a pendência dela, como o app faz
      const a = env.state.records.FIT112;
      env.state.records.FIT112 = { ...a, status: 'cursando' };
      env.delta = [...(env.delta ?? []), { p: 'r/FIT112', a, b: env.state.records.FIT112 }];
    }
    localStorage.setItem('grade-ufrj-cs:state', JSON.stringify(env));
    const m = JSON.parse(localStorage.getItem('grade-ufrj-cs:sync')!);
    if (o.dirty !== false) localStorage.setItem('grade-ufrj-cs:sync', JSON.stringify({ ...m, dirty: true }));
  }, opts);
}
const remoteSt = (f: Fake) => f.remote!.state as St;
/** quantidade de campos protegidos gravados no envelope do estado (proteção persistente do reparo) */
const protection = (p: Page) => p.evaluate(() => (JSON.parse(localStorage.getItem('grade-ufrj-cs:state') ?? 'null')?.repair ?? []).length as number);
const local = async (p: Page) => (await readState(p)) as St;
const noDestructiveSave = (f: Fake) => {
  for (const s of f.saves) expect((s.p_state as St).records.EEL170.grade).toBe(8);
};

test('reprodução exata: nota local inválida + nota remota 8 (mesma revisão, pendente) → nuvem mantém 8', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  await corrupt(p);
  await p.reload();
  await expect(grid(p)).toBeVisible();
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect(remoteSt(f).records.EEL170.grade).toBe(8);
  noDestructiveSave(f);
  expect((await local(p)).records.EEL170.grade).toBe(8);
  await expect(p.getByText(/Nota válida da nuvem mantida em EEL170/)).toBeVisible();
  expect(await protection(p)).toBe(0);
  await ctx.close();
});

test('nota inválida + alterações offline legítimas: as duas coisas sobrevivem', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  await corrupt(p, { legit: true });
  await p.reload();
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect(f.saves.length).toBeGreaterThan(0);
  expect(remoteSt(f).records.FIT112.status).toBe('cursando'); // alteração legítima enviada
  expect(remoteSt(f).records.EEL170.grade).toBe(8); // nota remota preservada
  noDestructiveSave(f);
  await ctx.close();
});

test('nota remota ausente: nada é inventado', async ({ browser }) => {
  const r = clone(REMOTE);
  delete r.records.EEL170.grade;
  const { ctx, p, f } = await start(browser, r);
  await corrupt(p, { legit: true });
  await p.reload();
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect('grade' in (await local(p)).records.EEL170).toBe(false);
  expect('grade' in remoteSt(f).records.EEL170).toBe(false);
  await ctx.close();
});

test('nota inválida nos dois lados: removida, avisada, nada inventado', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  await corrupt(p);
  const bad = clone(REMOTE);
  bad.records.EEL170.grade = null;
  f.remote = { state: bad, revision: 12 };
  await p.reload();
  await expect(p.getByText(/Nota inválida da nuvem ignorada em EEL170/)).toBeVisible();
  await expect(grid(p)).toBeVisible();
  expect('grade' in (await local(p)).records.EEL170).toBe(false);
  for (const s of f.saves) expect((s.p_state as St).records.EEL170.grade ?? undefined).toBeUndefined();
  await ctx.close();
});

test('várias notas inválidas (disciplina e tentativa): todas recebem o valor válido da nuvem', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  await corrupt(p, { attempt: true });
  await p.reload();
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  const s = await local(p);
  expect(s.records.EEL170.grade).toBe(8);
  expect(s.records.MAC118.attempts[0].grade).toBe(3);
  expect(remoteSt(f).records.MAC118.attempts[0].grade).toBe(3);
  noDestructiveSave(f);
  await ctx.close();
});

test('recuperação offline, fechar/reabrir offline, reconexão: nada enviado antes de reconciliar; nota preservada', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  await p.evaluate(() => navigator.serviceWorker.ready);
  await corrupt(p);
  await ctx.setOffline(true);
  await p.reload();
  await expect(grid(p)).toBeVisible();
  await p.reload(); // fechar e reabrir durante a recuperação
  await expect(grid(p)).toBeVisible();
  expect(await protection(p)).toBeGreaterThan(0);
  expect(f.saves).toHaveLength(0);
  await ctx.setOffline(false);
  await p.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect(remoteSt(f).records.EEL170.grade).toBe(8);
  expect((await local(p)).records.EEL170.grade).toBe(8);
  noDestructiveSave(f);
  await ctx.close();
});

test('outro aparelho alterou a nuvem durante a recuperação: conflito explícito, nuvem intacta', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  await corrupt(p, { legit: true });
  const other = clone(REMOTE);
  other.records.EEL170.grade = 9;
  other.records.IQG111 = { ...other.records.IQG111, status: 'aprovada' };
  f.remote = { state: other, revision: 13 };
  await p.reload();
  await expect(nuvem(p)).toHaveAttribute('aria-label', 'Nuvem: Conflito — escolha uma versão');
  expect(f.saves).toHaveLength(0);
  expect(remoteSt(f).records.EEL170.grade).toBe(9);
  expect((await local(p)).records.EEL170.grade).toBe(9); // a versão do aparelho também não apaga a nota
  expect((await local(p)).records.FIT112.status).toBe('cursando');
  await ctx.close();
});

test('falha de rede durante a reconciliação: nada enviado, marca mantida; reconcilia depois', async ({ browser }) => {
  const { ctx, p, f } = await start(browser, REMOTE);
  await corrupt(p);
  f.failReads = 1;
  await p.reload();
  await expect(nuvem(p)).toHaveAttribute('aria-label', 'Nuvem: Erro de sincronização');
  expect(f.saves).toHaveLength(0);
  expect(await protection(p)).toBeGreaterThan(0);
  await p.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect(remoteSt(f).records.EEL170.grade).toBe(8);
  noDestructiveSave(f);
  await ctx.close();
});

test('resposta remota atrasada com edição no meio: edição enviada e nota preservada', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  await corrupt(p);
  f.readDelayMs = 2500;
  await p.reload();
  await expect(grid(p)).toBeVisible();
  await p.locator('[aria-label^="Ativar tema"]').first().click(); // edição legítima durante a leitura
  const theme = (await local(p)).settings.theme;
  f.readDelayMs = 0;
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED, { timeout: 15000 });
  expect(remoteSt(f).settings.theme).toBe(theme);
  expect(remoteSt(f).records.EEL170.grade).toBe(8);
  noDestructiveSave(f);
  await ctx.close();
});

test('exclusão INTENCIONAL de uma nota válida é enviada (diferente do reparo)', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  await p.locator('[data-code="EEL170"]').tap();
  await p.locator('[data-code="EEL170"]').tap();
  const nota = p.getByLabel('Nota', { exact: true });
  await expect(nota).toHaveValue(/8/);
  await nota.fill('');
  await nota.blur();
  await expect.poll(() => f.saves.length).toBe(1);
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect('grade' in remoteSt(f).records.EEL170).toBe(false);
  expect(await protection(p)).toBe(0);
  await ctx.close();
});

test('o usuário informa nova nota antes da reconciliação: vale a dele, não a da nuvem', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  await corrupt(p);
  await p.evaluate(() => navigator.serviceWorker.ready); // sem isso, recarregar sem rede só funciona se ele já tiver instalado
  await ctx.setOffline(true);
  await p.reload();
  await expect(grid(p)).toBeVisible();
  await p.locator('[data-code="EEL170"]').tap();
  await p.locator('[data-code="EEL170"]').tap();
  const nota = p.getByLabel('Nota', { exact: true });
  await nota.fill('9,5');
  await nota.blur();
  await ctx.setOffline(false);
  await p.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect(remoteSt(f).records.EEL170.grade).toBe(9.5);
  expect((await readMeta(p)).dirty).toBe(false);
  await ctx.close();
});

// ---- identidade da tentativa e falhas de armazenamento ----

type Att = { term: string; result: string; grade?: number | null };
/** nenhum payload enviado ao servidor apagou a nota `grade` da tentativa `term` de `code` */
const keepsAttemptGrade = (f: Fake, code: string, term: string, grade: number) => {
  for (const s of f.saves) {
    const a = ((s.p_state as St).records[code].attempts as Att[]).filter((x) => x.term === term);
    for (const x of a) expect(x.grade).toBe(grade);
  }
};
/** falha de armazenamento seletiva: setItem lança QuotaExceededError para as chaves que casarem com `e2e:falha` */
async function storageFaults(ctx: import('@playwright/test').BrowserContext) {
  await ctx.addInitScript(() => {
    const orig = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k: string, v: string) {
      const rx = localStorage.getItem('e2e:falha');
      if (rx && new RegExp(rx).test(k)) throw new DOMException('cota simulada', 'QuotaExceededError');
      return orig.call(this, k, v);
    };
  });
}
const TWO_ATTEMPTS = () => {
  const r = clone(REMOTE);
  r.records.MAC118 = { ...r.records.MAC118, status: 'reprovada', attempts: [{ term: '2025/2', result: 'reprovada', grade: 2 }, { term: '2026/1', result: 'reprovada', grade: 3 }] };
  return r;
};

test('identidade · reprodução exata: tentativa deslocada (1ª removida offline) → identidade não comprovada: conflito, nada enviado, nota 3 intacta', async ({ browser }) => {
  const { ctx, p, f } = await start(browser, TWO_ATTEMPTS());
  await shifted(p, [{ term: '2026/1', result: 'reprovada', grade: null }]); // 2025/2 removida; nota inválida
  await p.reload();
  await expect(nuvem(p)).toHaveAttribute('aria-label', CONFLITO);
  await p.waitForTimeout(1500);
  expect(f.saves).toHaveLength(0);
  expect(await protection(p)).toBe(1);
  expect(((remoteSt(f).records.MAC118.attempts as Att[]).find((a) => a.term === '2026/1'))!.grade).toBe(3);
  await ctx.close();
});

test('identidade · histórico legado intacto: a nota 3 da MESMA tentativa volta automaticamente e sincroniza', async ({ browser }) => {
  const { ctx, p, f } = await start(browser, TWO_ATTEMPTS());
  await shifted(p, [{ term: '2025/2', result: 'reprovada', grade: 2 }, { term: '2026/1', result: 'reprovada', grade: null }]);
  await p.reload();
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  keepsAttemptGrade(f, 'MAC118', '2026/1', 3);
  expect(((await local(p)).records.MAC118.attempts as Att[]).map((a) => a.grade)).toEqual([2, 3]);
  expect(await protection(p)).toBe(0);
  await ctx.close();
});

test('armazenamento · reprodução: falha ao gravar a proteção do reparo (QuotaExceededError) → nota remota 8 preservada', async ({ browser }) => {
  const { ctx: c2, p, f } = await start(browser);
  await storageFaults(c2);
  await corrupt(p);
  await p.evaluate(() => localStorage.setItem('e2e:falha', '^grade-ufrj-cs:(state|reparo-pendente)$'));
  await p.reload();
  await expect(grid(p)).toBeVisible();
  await p.waitForTimeout(3500);
  noDestructiveSave(f);
  expect(remoteSt(f).records.EEL170.grade).toBe(8);
  await c2.close();
});

/** gravação local com a nuvem na rev. 12 (duas tentativas) e o histórico do aparelho alterado offline */
async function shifted(p: Page, atts: Att[]) {
  await p.evaluate((a) => {
    const env = JSON.parse(localStorage.getItem('grade-ufrj-cs:state')!);
    env.state.records.MAC118.attempts = a;
    localStorage.setItem('grade-ufrj-cs:state', JSON.stringify(env));
    const m = JSON.parse(localStorage.getItem('grade-ufrj-cs:sync')!);
    localStorage.setItem('grade-ufrj-cs:sync', JSON.stringify({ ...m, dirty: true }));
  }, atts);
}
const CONFLITO = 'Nuvem: Conflito — escolha uma versão';

test('identidade · inconclusivo (tentativa com período alterado): nada enviado, proteção mantida após fechar/reabrir; "nuvem" restaura', async ({ browser }) => {
  const { ctx, p, f } = await start(browser, TWO_ATTEMPTS());
  await shifted(p, [{ term: '2025/2', result: 'reprovada', grade: 2 }, { term: '2026/2', result: 'reprovada', grade: null }]);
  await p.reload();
  await expect(nuvem(p)).toHaveAttribute('aria-label', CONFLITO);
  await expect(p.getByText(/Não foi possível confirmar com segurança a nota de MAC118/)).toBeVisible();
  expect(f.saves).toHaveLength(0);
  expect(await protection(p)).toBe(1);
  await p.reload(); // fechar e reabrir durante a reconciliação inconclusiva
  await expect(nuvem(p)).toHaveAttribute('aria-label', CONFLITO);
  expect(f.saves).toHaveLength(0);
  expect(await protection(p)).toBe(1);
  await p.evaluate(() => window.dispatchEvent(new Event('online'))); // reconexão: continua bloqueado, sem laço
  await p.waitForTimeout(1500);
  expect(f.saves).toHaveLength(0);
  await p.goto('/#/conta');
  await p.getByRole('button', { name: 'Usar a versão da nuvem' }).click();
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect(f.saves).toHaveLength(0);
  expect(await protection(p)).toBe(0);
  expect(((await local(p)).records.MAC118.attempts as Att[]).map((a) => a.grade)).toEqual([2, 3]);
  await ctx.close();
});

test('identidade · inconclusivo: "manter este dispositivo" é a decisão intencional (única forma de enviar)', async ({ browser }) => {
  const { ctx, p, f } = await start(browser, TWO_ATTEMPTS());
  await shifted(p, [{ term: '2025/2', result: 'reprovada', grade: 2 }, { term: '2026/2', result: 'reprovada', grade: null }]);
  await p.reload();
  await expect(nuvem(p)).toHaveAttribute('aria-label', CONFLITO);
  await p.goto('/#/conta');
  await p.getByRole('button', { name: 'Manter este dispositivo' }).click();
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect(f.saves).toHaveLength(1);
  expect(await protection(p)).toBe(0);
  await ctx.close();
});

test('identidade · tentativa ambígua (duas iguais no aparelho): bloqueado, nada escolhido', async ({ browser }) => {
  const { ctx, p, f } = await start(browser, TWO_ATTEMPTS());
  await shifted(p, [{ term: '2026/1', result: 'reprovada', grade: null }, { term: '2026/1', result: 'reprovada' }]);
  await p.reload();
  await expect(nuvem(p)).toHaveAttribute('aria-label', CONFLITO);
  expect(f.saves).toHaveLength(0);
  expect(((await local(p)).records.MAC118.attempts as Att[]).every((a) => a.grade === undefined)).toBe(true);
  await ctx.close();
});

for (const [nome, rx] of [
  ['falha só da proteção (chave antiga)', '^grade-ufrj-cs:reparo-pendente$'],
  ['falha do envelope do estado', '^grade-ufrj-cs:state$'],
  ['armazenamento inteiro indisponível', '^grade-ufrj-cs:'],
] as const) {
  test(`armazenamento · reinício: nota inválida → ${nome} → fechar → reabrir com armazenamento normal → sincroniza sem apagar a nota`, async ({ browser }) => {
    const { ctx, p, f } = await start(browser);
    await storageFaults(ctx);
    await corrupt(p, { legit: true });
    await p.evaluate(() => navigator.serviceWorker.ready); // sem isso, recarregar sem rede só funciona se ele já tiver instalado
    await ctx.setOffline(true);
    await p.evaluate((r) => localStorage.setItem('e2e:falha', r), rx);
    await p.reload(); // encontra a nota inválida; a gravação falha (offline: nada a enviar)
    await expect(grid(p)).toBeVisible();
    await p.close(); // o app é fechado
    const p2 = await ctx.newPage();
    await p2.goto('/'); // reaberto (ainda com falha) …
    await expect(grid(p2)).toBeVisible();
    await p2.evaluate(() => localStorage.removeItem('e2e:falha')); // … o armazenamento volta a funcionar
    await p2.reload();
    await expect(grid(p2)).toBeVisible();
    await ctx.setOffline(false);
    await p2.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(nuvem(p2)).toHaveAttribute('aria-label', SYNCED);
    noDestructiveSave(f);
    expect(remoteSt(f).records.EEL170.grade).toBe(8);
    await ctx.close();
  });
}

test('armazenamento · armazenamento falha DURANTE a sessão: proteção em memória bloqueia; nunca "Sincronizado" com nota perdida', async ({ browser }) => {
  const r = TWO_ATTEMPTS();
  const { ctx, p, f } = await start(browser, r);
  await storageFaults(ctx);
  await shifted(p, [{ term: '2025/2', result: 'reprovada', grade: 2 }, { term: '2026/2', result: 'reprovada', grade: null }]);
  await p.evaluate(() => localStorage.setItem('e2e:falha', '^grade-ufrj-cs:'));
  await p.reload();
  await expect(nuvem(p)).toHaveAttribute('aria-label', CONFLITO);
  for (const ev of ['online', 'visibilitychange']) await p.evaluate((e) => (e === 'online' ? window : document).dispatchEvent(new Event(e)), ev); // reconexão e retorno ao app
  await p.waitForTimeout(3000);
  expect(f.saves).toHaveLength(0);
  await expect(nuvem(p)).not.toHaveAttribute('aria-label', SYNCED);
  await ctx.close();
});

// ---- revisão independente (rodada 3) ----
async function offlineRepaired(browser: Browser) {
  const s = await start(browser);
  await corrupt(s.p, { legit: true });
  await s.p.evaluate(() => navigator.serviceWorker.ready); // sem isso, recarregar sem rede só funciona se ele já tiver instalado
  await s.ctx.setOffline(true);
  await s.p.reload();
  await expect(grid(s.p)).toBeVisible();
  expect(await protection(s.p)).toBe(1);
  return s;
}
async function reconnect(p: Page) {
  await p.context().setOffline(false);
  await p.evaluate(() => window.dispatchEvent(new Event('online')));
}

test('rev3 · aplicar plano simulado NÃO remove a proteção (não é importação)', async ({ browser }) => {
  const { ctx, p, f } = await start(browser);
  await corrupt(p, { legit: true });
  await p.evaluate(() => {
    const env = JSON.parse(localStorage.getItem('grade-ufrj-cs:state')!);
    const a = env.state.records.EEL270;
    env.state.records.EEL270 = { ...a, status: 'pendente', plannedPeriod: 4 };
    env.delta.push({ p: 'r/EEL270', a, b: env.state.records.EEL270 });
    localStorage.setItem('grade-ufrj-cs:state', JSON.stringify(env));
  });
  await p.evaluate(() => navigator.serviceWorker.ready); // sem isso, recarregar sem rede só funciona se ele já tiver instalado
  await ctx.setOffline(true);
  await p.reload();
  await expect(grid(p)).toBeVisible();
  expect(await protection(p)).toBe(1);
  p.on('dialog', (d) => void d.accept());
  await p.getByRole('link', { name: 'Planejar' }).or(p.getByRole('button', { name: 'Planejar' })).first().click();
  const sel = p.getByLabel('Período simulado de EEL270');
  await sel.click();
  await p.getByRole('option', { name: '5º', exact: true }).click();
  await p.getByRole('button', { name: 'Aplicar plano simulado' }).click();
  await expect(p.getByText('Plano simulado aplicado')).toBeVisible();
  expect(await protection(p)).toBe(1);
  await reconnect(p);
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  noDestructiveSave(f);
  expect(remoteSt(f).records.EEL170.grade).toBe(8);
  await ctx.close();
});

test('rev3 · tocar na situação ATUAL da disciplina não remove a proteção', async ({ browser }) => {
  const { ctx, p, f } = await offlineRepaired(browser);
  await p.locator('[data-code="EEL170"]').tap();
  await p.locator('[data-code="EEL170"]').tap();
  await p.getByRole('radio', { name: /Aprovada/ }).click(); // já aprovada (registro legado: preenche approvedTerm)
  await p.waitForTimeout(300);
  expect(await protection(p)).toBe(1);
  await reconnect(p);
  // aprovação não comprovadamente idêntica (período de aprovação passou a existir só no aparelho) → decisão do usuário
  await expect(nuvem(p)).toHaveAttribute('aria-label', CONFLITO);
  await p.waitForTimeout(1000);
  expect(await protection(p)).toBe(1);
  noDestructiveSave(f);
  expect(remoteSt(f).records.EEL170.grade).toBe(8);
  await ctx.close();
});

// ---- decisão explícita ----
for (const status of ['cursando', 'reprovada', 'pendente', 'planejada'] as const) {
  test(`def · mudar a situação (aprovada → ${status}) não remove a proteção nem apaga a nota 8`, async ({ browser }) => {
    const { ctx, p, f } = await offlineRepaired(browser);
    await p.locator('[data-code="EEL170"]').tap();
    await p.locator('[data-code="EEL170"]').tap();
    await p.getByRole('radio', { name: new RegExp(status, 'i') }).click();
    await p.waitForTimeout(300);
    expect(await protection(p)).toBe(1);
    await reconnect(p);
    await p.waitForTimeout(3500);
    noDestructiveSave(f);
    expect(remoteSt(f).records.EEL170.grade).toBe(8);
    await expect(nuvem(p)).not.toHaveAttribute('aria-label', SYNCED);
    await ctx.close();
  });
}

test('def · duplicar tentativa e remover a original: a nova NUNCA herda a nota da removida', async ({ browser }) => {
  const r = clone(REMOTE);
  r.records.MAC118 = { ...r.records.MAC118, status: 'reprovada', attempts: [{ term: '2026/1', result: 'reprovada', grade: 3 }] };
  const { ctx, p, f } = await start(browser, r);
  await p.evaluate(() => {
    const env = JSON.parse(localStorage.getItem('grade-ufrj-cs:state')!);
    env.state.records.MAC118.attempts[0].grade = null;
    localStorage.setItem('grade-ufrj-cs:state', JSON.stringify(env));
  });
  await p.evaluate(() => navigator.serviceWorker.ready); // sem isso, recarregar sem rede só funciona se ele já tiver instalado
  await ctx.setOffline(true);
  await p.reload();
  await expect(grid(p)).toBeVisible();
  p.on('dialog', (d) => void d.accept());
  await p.locator('[data-code="MAC118"]').tap();
  await p.locator('[data-code="MAC118"]').tap();
  await p.getByLabel('Semestre').fill('2026/1');
  await p.getByRole('button', { name: 'Registrar reprovação' }).click(); // nova tentativa idêntica
  const novas = p.getByRole('button', { name: /Remover tentativa/ });
  await expect(novas).toHaveCount(2);
  await novas.first().click(); // remove a original (primeira)
  await reconnect(p);
  await p.waitForTimeout(3500);
  const att = ((await local(p)).records.MAC118.attempts as Att[]);
  expect(att).toHaveLength(1);
  expect(att[0].grade).toBeUndefined(); // nada transferido
  for (const s of f.saves) for (const a of (s.p_state as St).records.MAC118.attempts as Att[]) expect(a.grade ?? undefined).not.toBe(3);
  await ctx.close();
});

// ---- importação de backup com reparo pendente ----
/** backup exportável do estado atual do aparelho (sem a marca de proteção, como a exportação real), opcionalmente alterado */
async function backupFile(p: Page, path: string, mutate?: (st: St) => void) {
  const env = await p.evaluate(() => JSON.parse(localStorage.getItem('grade-ufrj-cs:state')!));
  delete env.repair;
  delete env.owner;
  mutate?.(env.state);
  writeFileSync(path, JSON.stringify(env));
}
async function importBackup(p: Page, path: string) {
  await p.goto('/#/config');
  await p.getByTestId('import-input').setInputFiles(path);
  await p.getByRole('button', { name: /Substituir dados atuais/ }).click();
  await expect(p.getByText('Backup importado').last()).toBeVisible();
}

test('imp · importar backup do estado reparado NÃO remove a proteção; nuvem mantém 8', async ({ browser }, info) => {
  const { ctx, p, f } = await offlineRepaired(browser);
  const file = info.outputPath('reparado.json');
  await backupFile(p, file);
  await importBackup(p, file);
  expect(await protection(p)).toBe(1);
  await reconnect(p);
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  noDestructiveSave(f);
  expect(remoteSt(f).records.EEL170.grade).toBe(8);
  expect((await local(p)).records.EEL170.grade).toBe(8); // mesma aprovação comprovada → nota da nuvem volta
  expect((await local(p)).records.FIT112.status).toBe('cursando'); // alteração legítima preservada
  expect(await protection(p)).toBe(0);
  await ctx.close();
});

test('imp · backup diferente (aprovação não comprovável): conflito explícito, nada enviado; desfazer volta com a proteção', async ({ browser }, info) => {
  const { ctx, p, f } = await offlineRepaired(browser);
  const file = info.outputPath('outro.json');
  await backupFile(p, file, (st) => {
    st.records.EEL170 = { ...st.records.EEL170, status: 'cursando' };
  });
  await importBackup(p, file);
  expect(await protection(p)).toBe(1);
  await p.getByRole('button', { name: 'Desfazer' }).first().click(); // desfazer a importação
  expect((await local(p)).records.EEL170.status).toBe('aprovada');
  expect(await protection(p)).toBe(1);
  await importBackup(p, file); // importa de novo e reconecta
  await reconnect(p);
  await expect(nuvem(p)).toHaveAttribute('aria-label', CONFLITO);
  await p.waitForTimeout(1000);
  expect(f.saves).toHaveLength(0);
  expect(await protection(p)).toBe(1);
  await p.goto('/#/conta');
  await p.getByRole('button', { name: 'Usar a versão da nuvem' }).click();
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect(remoteSt(f).records.EEL170.grade).toBe(8);
  expect((await local(p)).records.EEL170.grade).toBe(8);
  await ctx.close();
});

test('imp · "Manter este dispositivo" depois da importação é a decisão explícita que envia o backup', async ({ browser }, info) => {
  const { ctx, p, f } = await offlineRepaired(browser);
  const file = info.outputPath('manter.json');
  await backupFile(p, file, (st) => {
    st.records.EEL170 = { ...st.records.EEL170, status: 'cursando' };
  });
  await importBackup(p, file);
  await reconnect(p);
  await expect(nuvem(p)).toHaveAttribute('aria-label', CONFLITO);
  await p.goto('/#/conta');
  await p.getByRole('button', { name: 'Manter este dispositivo' }).click();
  await expect(nuvem(p)).toHaveAttribute('aria-label', SYNCED);
  expect(f.saves).toHaveLength(1);
  expect(remoteSt(f).records.EEL170.status).toBe('cursando');
  expect(await protection(p)).toBe(0);
  await ctx.close();
});

test('imp · restaurar situação do BOA com reparo pendente não apaga a nota 8 da nuvem', async ({ browser }) => {
  const { ctx, p, f } = await offlineRepaired(browser);
  await p.goto('/#/config');
  await p.getByRole('button', { name: /Restaurar BOA/ }).click();
  await p.getByLabel('Confirmação').fill('RESTAURAR');
  await p.getByRole('button', { name: 'Restaurar', exact: true }).click();
  expect(await protection(p)).toBe(1);
  await reconnect(p);
  await p.waitForTimeout(3000);
  noDestructiveSave(f);
  expect(remoteSt(f).records.EEL170.grade).toBe(8);
  await ctx.close();
});
