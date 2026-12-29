/**
 * Valida a migration do schema grade_ufrj num Postgres embutido (PGlite), com um "auth" mínimo
 * e uma tabela simulada de outro aplicativo — garante isolamento, RLS e concorrência otimista.
 */
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
let db: PGlite;

const STUB = `
  create role anon nologin; create role authenticated nologin;
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to authenticated, anon;
  grant execute on function auth.uid() to authenticated, anon;
  insert into auth.users values ('${A}'), ('${B}');
  -- tabela simulada de outro aplicativo (não deve ser afetada)
  create table public.students (id serial primary key, user_id uuid, name text);
  insert into public.students (user_id, name) values ('${A}', 'Aluno X');
`;

async function as(user: string | null, sql: string, params: unknown[] = []) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${user ?? ''}', false); set role ${user ? 'authenticated' : 'anon'};`);
  try {
    return await db.query(sql, params);
  } finally {
    await db.exec('reset role;');
  }
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(STUB);
  const mig = readFileSync(join(__dirname, 'migrations', '20261130000000_grade_ufrj_init.sql'), 'utf8');
  const bind = readFileSync(join(__dirname, 'migrations', '20261202000000_grade_ufrj_owner_bind.sql'), 'utf8');
  await db.exec(mig);
  await db.exec(bind);
  await db.exec(mig); // idempotentes, inclusive reaplicadas fora de ordem
  await db.exec(bind);
});

