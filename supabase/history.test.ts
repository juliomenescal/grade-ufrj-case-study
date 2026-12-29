/**
 * histórico ampliado: retenção, imutabilidade e o que cada caminho antigo consegue (não) destruir.
 * Migrations REAIS num PostgreSQL embutido (PGlite). Datas simuladas e dados sintéticos.
 */
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { reduce } from '../src/domain/actions';
import { diff, isPref, type Change } from '../src/domain/changes';
import { acao, estado, semente } from '../src/domain/sorteio';
import type { AppState } from '../src/domain/types';

vi.setConfig({ testTimeout: 120_000 });
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const sql = (...p: string[]) => readFileSync(join(__dirname, ...p), 'utf8');
const [INIT, BIND, GUARD] = ['20261130000000_grade_ufrj_init.sql', '20261202000000_grade_ufrj_owner_bind.sql', '20261227000000_grade_ufrj_guard.sql'].map((f) => sql('migrations', f));
const DOWN = sql('rollback', '20261227000000_grade_ufrj_guard_down.sql');
const novo = async (...ms: string[]) => {
  const db = new PGlite();
  await db.exec(`create role anon nologin; create role authenticated nologin; create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon; grant execute on function auth.uid() to authenticated, anon; insert into auth.users values ('${A}'), ('${B}');`);
  for (const m of ms) await db.exec(m);
  return db;
};
const rows = async <T>(db: PGlite, q: string, p: unknown[] = []) => (await db.query<T>(q, p)).rows;
const ids = async (db: PGlite, q: string) => (await rows<{ id: number }>(db, q)).map((r) => Number(r.id)).sort((a, b) => a - b);
let n = 0;
const envia = async (db: PGlite, s: unknown, base: number | null, d: Change[], uid = A) => {
  await db.exec(`select set_config('request.jwt.claim.sub', '${uid}', false); set role authenticated;`);
  try {
    return (await rows<{ outcome: string }>(db, `select outcome from grade_ufrj.save_state_v2($1, $2::jsonb, 1, $3, 'pc', $4, $5::jsonb)`, [uid, JSON.stringify(s), base, `op-historico-${++n}`, JSON.stringify(d.filter((c) => !isPref(c.p)))]))[0].outcome;
  } finally {
    await db.exec('reset role');
  }
};
const DIA = 86_400_000;
type V = { id: number; revision: number; made_at: string; before_loss: boolean };
/** a política, escrita de novo e de outro jeito: grupos por varredura, do mais novo para o mais antigo */
function esperado(vs: V[], agora: number): number[] {
  const fica = new Set<number>();
  const dias = new Set<string>();
  const meses = new Set<string>();
  const hoje = Date.parse(new Date(agora).toISOString().slice(0, 10));
  const [ano, mes] = new Date(agora).toISOString().split('-').map(Number);
  let perdas = 0;
  [...vs].sort((a, b) => b.revision - a.revision).forEach((v, i) => {
    const t = new Date(v.made_at).toISOString();
    if (i < 50) fica.add(v.id);
    if (v.before_loss && ++perdas <= 30) fica.add(v.id);
    const d = t.slice(0, 10);
    if (!dias.has(d) && (hoje - Date.parse(d)) / DIA < 180) fica.add(v.id);
    dias.add(d);
    const m = t.slice(0, 7);
    if (!meses.has(m) && ano * 12 + mes - (Number(m.slice(0, 4)) * 12 + Number(m.slice(5))) < 36) fica.add(v.id);
    meses.add(m);
  });
  return [...fica].sort((a, b) => a - b);
}
/** `q` versões espalhadas por `dias`, com rajadas; a mais nova, agora */
async function enche(db: PGlite, sem: number, q: number, dias: number) {
  const r = semente(sem);
  const agora = Date.parse((await rows<{ t: string }>(db, `select now()::text t`))[0].t);
  const ts = Array.from({ length: q }, () => agora - (r() < 0.3 ? r() * 2 : r() * dias) * DIA).sort((a, b) => a - b);
  const vs = ts.map((t, i) => ({ revision: i + 1, made_at: new Date(t).toISOString(), before_loss: r() < 0.1 }));
  await db.query(`insert into grade_ufrj.state_history (user_id, schema_version, state, revision, made_at, saved_at, before_loss)
    select '${A}', 1, '{}', (v->>'revision')::bigint, (v->>'made_at')::timestamptz, now(), (v->>'before_loss')::boolean from jsonb_array_elements($1::jsonb) v order by (v->>'revision')::bigint`, [JSON.stringify(vs)]);
  return rows<V>(db, `select id::int, revision::int, to_char(made_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') made_at, before_loss from grade_ufrj.state_history order by id`);
}

