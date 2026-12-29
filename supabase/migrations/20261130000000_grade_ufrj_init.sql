-- ════════════════════════════════════════════════════════════════════════════
-- Grade UFRJ — schema independente `grade_ufrj`
-- • Somente ADITIVA: não altera nenhum objeto dos schemas `public`, `auth` ou
--   outros aplicativos do mesmo projeto; não altera configurações de Auth.
-- • Única referência externa: auth.users(id) (conta de login).
-- • Idempotente: pode ser reexecutada com segurança.
-- ════════════════════════════════════════════════════════════════════════════

create schema if not exists grade_ufrj;
comment on schema grade_ufrj is 'Grade UFRJ (app acadêmico pessoal). Schema próprio e independente.';

-- Estado acadêmico completo do usuário (documento versionado, local-first).
create table if not exists grade_ufrj.user_state (
  user_id        uuid primary key references auth.users (id) on delete cascade,
  schema_version integer     not null check (schema_version > 0),
  state          jsonb       not null check (jsonb_typeof(state) = 'object'),
  revision       bigint      not null default 1 check (revision > 0),
  device_id      text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- Histórico das últimas versões (rollback seguro em caso de conflito ou erro).
create table if not exists grade_ufrj.state_history (
  id             bigint generated always as identity primary key,
  user_id        uuid        not null references auth.users (id) on delete cascade,
  schema_version integer     not null,
  state          jsonb       not null,
  revision       bigint      not null,
  device_id      text,
  saved_at       timestamptz not null default now()
);
create index if not exists state_history_user_idx on grade_ufrj.state_history (user_id, saved_at desc);

-- ── RLS: leitura apenas dos próprios dados; escrita somente via save_state ──
alter table grade_ufrj.user_state    enable row level security;
alter table grade_ufrj.state_history enable row level security;

drop policy if exists "grade_ufrj own state select" on grade_ufrj.user_state;
create policy "grade_ufrj own state select" on grade_ufrj.user_state
  for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "grade_ufrj own history select" on grade_ufrj.state_history;
create policy "grade_ufrj own history select" on grade_ufrj.state_history
  for select to authenticated using ((select auth.uid()) = user_id);
-- remove políticas de escrita direta de versões anteriores deste arquivo (se existirem)
drop policy if exists "grade_ufrj own state insert" on grade_ufrj.user_state;
drop policy if exists "grade_ufrj own state update" on grade_ufrj.user_state;
drop policy if exists "grade_ufrj own history write" on grade_ufrj.state_history;
drop policy if exists "grade_ufrj own history prune" on grade_ufrj.state_history;

-- ── Permissões mínimas: somente `authenticated`, somente SELECT nas tabelas ──
revoke all on schema grade_ufrj from public, anon;
grant usage on schema grade_ufrj to authenticated;
revoke all on all tables in schema grade_ufrj from public, anon, authenticated;
revoke all on all sequences in schema grade_ufrj from public, anon, authenticated;
grant select on grade_ufrj.user_state to authenticated;
grant select on grade_ufrj.state_history to authenticated;

-- ── Gravação com controle otimista de concorrência ──────────────────────────
-- SECURITY DEFINER com search_path vazio: é o ÚNICO caminho de escrita e só
-- grava a linha de auth.uid(). Retorna a nova revisão ou conflict=true (sem gravar).
create or replace function grade_ufrj.save_state(
  p_state jsonb,
  p_schema_version integer,
  p_base_revision bigint,
  p_device_id text default null
) returns table (revision bigint, conflict boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_cur grade_ufrj.user_state%rowtype;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_state is null or jsonb_typeof(p_state) <> 'object' or octet_length(p_state::text) > 2000000 then
    raise exception 'invalid state payload' using errcode = '22023';
  end if;
  if p_schema_version is null or p_schema_version < 1 then
    raise exception 'invalid schema version' using errcode = '22023';
  end if;

  select * into v_cur from grade_ufrj.user_state s where s.user_id = v_uid for update;

  if not found then
    insert into grade_ufrj.user_state (user_id, schema_version, state, revision, device_id)
    values (v_uid, p_schema_version, p_state, 1, left(p_device_id, 64));
    return query select 1::bigint, false;
    return;
  end if;

  if p_base_revision is distinct from v_cur.revision then
    return query select v_cur.revision, true; -- conflito: o cliente decide
    return;
  end if;

  insert into grade_ufrj.state_history (user_id, schema_version, state, revision, device_id)
  values (v_uid, v_cur.schema_version, v_cur.state, v_cur.revision, v_cur.device_id);
  -- mantém apenas as 30 versões mais recentes por usuário
  delete from grade_ufrj.state_history h
   where h.user_id = v_uid
     and h.id not in (select h2.id from grade_ufrj.state_history h2 where h2.user_id = v_uid order by h2.saved_at desc, h2.id desc limit 30);

  update grade_ufrj.user_state s
     set state = p_state, schema_version = p_schema_version, revision = v_cur.revision + 1,
         device_id = left(p_device_id, 64), updated_at = now()
   where s.user_id = v_uid;
  return query select v_cur.revision + 1, false;
end;
$$;

revoke all on function grade_ufrj.save_state(jsonb, integer, bigint, text) from public, anon;
grant execute on function grade_ufrj.save_state(jsonb, integer, bigint, text) to authenticated;
