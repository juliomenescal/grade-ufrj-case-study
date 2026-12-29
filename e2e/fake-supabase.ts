import type { BrowserContext, Page } from '@playwright/test';
import { diff, isPref, sameChanges, type Change } from '../src/domain/changes';
import type { AppState } from '../src/domain/types';

/**
 * Supabase FALSO (domínio .test inexistente) para os e2e — nunca acessa a produção.
 * Como o real: o usuário de cada requisição é o `sub` do token enviado (RLS); `save_state` aplica concorrência
 * otimista pela revisão-base. Suporta várias contas sintéticas (`accounts`) com nuvens independentes (`remotes`).
 */
export const API = 'https://e2e.supabase.test';
export const UID = '00000000-0000-4000-8000-0000000000e2';
export const EMAIL = 'aluno@e2e.test';
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');

export function sessionFor(uid: string, email: string, ttl = 3600) {
  const exp = Math.floor(Date.now() / 1000) + ttl;
  return {
    access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: uid, email, exp, role: 'authenticated', aud: 'authenticated' })}.e2e`,
    token_type: 'bearer',
    expires_in: ttl,
    expires_at: exp,
    refresh_token: `r:${uid}:${email}`,
    user: { id: uid, aud: 'authenticated', role: 'authenticated', email, app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
  };
}
export const SESSION = sessionFor(UID, EMAIL);

type Remote = { state: unknown; revision: number } | null;
export interface Save {
  uid: string;
  /** dono declarado pelo cliente: a RPC real rejeita se ≠ usuário do token */
  owner: string | undefined;
  p_state: unknown;
  p_base_revision: number | null;
  p_op: string;
  p_changes: Change[];
  /** desfecho que o servidor deu a este envio */
  outcome?: string;
}
export interface Fake {
  /** nuvem da conta padrão (modo de uma conta) */
  remote: Remote;
  saves: Save[];
  failReads: number;
  readDelayMs: number;
  reads?: number;
  /** contas sintéticas: e-mail → uid (modo de várias contas; a nuvem de cada uma fica em `remotes[uid]`) */
  accounts?: Record<string, string>;
  remotes?: Record<string, Remote>;
  /** segura cada save_state até o teste chamar a função liberadora (resposta atrasada controlada) */
  holdSaves?: boolean;
  held?: Array<() => void>;
  /** segura cada leitura de user_state (a resposta é calculada na liberação, para o usuário do token) */
  holdReads?: boolean;
  /** simula a corrida de troca de conta: as LEITURAS chegam ao servidor com o token desta outra conta */
  readAsUid?: string;
  heldReads?: Array<() => void>;
  /** próximos N save_state falham com 500 (falha de rede/servidor) */
  failSaves?: number;
  /** próximos N save_state respondem 401 (autenticação expirada) */
  expireSaves?: number;
  /** próximos N save_state são gravados na nuvem, mas a resposta nunca chega (app fechado / conexão caída) */
  dropAfterCommit?: number;
  /** validade (s) das sessões emitidas — curta força renovação automática do token */
  sessionTtl?: number;
  /** último envio gravado de cada conta (reconhece a repetição) */
  ops?: Record<string, string>;
  /** responde as RPCs num banco de verdade (servidor.spec.ts) em vez das regras imitadas aqui */
  rpc?: (name: string, body: Record<string, unknown>, uid: string) => Promise<{ status: number; body: unknown }>;
  refreshes?: number;
}

const subOf = (auth: string | undefined) => {
  try {
    return JSON.parse(Buffer.from((auth ?? '').replace(/^Bearer /i, '').split('.')[1], 'base64url').toString()).sub as string;
  } catch {
    return null;
  }
};

export async function fakeSupabase(ctx: BrowserContext, f: Fake) {
  const getRemote = (uid: string): Remote => (f.accounts ? (f.remotes?.[uid] ?? null) : f.remote);
  const setRemote = (uid: string, r: Remote) => {
    if (f.accounts) (f.remotes ??= {})[uid] = r;
    else f.remote = r;
  };
  await ctx.route(`${API}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
    if (url.pathname === '/auth/v1/token') {
      const body = (req.postDataJSON() ?? {}) as { email?: string; refresh_token?: string };
      if (url.searchParams.get('grant_type') === 'refresh_token') {
        f.refreshes = (f.refreshes ?? 0) + 1;
        const [, uid, email] = (body.refresh_token ?? '').split(':');
        return json(sessionFor(uid || UID, email || EMAIL, f.sessionTtl));
      }
      const email = body.email ?? EMAIL;
      const uid = f.accounts ? f.accounts[email] : UID;
      if (!uid) return json({ error: 'invalid_grant', error_description: 'Invalid login credentials' }, 400);
      return json(sessionFor(uid, email, f.sessionTtl));
    }
    if (url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204 });
    const uid = subOf(req.headers()['authorization']);
    if (url.pathname === '/auth/v1/user') {
      const email = Object.entries(f.accounts ?? { [EMAIL]: UID }).find(([, u]) => u === uid)?.[0] ?? EMAIL;
      return json(sessionFor(uid ?? UID, email).user);
    }
    if (!uid) return json({ message: 'sem autenticação' }, 401);
    if (f.rpc && url.pathname.startsWith('/rest/v1/rpc/')) {
      const r = await f.rpc(url.pathname.split('/').pop()!, req.postDataJSON() as Record<string, unknown>, uid);
      if (f.dropAfterCommit && url.pathname.endsWith('save_state_v2')) {
        f.dropAfterCommit--;
        return route.abort('connectionreset');
      }
      return json(r.body, r.status);
    }
    if (url.pathname === '/rest/v1/rpc/load_state') {
      f.reads = (f.reads ?? 0) + 1;
      if (f.holdReads) await new Promise<void>((release) => (f.heldReads ??= []).push(release));
      if (f.readDelayMs) await new Promise((r) => setTimeout(r, f.readDelayMs));
      if (f.failReads > 0) {
        f.failReads--;
        return json({ message: 'falha simulada' }, 500);
      }
      // mesma regra da RPC real (owner_bind): o dono pedido precisa ser o usuário do token
      const tokenUid = f.readAsUid ?? uid;
      if ((req.postDataJSON() as { p_owner_uid?: string }).p_owner_uid !== tokenUid)
        return json({ code: '42501', message: 'snapshot owner does not match the authenticated user' }, 403);
      const r = getRemote(tokenUid); // RLS: somente a linha do usuário do token
      return json(r ? [{ ...r, schema_version: 1, updated_at: '2026-12-01T05:20:52Z' }] : []);
    }
    // a RPC antiga não grava mais nada (ver a migration da guarda)
    if (url.pathname === '/rest/v1/rpc/save_state') return json({ code: 'GU010', message: 'Atualize o app' }, 400);
    if (url.pathname === '/rest/v1/rpc/save_state_v2') {
      const body = req.postDataJSON() as { p_owner_uid?: string; p_state: unknown; p_base_revision: number | null; p_op: string; p_changes: Change[] };
      const save: Save = { uid, owner: body.p_owner_uid, p_state: body.p_state, p_base_revision: body.p_base_revision, p_op: body.p_op, p_changes: body.p_changes };
      f.saves.push(save);
      if (f.holdSaves) await new Promise<void>((release) => (f.held ??= []).push(release));
      if (f.expireSaves) {
        f.expireSaves--;
        return json({ code: 'PGRST301', message: 'JWT expired' }, 401);
      }
      if (f.failSaves) {
        f.failSaves--;
        return json({ message: 'falha simulada' }, 500);
      }
      // mesma regra da RPC real: dono do snapshot = usuário do token
      if (body.p_owner_uid !== uid) return json({ code: '42501', message: 'snapshot owner does not match the authenticated user' }, 403);
      // e as demais, na mesma ordem (a versão em SQL é exercitada de verdade em supabase/ e e2e/servidor.spec.ts)
      const row = getRemote(uid);
      const cur = row?.revision ?? null;
      const say = (outcome: string, revision: number | null = cur, items: string[] = []) => ((save.outcome = outcome), json([{ outcome, revision, items }]));
      if (cur !== null && f.ops?.[uid] === `${body.p_op}/${cur}`) return say('saved');
      if (cur === null && body.p_base_revision !== null) return say('missing');
      if (cur !== null && body.p_base_revision !== cur) return say('conflict');
      if (row && !sameChanges(diff(row.state as AppState, body.p_state as AppState).filter((c) => !isPref(c.p)), body.p_changes)) return say('undeclared', cur, diff(row.state as AppState, body.p_state as AppState).map((c) => c.p));
      setRemote(uid, { state: JSON.parse(JSON.stringify(body.p_state)), revision: (cur ?? 0) + 1 });
      (f.ops ??= {})[uid] = `${body.p_op}/${(cur ?? 0) + 1}`;
      if (f.dropAfterCommit) {
        f.dropAfterCommit--;
        return route.abort('connectionreset');
      }
      return say('saved', getRemote(uid)!.revision);
    }
    return json({ message: 'não simulado' }, 404);
  });
}

export const grid = (p: Page) => p.locator('[data-code="EEL170"]');
export const loginAs = async (p: Page, email: string) => {
  await p.getByLabel('E-mail').fill(email);
  await p.getByLabel('Senha').fill('senha-de-teste');
  await p.getByRole('button', { name: 'Entrar' }).click();
};
export const login = (p: Page) => loginAs(p, EMAIL);
export const readState = (p: Page) => p.evaluate(() => JSON.parse(localStorage.getItem('grade-ufrj-cs:state') ?? 'null')?.state ?? null);
export const readMeta = (p: Page) => p.evaluate(() => JSON.parse(localStorage.getItem('grade-ufrj-cs:sync') ?? 'null'));
