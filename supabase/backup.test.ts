/**
 * cópia independente (scripts/backup-nuvem.mjs) contra um servidor LOCAL que imita login e leitura da API,
 * com as linhas de um banco com as migrations reais. Dados sintéticos; nunca acessa a nuvem verdadeira.
 */
import { PGlite } from '@electric-sql/pglite';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
// @ts-expect-error módulo em JavaScript, sem tipos
import * as copia from '../scripts/backup-nuvem.mjs';
import { reduce } from '../src/domain/actions';
import { diff, isPref } from '../src/domain/changes';
import { parseBackup } from '../src/domain/persistence';
import { acao, estado, semente } from '../src/domain/sorteio';
import type { AppState } from '../src/domain/types';
import { validateState } from '../src/domain/validate';

vi.setConfig({ testTimeout: 90_000 });
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const SENHA = 'frase longa só de teste';
const mig = (f: string) => readFileSync(join(__dirname, 'migrations', f), 'utf8');
type Linha = Record<string, unknown> & { user_id: string; revision: number; state: AppState };
let linhas: Record<'user_state' | 'state_history', Linha[]>;
let antigas: typeof linhas;
let srv: Server;
let url = '';
let pasta = '';
const pedidos: string[] = [];
/** o que o servidor faz de diferente num teste */
let falha: { corta?: boolean; muda?: number; semTotal?: boolean; alheia?: boolean; erro?: boolean; /** troca as linhas de uma leitura do histórico, sabendo o sentido pedido */ troca?: (l: Linha[], sentido: string) => Linha[]; total?: (pagina: number, n: number) => number } = {};

