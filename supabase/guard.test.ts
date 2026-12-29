/**
 * a guarda do banco, com as migrations REAIS num PostgreSQL embutido (PGlite) e as ações REAIS do app.
 * Contas, estados e defeitos sintéticos. Concorrência entre conexões não cabe no PGlite: ver evidencias-missao03b2.
 */
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { reduce } from '../src/domain/actions';
import { canon, compose, diff, isPref, leaves, sameChanges, type Change } from '../src/domain/changes';
import { DEFEITOS, acao, estado, semente, um } from '../src/domain/sorteio';
import type { AppState } from '../src/domain/types';
import { validateState } from '../src/domain/validate';

vi.setConfig({ testTimeout: 120_000 });
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const sql = (...p: string[]) => readFileSync(join(__dirname, ...p), 'utf8');
const INIT = sql('migrations', '20261130000000_grade_ufrj_init.sql');
const BIND = sql('migrations', '20261202000000_grade_ufrj_owner_bind.sql');
const GUARD = sql('migrations', '20261227000000_grade_ufrj_guard.sql');
const DOWN = sql('rollback', '20261227000000_grade_ufrj_guard_down.sql');
const STUB = `
  create role anon nologin; create role authenticated nologin;
  create schema auth; create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to authenticated, anon; grant execute on function auth.uid() to authenticated, anon;
  insert into auth.users values ('${A}'), ('${B}');
  create table public.students (id serial primary key, name text); insert into public.students (name) values ('Aluno X');`;