describe('retenção', () => {
  it('50 últimas, 180 dias, 30 antes de remoções e 36 meses: idêntica a uma segunda implementação, em históricos sorteados', async () => {
    let maior = 0;
    for (const [i, [q, dias]] of [[40, 30], [300, 200], [260, 1500], [1200, 1200], [900, 90], [2500, 1300]].entries()) {
      const db = await novo(INIT, BIND, GUARD);
      const vs = await enche(db, 700 + i, q, dias);
      const agora = Date.parse((await rows<{ t: string }>(db, `select now()::text t`))[0].t);
      const certo = esperado(vs, agora);
      expect(await ids(db, `select grade_ufrj.kept('${A}')::int id`), `caso ${i}`).toEqual(certo);
      maior = Math.max(maior, certo.length);
      if (q > 300) continue; // o conjunto já foi conferido; apagar em massa é lento e não muda de regra com o tamanho
      await db.exec(`delete from grade_ufrj.state_history`); // tenta apagar TUDO: sai só o que a retenção dispensa
      expect(await ids(db, `select id::int from grade_ufrj.state_history`)).toEqual(certo);
      await db.exec(`delete from grade_ufrj.state_history`);
      expect(await ids(db, `select id::int from grade_ufrj.state_history`)).toEqual(certo); // repetir não corrói
      await db.close();
    }
    expect(maior).toBeGreaterThan(230);
    expect(maior).toBeLessThanOrEqual(296);
  });
  it('de cada dia fica a versão que valia no FIM dele, mesmo substituída dias depois', async () => {
    const db = await novo(INIT, BIND, GUARD);
    // dia 1: revisões 1 a 5 (a 5 só foi substituída no dia 3); dia 3 em diante, 60 edições
    await db.exec(`insert into grade_ufrj.state_history (user_id, schema_version, state, revision, made_at, saved_at)
      select '${A}'::uuid, 1, '{}'::jsonb, g, date_trunc('day', now()) - interval '20 days' + g * interval '1 minute', case when g < 5 then now() - interval '20 days' else now() - interval '17 days' end from generate_series(1, 5) g
      union all select '${A}'::uuid, 1, '{}'::jsonb, 5 + g, date_trunc('day', now()) - interval '17 days' + g * interval '1 minute', now() from generate_series(1, 60) g; delete from grade_ufrj.state_history;`);
    expect((await rows<{ r: number }>(db, `select revision::int r from grade_ufrj.state_history order by 1`)).map((x) => x.r)).toEqual([5, ...Array.from({ length: 50 }, (_, i) => 16 + i)]);
    await db.close();
  });
  it('versão anterior a uma remoção sobrevive a centenas de edições, inclusive digitando anotações', async () => {
    const db = await novo(INIT, BIND, GUARD);
    let s = estado(semente(11));
    s = { ...s, records: { ...s.records, EEL170: { status: 'aprovada', grade: 8, attempts: [{ id: 't1', term: '2024/1', result: 'reprovada', grade: 3 }] } } } as AppState;
    let rev = 0;
    const vai = async (y: AppState) => {
      expect(await envia(db, y, rev || null, rev ? diff(s, y) : [])).toBe('saved');
      s = y;
      rev++;
    };
    await vai(s);
    const cheia = s;
    await vai({ ...s, records: { ...s.records, EEL170: { status: 'pendente', attempts: [] } } } as AppState);
    for (let i = 0; i < 120; i++) await vai(reduce(s, { type: 'setNotes', code: 'MAC118', notes: `anotação ${'x'.repeat(i + 1)}` }));
    // o relógio do teste não anda: tudo é do mesmo dia, então só a reserva "antes de remoções" explica a versão 1
    const h = await rows<{ r: number; l: boolean; state: AppState }>(db, `select revision::int r, before_loss l, state from grade_ufrj.state_history order by revision`);
    expect(h.map((x) => x.r)).toEqual([1, ...Array.from({ length: 50 }, (_, i) => 72 + i)]);
    expect(h[0].l).toBe(true);
    expect(h[0].state.records.EEL170).toEqual(cheia.records.EEL170);
    expect(h.slice(1).every((x) => !x.l)).toBe(true);
    await db.close();
  });
  it('o que conta como perda', async () => {
    const db = await novo(INIT, BIND, GUARD);
    const b = estado(semente(12));
    const t1 = { id: 't1', term: '2024/1', result: 'reprovada', grade: 3 };
    const t2 = { id: 't2', term: '2024/2', result: 'reprovada', grade: 4 };
    const cheia = { status: 'aprovada', grade: 8, attempts: [t1, t2], notes: 'n' };
    const com = (r: unknown, o: object = {}) => ({ ...b, activities: [], occurrences: {}, otherAttempts: [], ...o, records: { ...b.records, EEL170: r } });
    const perde = async (x: unknown, y: unknown) => (await rows<{ l: boolean }>(db, `select grade_ufrj.loses($1::jsonb, $2::jsonb) l`, [JSON.stringify(x), JSON.stringify(y)]))[0].l;
    for (const [nome, r, esp] of [
      ['nada', cheia, false], ['nota trocada', { ...cheia, grade: 5 }, true], ['nota apagada', { ...cheia, grade: undefined }, true], ['situação', { ...cheia, status: 'pendente' }, true],
      ['tentativa removida', { ...cheia, attempts: [t2] }, true], ['nota de tentativa trocada', { ...cheia, attempts: [{ ...t1, grade: 4 }, t2] }, true], ['tentativa duplicada no lugar', { ...cheia, attempts: [t1, t1] }, true],
      ['tentativa acrescentada', { ...cheia, attempts: [t1, t2, { ...t1, id: 't3' }] }, false], ['anotação apagada', { ...cheia, notes: '' }, true], ['anotação editada', { ...cheia, notes: 'n2' }, false], ['disciplina removida', undefined, true],
    ] as const) expect(await perde(com(cheia), com(r)), nome).toBe(esp);
    const at = { id: 'a1', name: 'IC' };
    expect(await perde(com(cheia, { activities: [at] }), com(cheia))).toBe(true);
    expect(await perde(com(cheia), com(cheia, { activities: [at] }))).toBe(false);
    expect(await perde(com(cheia, { otherAttempts: [t1, t2] }), com(cheia, { otherAttempts: [t1] }))).toBe(true);
    expect(await perde(com(cheia, { occurrences: { X: '1' } }), com(cheia))).toBe(true);
    expect(await perde(com({ status: 'cursando', attempts: [] }), com({ status: 'aprovada', grade: 7, attempts: [] }))).toBe(false);
    // nas ações reais: tudo o que some por inteiro é perda
    for (let i = 0; i < 200; i++) {
      const r = semente(800_000 + i);
      const x = estado(r);
      const y = reduce(x, acao(r, x));
      if (diff(x, y).some((c) => /^[eca]\//.test(c.p) && c.b === undefined)) expect(await perde(x, y), `semente ${i}`).toBe(true);
    }
    await db.close();
  });
});

describe('nada destrói o histórico', () => {
  it('não pode ser alterado; linha de estado apagada vai para o histórico; conta de login excluída leva tudo', async () => {
    const db = await novo(INIT, BIND, GUARD);
    const s = estado(semente(13));
    await envia(db, s, null, []);
    await envia(db, s, null, [], B);
    await envia(db, { ...s, occurrences: { ...s.occurrences, X: '1' } }, 1, [{ p: 'o/X', b: '1' }]);
    await expect(db.exec(`update grade_ufrj.state_history set revision = 9`)).rejects.toThrow(/não pode ser alterado/);
    const ultima = (await rows<{ state: unknown }>(db, `select state from grade_ufrj.user_state where user_id = '${A}'`))[0].state;
    await db.exec(`delete from grade_ufrj.user_state where user_id = '${A}'; delete from grade_ufrj.state_history`);
    const h = await rows<{ r: number; state: unknown }>(db, `select revision::int r, state from grade_ufrj.state_history where user_id = '${A}' order by revision`);
    expect(h.map((x) => x.r)).toEqual([1, 2]);
    expect(h[1].state).toEqual(ultima);
    expect(await envia(db, s, null, [])).toBe('missing');
    await db.exec(`delete from auth.users where id = '${A}'`);
    expect(await rows(db, `select 1 from grade_ufrj.state_history where user_id = '${A}'`)).toEqual([]);
    expect(await rows(db, `select 1 from grade_ufrj.user_state`)).toHaveLength(1); // a outra conta, intacta
    await db.close();
  });
  it('funções antigas (que limpam em 30 versões), reaplicadas ou devolvidas pelo retorno: o histórico longo fica', async () => {
    const db = await novo(INIT, BIND, GUARD);
    const s = estado(semente(14));
    await envia(db, s, null, []);
    await db.exec(`alter table grade_ufrj.user_state disable trigger user; update grade_ufrj.user_state set revision = 701; update grade_ufrj.ledger set max_revision = 701; alter table grade_ufrj.user_state enable trigger user;`);
    await enche(db, 900, 300, 200);
    await db.exec(`alter table grade_ufrj.state_history disable trigger user; update grade_ufrj.state_history set revision = revision + 400; alter table grade_ufrj.state_history enable trigger user;`);
    await db.exec(`delete from grade_ufrj.state_history`);
    const antes = await ids(db, `select id::int from grade_ufrj.state_history`);
    expect(antes.length).toBeGreaterThan(100);
    const velha = async (base: number) => {
      await db.exec(`select set_config('request.jwt.claim.sub', '${A}', false); set role authenticated;`);
      try {
        return await rows<{ revision: number; conflict: boolean }>(db, `select revision::int, conflict from grade_ufrj.save_state('${A}'::uuid, $1::jsonb, 1, $2::bigint, 'pc')`, [JSON.stringify(s), base]);
      } finally {
        await db.exec('reset role');
      }
    };
    for (const m of [INIT, BIND]) await db.exec(m);
    await expect(velha(701)).rejects.toThrow(/desatualizada/);
    expect(await ids(db, `select id::int from grade_ufrj.state_history`)).toEqual(antes);
    for (const m of [DOWN, INIT, BIND]) await db.exec(m);
    for (let i = 0; i < 3; i++) expect(await velha(701 + i)).toEqual([{ revision: 702 + i, conflict: false }]);
    const depois = await ids(db, `select id::int from grade_ufrj.state_history`);
    // três versões novas entram; saem no máximo três, e só entre as que a retenção dispensa
    expect(antes.filter((x) => !depois.includes(x)).length).toBeLessThanOrEqual(3);
    expect(depois).toEqual(await ids(db, `select grade_ufrj.kept('${A}')::int id`));
    await db.exec(GUARD);
    expect(await ids(db, `select id::int from grade_ufrj.state_history`)).toEqual(depois);
    await db.close();
  });
  it('usuário comum: lê só o próprio histórico, e as funções novas não são chamáveis', async () => {
    const db = await novo(INIT, BIND, GUARD);
    await enche(db, 5, 3, 3);
    for (const [uid, q] of [[A, 3], [B, 0]] as const) {
      await db.exec(`select set_config('request.jwt.claim.sub', '${uid}', false); set role authenticated;`);
      expect(await rows(db, `select id from grade_ufrj.state_history`)).toHaveLength(q);
      for (const f of [`kept('${A}')`, `loses('{}', '{}')`]) await expect(db.query(`select grade_ufrj.${f}`)).rejects.toThrow(/permission denied/);
      await expect(db.exec(`delete from grade_ufrj.state_history`)).rejects.toThrow(/permission denied/);
      await db.exec('reset role');
    }
    await db.close();
  });
});
