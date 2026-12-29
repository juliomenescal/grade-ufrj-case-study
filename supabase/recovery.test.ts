/**
 * recuperação administrativa de uma linha de estado desaparecida, com as migrations reais (PGlite) e a ferramenta
 * de cópia. Dados sintéticos. Concorrência entre conexões: evidencias-missao03b4 (PostgreSQL 17).
 */
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error módulo em JavaScript, sem tipos
import * as copia from '../scripts/backup-nuvem.mjs';
import { estado, semente } from '../src/domain/sorteio';
import type { AppState } from '../src/domain/types';

vi.setConfig({ testTimeout: 60_000 });
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const C = '33333333-3333-3333-3333-333333333333';
const sql = (...p: string[]) => readFileSync(join(__dirname, ...p), 'utf8');
const GUARD = sql('migrations', copia.MIGRATIONS[2]);
let db: PGlite;
let n = 0;
const base = estado(semente(21));
/** estado da revisão i: só uma anotação muda */
const st = (i: number) => ({ ...base, occurrences: { Z: String(i) } }) as AppState;
const envia = async (s: unknown, b: number | null, d: unknown[] = [], uid = A) => {
  await db.exec(`select set_config('request.jwt.claim.sub', '${uid}', false); set role authenticated;`);
  try {
    return (await db.query<{ outcome: string; revision: number }>(`select outcome, revision::int from grade_ufrj.save_state_v2($1, $2::jsonb, 1, $3, 'pc', $4, $5::jsonb)`, [uid, JSON.stringify(s), b, `op-recupera-${++n}`, JSON.stringify(d)])).rows[0];
  } finally {
    await db.exec('reset role');
  }
};
const muda = (de: number, para: number) => [{ p: 'o/Z', a: String(de), b: String(para) }];
const status = async (known: number | null = null, uid = A) => (await db.query<Record<string, unknown> & { frase: string }>(`select login, linha_existe, versoes::int, ultima_no_historico::int, ultima_valida::int, maior_revisao::int, proxima_revisao::int, frase from grade_ufrj.recovery_status('${uid}', $1)`, [known])).rows[0];
type Op = { frase: string; hist?: number; estado?: unknown; rev?: number | null; known?: number | null; perda?: boolean | null; uid?: string; /** impressão digital da fonte; omitida = a do próprio `estado` */ sha?: string | null };
const sha = async (e: unknown) => (await db.query<{ h: string }>(`select encode(sha256(convert_to($1::jsonb::text, 'UTF8')), 'hex') h`, [JSON.stringify(e)])).rows[0].h;
const recupera = async (o: Op) =>
  (await db.query<{ r: number }>(`select grade_ufrj.recover_state($1, $2, $3, $4::jsonb, $5, $6, $7, $8)::int r`, [o.uid ?? A, o.frase, o.hist ?? null, o.estado === undefined ? null : JSON.stringify(o.estado), o.rev ?? null, o.known ?? null, o.perda === undefined ? false : o.perda, o.sha !== undefined ? o.sha : o.estado === undefined ? null : await sha(o.estado)])).rows[0].r;
const linha = async (uid = A) => (await db.query<{ state: AppState; revision: number; device_id: string; last_op: string }>(`select state, revision::int, device_id, last_op from grade_ufrj.user_state where user_id = '${uid}'`)).rows[0];
const hist = async () => (await db.query<{ r: number; h: string }>(`select revision::int r, md5(state::text) h from grade_ufrj.state_history where user_id = '${A}' order by id`)).rows;
const some = () => db.exec(`delete from grade_ufrj.user_state where user_id = '${A}'`);
/** some sem deixar rastro no histórico (antes da migration, ou com as proteções desligadas) */
const someSemArquivo = (extra = '') => db.exec(`alter table grade_ufrj.user_state disable trigger user; alter table grade_ufrj.state_history disable trigger user; delete from grade_ufrj.user_state where user_id = '${A}'; ${extra} alter table grade_ufrj.user_state enable trigger user; alter table grade_ufrj.state_history enable trigger user;`);