const LIVRE = (x: 'enable' | 'disable') => `alter table grade_ufrj.user_state ${x} trigger user; alter table grade_ufrj.state_history ${x} trigger user;`;
type Row = { outcome: string; revision: number | null; items: string[] };
const novo = async (...ms: string[]) => {
  const db = new PGlite();
  for (const m of [STUB, ...ms]) await db.exec(m);
  return db;
};
async function como<T>(db: PGlite, uid: string | null, q: string, params: unknown[] = []): Promise<T[]> {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false); set role ${uid ? 'authenticated' : 'anon'};`);
  try {
    return (await db.query<T>(q, params)).rows;
  } finally {
    await db.exec('reset role;');
  }
}
let n = 0;
const op = () => `op-sintetica-${++n}`;
const so = (d: Change[]) => d.filter((c) => !isPref(c.p));
const envia = async (db: PGlite, uid: string, s: unknown, base: number | null, changes: Change[] | unknown, o = op(), dono = uid) =>
  (await como<Row>(db, uid, `select outcome, revision::int, items from grade_ufrj.save_state_v2($1, $2::jsonb, 1, $3, 'pc', $4, $5::jsonb)`, [dono, JSON.stringify(s), base, o, JSON.stringify(changes)]))[0];
const linha = async (db: PGlite, uid = A) => (await db.query<{ state: AppState; revision: number }>(`select state, revision::int from grade_ufrj.user_state where user_id = '${uid}'`)).rows[0];
const historico = async (db: PGlite, uid = A) => (await db.query<{ r: number }>(`select revision::int r from grade_ufrj.state_history where user_id = '${uid}' order by revision`)).rows.map((x) => x.r);
const digital = async (db: PGlite) =>
  (await db.query(`select (select md5(string_agg(u::text, '' order by user_id)) from (select user_id, schema_version, state, revision, device_id, created_at, updated_at from grade_ufrj.user_state) u) e, (select md5(string_agg(h::text, '' order by id)) from (select id, user_id, schema_version, state, revision, device_id, saved_at from grade_ufrj.state_history) h) h`)).rows[0];

let db: PGlite;
beforeAll(async () => {
  db = await novo(INIT, BIND, GUARD);
}, 60_000);
/** conta A recomeça (só o dono do banco consegue, desligando as proteções de propósito) */
const zera = (d = db) => d.exec(`${LIVRE('disable')} delete from grade_ufrj.user_state; delete from grade_ufrj.state_history; delete from grade_ufrj.ledger; ${LIVRE('enable')}`);

describe('a mesma regra em TypeScript e em SQL', () => {
  it('registros e diferenças: idênticos em estados sorteados', async () => {
    for (let i = 0; i < 60; i++) {
      const r = semente(300_000 + i);
      const x = estado(r);
      const y = i % 3 ? reduce(x, acao(r, x)) : estado(r);
      const l = (await db.query<{ p: string; v: unknown }>(`select p, v from grade_ufrj.leaves($1::jsonb)`, [JSON.stringify(x)])).rows;
      const js = [...leaves(x)].filter(([p]) => !isPref(p));
      expect(l.map((e) => `${e.p}=${canon(e.v)}`).sort()).toEqual(js.map(([p, v]) => `${p}=${canon(v)}`).sort());
      const bad = async (c: unknown) => (await db.query<{ b: string[] }>(`select grade_ufrj.undeclared($1::jsonb, $2::jsonb, $3::jsonb) b`, [JSON.stringify(x), JSON.stringify(y), JSON.stringify(c)])).rows[0].b;
      const d = so(diff(x, y));
      expect(await bad(d), `semente ${i}`).toEqual([]);
      if (d.length) {
        expect(await bad(d.slice(1))).toEqual([d[0].p]); // falta uma
        expect(await bad([...d, d[0]])).toEqual([d[0].p]); // repetida
        expect(await bad([...d, { p: 'r/FANTASMA', b: 1 }])).toEqual(['r/FANTASMA']); // sobra uma
        expect(await bad([{ ...d[0], a: 'outro' }, ...d.slice(1)])).toEqual([d[0].p]); // valor anterior errado
        expect(await bad([{ ...d[0], b: 'outro' }, ...d.slice(1)])).toEqual([d[0].p]); // valor novo errado
      }
    }
  });
  it('validade: tudo o que o app considera válido o banco aceita; tudo o que ele acusa por estrutura ou valor, recusa', async () => {
    const problema = async (s: unknown) => (await db.query<{ p: string | null }>(`select grade_ufrj.state_problem($1::jsonb, 1) p`, [JSON.stringify(s)])).rows[0].p;
    const lixo = [null, 'texto', -1, 1e9, 2.5, [], {}, '', true, [null]];
    let validos = 0;
    let invalidos = 0;
    for (let i = 0; i < 900; i++) {
      const r = semente(400_000 + i);
      const s = estado(r) as unknown as Record<string, unknown>;
      if (i % 5) {
        // estraga um ponto qualquer da estrutura
        let o: Record<string, unknown> = s;
        for (let k = 0; k < 4; k++) {
          const ks = Object.keys(o);
          if (!ks.length) break;
          const key = um(r, ks);
          const v = o[key];
          if (k < 3 && v && typeof v === 'object' && Object.keys(v).length && r() < 0.75) o = v as Record<string, unknown>;
          else {
            if (r() < 0.2) delete o[key];
            else o[key] = um(r, lixo);
            break;
          }
        }
      }
      const js = validateState(JSON.parse(JSON.stringify(s)));
      const db_ = await problema(s);
      if (!js.length) {
        validos++;
        expect(db_, `semente ${i}: o app aceita e o banco recusa`).toBeNull();
      } else if (js.some((m) => !/Gaveta|Eletiva desconhecida|Categoria de eletiva|Código repetido/.test(m))) {
        invalidos++;
        expect(db_, `semente ${i}: o banco aceita ${js[0]}`).not.toBeNull();
      }
    }
    expect(validos).toBeGreaterThan(200);
    expect(invalidos).toBeGreaterThan(300);
  });
});

describe('ações reais do app, gravadas no banco', () => {
  it('sequências sorteadas, com lotes offline, desfazer, respostas perdidas e repetidas: tudo é aceito e fica idêntico', async () => {
    let envios = 0;
    for (let i = 0; i < 40; i++) {
      await zera();
      const r = semente(500_000 + i);
      let nuvem = estado(r);
      expect((await envia(db, A, nuvem, null, [])).outcome).toBe('saved');
      let rev = 1;
      for (let lote = 0; lote < 5; lote++) {
        let s = nuvem;
        let d: Change[] = [];
        const pilha: Array<[AppState, Change[]]> = [];
        for (let k = 0; k < 1 + Math.floor(r() * 6); k++) {
          if (pilha.length && r() < 0.25) {
            const [volta] = pilha.pop()!;
            d = compose(d, diff(s, volta))!;
            s = volta;
            continue;
          }
          const nx = reduce(s, acao(r, s));
          if (validateState(nx).length) continue;
          const c = diff(s, nx);
          pilha.push([s, c]);
          d = compose(d, c)!;
          s = nx;
        }
        const o = op();
        const res = await envia(db, A, s, rev, so(d), o);
        expect(res, `semente ${i}, lote ${lote}`).toEqual({ outcome: 'saved', revision: rev + 1, items: [] });
        if (r() < 0.4) expect(await envia(db, A, s, rev, so(d), o)).toEqual({ outcome: 'saved', revision: rev + 1, items: [] }); // a resposta se perdeu
        rev++;
        envios++;
        nuvem = s;
        const l = await linha(db);
        expect([l.revision, canon(l.state)]).toEqual([rev, canon(nuvem)]);
      }
      expect(await historico(db)).toEqual([1, 2, 3, 4, 5]);
    }
    expect(envios).toBe(200);
  }, 120_000);

  it('defeito somado a uma ação legítima: com a declaração da ação, nada disso é gravado, e a nuvem não muda', async () => {
    const contagem = new Map<string, number>();
    for (let i = 0; i < 45; i++) {
      await zera();
      const r = semente(600_000 + i);
      const s = estado(r);
      await envia(db, A, s, null, []);
      const antes = await digital(db);
      for (const [nome, defeito] of Object.entries(DEFEITOS)) {
        const a = acao(r, s);
        const certo = reduce(s, a);
        const mal = structuredClone(certo);
        if (!defeito(r, mal, 'code' in a ? a.code : 'EEL170') || canon(mal) === canon(certo)) continue;
        const res = await envia(db, A, mal, 1, so(diff(s, certo)));
        expect(['undeclared', 'invalid'], `semente ${i}: ${nome}`).toContain(res.outcome);
        contagem.set(nome, (contagem.get(nome) ?? 0) + 1);
      }
      expect(await digital(db)).toEqual(antes);
    }
    expect(Object.keys(DEFEITOS).filter((d) => !contagem.has(d))).toEqual([]);
  }, 120_000);
});

describe('caminhos e protocolo', () => {
  const s0 = () => estado(semente(7));
  it('grade vazia, {} e notas impossíveis sobre dados cheios: recusados, mesmo declarados', async () => {
    await zera();
    const s = s0();
    await envia(db, A, s, null, []);
    const antes = await digital(db);
    expect((await envia(db, A, {}, 1, [])).outcome).toBe('invalid');
    const n75 = structuredClone(s);
    n75.records.EEL170 = { status: 'aprovada', grade: 75, attempts: [] };
    expect(await envia(db, A, n75, 1, so(diff(s, n75)))).toMatchObject({ outcome: 'invalid', items: ['r/EEL170'] });
    const vazia = { ...s, records: {}, electives: {}, customCourses: [], activities: [] };
    expect((await envia(db, A, vazia, 1, [])).outcome).toBe('undeclared');
    for (const v of [2, 0, null]) expect((await envia(db, A, { ...s, schemaVersion: v }, 1, [])).outcome).toBe('invalid');
    expect(await digital(db)).toEqual(antes);
    // a mesma remoção, declarada por inteiro, é uma decisão legítima
    expect((await envia(db, A, vazia, 1, so(diff(s, vazia as AppState)))).outcome).toBe('saved');
  });
  it('declaração antiga: não serve para outra revisão, nem depois de já usada', async () => {
    await zera();
    const s = s0();
    s.records.EEL170 = { status: 'aprovada', grade: 8, attempts: [] };
    await envia(db, A, s, null, []);
    const sem = reduce(s, { type: 'setGrade', code: 'EEL170' });
    const tira = so(diff(s, sem));
    expect((await envia(db, A, sem, 1, tira)).outcome).toBe('saved');
    expect((await envia(db, A, s, 2, so(diff(sem, s)))).outcome).toBe('saved'); // a nota volta
    expect((await envia(db, A, sem, 1, tira)).outcome).toBe('conflict'); // velha, base velha
    const outra = reduce(s, { type: 'setNotes', code: 'EEL170', notes: 'n' });
    const semOutra = reduce(outra, { type: 'setGrade', code: 'EEL170' });
    expect((await envia(db, A, outra, 3, so(diff(s, outra)))).outcome).toBe('saved');
    expect(await envia(db, A, semOutra, 4, tira)).toMatchObject({ outcome: 'undeclared', items: ['r/EEL170'] }); // velha, base nova
  });
  it('repetição: o mesmo envio confirma sem gravar de novo; o mesmo identificador com outro conteúdo não passa', async () => {
    await zera();
    const s = s0();
    const o = op();
    expect(await envia(db, A, s, null, [], o)).toMatchObject({ outcome: 'saved', revision: 1 });
    expect(await envia(db, A, s, null, [], o)).toMatchObject({ outcome: 'saved', revision: 1 });
    const y = reduce(s, { type: 'setNotes', code: 'EEL170', notes: 'x' });
    expect((await envia(db, A, y, 1, so(diff(s, y)), o)).outcome).toBe('invalid');
    for (const b of [1, 7]) expect((await envia(db, A, s, b, [], o)).outcome).toBe('invalid'); // nem com outra base
    expect([(await linha(db)).revision, await historico(db)]).toEqual([1, []]);
  });
  it('linha desaparecida: nunca recomeça da revisão 1, com ou sem base, com ou sem histórico', async () => {
    await zera();
    const s = s0();
    await envia(db, A, s, null, []);
    for (const h of [false, true]) {
      await db.exec(`delete from grade_ufrj.user_state where user_id = '${A}'; ${h ? 'delete from grade_ufrj.state_history;' : ''}`);
      expect((await envia(db, A, s, 1, [])).outcome).toBe('missing');
      expect((await envia(db, A, s, null, [])).outcome).toBe('missing');
    }
    expect(await linha(db)).toBeUndefined();
    // o gatilho recusa sozinho, mesmo se a RPC deixasse passar
    await expect(db.exec(`begin; insert into grade_ufrj.write_permit values ('${A}', pg_current_xact_id(), '[]'); insert into grade_ufrj.user_state (user_id, schema_version, state) values ('${A}', 1, '${JSON.stringify(s).replace(/'/g, "''")}'); commit;`)).rejects.toThrow(/já teve dados/);
    await db.exec('rollback');
    expect((await envia(db, B, s, 5, [])).outcome).toBe('missing'); // diz que havia uma revisão 5: não é conta nova
    expect((await envia(db, B, s, null, [])).outcome).toBe('saved'); // conta nova de verdade
  });
  it('RPC antiga e funções das migrations antigas, mesmo reaplicadas: nada grava, nada se perde', async () => {
    const d = await novo(INIT, BIND);
    const s = s0();
    const velha = (x: unknown, base: number | null) => como(d, A, `select * from grade_ufrj.save_state('${A}'::uuid, $1::jsonb, 1, $2::bigint, 'pc')`, [JSON.stringify(x), base]);
    await velha(s, null);
    for (let i = 1; i < 6; i++) await velha(s, i);
    await d.exec(GUARD);
    const antes = [await digital(d), await historico(d)];
    await expect(velha(s, 6)).rejects.toThrow(/desatualizada/);
    for (const ms of [[INIT], [INIT, BIND], [BIND], [GUARD], [INIT, GUARD]]) {
      for (const m of ms) await d.exec(m);
      await expect(velha(s, 6)).rejects.toThrow();
      await expect(como(d, A, `select * from grade_ufrj.save_state($1::jsonb, 1, 6, 'pc')`, [JSON.stringify(s)])).rejects.toThrow();
      expect([await digital(d), await historico(d)], ms.length + ' reaplicadas').toEqual(antes);
    }
    const y = reduce(s, { type: 'setNotes', code: 'EEL170', notes: 'x' });
    expect(await envia(d, A, y, 6, so(diff(s, y)))).toMatchObject({ outcome: 'saved', revision: 7 });
    expect(await historico(d)).toEqual([1, 2, 3, 4, 5, 6]);
  });
  it('identidade, permissões e RLS', async () => {
    await zera();
    const s = s0();
    await envia(db, A, s, null, []);
    await expect(envia(db, B, s, 1, [], op(), A)).rejects.toThrow(/owner/);
    await expect(como(db, null, `select * from grade_ufrj.save_state_v2('${A}', '{}', 1, 1, 'x', 'op-12345678', '[]')`)).rejects.toThrow(/permission denied/);
    for (const t of ['user_state', 'state_history']) expect(await como(db, B, `select * from grade_ufrj.${t}`)).toEqual([]);
    for (const t of ['ledger', 'write_permit']) await expect(como(db, A, `select * from grade_ufrj.${t}`)).rejects.toThrow(/permission denied/);
    for (const q of [`update grade_ufrj.user_state set revision = 9`, `insert into grade_ufrj.write_permit values ('${A}', pg_current_xact_id(), '[]')`, `delete from grade_ufrj.ledger`, `delete from grade_ufrj.state_history`]) await expect(como(db, A, q)).rejects.toThrow(/permission denied/);
    for (const f of [`undeclared('{}','{}','[]')`, `state_problem('{}', 1)`, `leaves('{}')`]) await expect(como(db, A, `select grade_ufrj.${f}`)).rejects.toThrow(/permission denied/);
    // nem quem administra grava por engano sem passar pela declaração
    await expect(db.exec(`update grade_ufrj.user_state set state = '{}', revision = revision + 1`)).rejects.toThrow(/desatualizada/);
    await expect(db.exec(`insert into grade_ufrj.write_permit values ('${A}', '1', '[]'); update grade_ufrj.user_state set revision = revision + 1`)).rejects.toThrow(/desatualizada/); // permissão de outra transação
    await db.exec(`delete from grade_ufrj.write_permit`);
  });
  it('pedidos malformados não gravam nem deixam permissão para trás', async () => {
    await zera();
    const s = s0();
    await envia(db, A, s, null, []);
    const antes = await digital(db);
    for (const c of [null, {}, 'x', 1]) await expect(envia(db, A, s, 1, c)).rejects.toThrow(/invalid state payload/);
    for (const c of [[1], [null], [{}], [{ p: null }], [[]]]) expect((await envia(db, A, s, 1, c)).outcome, JSON.stringify(c)).toBe('undeclared');
    for (const o of ['', 'curta', 'x'.repeat(65)]) await expect(envia(db, A, s, 1, [], o)).rejects.toThrow(/invalid state payload/);
    expect(await digital(db)).toEqual(antes);
    expect((await db.query(`select * from grade_ufrj.write_permit`)).rows).toEqual([]);
  });
});

