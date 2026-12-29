/**
 * CÓPIA INDEPENDENTE da nuvem do Grade UFRJ: estado atual e todo o histórico, num arquivo cifrado fora do Supabase e do Git.
 *
 *   node scripts/backup-nuvem.mjs criar    <pasta>                      baixa, cifra, relê e confere restaurando
 *   node scripts/backup-nuvem.mjs conferir <arquivo>                    restaura num PostgreSQL descartável e compara tudo
 *   node scripts/backup-nuvem.mjs listar   <arquivo>                    revisões e datas, sem conteúdo acadêmico
 *   node scripts/backup-nuvem.mjs extrair  <arquivo> <revisão> <saida>  uma versão no formato que o app importa
 *   node scripts/backup-nuvem.mjs sql      <arquivo> <saida> [dono]     recarga completa para um projeto Supabase NOVO
 *   node scripts/backup-nuvem.mjs recuperar <fonte> <revisão> <saida> <frase> [aceito-perda]
 *        repõe a linha desaparecida de UMA conta (docs/cloud-sync.md). Fonte: a cópia cifrada, ou um backup exportado pelo app
 *        (revisão "?"). A frase vem de grade_ufrj.recovery_status e vale só para a situação consultada. O SQL leva a impressão
 *        digital da fonte escolhida: com outro conteúdo, o banco recusa.
 *
 * Só LÊ a nuvem, com o login comum do app e a chave pública: o RLS limita a leitura aos dados da própria conta, e nada do Controle
 * de Aulas é acessível. Nunca usa chave de administrador. E-mail e senhas são digitados na hora e não ficam gravados.
 * A senha do backup não pode ser recuperada: sem ela o arquivo é inútil.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const MIGRATIONS = ['20261130000000_grade_ufrj_init.sql', '20261202000000_grade_ufrj_owner_bind.sql', '20261227000000_grade_ufrj_guard.sql'];
const TABELAS = { user_state: 'user_id', state_history: 'id' };
const KDF = { N: 1 << 17, r: 8, p: 1 };
export const SENHA_MIN = 12;

const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join()}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join()}}` : JSON.stringify(v));
const resumo = (d) => createHash('sha256').update(canon({ user_state: d.user_state, state_history: d.state_history })).digest('hex');

// ── arquivo cifrado: cabeçalho legível (só parâmetros) + AES-256-GCM(gzip(JSON)) + autenticação ──
const chave = (senha, h) => {
  // parâmetros fixos desta versão: um arquivo adulterado não escolhe o custo nem enfraquece a derivação
  if (h.formato !== 'grade-ufrj-cs-copia' || h.versao !== 1) throw new Error('Arquivo não reconhecido ou de uma versão mais nova desta ferramenta.');
  return scryptSync(senha.normalize('NFC'), Buffer.from(h.sal, 'base64'), 32, { ...KDF, maxmem: 256 * 1024 * 1024 });
};
export function cifra(dados, senha) {
  if (senha.length < SENHA_MIN) throw new Error(`A senha do backup precisa de pelo menos ${SENHA_MIN} caracteres.`);
  const iv = randomBytes(12);
  const h = { formato: 'grade-ufrj-cs-copia', versao: 1, sal: randomBytes(16).toString('base64'), iv: iv.toString('base64') };
  const topo = Buffer.from(`${JSON.stringify(h)}\n`);
  const c = createCipheriv('aes-256-gcm', chave(senha, h), iv);
  c.setAAD(topo);
  const corpo = Buffer.concat([c.update(gzipSync(JSON.stringify({ ...dados, resumo: resumo(dados) }))), c.final()]);
  return Buffer.concat([topo, corpo, c.getAuthTag()]);
}
export function decifra(arquivo, senha) {
  const n = arquivo.subarray(0, 4096).indexOf(10);
  let h;
  try {
    h = JSON.parse(arquivo.subarray(0, n).toString());
  } catch {
    throw new Error('Arquivo não reconhecido.');
  }
  const k = chave(senha, h);
  let dados;
  try {
    const d = createDecipheriv('aes-256-gcm', k, Buffer.from(h.iv, 'base64'), { authTagLength: 16 });
    d.setAAD(arquivo.subarray(0, n + 1));
    d.setAuthTag(arquivo.subarray(-16));
    dados = JSON.parse(gunzipSync(Buffer.concat([d.update(arquivo.subarray(n + 1, -16)), d.final()])).toString());
  } catch {
    throw new Error('Senha incorreta, ou arquivo incompleto ou alterado.');
  }
  const { resumo: r, ...resto } = dados;
  if (r !== resumo(resto)) throw new Error('O conteúdo não confere com o resumo gravado.');
  return resto;
}

// ── completude ──
/**
 * O conjunto faz sentido como captura INTEIRA de uma conta? Restaurar com sucesso só prova que o recebido é restaurável. Lacunas na
 * numeração são normais (a retenção apaga versões; uma recuperação pode saltar) e não impedem: `lacunas` as informa.
 */
