import { PGlite } from '@electric-sql/pglite';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canon, diff } from '../src/domain/changes';
import type { AppState } from '../src/domain/types';
import { fakeSupabase, grid, loginAs, readState, sessionFor, type Fake } from './fake-supabase';

/**
 * ponta a ponta de verdade: a INTERFACE do build, a persistência, a sincronização, as RPCs e o POSTGRESQL
 * (PGlite) com as migrations do repositório. Só a rede e o login são simulados. Conta e dados SINTÉTICOS.
 */
const A = { email: 'conta-a@e2e.test', uid: '00000000-0000-4000-8000-00000000000a' };
const B = { email: 'conta-b@e2e.test', uid: '00000000-0000-4000-8000-00000000000b' };
const K = { state: 'grade-ufrj-cs:state', auth: 'grade-ufrj-cs:auth' };
const SYNC = 'Nuvem: Sincronizado';
const sql = (...p: string[]) => readFileSync(join('supabase', ...p), 'utf8');
type St = AppState;
let base: St;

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

async function banco(guarda = true) {
  const db = new PGlite();
  await db.exec(`create role anon nologin; create role authenticated nologin; create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon; grant execute on function auth.uid() to authenticated, anon; insert into auth.users values ('${A.uid}'), ('${B.uid}');`);
  await db.exec(sql('migrations', '20261130000000_grade_ufrj_init.sql'));
  await db.exec(sql('migrations', '20261202000000_grade_ufrj_owner_bind.sql'));
  if (guarda) await db.exec(sql('migrations', '20261227000000_grade_ufrj_guard.sql'));
  let fila: Promise<unknown> = Promise.resolve();
  /** uma chamada por vez, como `authenticated`, com os mesmos nomes de parâmetro da API */
  const rpc = (name: string, body: Record<string, unknown>, uid: string) => {
    const r = fila.then(async () => {
      await db.exec(`select set_config('request.jwt.claim.sub', '${uid}', false); set role authenticated;`);
      try {
        const ks = Object.keys(body);
        const tipo: Record<string, string> = { p_state: '::jsonb', p_changes: '::jsonb', p_owner_uid: '::uuid', p_base_revision: '::bigint', p_schema_version: '::integer' };
        const cols = name === 'load_state' ? 'state, revision::int, schema_version, updated_at' : name === 'save_state_v2' ? 'outcome, revision::int, items' : '*';
        const q = await db.query(`select ${cols} from grade_ufrj.${name}(${ks.map((k, i) => `${k} => $${i + 1}${tipo[k] ?? ''}`)})`, ks.map((k) => (tipo[k] === '::jsonb' ? JSON.stringify(body[k]) : body[k])));
        return { status: 200, body: q.rows };
      } catch (e) {
        const x = e as { code?: string; message: string };
        return { status: x.code === '42501' ? 403 : 400, body: { code: x.code, message: x.message } };
      } finally {
        await db.exec('reset role;');
      }
    });
    fila = r.catch(() => undefined);
    return r;
  };
  const linha = async (uid = A.uid) => (await db.query<{ state: St; revision: number }>(`select state, revision::int from grade_ufrj.user_state where user_id = '${uid}'`)).rows[0];
  return { db, rpc, linha };
}
async function abre(browser: Browser, o: { s?: St; guarda?: boolean } = {}) {
  const b = await banco(o.guarda);
  const chamadas: string[] = [];
  const f: Fake = { remote: null, saves: [], failReads: 0, readDelayMs: 0, accounts: { [A.email]: A.uid, [B.email]: B.uid }, rpc: async (n, body, uid) => {
    const r = await b.rpc(n, body, uid);
    if (n !== 'load_state') chamadas.push(`${n}:${(r.body as Array<{ outcome?: string }>)[0]?.outcome ?? (r.body as { code?: string }).code}`);
    return r;
  } };
  if (o.s) {
    const r = o.guarda === false ? await b.rpc('save_state', { p_owner_uid: A.uid, p_state: o.s, p_schema_version: 1, p_base_revision: null, p_device_id: 'x' }, A.uid) : await b.rpc('save_state_v2', { p_owner_uid: A.uid, p_state: o.s, p_schema_version: 1, p_base_revision: null, p_device_id: 'x', p_op: 'preparo-1', p_changes: [] }, A.uid);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  await fakeSupabase(ctx, f);
  await ctx.addInitScript(([k, v]) => localStorage.getItem(k) ?? localStorage.setItem(k, v), [K.auth, JSON.stringify(sessionFor(A.uid, A.email))]);
  const p = await ctx.newPage();
  p.on('dialog', (d) => void d.accept());
  await p.goto('/');
  return { ctx, p, f, chamadas, ...b };
}
const situacao = (p: Page, s: string | RegExp) => expect(p.locator('button[aria-label^="Nuvem:"]').first()).toHaveAttribute('aria-label', s, { timeout: 15_000 });
const go = (p: Page, r: string) => p.evaluate((h) => (location.hash = `/${h}`), r);
const cheio = (): St => {
  const s = structuredClone(base);
  s.settings = { ...s.settings, completedPeriods: 5, currentPeriod: 6, currentTerm: '2026/2' };
  s.records.EEL170 = { status: 'aprovada', grade: 8, approvedTerm: '2024/1', attempts: [{ id: 'h1', term: '2023/2', result: 'reprovada', grade: 3 }], notes: 'anotação antiga' };
  s.records.MAC118 = { status: 'reprovada', attempts: [{ term: '2025/1', result: 'reprovada', grade: 2 }, { id: 'h2', term: '2025/2', result: 'reprovada', grade: 4 }] };
  s.records.FIT112 = { status: 'cursando', attempts: [] };
  s.records.EEL833 = { status: 'aprovada', grade: 7, attempts: [] };
  s.electives.EEL833 = { code: 'EEL833', drawerId: 'condicionada-8', countsToward: 'condicionada' };
  s.activities = [{ id: 'ac1', name: 'Iniciação', category: 'Pesquisa', expectedHours: 60, completedHours: 60, recognizedHours: 40, status: 'concluida' }];
  return s;
};
/** depois de cada gesto: enviado, aceito de primeira e idêntico no banco e no aparelho */
async function confere(x: Awaited<ReturnType<typeof abre>>, oque: string, muda: string[]) {
  const antes = (await x.linha()).state;
  return async () => {
    await expect.poll(async () => diff(antes, (await x.linha()).state).map((c) => c.p).sort(), { message: oque, timeout: 15_000 }).toEqual(muda.sort());
    await situacao(x.p, SYNC);
    expect(canon((await x.linha()).state), oque).toBe(canon(await readState(x.p)));
    expect(x.chamadas.filter((c) => c !== 'save_state_v2:saved'), oque).toEqual([]);
  };
}
async function painel(p: Page, code: string) {
  await go(p, 'grade');
  await p.locator(`[data-code="${code}"]`).first().click();
  await expect(p.getByRole('dialog')).toBeVisible();
}
const fechaPainel = async (p: Page) => (await p.keyboard.press('Escape'), await expect(p.getByRole('dialog')).toHaveCount(0));

test('gestos reais da interface, um a um, até o PostgreSQL: só o pedido muda, e tudo é aceito', async ({ browser }) => {
  test.setTimeout(120_000);
  const x = await abre(browser, { s: cheio() });
  const { p } = x;
  await situacao(p, SYNC);
  const passo = async (oque: string, muda: string[], gesto: () => Promise<void>) => {
    const ok = await confere(x, oque, muda);
    await gesto();
    await ok();
  };
  const nota = async (v: string) => {
    const c = p.getByLabel('Nota', { exact: true });
    await c.fill(v);
    await c.blur();
  };
  await passo('lançar nota em cursando', ['r/FIT112'], async () => (await painel(p, 'FIT112'), await nota('7,5'), await fechaPainel(p)));
  expect((await x.linha()).state.records.FIT112).toMatchObject({ status: 'aprovada', grade: 7.5, approvedTerm: '2026/2' });
  await passo('corrigir para reprovação', ['r/FIT112'], async () => (await painel(p, 'FIT112'), await nota('3'), await fechaPainel(p)));
  expect((await x.linha()).state.records.FIT112.attempts).toHaveLength(1);
  await passo('desfazer', ['r/FIT112'], () => p.keyboard.press('Control+z'));
  expect((await x.linha()).state.records.FIT112).toMatchObject({ status: 'aprovada', attempts: [] });
  await passo('limpar nota de aprovada', ['r/EEL170'], async () => (await painel(p, 'EEL170'), await nota(''), await fechaPainel(p)));
  expect((await x.linha()).state.records.EEL170.attempts).toEqual(cheio().records.EEL170.attempts); // o histórico fica
  await passo('remover uma tentativa', ['r/MAC118'], async () => (await painel(p, 'MAC118'), await p.getByRole('button', { name: 'Remover tentativa' }).first().click(), await fechaPainel(p)));
  expect((await x.linha()).state.records.MAC118.attempts).toEqual([cheio().records.MAC118.attempts[1]]);
  await passo('planejar', ['r/IQG111'], async () => (await painel(p, 'IQG111'), await p.getByRole('radio', { name: 'Planejada' }).click(), await fechaPainel(p)));
  await passo('remover eletiva da gaveta', ['e/EEL833'], async () => {
    await go(p, 'grade');
    await p.locator('[data-drawer="condicionada-8"]').first().click();
    await p.getByRole('button', { name: /Remover EEL833/ }).click();
    await fechaPainel(p);
  });
  await passo('excluir atividade', ['a/ac1'], async () => (await go(p, 'atividades'), await p.getByRole('button', { name: /Excluir Iniciação/ }).click()));
  await passo('configuração', ['s/targetPeriods'], async () => (await go(p, 'config'), await p.getByLabel('Meta de conclusão').fill('12')));
  // importar um backup menor: a tela diz o que some, e só o conteúdo conferido é aplicado
  const menor = structuredClone(cheio());
  delete (menor.records as Record<string, unknown>).EEL833;
  menor.records.EEL170 = { status: 'pendente', attempts: [] };
  const arq = test.info().outputPath('menor.json');
  writeFileSync(arq, JSON.stringify(menor));
  const total = diff((await x.linha()).state, menor).map((c) => c.p).filter((c) => !c.startsWith('p/'));
  await passo('importar backup', total, async () => {
    await p.getByTestId('import-input').setInputFiles(arq);
    await expect(p.getByRole('dialog')).toContainText('Isto será removido ou trocado:');
    await expect(p.getByRole('dialog')).toContainText('EEL170 (situação, nota, tentativa, anotação)');
    await p.getByRole('button', { name: 'Substituir dados atuais' }).click();
  });
  await passo('desfazer a importação', total, async () => (await go(p, 'grade'), await p.keyboard.press('Control+z')));
  expect((await x.db.query(`select count(*)::int n from grade_ufrj.state_history`)).rows).toEqual([{ n: x.chamadas.length }]);
  await x.ctx.close();
});

test('sem rede: várias alterações, uma desfeita, app fechado e reaberto; tudo chega num envio só, exato', async ({ browser }) => {
  const x = await abre(browser, { s: cheio() });
  await situacao(x.p, SYNC);
  await x.ctx.setOffline(true);
  for (const c of ['IQG111', 'FIS111', 'EEL280']) {
    await painel(x.p, c);
    await x.p.getByRole('radio', { name: 'Cursando' }).click();
    await fechaPainel(x.p);
  }
  await x.p.keyboard.press('Control+z'); // EEL280 volta: não pode continuar declarada
  await expect.poll(async () => ((await readState(x.p)) as St).records.EEL280.status).toBe('pendente');
  await x.p.close();
  await x.ctx.setOffline(false);
  const p = await x.ctx.newPage();
  await p.goto('/');
  await situacao(p, SYNC);
  expect(diff(cheio(), (await x.linha()).state).map((c) => c.p).sort()).toEqual(['r/FIS111', 'r/IQG111']);
  expect([(await x.linha()).revision, x.chamadas]).toEqual([2, ['save_state_v2:saved']]);
  await x.ctx.close();
});

test('resposta perdida: o envio gravado é reconhecido, e o que se fez depois sai sobre ele, sem pergunta nem repetição', async ({ browser }) => {
  const x = await abre(browser, { s: cheio() });
  await situacao(x.p, SYNC);
  x.f.dropAfterCommit = 1;
  await painel(x.p, 'IQG111');
  await x.p.getByRole('radio', { name: 'Cursando' }).click();
  await fechaPainel(x.p);
  await situacao(x.p, /Erro|Offline|Pendente/);
  expect((await x.linha()).revision).toBe(2);
  await painel(x.p, 'FIS111');
  await x.p.getByRole('radio', { name: 'Cursando' }).click();
  await fechaPainel(x.p);
  await situacao(x.p, SYNC);
  await expect(x.p.getByRole('button', { name: 'Manter este dispositivo' })).toHaveCount(0);
  expect([(await x.linha()).revision, x.chamadas]).toEqual([3, ['save_state_v2:saved', 'save_state_v2:saved']]);
  expect(canon((await x.linha()).state)).toBe(canon(await readState(x.p)));
  await x.ctx.close();
});

for (const [nome, estraga] of [
  ['grade quase vazia', (s: St) => ({ ...s, records: { EEL170: s.records.EEL170 }, electives: {}, activities: [] })],
  ['uma nota trocada', (s: St) => ({ ...s, records: { ...s.records, EEL170: { ...s.records.EEL170, grade: 5 } } })],
  ['uma tentativa a menos', (s: St) => ({ ...s, records: { ...s.records, MAC118: { ...s.records.MAC118, attempts: s.records.MAC118.attempts.slice(1) } } })],
] as const)
  test(`dados corrompidos no aparelho (${nome}) e, por cima, uma edição legítima: o banco não muda, e o usuário decide vendo`, async ({ browser }) => {
    const x = await abre(browser, { s: cheio() });
    await situacao(x.p, SYNC);
    await x.p.goto('about:blank');
    const p = await x.ctx.newPage();
    await x.p.close();
    await p.route('**/vazia', (r) => r.fulfill({ contentType: 'text/html', body: '<html></html>' }));
    await p.goto('/vazia');
    const e = await p.evaluate((k) => JSON.parse(localStorage.getItem(k)!), K.state);
    await p.evaluate(([k, t]) => localStorage.setItem(k, t), [K.state, JSON.stringify({ ...e, state: estraga(e.state) })]);
    await x.ctx.setOffline(true).catch(() => undefined);
    await x.ctx.setOffline(false);
    x.f.failReads = 0;
    await p.goto('/');
    await expect(p.getByRole('dialog')).toContainText('Manter este dispositivo remove ou troca na nuvem:', { timeout: 15_000 });
    expect([(await x.linha()).revision, x.chamadas]).toEqual([1, []]);
    await p.getByRole('button', { name: 'Usar a versão da nuvem' }).click();
    await situacao(p, SYNC);
    expect(canon(await readState(p))).toBe(canon(cheio()));
    await painel(p, 'IQG111'); // e a vida segue
    await p.getByRole('radio', { name: 'Cursando' }).click();
    await fechaPainel(p);
    await expect.poll(async () => (await x.linha()).revision).toBe(2);
    expect(diff(cheio(), (await x.linha()).state).map((c) => c.p)).toEqual(['r/IQG111']);
    await x.ctx.close();
  });

test('mesmo com o app enviando sem nenhuma barreira própria, o banco recusa a grade quase vazia', async ({ browser }) => {
  const x = await abre(browser, { s: cheio() });
  await situacao(x.p, SYNC);
  const pobre = { ...cheio(), records: { EEL170: cheio().records.EEL170 } };
  for (const changes of [[], diff(cheio(), { ...cheio(), settings: { ...cheio().settings, targetPeriods: 9 } })]) {
    const r = await x.rpc('save_state_v2', { p_owner_uid: A.uid, p_state: pobre, p_schema_version: 1, p_base_revision: 1, p_device_id: 'x', p_op: `direto-${changes.length}-abc`, p_changes: changes }, A.uid);
    expect((r.body as Array<{ outcome: string }>)[0].outcome).toBe('undeclared');
  }
  expect(canon((await x.linha()).state)).toBe(canon(cheio()));
  await x.ctx.close();
});

test('a linha some do banco com o app aberto: nada é recriado; a conta fica suspensa e os dados, no aparelho', async ({ browser }) => {
  const x = await abre(browser, { s: cheio() });
  await situacao(x.p, SYNC);
  await x.db.exec('delete from grade_ufrj.user_state; delete from grade_ufrj.state_history');
  await painel(x.p, 'IQG111');
  await x.p.getByRole('radio', { name: 'Cursando' }).click();
  await fechaPainel(x.p);
  await situacao(x.p, /suspenso/i);
  expect(await x.linha()).toBeUndefined();
  // aparelho que nunca viu esta conta: a leitura vazia parece conta nova, e é o banco que não deixa recomeçar
  const outro = await browser.newContext({ serviceWorkers: 'block' });
  await fakeSupabase(outro, x.f);
  const q = await outro.newPage();
  await q.goto('/');
  await loginAs(q, A.email);
  await expect(grid(q)).toBeVisible();
  await painel(q, 'FIT112');
  await q.getByRole('radio', { name: 'Cursando' }).click();
  await fechaPainel(q);
  await situacao(q, /suspenso/i);
  expect(await x.linha()).toBeUndefined();
  expect(x.chamadas).toEqual(['save_state_v2:missing']);
  await outro.close();
  await x.ctx.close();
});

test('app novo com o banco ainda sem a migration: nada se perde, a mensagem explica, e sai sozinho depois dela', async ({ browser }) => {
  const x = await abre(browser, { s: cheio(), guarda: false });
  await situacao(x.p, SYNC);
  await painel(x.p, 'IQG111');
  await x.p.getByRole('radio', { name: 'Cursando' }).click();
  await fechaPainel(x.p);
  await situacao(x.p, /Erro/);
  expect((await x.linha()).revision).toBe(1);
  await x.db.exec(sql('migrations', '20261227000000_grade_ufrj_guard.sql'));
  await x.p.evaluate(() => window.dispatchEvent(new Event('online')));
  await situacao(x.p, SYNC);
  expect((await x.linha()).state.records.IQG111.status).toBe('cursando');
  await x.ctx.close();
});

/** o aparelho traz alterações gravadas pela versão anterior do app (sem registro do que mudou) */
async function antigas(browser: Browser, muda: (s: St) => void) {
  const x = await abre(browser, { s: cheio() });
  await situacao(x.p, SYNC);
  await x.p.close();
  const s = cheio();
  muda(s);
  const p = await x.ctx.newPage();
  await p.addInitScript(
    ([k, t, uid]) => {
      if (sessionStorage.getItem('feito')) return;
      sessionStorage.setItem('feito', '1');
      localStorage.setItem(k, t);
      localStorage.setItem('grade-ufrj-cs:sync', JSON.stringify({ userId: uid, revision: 1, dirty: true, lastSyncedAt: null }));
    },
    [K.state, JSON.stringify({ app: 'grade-ufrj-cs', schemaVersion: 1, savedAt: '2026-12-27T00:00:00Z', state: s, owner: A.uid }), A.uid],
  );
  await p.goto('/');
  return { ...x, p, s };
}
test('pendência de versão anterior que só acrescenta: também espera a confirmação, mostrando o que entra', async ({ browser }) => {
  const x = await antigas(browser, (s) => void (s.records.IQG111 = { status: 'cursando', attempts: [] }));
  const d = x.p.getByRole('dialog');
  await expect(d).toContainText('versão anterior do app');
  await expect(d).toContainText('acrescenta ou atualiza na nuvem: IQG111');
  await expect(d).not.toContainText('remove ou troca');
  await x.p.reload();
  await expect(d).toContainText('IQG111');
  await x.p.waitForTimeout(2500);
  expect((await x.linha()).revision).toBe(1);
  expect(canon(await readState(x.p))).toBe(canon(x.s));
  await x.p.getByRole('button', { name: 'Manter este dispositivo' }).click();
  await situacao(x.p, SYNC);
  expect(diff(cheio(), (await x.linha()).state).map((c) => c.p)).toEqual(['r/IQG111']);
  await x.ctx.close();
});
test('escolher a nuvem: as pendências ficam na cópia, que atualizações comuns não apagam; sem espaço para ela, nada é trocado', async ({ browser }) => {
  const x = await antigas(browser, (s) => void (s.records.IQG111 = { status: 'cursando', attempts: [] }));
  const copia = () => x.p.evaluate(() => JSON.parse(localStorage.getItem('grade-ufrj-cs:backup-antes-da-nuvem') ?? 'null')?.state ?? null);
  const nuvem = x.p.getByRole('button', { name: 'Usar a versão da nuvem' });
  await expect(nuvem).toBeVisible();
  await x.p.evaluate(() => {
    const real = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k: string, v: string) {
      if (k === 'grade-ufrj-cs:backup-antes-da-nuvem' && !(window as unknown as { livre?: boolean }).livre) throw new DOMException('cheio', 'QuotaExceededError');
      return real.call(this, k, v);
    };
  });
  await nuvem.click();
  await situacao(x.p, /Erro/);
  expect(canon(await readState(x.p))).toBe(canon(x.s));
  await x.p.evaluate(() => ((window as unknown as { livre?: boolean }).livre = true));
  await x.p.evaluate(() => window.dispatchEvent(new Event('online')));
  await nuvem.click();
  await situacao(x.p, SYNC);
  expect(canon(await copia())).toBe(canon(x.s));
  const s = (await x.linha()).state;
  const y = { ...s, records: { ...s.records, FIS111: { status: 'cursando', attempts: [] } } } as St;
  expect((await x.rpc('save_state_v2', { p_owner_uid: A.uid, p_state: y, p_schema_version: 1, p_base_revision: 1, p_device_id: 'outro', p_op: 'outro-aparelho', p_changes: diff(s, y) }, A.uid)).body).toMatchObject([{ outcome: 'saved' }]);
  await x.p.reload();
  await expect.poll(async () => ((await readState(x.p)) as St).records.FIS111?.status).toBe('cursando');
  expect(canon(await copia())).toBe(canon(x.s));
  await x.ctx.close();
});