describe('migration', () => {
  const cheio = async () => {
    const d = await novo(INIT, BIND);
    const s = estado(semente(9));
    for (let i = 0; i < 12; i++) await como(d, A, `select * from grade_ufrj.save_state('${A}'::uuid, $1::jsonb, 1, $2::bigint, 'pc')`, [JSON.stringify({ ...s, occurrences: { X: String(i) } }), i || null]);
    return { d, s: { ...s, occurrences: { X: '11' } } as AppState };
  };
  it('banco existente: conteúdo, histórico, políticas e outros schemas idênticos; reaplicar não muda nada', async () => {
    const { d, s } = await cheio();
    const fora = async () => (await d.query(`select (select string_agg(p::text, '|' order by policyname) from pg_policies p) pol, (select string_agg(c.relname || c.relacl::text, '|' order by c.oid) from pg_class c where c.relnamespace in ('public'::regnamespace, 'auth'::regnamespace)) acl, (select count(*) from public.students) n`)).rows[0];
    const antes = [await digital(d), await fora()];
    for (let i = 0; i < 3; i++) {
      await d.exec(GUARD);
      expect([await digital(d), await fora()]).toEqual(antes);
    }
    const y = reduce(s, { type: 'setNotes', code: 'EEL170', notes: 'x' });
    expect(await envia(d, A, y, 12, so(diff(s, y)))).toMatchObject({ outcome: 'saved', revision: 13 });
    expect(await historico(d)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    await d.exec(GUARD);
    expect((await linha(d)).revision).toBe(13);
  });
  it('interrompida em qualquer comando: nada muda, e a RPC anterior continua funcionando', async () => {
    const { d, s } = await cheio();
    const antes = await digital(d);
    const partes = GUARD.split(/\n(?=(?:create|alter|insert|drop|revoke|grant|do) )/);
    expect(partes.length).toBeGreaterThan(20);
    for (let i = 1; i < partes.length; i += 3) {
      await expect(d.exec(partes.slice(0, i).join('\n') + '\nselect 1/0;')).rejects.toThrow(/division by zero/);
      await d.exec('rollback');
      expect(await digital(d)).toEqual(antes);
      expect((await d.query<{ n: number }>(`select count(*)::int n from pg_proc where proname in ('save_state_v2', 'guard_state')`)).rows[0].n).toBe(0);
    }
    expect((await como<{ conflict: boolean }>(d, A, `select * from grade_ufrj.save_state('${A}'::uuid, $1::jsonb, 1, 12, 'pc')`, [JSON.stringify(s)]))[0].conflict).toBe(false);
  });
  it('cancela-se sozinha se alterar conteúdo ou deixar função exposta', async () => {
    const { d } = await cheio();
    const antes = await digital(d);
    const com = (extra: string) => GUARD.replace('-- ── autoconferência', `${extra}\n-- ── autoconferência`);
    await expect(d.exec(com(`alter table grade_ufrj.user_state disable trigger all; update grade_ufrj.user_state set device_id = 'z';`))).rejects.toThrow(/conteúdo gravado mudou/);
    await d.exec('rollback');
    await expect(d.exec(com(`create function grade_ufrj.esquecida() returns int language sql as 'select 1';`))).rejects.toThrow(/função exposta.*esquecida/);
    await d.exec('rollback');
    await expect(d.exec(com(`grant update on grade_ufrj.user_state to authenticated;`))).rejects.toThrow(/escrita direta/);
    await d.exec('rollback');
    expect(await digital(d)).toEqual(antes);
  });
  it('retorno: dados idênticos, RPC antiga volta, e reaplicar a guarda não esquece as revisões', async () => {
    const { d, s } = await cheio();
    await d.exec(GUARD);
    const y = reduce(s, { type: 'setNotes', code: 'EEL170', notes: 'x' });
    await envia(d, A, y, 12, so(diff(s, y)));
    const antes = await digital(d);
    for (const m of [DOWN, INIT, BIND]) await d.exec(m);
    expect(await digital(d)).toEqual(antes);
    expect((await como<{ revision: number }>(d, A, `select revision::int from grade_ufrj.save_state('${A}'::uuid, $1::jsonb, 1, 13, 'pc')`, [JSON.stringify(y)]))[0].revision).toBe(14);
    await d.exec(GUARD);
    await d.exec(`delete from grade_ufrj.user_state; delete from grade_ufrj.state_history`);
    expect((await envia(d, A, y, null, [])).outcome).toBe('missing');
  });
  it('excluir a conta de login leva tudo junto; nada fica órfão', async () => {
    const { d } = await cheio();
    await d.exec(GUARD);
    await d.exec(`delete from auth.users where id = '${A}'`);
    for (const t of ['user_state', 'state_history', 'ledger', 'write_permit']) expect((await d.query(`select * from grade_ufrj.${t}`)).rows, t).toEqual([]);
  });
});