export function coerente(d) {
  const recusa = (m) => {
    throw new Error(`${m} Esta cópia não pode ser considerada completa.`);
  };
  const { user_state: atual, state_history: hist, esperado } = d;
  if (!Array.isArray(atual) || !Array.isArray(hist) || atual.length > 1) recusa('A cópia não tem o formato de uma única conta.');
  if (esperado && (esperado.user_state !== atual.length || esperado.state_history !== hist.length)) recusa('A quantidade de versões é diferente da que a nuvem informou.');
  if ([...atual, ...hist].some((l) => l.user_id !== d.dono)) recusa('Há dados de outra conta.');
  if ([...atual, ...hist].some((l) => !Number.isSafeInteger(l.revision) || l.revision < 1) || hist.some((l) => !Number.isSafeInteger(l.id))) recusa('Há versão sem identificação válida.');
  if (new Set(hist.map((l) => l.id)).size !== hist.length) recusa('A mesma versão veio repetida.');
  const revs = [...hist].sort((a, b) => a.id - b.id).map((l) => l.revision);
  const rep = revs.find((r, i) => revs.indexOf(r) !== i);
  if (rep !== undefined) recusa(`Há mais de uma versão com a revisão ${rep}.`);
  if (revs.some((r, i) => i && r <= revs[i - 1])) recusa('As versões do histórico estão fora de ordem.');
  const topo = atual[0]?.revision;
  if (topo && revs.some((r) => r >= topo)) recusa('O histórico tem versão mais nova que o estado atual.');
  // logo depois de uma recuperação a revisão anterior pode ter se perdido de verdade; na gravação seguinte já não falta
  if (topo > 1 && atual[0].device_id !== 'recuperacao' && !revs.includes(topo - 1)) recusa('O histórico está incompleto: falta a versão anterior à atual.');
  return d;
}
/** intervalos de revisões que a nuvem já não guarda: [primeira, última] */
export function lacunas(d) {
  const r = [0, ...[...d.state_history, ...d.user_state].map((l) => l.revision).sort((a, b) => a - b)];
  return r.flatMap((x, i) => (i && x > r[i - 1] + 1 ? [[r[i - 1] + 1, x - 1]] : []));
}