async function banco(ms: string[]) {
  const db = new PGlite();
  await db.exec(`set timezone = 'UTC'; create role anon nologin; create role authenticated nologin; create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon; insert into auth.users values ('${A}'), ('${B}');`);
  for (const m of ms) await db.exec(mig(m));
  return db;
}
beforeAll(async () => {
  pasta = mkdtempSync(join(tmpdir(), 'copia-teste-'));
  const le = async (db: PGlite) => {
    const t = async (n: string, o: string) => (await db.query<{ j: Linha }>(`select to_jsonb(x) j from grade_ufrj.${n} x order by ${o}`)).rows.map((r) => r.j);
    return { user_state: await t('user_state', 'user_id'), state_history: await t('state_history', 'id') };
  };
  const db = await banco(copia.MIGRATIONS);
  const r = semente(77);
  let s = estado(r);
  s = { ...s, occurrences: { ...s.occurrences, Y: `aspas ' " \\ $$ ; -- ção\n🎓` } };
  await db.exec(`select set_config('request.jwt.claim.sub', '${A}', false)`);
  let rev: number | null = null;
  for (let i = 0; i < 130; i++) {
    const y = i ? reduce(s, acao(r, s)) : s;
    if (validateState(y).length) continue;
    const q = await db.query<{ outcome: string }>(`select outcome from grade_ufrj.save_state_v2('${A}', $1::jsonb, 1, $2, 'pc', $3, $4::jsonb)`, [JSON.stringify(y), rev, `op-backup-${i}`, JSON.stringify(rev ? diff(s, y).filter((c) => !isPref(c.p)) : [])]);
    expect(q.rows[0].outcome).toBe('saved');
    rev = (rev ?? 0) + 1;
    s = y;
  }
  linhas = await le(db);
  await db.close();
  // o banco como está em produção: sem a migration nova
  const v = await banco(copia.MIGRATIONS.slice(0, 2));
  await v.exec(`select set_config('request.jwt.claim.sub', '${A}', false)`);
  for (let i = 0; i < 8; i++) await v.query(`select * from grade_ufrj.save_state('${A}'::uuid, $1::jsonb, 1, $2::bigint, 'pc')`, [JSON.stringify({ ...s, occurrences: { X: String(i) } }), i || null]);
  antigas = await le(v);
  await v.close();
  srv = createServer((q, res) => {
    const u = new URL(q.url!, 'http://x');
    pedidos.push(`${q.method} ${u.pathname}${u.pathname.startsWith('/auth') ? u.search : ''} ${q.headers['accept-profile'] ?? ''}`.trim());
    const json = (b: unknown, st = 200, h = {}) => res.writeHead(st, { 'content-type': 'application/json', ...h }).end(JSON.stringify(b));
    let corpo = '';
    q.on('data', (c) => (corpo += c)).on('end', () => {
      if (u.pathname === '/auth/v1/token') return JSON.parse(corpo).password === 'certa' ? json({ access_token: 'tk', user: { id: A } }) : json({ error: 'x' }, 400);
      if (u.pathname === '/auth/v1/logout') return res.writeHead(204).end();
      if (q.method !== 'GET' || q.headers.authorization !== 'Bearer tk') return json({}, 403);
      if (falha.erro) return json({}, 500);
      const t = u.pathname.split('/').pop() as keyof typeof linhas;
      let l = linhas[t];
      if (falha.alheia) l = l.map((x) => ({ ...x, user_id: B }));
      if (t === 'user_state' && falha.muda && falha.muda-- > 0) l = l.map((x) => ({ ...x, device_id: `outro${falha.muda}` }));
      const o = Number(u.searchParams.get('offset'));
      const sentido = u.searchParams.get('order')!.split('.')[1];
      if (sentido === 'desc') l = [...l].reverse();
      if (t === 'state_history' && falha.troca) l = falha.troca(l, sentido);
      const parte = l.slice(o, o + (falha.corta ? 7 : Number(u.searchParams.get('limit')))); // o servidor pode devolver menos que o pedido
      json(parte, 200, falha.semTotal ? {} : { 'content-range': `${o}-${o + parte.length - 1}/${falha.total && t === 'state_history' ? falha.total(o ? 1 : 0, l.length) : l.length}` });
    });
  });
  // a criptografia ocupa o processo por mais de 5 s: sem isto, o servidor fecha a conexão ociosa no instante em que o cliente a reaproveita
  srv.keepAliveTimeout = 0;
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
}, 90_000);
afterAll(() => {
  srv?.closeAllConnections();
  srv?.close();
  rmSync(pasta, { recursive: true, force: true });
});
const baixa = (senha = 'certa') => copia.baixa({ url, chavePublica: 'sb_publishable_teste', email: 'a@e2e.test', senha });
/** a ferramenta de verdade, por linha de comando; endereço sempre o local */
const cli = (args: string[], entrada: string[], env: Record<string, string> = {}) =>
  new Promise<{ c: number | null; o: string }>((ok) => {
    const p = spawn(process.execPath, [join(__dirname, '..', 'scripts', 'backup-nuvem.mjs'), ...args], { env: { ...process.env, VITE_SUPABASE_URL: url, VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_teste', ...env } });
    let o = '';
    p.stdout.on('data', (d) => (o += d));
    p.stderr.on('data', (d) => (o += d));
    p.on('close', (c) => ok({ c, o }));
    p.stdin.end(entrada.join('\n') + '\n');
  });

describe('leitura da nuvem', () => {
  it('cópia completa, só com leituras do schema próprio, e a sessão encerrada é só a dela', async () => {
    pedidos.length = 0;
    falha = { corta: true };
    const d = await baixa();
    falha = {};
    expect(d.user_state).toEqual(linhas.user_state);
    expect(d.state_history).toEqual(linhas.state_history);
    expect(d.state_history.length).toBeGreaterThanOrEqual(50);
    expect(new Set(pedidos)).toEqual(new Set(['POST /auth/v1/token?grant_type=password', 'GET /rest/v1/user_state grade_ufrj', 'GET /rest/v1/state_history grade_ufrj', 'POST /auth/v1/logout?scope=local grade_ufrj']));
  });
  it('gravação no meio da leitura: lê de novo; se não parar, desiste', async () => {
    falha = { muda: 1 };
    expect((await baixa()).user_state).toEqual(linhas.user_state);
    falha = { muda: 99 };
    await expect(baixa()).rejects.toThrow(/mudando/);
    falha = {};
  });
  it('nada incompleto passa por completo', async () => {
    await expect(baixa('errada')).rejects.toThrow(/confira e-mail e senha/);
    falha = { semTotal: true };
    await expect(baixa()).rejects.toThrow(/não informou o total/);
    falha = { alheia: true };
    await expect(baixa()).rejects.toThrow(/outra conta/);
    falha = { erro: true };
    await expect(baixa()).rejects.toThrow(/respondeu 500/);
    falha = {};
    const todas = linhas;
    linhas = { ...todas, state_history: todas.state_history.slice(0, -1) };
    await expect(baixa()).rejects.toThrow(/incompleto/);
    linhas = { user_state: [], state_history: [] };
    await expect(baixa()).rejects.toThrow(/não tem dados/);
    linhas = { user_state: [], state_history: todas.state_history }; // a linha sumiu, o histórico não: ainda vale copiar
    expect((await baixa()).state_history).toEqual(todas.state_history);
    linhas = todas;
    await expect(copia.baixa({ url: 'http://exemplo.test', chavePublica: 'x', email: 'x', senha: 'x' })).rejects.toThrow(/https/);
  });
});

describe('completude da captura', () => {
  const com = async (f: typeof falha) => {
    falha = f;
    try {
      return await baixa();
    } finally {
      falha = {};
    }
  };
  /** repete a linha j no lugar da i: a quantidade continua certa */
  const repete = (i: number, j: number) => (l: Linha[]) => l.map((x, k) => (k === i ? l[j] : x));
  it('a quantidade certa com uma versão repetida e outra faltando é recusada', async () => {
    await expect(com({ troca: repete(3, 4), corta: true })).rejects.toThrow(/repetidas ou faltando.*Nenhum arquivo foi criado/s);
    await expect(com({ troca: repete(0, 5) })).rejects.toThrow(/repetidas ou faltando/);
  });
  it('só uma das leituras falha: a comparação entre os dois sentidos percebe', async () => {
    const some = (l: Linha[]) => l.filter((_, i) => i !== 10); // sem repetição e com total coerente: só a outra leitura revela
    await expect(com({ troca: (l, s) => (s === 'asc' ? some(l) : l) })).rejects.toThrow(/repetidas ou faltando/);
    await expect(com({ troca: (l, s) => (s === 'desc' ? some(l) : l) })).rejects.toThrow(/repetidas ou faltando/);
    await expect(com({ troca: (l, s) => (s === 'desc' ? l.map((x, i) => (i === 2 ? { ...x, device_id: 'outro' } : x)) : l) })).rejects.toThrow(/repetidas ou faltando/);
  });
  it('falha passageira: lê tudo de novo e entrega a cópia inteira', async () => {
    let n = 0;
    const d = await com({ troca: (l) => (n++ ? l : repete(3, 4)(l)) });
    expect(d.state_history).toEqual(linhas.state_history);
    expect(d.esperado).toEqual({ user_state: 1, state_history: linhas.state_history.length });
  });
  it('total que muda entre as páginas: não dá por completo', async () => {
    await expect(com({ corta: true, total: (p, n) => n - p })).rejects.toThrow(/mudando/);
    await expect(com({ total: (_, n) => n + 1 })).rejects.toThrow(/mudando/);
  });
  it('lacunas legítimas da retenção e de uma recuperação são aceitas, e informadas', async () => {
    const todas = linhas;
    const h = todas.state_history;
    linhas = { ...todas, state_history: h.filter((_, i) => i > h.length - 60 || i % 9 === 0) };
    const d = await baixa();
    expect(d.state_history).toEqual(linhas.state_history);
    expect(await copia.confere(d)).toMatchObject({ versoes: linhas.state_history.length, grava: true });
    linhas = todas;
    const n = (r: number, id: number) => ({ ...h[0], id, revision: r });
    const x = { dono: A, user_state: [{ ...todas.user_state[0], revision: 42 }], state_history: [n(2, 1), n(3, 2), n(6, 3), n(41, 4)] };
    expect(copia.lacunas(copia.coerente(x))).toEqual([[1, 1], [4, 5], [7, 40]]);
    expect(copia.lacunas({ user_state: [], state_history: [n(1, 1), n(2, 2)] })).toEqual([]);
  });
  it('um arquivo antigo, ou montado à mão, com conjunto impossível não é conferido nem recarregado', async () => {
    const d = await baixa();
    const h = d.state_history as Linha[];
    const casos: Array<[RegExp, object]> = [
      [/repetida/, { state_history: [...h, h[0]], esperado: undefined }],
      [/quantidade/, { state_history: h.slice(1) }],
      [/mais de uma versão com a revisão/, { state_history: [h[0], { ...h[0], id: h[1].id }, ...h.slice(2)] }],
      [/fora de ordem/, { state_history: h.map((l, i) => (i < 2 ? { ...l, id: h[1 - i].id } : l)) }],
      [/mais nova/, { user_state: [{ ...d.user_state[0], revision: h.at(-1)!.revision }] }],
      [/incompleto/, { state_history: h.slice(0, -1), esperado: undefined }],
      [/outra conta/, { state_history: h.map((l, i) => (i === 3 ? { ...l, user_id: B } : l)) }],
      [/identificação/, { state_history: h.map((l, i) => (i === 3 ? { ...l, revision: null } : l)) }],
      [/formato/, { user_state: [d.user_state[0], d.user_state[0]] }],
    ];
    for (const [m, o] of casos) {
      expect(() => copia.sqlRestaura({ ...d, ...o }), String(m)).toThrow(m);
      await expect(copia.confere({ ...d, ...o }), String(m)).rejects.toThrow(m);
    }
  });
});

describe('arquivo', () => {
  it('sem a senha não abre, não revela nada, e qualquer byte alterado ou cortado é percebido', async () => {
    const d = await baixa();
    const f: Buffer = copia.cifra(d, SENHA);
    expect(copia.decifra(f, SENHA)).toEqual(d);
    for (const t of [A, 'EEL170', 'aspas', 'reprovada', 'state_history']) expect(f.includes(t), t).toBe(false);
    expect(copia.cifra(d, SENHA).equals(f)).toBe(false); // sal e iv novos a cada vez
    expect(() => copia.decifra(f, SENHA + ' ')).toThrow(/Senha incorreta/);
    for (const i of [f.indexOf(10) + 1, f.length >> 1, f.length - 1, 45]) {
      const g = Buffer.from(f);
      g[i] ^= 1;
      expect(() => copia.decifra(g, SENHA), `byte ${i}`).toThrow();
    }
    for (const c of [f.subarray(0, -1), f.subarray(0, f.length >> 1), Buffer.from('{}\n'), Buffer.alloc(0)]) expect(() => copia.decifra(c, SENHA)).toThrow();
    expect(() => copia.cifra(d, 'curta')).toThrow(/12 caracteres/);
  });
  it('destino: nunca dentro do projeto, nunca por cima de outro arquivo', () => {
    for (const p of ['x.json', 'docs/x', '.', join(__dirname, '..', 'dist', 'x')]) expect(() => copia.destino(p), p).toThrow(/fora da pasta do projeto/);
    const p = join(pasta, 'existente');
    writeFileSync(p, 'meu');
    expect(() => copia.grava(p, 'novo')).toThrow(/Já existe/);
    expect(readFileSync(p, 'utf8')).toBe('meu');
    copia.grava(join(pasta, 'novo'), 'novo');
    expect(readdirSync(pasta).sort()).toEqual(['existente', 'novo']);
  });
});

describe('restauração', () => {
  it('banco recriado do zero: linhas idênticas, revisões mantidas e gravações aceitas', async () => {
    const d = await baixa();
    expect(await copia.confere(d)).toEqual({ versoes: linhas.state_history.length, revisao: linhas.user_state[0].revision, valido: true, grava: true });
    const semLinha = { ...d, user_state: [], esperado: { ...d.esperado, user_state: 0 } }; // como a nuvem responderia
    expect(await copia.confere(semLinha)).toMatchObject({ revisao: null, grava: false });
  });
  it('cópia feita ANTES da migration nova (como a produção está hoje) também restaura no banco novo', async () => {
    const todas = linhas;
    linhas = antigas;
    const d = await baixa();
    linhas = todas;
    expect(Object.keys(d.state_history[0])).not.toContain('made_at');
    expect(await copia.confere(d)).toEqual({ versoes: 7, revisao: 8, valido: true, grava: true });
  });
  it('conta com outro identificador no projeto novo; conta que já tem dados é recusada sem mudar nada', async () => {
    const d = await baixa();
    const db = await banco(copia.MIGRATIONS);
    await db.exec(copia.sqlRestaura(d, B));
    const ver = async () => (await db.query(`select user_id, revision::int r, md5(state::text) h from grade_ufrj.user_state union all select user_id, revision::int, md5(state::text) from grade_ufrj.state_history order by 1, 2`)).rows as Array<{ user_id: string }>;
    const antes = await ver();
    expect(antes).toHaveLength(linhas.state_history.length + 1);
    expect(new Set(antes.map((x) => x.user_id))).toEqual(new Set([B]));
    await expect(db.exec(copia.sqlRestaura(d, B))).rejects.toThrow(/já tem dados/);
    await db.exec('rollback');
    await expect(db.exec(copia.sqlRestaura(d, '33333333-3333-3333-3333-333333333333'))).rejects.toThrow(/conta de login não existe/);
    await db.exec('rollback');
    expect(await ver()).toEqual(antes);
    expect(() => copia.sqlRestaura(d, "x'; drop table x")).toThrow(/inválido/);
    // e as proteções voltaram ligadas
    await db.exec('delete from grade_ufrj.state_history');
    expect(await ver()).toEqual(antes);
    await expect(db.exec('update grade_ufrj.user_state set revision = revision + 1')).rejects.toThrow(/desatualizada/);
    await db.close();
  });
  it('cópia adulterada na memória não passa na conferência', async () => {
    const d = await baixa();
    const x = structuredClone(d);
    x.state_history.push(x.state_history[0]);
    const sql = copia.sqlRestaura(d);
    expect(sql).toContain(`<> ${linhas.state_history.length}`);
    expect(() => copia.sqlRestaura({ ...d, user_state: [{ ...d.user_state[0], 'x) --': 1 }] })).toThrow(/Coluna inesperada/);
  });
  it('qualquer versão sai no formato que o app importa', async () => {
    const d = await baixa();
    for (const [r, l] of [['atual', linhas.user_state[0]], ...linhas.state_history.map((x) => [String(x.revision), x] as const)] as Array<[string, Linha]>) {
      const b = parseBackup(copia.extrai(d, r));
      expect(b.errors, `revisão ${r}`).toEqual([]);
      expect(diff(b.state!, l.state)).toEqual([]);
    }
    expect(() => copia.extrai(d, '99999')).toThrow(/não tem a revisão/);
  });
});

describe('linha de comando', () => {
  it('criar, listar, extrair e sql; senhas e dados nunca aparecem na tela', async () => {
    const dir = join(pasta, 'cli');
    const c = await cli(['criar', dir], ['a@e2e.test', 'certa', SENHA, SENHA]);
    expect(c, c.o).toMatchObject({ c: 0 });
    expect(c.o).toContain('aceita gravações');
    expect(/já não guarda/.test(c.o)).toBe(copia.lacunas(linhas).length > 0);
    const [nome, ...resto] = readdirSync(dir);
    expect([nome, resto]).toEqual([expect.stringMatching(/^grade-ufrj-cs-[\d-]+-rev\d+\.gradebackup$/), []]);
    const f = join(dir, nome);
    const [conf, l, e, s, errada] = await Promise.all([cli(['conferir', f], [SENHA]), cli(['listar', f], [SENHA]), cli(['extrair', f, 'atual', join(dir, 'v.json')], [SENHA]), cli(['sql', f, join(dir, 'r.sql'), B], [SENHA]), cli(['listar', f], ['outra senha qualquer'])]);
    expect([conf.c, l.c, e.c, s.c, errada.c]).toEqual([0, 0, 0, 0, 1]);
    expect(l.o.match(/^revisão /gm)).toHaveLength(linhas.state_history.length + 1);
    expect(parseBackup(readFileSync(join(dir, 'v.json'), 'utf8')).errors).toEqual([]);
    for (const x of [c, conf, l, e, s, errada]) for (const t of [SENHA, 'certa', 'EEL170', A]) expect(x.o.includes(t), t).toBe(false);
  });
  it('recusas: destino no projeto, chave secreta, senhas diferentes, fracas ou iguais à da conta, login errado — nenhum arquivo', async () => {
    const dir = join(pasta, 'recusas');
    const rs = await Promise.all([
      cli(['criar', join(__dirname, '..', 'copias')], []),
      cli(['criar', dir], [], { VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_' + 'secret_x' }),
      cli(['criar', dir], [], { VITE_SUPABASE_PUBLISHABLE_KEY: `x.${Buffer.from('{"role":"service_role"}').toString('base64url')}.y` }),
      cli(['criar', dir], ['a', 'certa', SENHA, SENHA + 'x']),
      cli(['criar', dir], ['a', 'certa', 'curta', 'curta']),
      cli(['criar', dir], ['a', SENHA, SENHA, SENHA]),
      cli(['criar', dir], ['a', 'errada', SENHA, SENHA]),
      cli([], []),
    ]);
    expect(rs.map((r) => r.c)).toEqual(rs.map(() => 1));
    expect(rs.map((r) => /fora da pasta|chave secreta|são diferentes|12 caracteres|senha diferente|confira e-mail|backup-nuvem.mjs criar/.exec(r.o)?.[0])).toEqual(['fora da pasta', 'chave secreta', 'chave secreta', 'são diferentes', '12 caracteres', 'senha diferente', 'confira e-mail', 'backup-nuvem.mjs criar']);
    expect(() => readdirSync(dir)).toThrow();
  });
});