describe('migration grade_ufrj', () => {
  it('cria apenas objetos no schema grade_ufrj e não toca em outros schemas', async () => {
    const t = await db.query<{ table_schema: string; table_name: string }>(`select table_schema, table_name from information_schema.tables where table_schema in ('grade_ufrj','public') order by 1,2`);
    expect(t.rows).toEqual([
      { table_schema: 'grade_ufrj', table_name: 'state_history' },
      { table_schema: 'grade_ufrj', table_name: 'user_state' },
      { table_schema: 'public', table_name: 'students' },
    ]);
    const s = await db.query<{ c: number }>(`select count(*)::int c from public.students`);
    expect(s.rows[0].c).toBe(1);
  });

  it('save_state: insere, incrementa revisão e detecta conflito', async () => {
    const r1 = await as(A, `select * from grade_ufrj.save_state('${A}'::uuid, $1::jsonb, 1, null, 'pc')`, [JSON.stringify({ a: 1 })]);
    expect(r1.rows[0]).toEqual({ revision: 1, conflict: false });
    const r2 = await as(A, `select * from grade_ufrj.save_state('${A}'::uuid, $1::jsonb, 1, 1, 'pc')`, [JSON.stringify({ a: 2 })]);
    expect(r2.rows[0]).toEqual({ revision: 2, conflict: false });
    const stale = await as(A, `select * from grade_ufrj.save_state('${A}'::uuid, $1::jsonb, 1, 1, 'iphone')`, [JSON.stringify({ a: 3 })]);
    expect(stale.rows[0]).toEqual({ revision: 2, conflict: true });
    const cur = await as(A, `select state, revision from grade_ufrj.user_state`);
    expect(cur.rows).toEqual([{ state: { a: 2 }, revision: 2 }]);
    const hist = await as(A, `select revision from grade_ufrj.state_history order by revision`);
    expect(hist.rows).toEqual([{ revision: 1 }]);
  });

  it('RLS: usuário B não vê nem altera dados de A', async () => {
    const seen = await as(B, `select * from grade_ufrj.user_state`);
    expect(seen.rows).toHaveLength(0);
    const hist = await as(B, `select * from grade_ufrj.state_history`);
    expect(hist.rows).toHaveLength(0);
    // B grava apenas a própria linha
    await as(B, `select * from grade_ufrj.save_state('${B}'::uuid, '{"b":1}'::jsonb, 1, null, null)`);
    const own = await db.query<{ user_id: string }>(`select user_id from grade_ufrj.user_state order by user_id`);
    expect(own.rows.map((r) => r.user_id)).toEqual([A, B]);
    const a = await db.query<{ state: unknown }>(`select state from grade_ufrj.user_state where user_id = '${A}'`);
    expect(a.rows[0].state).toEqual({ a: 2 });
  });

  it('sessão B com dono/payload da conta A é rejeitada sem alterar A nem B', async () => {
    const snap = async () => (await db.query<{ user_id: string; revision: number; state: unknown }>(`select user_id, revision::int, state from grade_ufrj.user_state order by user_id`)).rows;
    const hist = async () => (await db.query<{ c: number }>(`select count(*)::int c from grade_ufrj.state_history`)).rows[0].c;
    const before = [await snap(), await hist()];
    await expect(as(B, `select * from grade_ufrj.save_state('${A}'::uuid, '{"daA":1}'::jsonb, 1, null, 'x')`)).rejects.toThrow(/owner/);
    await expect(as(B, `select * from grade_ufrj.save_state(null, '{"daA":1}'::jsonb, 1, null, 'x')`)).rejects.toThrow(/owner/);
    expect([await snap(), await hist()]).toEqual(before);
    // a função sem dono não é acessível pela API
    await expect(as(B, `select * from grade_ufrj.save_state_unbound('{"daA":1}'::jsonb, 1, null, 'x')`)).rejects.toThrow(/permission denied/);
    await expect(as(B, `select * from grade_ufrj.save_state('{"daA":1}'::jsonb, 1, null, 'x')`)).rejects.toThrow();
    expect([await snap(), await hist()]).toEqual(before);
  });

  it('load_state com dono A e token B é rejeitada; dono = token lê só a própria linha', async () => {
    await expect(as(B, `select * from grade_ufrj.load_state('${A}'::uuid)`)).rejects.toThrow(/owner/);
    await expect(as(null, `select * from grade_ufrj.load_state('${A}'::uuid)`)).rejects.toThrow(/permission denied/);
    const a = await as(A, `select revision::int from grade_ufrj.load_state('${A}'::uuid)`);
    expect(a.rows).toHaveLength(1);
  });

  it('escrita direta nas tabelas é negada (somente via save_state)', async () => {
    await expect(as(A, `update grade_ufrj.user_state set revision = 99`)).rejects.toThrow(/permission denied/);
    await expect(as(A, `insert into grade_ufrj.user_state (user_id, schema_version, state) values ('${A}', 1, '{}')`)).rejects.toThrow(/permission denied/);
    await expect(as(A, `delete from grade_ufrj.state_history`)).rejects.toThrow(/permission denied/);
    await expect(as(A, `insert into grade_ufrj.state_history (user_id, schema_version, state, revision) values ('${A}', 1, '{}', 1)`)).rejects.toThrow(/permission denied/);
  });

  it('rollback remove apenas grade_ufrj', async () => {
    const tmp = new PGlite();
    await tmp.exec(STUB);
    await tmp.exec(readFileSync(join(__dirname, 'migrations', '20261130000000_grade_ufrj_init.sql'), 'utf8'));
    await tmp.exec(readFileSync(join(__dirname, 'rollback', '20261130000000_grade_ufrj_down.sql'), 'utf8'));
    const t = await tmp.query<{ n: string }>(`select table_schema || '.' || table_name n from information_schema.tables where table_schema in ('grade_ufrj','public','auth') order by 1`);
    expect(t.rows.map((r) => r.n)).toEqual(['auth.users', 'public.students']);
  });

  it('anon não tem acesso ao schema', async () => {
    await expect(as(null, `select * from grade_ufrj.user_state`)).rejects.toThrow(/permission denied/);
    await expect(as(null, `select * from grade_ufrj.save_state(null, '{}'::jsonb, 1, null, null)`)).rejects.toThrow(/permission denied/);
  });

  it('rejeita payload que não é objeto', async () => {
    await expect(as(A, `select * from grade_ufrj.save_state('${A}'::uuid, '[]'::jsonb, 1, 2, null)`)).rejects.toThrow(/invalid state/);
  });
});