beforeEach(async () => {
  db = new PGlite();
  await db.exec(`create role anon nologin; create role authenticated nologin; create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon; grant execute on function auth.uid() to authenticated, anon; insert into auth.users values ('${A}'), ('${B}');`);
  for (const m of copia.MIGRATIONS) await db.exec(sql('migrations', m));
  await envia(st(1), null);
  for (let i = 1; i < 6; i++) expect((await envia(st(i + 1), i, muda(i, i + 1))).outcome).toBe('saved');
  await envia(st(1), null, [], B);
});
afterEach(() => db.close());

describe('fontes', () => {
  it('histórico: volta idêntica, na revisão seguinte, e o app continua dali; nada do histórico muda', async () => {
    await some();
    const antes = await hist();
    const s = await status();
    expect(s).toEqual({ login: true, linha_existe: false, versoes: 6, ultima_no_historico: 6, ultima_valida: 6, maior_revisao: 6, proxima_revisao: 7, frase: `recuperar ${A} como revisão 7` });
    expect(await recupera({ frase: s.frase, hist: 6 })).toBe(7);
    expect(await linha()).toEqual({ state: st(6), revision: 7, device_id: 'recuperacao', last_op: 'recuperacao-da-revisao-6' });
    expect(await hist()).toEqual(antes);
    expect(await envia(st(9), 6, muda(6, 9))).toMatchObject({ outcome: 'conflict', revision: 7 }); // base antiga nunca vale
    expect(await envia(st(8), 7, muda(6, 8))).toMatchObject({ outcome: 'saved', revision: 8 });
    expect((await hist()).map((x) => x.r)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect((await linha(B)).revision).toBe(1);
  });
  it('cópia independente e exportação do aparelho, pela ferramenta: identidade, revisão e perda conferidas', async () => {
    const le = async (t: string) => (await db.query<{ j: { state: unknown; revision: number } }>(`select to_jsonb(x) j from grade_ufrj.${t} x where user_id = '${A}' order by revision`)).rows.map((r) => r.j);
    const d = { criadoEm: 'x', dono: A, user_state: await le('user_state'), state_history: await le('state_history') };
    await someSemArquivo(); // a revisão 6 não ficou no histórico
    const { frase } = await status();
    expect(frase).toContain('como revisão 7');
    await expect(recupera({ frase, hist: 5 })).rejects.toThrow(/não é comprovadamente a última conhecida \(6\)/);
    expect(() => copia.fonte({ ...d, dono: B }, 'atual', frase)).toThrow(/outra conta/);
    expect(() => copia.sqlRecupera({ ...copia.fonte(d, 'atual', frase), sha: 'a'.repeat(64), frase: 'sim' })).toThrow(/Frase/);
    // o conteúdo e a revisão que o arquivo alega
    const rec = async (rev: number | 'atual', o: object = {}) => {
      const f = copia.fonte(d, rev, frase);
      return copia.sqlRecupera({ ...f, sha: await copia.impressao(f.estado), frase, ...o });
    };
    await expect(db.exec(await rec(5))).rejects.toThrow(/não é comprovadamente/); // versão anterior à última
    await db.exec('rollback');
    // a revisão 6 está na cópia, mas o histórico do banco não a comprova. É uma fonte legítima, e exige o aceite explícito
    await expect(db.exec(await rec('atual'))).rejects.toThrow(/não é comprovadamente/);
    await db.exec('rollback');
    await db.exec(await rec('atual', { aceitaPerda: true }));
    expect(await linha()).toMatchObject({ state: st(6), revision: 7, last_op: `recuperacao-da-revisao-6-arquivo-${(await sha(st(6))).slice(0, 12)}` });
    // exportação do app: sem revisão, sempre exige aceitar explicitamente
    await someSemArquivo();
    const f2 = (await status()).frase;
    const exp = { ...copia.fonte({ app: 'grade-ufrj-cs', schemaVersion: 1, state: st(6) }, '?', f2), sha: await copia.impressao(st(6)) };
    await expect(db.exec(copia.sqlRecupera({ ...exp, frase: f2 }))).rejects.toThrow(/revisão desconhecida/);
    await db.exec('rollback');
    await db.exec(copia.sqlRecupera({ ...exp, frase: f2, aceitaPerda: true }));
    expect(await linha()).toMatchObject({ state: st(6), revision: 8, last_op: `recuperacao-da-revisao-desconhecida-arquivo-${exp.sha.slice(0, 12)}` });
  });
  it('histórico e registro também sumiram: vale a revisão que o aparelho conhece, e nenhuma antiga volta a valer', async () => {
    await someSemArquivo(`delete from grade_ufrj.state_history where user_id = '${A}'; delete from grade_ufrj.ledger where user_id = '${A}';`);
    expect(await status()).toMatchObject({ maior_revisao: null, frase: null });
    await expect(recupera({ frase: 'x', estado: st(6), perda: true })).rejects.toThrow(/nenhum indício/);
    const { frase } = await status(6);
    await expect(recupera({ frase, estado: st(6), rev: 6, known: 6 })).rejects.toThrow(/não é comprovadamente/); // nada no banco comprova o que o arquivo alega
    expect(await recupera({ frase, estado: st(6), rev: 6, known: 6, perda: true })).toBe(7);
    expect((await envia(st(7), 6, muda(6, 7))).outcome).toBe('conflict');
    expect((await envia(st(7), null)).outcome).toBe('conflict');
    expect((await envia(st(7), 7, muda(6, 7))).outcome).toBe('saved');
  });
  it('revisão conhecida pelo aparelho maior que a do banco: continua depois dela', async () => {
    await some();
    const { frase } = await status(40);
    expect(frase).toContain('como revisão 41');
    await expect(recupera({ frase, hist: 6, known: 40 })).rejects.toThrow(/última conhecida \(40\)/);
    expect(await recupera({ frase, hist: 6, known: 40, perda: true })).toBe(41);
  });
  it('fonte divergente do histórico na mesma revisão, ou anterior à última: só aceitando a perda', async () => {
    await some();
    const { frase } = await status();
    await expect(recupera({ frase, estado: st(99), rev: 6 })).rejects.toThrow(/não é comprovadamente/);
    await expect(recupera({ frase, hist: 4 })).rejects.toThrow(/última conhecida \(6\)/);
    expect(await recupera({ frase, hist: 4, perda: true })).toBe(7);
    expect((await linha()).state).toEqual(st(4));
    expect((await hist()).map((x) => x.r)).toEqual([1, 2, 3, 4, 5, 6]); // a mais nova continua disponível
  });
  it('sem nenhuma fonte válida: recusa, e a conta continua suspensa', async () => {
    await some();
    const { frase } = await status();
    for (const ruim of [{}, { ...st(6), records: { X: { status: 'aprovada', grade: 75, attempts: [] } } }, { ...st(6), schemaVersion: 2 }]) await expect(recupera({ frase, estado: ruim, rev: 6, perda: true })).rejects.toThrow(/inválidos/);
    for (const o of [{}, { hist: 6, estado: st(6) }, { hist: 77 }]) await expect(recupera({ frase, ...o })).rejects.toThrow(/cancelada/);
    expect(await linha()).toBeUndefined();
    expect((await envia(st(6), null)).outcome).toBe('missing');
    expect((await db.query('select 1 from grade_ufrj.write_permit')).rows).toEqual([]);
  });
});

describe('a decisão registrada é a que vale', () => {
  it('aceite de perda: só `true`. Ausente, nulo e falso recusam, seja qual for a fonte que não se comprove', async () => {
    await some();
    const { frase } = await status(9);
    const antes = await hist();
    for (const o of [{ hist: 6 }, { hist: 4 }, { estado: st(6), rev: 6 }, { estado: st(99), rev: 9 }, { estado: st(99) }])
      for (const perda of [false, null, undefined]) await expect(recupera({ frase, known: 9, ...o, perda }), JSON.stringify([o.hist, perda])).rejects.toThrow(/não é comprovadamente/);
    // sem citar o argumento, como quem copia o comando curto
    await expect(db.query('select grade_ufrj.recover_state($1, $2, 6, p_known => 9)', [A, frase])).rejects.toThrow(/não é comprovadamente/);
    expect(await linha()).toBeUndefined();
    expect(await hist()).toEqual(antes);
    expect((await db.query('select 1 from grade_ufrj.write_permit')).rows).toEqual([]);
    expect(await recupera({ frase, known: 9, estado: st(99), rev: 9, perda: true })).toBe(10);
    expect((await linha()).state).toEqual(st(99));
    expect(await hist()).toEqual(antes);
  });
  it('conteúdo de fora: só o da impressão digital escolhida, mesmo com a perda aceita', async () => {
    await some();
    const { frase } = await status();
    const escolhida = await sha(st(6));
    for (const x of [null, '', 'a'.repeat(64), escolhida.toUpperCase(), await sha(st(5))]) await expect(recupera({ frase, estado: st(6), rev: 6, sha: x, perda: true }), String(x)).rejects.toThrow(/não é o da fonte escolhida/);
    await expect(recupera({ frase, estado: st(99), rev: 6, sha: escolhida, perda: true })).rejects.toThrow(/não é o da fonte escolhida/); // arquivo trocado depois da escolha
    expect(await linha()).toBeUndefined();
    // idêntica à última do histórico: comprovada, sem burocracia
    expect(await recupera({ frase, estado: st(6), rev: 6, sha: escolhida })).toBe(7);
    expect((await linha()).state).toEqual(st(6));
  });
  it('a impressão digital da ferramenta é a do banco, com acentos, números e ordem de chaves quaisquer', async () => {
    for (let i = 0; i < 12; i++) {
      const e = { ...estado(semente(i)), occurrences: { 'ção "x"\\': 'linha\n🎓\t', b: '1e21', a: '' } };
      const trocado = Object.fromEntries(Object.entries(e).reverse());
      expect(await copia.impressao(trocado)).toBe(await sha(e));
    }
  });
  it('histórico com dois conteúdos para a mesma revisão (contas anteriores à guarda): recusa em vez de escolher um', async () => {
    await some();
    await db.exec(`alter table grade_ufrj.state_history disable trigger user; insert into grade_ufrj.state_history (user_id, schema_version, state, revision) values ('${A}', 1, '${JSON.stringify(st(77)).replace(/'/g, "''")}', 6); alter table grade_ufrj.state_history enable trigger user;`);
    const { frase } = await status();
    for (const perda of [false, true]) await expect(recupera({ frase, hist: 6, perda })).rejects.toThrow(/conteúdos diferentes/);
    await expect(recupera({ frase, estado: st(6), rev: 6 })).rejects.toThrow(/não é comprovadamente/);
    expect(await recupera({ frase, estado: st(6), rev: 6, perda: true })).toBe(7);
  });
  it('falha no meio, por último instante: nada muda, e a mesma decisão pode ser repetida', async () => {
    await some();
    const { frase } = await status();
    const antes = await hist();
    await db.exec(`create function public.quebra() returns trigger language plpgsql as $$ begin raise exception 'queda simulada'; end $$; create trigger zz_quebra after insert on grade_ufrj.user_state for each row execute function public.quebra();`);
    await expect(recupera({ frase, estado: st(4), rev: 4, perda: true })).rejects.toThrow(/queda simulada/);
    expect([await linha(), await hist(), (await db.query('select 1 from grade_ufrj.write_permit')).rows]).toEqual([undefined, antes, []]);
    await db.exec('drop trigger zz_quebra on grade_ufrj.user_state');
    expect((await status()).frase).toBe(frase);
    expect(await recupera({ frase, estado: st(4), rev: 4, perda: true })).toBe(7);
    expect(await hist()).toEqual(antes);
  });
  it('a ferramenta: sem identificar a fonte não gera SQL; só o booleano verdadeiro aceita a perda; revisão ambígua na cópia é recusada', async () => {
    const f = { estado: st(6), revisao: 6, frase: `recuperar ${A} como revisão 7` };
    const h = await copia.impressao(st(6));
    expect(() => copia.sqlRecupera(f)).toThrow(/não foi identificada/);
    for (const v of [undefined, null, 'true', 1, 'sim']) expect(copia.sqlRecupera({ ...f, sha: h, aceitaPerda: v })).toContain('p_accept_loss => false');
    expect(copia.sqlRecupera({ ...f, sha: h, aceitaPerda: true })).toContain('p_accept_loss => true');
    const l = (id: number, i: number) => ({ id, user_id: A, revision: 6, schema_version: 1, state: st(i) });
    expect(() => copia.fonte({ dono: A, user_state: [], state_history: [l(1, 6), l(2, 77)] }, 6, f.frase)).toThrow(/conteúdos diferentes/);
  });
});

describe('autorização', () => {
  it('só para esta conta, nesta situação, uma vez; nunca sobre dados existentes nem para conta nova', async () => {
    const f0 = (await status()).frase;
    await expect(recupera({ frase: f0, hist: 5, perda: true })).rejects.toThrow(/já tem dados/);
    await some();
    const { frase } = await status();
    for (const f of ['', 'sim', frase.replace('7', '8'), frase.replace(A, B)]) await expect(recupera({ frase: f, hist: 6 })).rejects.toThrow(/não corresponde/);
    expect(await recupera({ frase, hist: 6 })).toBe(7);
    await expect(recupera({ frase, hist: 6 })).rejects.toThrow(/já tem dados/); // repetir não duplica
    await some();
    await expect(recupera({ frase, hist: 6, perda: true })).rejects.toThrow(/não corresponde/); // autorização usada não serve para outro desaparecimento
    await expect(recupera({ uid: C, frase: `recuperar ${C} como revisão 1`, estado: st(1), rev: 1 })).rejects.toThrow(/login inexistente/);
    for (const known of [0, -1, 1e12]) await expect(recupera({ frase, hist: 6, known })).rejects.toThrow(/impossível/);
  });
  it('nenhum papel do aplicativo alcança a recuperação, e a sincronização normal não a imita', async () => {
    await some();
    for (const papel of ['authenticated', 'anon']) {
      await db.exec(`select set_config('request.jwt.claim.sub', '${A}', false); set role ${papel};`);
      for (const f of [`recovery_status('${A}')`, `recover_state('${A}', 'x', 6)`]) await expect(db.query(`select * from grade_ufrj.${f}`)).rejects.toThrow(/permission denied/);
      await db.exec('reset role');
    }
    await expect(envia(st(6), null, { recover: 7 } as never)).rejects.toThrow(/invalid state payload/);
    expect((await envia(st(6), 6, [{ recover: 7 }])).outcome).toBe('missing');
    // direto na tabela, mesmo com uma permissão forjada para a revisão errada, a guarda recusa
    const ins = (r: number, p: string) => db.exec(`begin; insert into grade_ufrj.write_permit values ('${A}', pg_current_xact_id(), '${p}'); insert into grade_ufrj.user_state (user_id, schema_version, state, revision) values ('${A}', 1, '${JSON.stringify(st(6)).replace(/'/g, "''")}', ${r}); commit;`);
    for (const [r, p] of [[7, '[]'], [6, '{"recover":6}'], [8, '{"recover":8}'], [7, '{"recover":8}'], [1, '{"recover":1}']] as const) {
      await expect(ins(r, p), `${r} ${p}`).rejects.toThrow(/já teve dados/);
      await db.exec('rollback');
    }
  });
  it('interrompida em qualquer ponto: nada fica pela metade, e pode ser refeita', async () => {
    await some();
    const { frase } = await status();
    await db.exec('begin');
    expect(await recupera({ frase, hist: 6 })).toBe(7);
    await db.exec('rollback');
    expect(await linha()).toBeUndefined();
    expect((await status()).frase).toBe(frase);
    expect((await db.query('select 1 from grade_ufrj.write_permit')).rows).toEqual([]);
    expect(await recupera({ frase, hist: 6 })).toBe(7);
  });
  it('depois da recuperação a guarda segue ativa, a migration pode ser reaplicada e a cópia completa volta a passar', async () => {
    await someSemArquivo();
    expect(await recupera({ frase: (await status()).frase, hist: 5, perda: true })).toBe(7);
    await db.exec(GUARD);
    await expect(db.exec(`update grade_ufrj.user_state set revision = revision + 1`)).rejects.toThrow(/desatualizada/);
    const le = async (t: string, o: string) => (await db.query<{ j: unknown }>(`select to_jsonb(x) j from grade_ufrj.${t} x where user_id = '${A}' order by ${o}`)).rows.map((r) => r.j);
    expect(await copia.confere({ criadoEm: 'x', dono: A, user_state: await le('user_state', 'user_id'), state_history: await le('state_history', 'id') })).toMatchObject({ revisao: 7, grava: true });
  });
});