// ───────────────────────── as proteções em conjunto ─────────────────────────
test('gestos reais, segunda parte: tentativa, manual, atividade, simulação, encerramento e restauração chegam exatos ao banco', async ({ browser }) => {
  test.setTimeout(120_000);
  const s0 = cheio();
  s0.records.IQG111 = { status: 'planejada', attempts: [], plannedPeriod: 7 };
  s0.records.FIS111 = { status: 'planejada', attempts: [], plannedPeriod: 9 };
  const x = await abre(browser, { s: s0 });
  const { p } = x;
  await situacao(p, SYNC);
  const passo = async (oque: string, muda: string[], gesto: () => Promise<void>) => {
    const ok = await confere(x, oque, muda);
    await gesto();
    await ok();
  };
  const escolhe = async (rotulo: string, opcao: string | RegExp) => {
    await p.getByLabel(rotulo).click();
    await p.getByRole('option', { name: opcao }).click();
  };
  await passo('cadastrar disciplina manual, sem reconhecimento', ['c/ZZA100', 'r/ZZA100', 'e/ZZA100'], async () => {
    await go(p, 'eletivas');
    await go(p, 'grade');
    await p.locator('[data-drawer^="livre"]').first().click();
    await p.getByRole('button', { name: /Cadastrar disciplina/ }).click();
    await p.getByLabel('Código').fill('ZZA100');
    await p.getByLabel('Nome', { exact: true }).fill('Sintética');
    await p.getByRole('button', { name: 'Salvar' }).click();
    await fechaPainel(p);
  });
  expect((await x.linha()).state.customCourses).toMatchObject([{ code: 'ZZA100', recognized: false }]);
  const novas = async () => (await x.linha()).state.activities.filter((a) => a.id !== 'ac1');
  await go(p, 'atividades');
  await p.getByRole('button', { name: /Registrar|Nova/ }).first().click();
  await p.getByLabel('Nome da atividade').fill('Monitoria');
  await p.getByLabel('Horas realizadas').fill('30');
  await p.getByLabel('Horas reconhecidas').fill('20');
  await p.getByRole('button', { name: 'Salvar' }).click();
  await expect.poll(async () => (await novas()).length, { timeout: 15_000 }).toBe(1);
  expect((await novas())[0]).toMatchObject({ name: 'Monitoria', completedHours: 30, recognizedHours: 20 });
  await situacao(p, SYNC);
  await passo('aplicar simulação: só o período planejado muda', ['r/FIS111'], async () => {
    await go(p, 'planejamento');
    await escolhe('Período simulado de FIS111', /^10º/);
    await p.getByRole('button', { name: 'Aplicar plano simulado' }).click();
  });
  const antes = (await x.linha()).state;
  await passo('encerrar o período', ['r/FIT112', 'r/ZZA100', 's/completedPeriods', 's/currentPeriod', 's/currentTerm'], async () => {
    await p.getByRole('button', { name: 'Avançar período' }).click();
    await p.getByLabel('Nota de FIT112').fill('6,5');
    await p.getByLabel('Nota de FIT112').blur();
    await p.getByRole('button', { name: 'Confirmar avanço' }).click();
  });
  const d = (await x.linha()).state;
  expect(d.settings).toMatchObject({ currentPeriod: 7, currentTerm: '2027/1', completedPeriods: 6 });
  expect(d.records.FIT112).toMatchObject({ status: 'aprovada', grade: 6.5, approvedTerm: '2026/2' });
  // planejadas não viram "cursando" nem mudam de período
  expect([d.records.IQG111, d.records.FIS111]).toEqual([antes.records.IQG111, antes.records.FIS111]);
  expect(d.records.FIS111).toMatchObject({ status: 'pendente', plannedPeriod: 10 }); // período futuro: pendente, com o plano guardado
  expect(d.records.ZZA100).toEqual({ status: 'planejada', attempts: [], plannedPeriod: 7 }); // "próximo período" passa a ser o que começou
  const r0 = (await x.linha()).revision;
  await go(p, 'config');
  await p.getByRole('button', { name: /Restaurar BOA/ }).click();
  await p.getByLabel('Confirmação').fill('restaurar');
  await p.getByRole('button', { name: 'Restaurar', exact: true }).click();
  // neste build a situação inicial é vazia: mesmo confirmada aqui, ela não esvazia a nuvem sem uma segunda decisão, com a lista
  await expect(p.getByRole('dialog')).toContainText('remove ou troca na nuvem: ', { timeout: 15_000 });
  expect((await x.linha()).revision).toBe(r0);
  await p.getByRole('button', { name: 'Manter este dispositivo' }).click();
  await expect.poll(async () => (await x.linha()).revision, { timeout: 15_000 }).toBe(r0 + 1);
  await situacao(p, SYNC);
  expect((await x.linha()).state.records.EEL170.status).toBe('pendente');
  await go(p, 'grade');
  await p.keyboard.press('Control+z');
  await expect.poll(async () => canon((await x.linha()).state), { timeout: 15_000 }).toBe(canon(d));
  const h = (await x.db.query<{ r: number; l: boolean }>('select revision::int r, before_loss l from grade_ufrj.state_history order by revision')).rows;
  expect(h.map((v) => v.r)).toEqual(Array.from({ length: h.length }, (_, i) => i + 1)); // sem buracos
  expect(h.find((v) => v.r === r0)?.l).toBe(true); // o que havia antes da restauração está na reserva
  expect(x.chamadas.every((c) => c === 'save_state_v2:saved')).toBe(true);
  await x.ctx.close();
});