// ── leitura da nuvem ──
export async function baixa({ url, chavePublica, email, senha }) {
  const u = new URL(url);
  if (u.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(u.hostname)) throw new Error('O endereço da nuvem precisa ser https.');
  const base = { apikey: chavePublica };
  const pede = async (caminho, o = {}) => {
    const r = await fetch(new URL(caminho, u), { ...o, redirect: 'error', signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`A nuvem respondeu ${r.status} ao ${caminho.startsWith('/auth') ? 'entrar: confira e-mail e senha' : 'ler os dados'}.`);
    return r;
  };
  const s = await (await pede('/auth/v1/token?grant_type=password', { method: 'POST', headers: { ...base, 'content-type': 'application/json' }, body: JSON.stringify({ email, password: senha }) })).json();
  const headers = { ...base, authorization: `Bearer ${s.access_token}`, 'accept-profile': 'grade_ufrj', prefer: 'count=exact' };
  const dono = s.user.id;
  const le = async (t, sentido = 'asc') => {
    const linhas = [];
    let esperado;
    for (;;) {
      const r = await pede(`/rest/v1/${t}?select=*&user_id=eq.${dono}&order=${TABELAS[t]}.${sentido}&limit=100&offset=${linhas.length}`, { headers });
      const total = Number(r.headers.get('content-range')?.split('/')[1]);
      const parte = await r.json();
      linhas.push(...parte);
      if (!Number.isInteger(total)) throw new Error('A nuvem não informou o total de versões: não dá para garantir uma cópia completa.');
      esperado ??= total;
      if (total !== esperado) throw new Error('MUDOU'); // cada página conta outra história
      if (linhas.length === total) {
        // a quantidade certa com uma linha repetida é outra que faltou
        if (new Set(linhas.map((l) => l[TABELAS[t]])).size !== total) throw new Error('REPETIU');
        return linhas;
      }
      if (!parte.length || linhas.length > total) throw new Error('MUDOU');
    }
  };
  let motivo;
  try {
    for (let i = 0; i < 5; i++) {
      try {
        motivo = 'MUDOU';
        // estado antes e depois do histórico: iguais = nenhuma gravação no meio, os dois descrevem o mesmo instante
        const antes = await le('user_state');
        const state_history = await le('state_history');
        // de novo, do fim para o começo: uma paginação que pula ou repete linhas não erra igual nos dois sentidos
        const volta = await le('state_history', 'desc');
        const user_state = await le('user_state');
        if (canon(antes) !== canon(user_state)) continue;
        const porId = (l) => canon([...l].sort((a, b) => a.id - b.id));
        if (porId(state_history) !== porId(volta)) throw new Error('REPETIU');
        if (!user_state.length && !state_history.length) throw new Error('Esta conta não tem dados na nuvem. Nenhum arquivo foi criado.');
        if ([...user_state, ...state_history].some((l) => l.user_id !== dono)) throw new Error('A nuvem devolveu dados de outra conta. Nenhum arquivo foi criado.');
        return coerente({ criadoEm: new Date().toISOString(), dono, user_state, state_history, esperado: { user_state: user_state.length, state_history: volta.length } });
      } catch (e) {
        if (e.message !== 'MUDOU' && e.message !== 'REPETIU') throw e;
        motivo = e.message;
      }
    }
    if (motivo === 'REPETIU') throw new Error('A nuvem devolveu o histórico com versões repetidas ou faltando, em todas as tentativas. Não dá para garantir uma cópia completa. Nenhum arquivo foi criado.');
    throw new Error('Os dados estão mudando durante a leitura. Feche o app nos outros aparelhos e tente de novo.');
  } finally {
    // encerra só esta sessão (o padrão da API encerraria as de todos os aparelhos)
    await fetch(new URL('/auth/v1/logout?scope=local', u), { method: 'POST', headers, signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
  }
}

// ── restauração ──
const lit = (v) => (v === null || v === undefined ? 'null' : typeof v === 'number' || typeof v === 'boolean' ? String(v) : `'${(typeof v === 'object' ? JSON.stringify(v) : v).replace(/'/g, "''")}'`);
/** recarga completa numa transação: recusa conta que já tenha qualquer dado, e só confirma se as quantidades baterem */
export function sqlRestaura(d, dono = d.dono) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(dono)) throw new Error('Identificador de conta inválido.');
  coerente(d); // nunca recarrega, nem dá por conferido, um conjunto que não pode estar completo
  const insere = (t, l) => {
    const linha = { ...l, user_id: dono };
    const ks = Object.keys(linha);
    if (ks.some((k) => !/^[a-z_]+$/.test(k))) throw new Error('Coluna inesperada no backup.');
    if (t === 'state_history') delete linha.id; // numeração própria do banco novo, na mesma ordem
    const cols = Object.keys(linha);
    return `insert into grade_ufrj.${t} (${cols}) values (${cols.map((k) => lit(linha[k])).join(', ')});`;
  };
  const max = Math.max(...[...d.user_state, ...d.state_history].map((l) => l.revision));
  return `-- Recarga do Grade UFRJ. CONTÉM DADOS ACADÊMICOS EM TEXTO ABERTO: apague depois de usar.
-- Pré-requisitos: as migrations de supabase/migrations aplicadas e a conta de login ${dono} já criada.
begin;
set local standard_conforming_strings = on;
lock table grade_ufrj.user_state, grade_ufrj.state_history in share row exclusive mode;
do $$ begin
  if not exists (select 1 from auth.users where id = '${dono}') then raise exception 'recarga cancelada: a conta de login não existe'; end if;
  if exists (select 1 from grade_ufrj.user_state where user_id = '${dono}') or exists (select 1 from grade_ufrj.state_history where user_id = '${dono}')
     or exists (select 1 from grade_ufrj.ledger where user_id = '${dono}') then raise exception 'recarga cancelada: a conta já tem dados neste banco'; end if;
end $$;
alter table grade_ufrj.user_state disable trigger user;
alter table grade_ufrj.state_history disable trigger user;
${[...d.state_history].sort((a, b) => a.id - b.id).map((l) => insere('state_history', l)).join('\n')}
${d.user_state.map((l) => insere('user_state', l)).join('\n')}
insert into grade_ufrj.ledger (user_id, max_revision) values ('${dono}', ${max});
alter table grade_ufrj.user_state enable trigger user;
alter table grade_ufrj.state_history enable trigger user;
do $$ begin
  if (select count(*) from grade_ufrj.user_state where user_id = '${dono}') <> ${d.user_state.length} or (select count(*) from grade_ufrj.state_history where user_id = '${dono}') <> ${d.state_history.length} then
    raise exception 'recarga cancelada: quantidade diferente da cópia'; end if;
end $$;
commit;
`;
}
const AUTH_MINIMO = (uid) => `create role anon nologin; create role authenticated nologin; create schema auth; create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to authenticated, anon; grant execute on function auth.uid() to authenticated, anon; insert into auth.users values ('${uid}');`;

/** uma cópia só vale depois de restaurada: recria o banco do zero, recarrega, compara cada linha e grava uma alteração de teste */
export async function confere(d) {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  try {
    await db.exec(`set timezone = 'UTC'; ${AUTH_MINIMO(d.dono)}`);
    for (const m of MIGRATIONS) await db.exec(readFileSync(join(REPO, 'supabase', 'migrations', m), 'utf8'));
    await db.exec(sqlRestaura(d));
    for (const t of Object.keys(TABELAS)) {
      const la = (await db.query(`select to_jsonb(x) j from grade_ufrj.${t} x order by ${TABELAS[t]}`)).rows.map((r) => r.j);
      const aqui = [...d[t]].sort((a, b) => (t === 'state_history' ? a.id - b.id : 0));
      // cópia feita antes da migration nova não tem as colunas novas: compara todas as que a cópia tem
      const igual = la.length === aqui.length && aqui.every((l, i) => Object.keys(l).every((k) => k === 'id' || (/_at$/.test(k) && l[k] ? instante(l[k]) === instante(la[i][k]) : canon(l[k]) === canon(la[i][k]))));
      if (!igual) throw new Error(`Restauração diferente da cópia em ${t}.`);
    }
    const atual = d.user_state[0];
    const problema = atual ? (await db.query('select grade_ufrj.state_problem($1::jsonb, $2) p', [JSON.stringify(atual.state), atual.schema_version])).rows[0].p : null;
    let grava = false;
    if (atual && !problema) {
      await db.exec(`select set_config('request.jwt.claim.sub', '${d.dono}', false); set role authenticated;`);
      const novo = { ...atual.state, occurrences: { ...atual.state.occurrences, 'teste-de-restauracao': 'x' } };
      const r = await db.query('select outcome from grade_ufrj.save_state_v2($1, $2::jsonb, $3, $4, $5, $6, $7::jsonb)', [d.dono, JSON.stringify(novo), atual.schema_version, atual.revision, 'teste', 'teste-de-restauracao', JSON.stringify([{ p: 'o/teste-de-restauracao', b: 'x' }])]);
      grava = r.rows[0].outcome === 'saved';
      if (!grava) throw new Error(`O banco restaurado não aceitou uma alteração de teste (${r.rows[0].outcome}).`);
    }
    return { versoes: d.state_history.length, revisao: atual?.revision ?? null, valido: !problema, grava };
  } finally {
    await db.close();
  }
}
/** instante com microssegundos, seja qual for a grafia ("+00:00", zeros à direita) */
const instante = (t) => {
  const m = /^(.*?:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:?\d\d|[+-]\d\d)$/.exec(t);
  return m ? `${Date.parse(m[1] + (m[3].length === 3 ? `${m[3]}:00` : m[3]))}.${(m[2] ?? '').padEnd(6, '0')}` : t;
};
export const versoes = (d) => [...d.state_history.map((l) => ({ revisao: l.revision, desde: l.made_at ?? null, ate: l.saved_at, antesDeRemocao: !!l.before_loss })), ...d.user_state.map((l) => ({ revisao: l.revision, desde: l.updated_at, ate: null, antesDeRemocao: false }))].sort((a, b) => b.revisao - a.revisao);
/** a versão pedida, sem ambiguidade */
function acha(d, revisao) {
  const ls = revisao === 'atual' ? d.user_state : [...d.user_state, ...d.state_history].filter((x) => x.revision === Number(revisao));
  if (new Set(ls.map((x) => canon(x.state))).size > 1) throw new Error(`A cópia tem conteúdos diferentes para a revisão ${revisao}: não dá para saber qual é a escolhida.`);
  return ls[0];
}
export function extrai(d, revisao) {
  const l = acha(d, revisao);
  if (!l) throw new Error(`A cópia não tem a revisão ${revisao}. Use "listar" para ver as disponíveis.`);
  return JSON.stringify({ app: 'grade-ufrj-cs', schemaVersion: l.schema_version, savedAt: l.updated_at ?? l.made_at ?? l.saved_at, state: l.state });
}

/** impressão digital de um estado, calculada pelo próprio PostgreSQL (embutido) com a expressão que `recover_state` usa */
export async function impressao(estado) {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  try {
    return (await db.query("select encode(sha256(convert_to($1::jsonb::text, 'UTF8')), 'hex') h", [JSON.stringify(estado)])).rows[0].h;
  } finally {
    await db.close();
  }
}
/**
 * SQL que repõe a linha a partir de um estado de fora do banco. `revisao` null = desconhecida (exportação do app não a informa).
 * `sha`: impressão digital da fonte escolhida. `aceitaPerda`: só `true` aceita; qualquer outra coisa é "não".
 */
export function sqlRecupera({ estado, revisao, frase, sha, aceitaPerda = false }) {
  if (!/^[0-9a-f]{64}$/.test(sha ?? '')) throw new Error('A fonte escolhida não foi identificada.');
  const m = /^recuperar ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}) como revisão (\d+)$/.exec(frase);
  if (!m) throw new Error('Frase de autorização inválida. Copie-a de grade_ufrj.recovery_status.');
  return `-- Recuperação de UMA conta do Grade UFRJ. CONTÉM DADOS ACADÊMICOS EM TEXTO ABERTO: apague depois de usar.
-- Recusa se a conta já tiver dados ou se a situação tiver mudado desde a consulta. Não altera o histórico.
begin;
select grade_ufrj.recover_state('${m[1]}', ${lit(frase)}, p_state => ${lit(estado)}::jsonb, p_state_revision => ${revisao ?? 'null'}, p_known => ${Number(m[2]) - 1}, p_state_sha256 => '${sha}', p_accept_loss => ${aceitaPerda === true}) as nova_revisao;
commit;
`;
}
/** a fonte escolhida, conferida: a cópia tem de ser da mesma conta da frase; a exportação do app não diz de quem é */
export function fonte(d, revisao, frase) {
  if (d.dono) {
    if (!frase.includes(` ${d.dono} `)) throw new Error('A cópia é de outra conta. Nada foi gerado.');
    extrai(d, revisao); // recusa revisão ausente ou ambígua
    const l = acha(d, revisao);
    return { estado: l.state, revisao: l.revision };
  }
  if (d.app !== 'grade-ufrj-cs' || !d.state || revisao !== '?') throw new Error('Exportação do app não reconhecida, ou revisão informada (use "?": o arquivo não a registra).');
  return { estado: d.state, revisao: null };
}