const recupera = async (db: PGlite, uid: string, rev: number) => {
  const f = (await db.query<{ frase: string }>(`select frase from grade_ufrj.recovery_status('${uid}')`)).rows[0].frase;
  await db.query(`select grade_ufrj.recover_state('${uid}', $1, $2)`, [f, rev]);
};
test('a linha some com dois aparelhos em uso; recuperada no banco, um segue sem perguntas e o outro decide sobre o que tinha pendente', async ({ browser }) => {
  test.setTimeout(90_000);
  const x = await abre(browser, { s: cheio() });
  await situacao(x.p, SYNC);
  const outro = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  await fakeSupabase(outro, x.f);
  await outro.addInitScript(([k, v]) => localStorage.getItem(k) ?? localStorage.setItem(k, v), [K.auth, JSON.stringify(sessionFor(A.uid, A.email))]);
  const q = await outro.newPage();
  await q.goto('/');
  await situacao(q, SYNC);
  await x.db.exec(`delete from grade_ufrj.user_state where user_id = '${A.uid}'`);
  await painel(x.p, 'IQG111');
  await x.p.getByRole('radio', { name: 'Cursando' }).click();
  await fechaPainel(x.p);
  await situacao(x.p, 'Nuvem: Envio suspenso');
  await q.reload();
  await situacao(q, 'Nuvem: Envio suspenso');
  expect(await x.linha()).toBeUndefined();
  await recupera(x.db, A.uid, 1);
  await q.evaluate(() => window.dispatchEvent(new Event('online')));
  await go(q, 'conta');
  await q.getByRole('button', { name: 'Sincronizar agora' }).click();
  await situacao(q, SYNC);
  expect(canon(await readState(q))).toBe(canon(cheio()));
  await go(x.p, 'conta');
  await x.p.getByRole('button', { name: 'Sincronizar agora' }).click();
  await expect(x.p.getByRole('dialog')).toContainText('acrescenta ou atualiza na nuvem: IQG111');
  expect((await x.linha()).revision).toBe(2);
  await x.p.getByRole('button', { name: 'Manter este dispositivo' }).click();
  await situacao(x.p, SYNC);
  expect((await x.linha()).revision).toBe(3);
  expect(diff(cheio(), (await x.linha()).state).map((c) => c.p)).toEqual(['r/IQG111']);
  expect((await x.db.query(`select revision::int r, device_id from grade_ufrj.state_history order by revision`)).rows).toEqual([{ r: 1, device_id: 'x' }, { r: 2, device_id: 'recuperacao' }]);
  expect(x.chamadas).toEqual(['save_state_v2:saved']); // enquanto suspenso, nem tentou
  await outro.close();
  await x.ctx.close();
});
test('dados locais de A ilegíveis, nuvem de A sumida, troca para B e volta: nenhuma proteção libera o que outra recusou', async ({ browser }) => {
  test.setTimeout(90_000);
  const x = await abre(browser, { s: cheio() });
  const { p } = x;
  await situacao(p, SYNC);
  await x.db.exec(`delete from grade_ufrj.user_state where user_id = '${A.uid}'`);
  await p.evaluate((k) => localStorage.setItem(k, '{"app":"grade-ufrj-cs","state":{"rec'), K.state);
  await p.evaluate((k) => localStorage.removeItem(k), 'grade-ufrj-cs:confirmado');
  const bloqueado = async () => {
    await expect(p.getByText('Não foi possível carregar seus dados')).toBeVisible();
    await expect(grid(p)).toHaveCount(0);
  };
  await p.reload();
  await bloqueado();
  const entra = async (c: typeof A) => {
    await p.evaluate(([k, v]) => localStorage.setItem(k, v), [K.auth, JSON.stringify(sessionFor(c.uid, c.email))]);
    // a mesma chave de sessão que o roteiro inicial usaria: aqui já existe, e não é trocada
    await p.reload();
  };
  await entra(B);
  await expect(grid(p)).toBeVisible();
  await painel(p, 'MAC118');
  await p.getByRole('radio', { name: 'Cursando' }).click();
  await fechaPainel(p);
  await situacao(p, SYNC);
  const deB = await x.linha(B.uid);
  expect(deB.revision).toBe(1);
  expect(deB.state.records.EEL170).toEqual({ status: 'pendente', attempts: [] }); // nada de A
  await entra(A);
  await bloqueado();
  await p.waitForTimeout(2500);
  expect(await x.linha()).toBeUndefined();
  await recupera(x.db, A.uid, 1);
  await p.getByRole('button', { name: 'Tentar novamente' }).click();
  await situacao(p, SYNC);
  expect(canon(await readState(p))).toBe(canon(cheio()));
  await painel(p, 'IQG111');
  await p.getByRole('radio', { name: 'Cursando' }).click();
  await fechaPainel(p);
  await situacao(p, SYNC);
  await expect.poll(async () => (await x.linha()).revision).toBe(3);
  expect(await x.linha(B.uid)).toEqual(deB);
  expect(x.chamadas.filter((c) => c !== 'save_state_v2:saved')).toEqual([]);
  await x.ctx.close();
});