/** dados acadêmicos nunca dentro da pasta do projeto (Git), nem por cima de um arquivo existente */
export function destino(caminho) {
  const alvo = resolve(caminho);
  let real = alvo;
  for (let p = alvo; ; p = dirname(p)) {
    if (existsSync(p)) {
      real = join(realpathSync(p), relative(p, alvo));
      break;
    }
    if (dirname(p) === p) break;
  }
  const r = relative(realpathSync(REPO), real);
  if (!r || (!r.startsWith('..') && !isAbsolute(r))) throw new Error('Escolha um destino fora da pasta do projeto: o backup não pode ir para o Git.');
  return alvo;
}
/** grava ao lado, relê e só então dá o nome final; nunca substitui um arquivo */
export function grava(caminho, dados) {
  mkdirSync(dirname(caminho), { recursive: true });
  const tmp = `${caminho}.incompleto-${randomBytes(4).toString('hex')}`;
  try {
    writeFileSync(tmp, dados, { flag: 'wx', flush: true, mode: 0o600 });
    if (!readFileSync(tmp).equals(Buffer.from(dados))) throw new Error('O arquivo gravado não confere com o que foi escrito.');
    if (existsSync(caminho)) throw new Error(`Já existe ${basename(caminho)}. Nada foi substituído.`);
    try {
      linkSync(tmp, caminho); // falha se o nome final já existir
    } catch (e) {
      if (e.code === 'EEXIST') throw new Error(`Já existe ${basename(caminho)}. Nada foi substituído.`);
      writeFileSync(caminho, dados, { flag: 'wx', flush: true, mode: 0o600 }); // sistemas sem hard link (pendrive)
      if (!readFileSync(caminho).equals(Buffer.from(dados))) throw new Error('O arquivo gravado não confere com o que foi escrito.');
    }
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}

// ── linha de comando ──
let linhas; // entrada redirecionada: uma resposta por linha
async function pergunta(texto, oculto = false) {
  if (!process.stdin.isTTY) {
    if (!linhas) {
      // assíncrona: no Linux, a leitura síncrona falha (EAGAIN) se os dados ainda não chegaram
      let tudo = '';
      for await (const parte of process.stdin.setEncoding('utf8')) tudo += parte;
      linhas = tudo.split(/\r?\n/);
    }
    return linhas.shift() ?? '';
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const escreve = rl._writeToOutput?.bind(rl);
  if (oculto) rl._writeToOutput = (s) => (s.includes(texto) ? escreve(texto) : /[\r\n]/.test(s) && escreve('\n'));
  return new Promise((ok) => rl.question(texto, (r) => (rl.close(), oculto && process.stdout.write('\n'), ok(r))));
}
function configuracao() {
  const env = { ...process.env };
  for (const f of ['.env', '.env.local'].map((x) => join(REPO, x)).filter(existsSync)) for (const l of readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = /^(VITE_SUPABASE_URL|VITE_SUPABASE_PUBLISHABLE_KEY)=["']?([^"'\s]+)/.exec(l);
    if (m) env[m[1]] = process.env[m[1]] || m[2];
  }
  if (!env.VITE_SUPABASE_URL || !env.VITE_SUPABASE_PUBLISHABLE_KEY) throw new Error('Defina VITE_SUPABASE_URL e VITE_SUPABASE_PUBLISHABLE_KEY (as mesmas do app, públicas).');
  const k = env.VITE_SUPABASE_PUBLISHABLE_KEY;
  if (/^sb_secret_/.test(k) || Buffer.from(k.split('.')[1] ?? '', 'base64url').toString().includes('service_role')) throw new Error('Esta é uma chave secreta. Use a chave pública do app.');
  return { url: env.VITE_SUPABASE_URL, chavePublica: env.VITE_SUPABASE_PUBLISHABLE_KEY };
}
async function principal([cmd, a, b, c, f, g]) {
  const abre = async () => decifra(readFileSync(resolve(a)), await pergunta('Senha do backup: ', true));
  const diz = (r) => console.log(`Restauração de teste: ${r.versoes + (r.revisao ? 1 : 0)} versões idênticas à cópia${r.revisao ? `, revisão atual ${r.revisao}` : ', sem estado atual'}${r.grava ? ', e o banco restaurado aceita gravações' : ''}.${r.valido ? '' : ' Atenção: o estado atual tem um valor que o app pedirá para corrigir.'}`);
  const falta = (d) => lacunas(d).length && console.log(`Revisões que a nuvem já não guarda: ${lacunas(d).map(([i, f]) => (i === f ? i : `${i} a ${f}`)).join(', ')}. É normal depois da limpeza da retenção ou de uma recuperação.`);
  if (cmd === 'criar' && a) {
    const pasta = destino(a);
    const conf = configuracao();
    const email = await pergunta('E-mail da conta: ');
    const senha = await pergunta('Senha da conta: ', true);
    const s1 = await pergunta(`Senha do backup (mínimo ${SENHA_MIN} caracteres; sem ela o arquivo não abre): `, true);
    if (s1.length < SENHA_MIN) throw new Error(`A senha do backup precisa de pelo menos ${SENHA_MIN} caracteres.`);
    if ((await pergunta('Repita a senha do backup: ', true)) !== s1) throw new Error('As senhas do backup são diferentes.');
    if (s1 === senha) throw new Error('Use no backup uma senha diferente da senha da conta.');
    const d = await baixa({ ...conf, email, senha });
    const bytes = cifra(d, s1);
    const r = await confere(decifra(bytes, s1)); // antes de gravar: só existe arquivo que restaura
    const nome = join(pasta, `grade-ufrj-cs-${d.criadoEm.slice(0, 19).replace(/[:T]/g, '-')}-rev${r.revisao ?? 'ausente'}.gradebackup`);
    grava(nome, bytes);
    diz(r);
    falta(d);
    console.log(`Backup criado: ${nome}\nGuarde uma segunda cópia em outro lugar. A senha não pode ser recuperada.`);
  } else if (cmd === 'conferir' && a) {
    const d = await abre();
    diz(await confere(d));
    falta(d);
  }
  else if (cmd === 'listar' && a) {
    const d = await abre();
    console.log(`Cópia de ${d.criadoEm}`);
    for (const v of versoes(d)) console.log(`revisão ${v.revisao}\t${v.desde ?? '—'} → ${v.ate ?? 'atual'}${v.antesDeRemocao ? '\tantes de uma remoção' : ''}`);
  } else if (cmd === 'extrair' && a && b && c) {
    const alvo = destino(c);
    grava(alvo, extrai(await abre(), b));
    console.log(`Versão extraída em texto aberto: ${alvo}\nNo app: Configurações → Importar. Apague o arquivo depois.`);
  } else if (cmd === 'sql' && a && b) {
    const alvo = destino(b);
    grava(alvo, sqlRestaura(await abre(), c));
    console.log(`Recarga gravada em texto aberto: ${alvo}\nSó para um projeto novo. Apague o arquivo depois.`);
  } else if (cmd === 'recuperar' && a && b && c && f) {
    const alvo = destino(c);
    const d = /\.gradebackup$/i.test(a) ? await abre() : JSON.parse(readFileSync(resolve(a), 'utf8'));
    if (g && g !== 'aceito-perda') throw new Error('O último argumento só pode ser aceito-perda.');
    const s = fonte(d, b, f);
    const sha = await impressao(s.estado);
    grava(alvo, sqlRecupera({ ...s, sha, frase: f, aceitaPerda: g === 'aceito-perda' }));
    console.log(`Fonte: ${basename(a)}, revisão ${s.revisao ?? 'desconhecida'}, conteúdo ${sha.slice(0, 12)}.\nPerda de informações mais novas: ${g === 'aceito-perda' ? 'ACEITA por você' : 'não aceita; o banco recusa se não puder comprovar que esta é a última versão'}.\nRecuperação gravada em texto aberto: ${alvo}\nExecute uma vez, confira e apague o arquivo.`);
  } else {
    console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].split('\n').slice(1).map((l) => l.replace(/^ \* ?/, '')).join('\n'));
    process.exitCode = 1;
  }
}
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)))
  principal(process.argv.slice(2)).catch((e) => {
    console.error(`Não foi possível concluir: ${e.message}`);
    process.exitCode = 1;
  });
