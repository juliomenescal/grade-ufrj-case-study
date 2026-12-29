-- Grade UFRJ — vincula o DONO do snapshot à escrita E à leitura remotas.
-- O cliente informa explicitamente de qual conta é o estado enviado (p_owner_uid); o servidor só grava se esse dono
-- for exatamente o usuário do token (auth.uid()). Um snapshot da conta A enviado com a sessão da conta B é rejeitado
-- (42501) sem qualquer alteração — inclusive em trocas de conta concorrentes no aparelho.
-- Restrita ao schema grade_ufrj. Idempotente. Ordem de implantação: aplicar ANTES de publicar o app que envia p_owner_uid
-- (o app anterior continuará recebendo erro de permissão ao salvar até ser atualizado; nenhum dado é perdido).

-- 1) a função atual (sem dono) vira interna: mesmo corpo, mesma concorrência otimista, sem acesso direto pela API
do $$
begin
  if to_regprocedure('grade_ufrj.save_state(jsonb,integer,bigint,text)') is not null then
    if to_regprocedure('grade_ufrj.save_state_unbound(jsonb,integer,bigint,text)') is not null then
      drop function grade_ufrj.save_state_unbound(jsonb, integer, bigint, text);
    end if;
    alter function grade_ufrj.save_state(jsonb, integer, bigint, text) rename to save_state_unbound;
  end if;
end
$$;
revoke all on function grade_ufrj.save_state_unbound(jsonb, integer, bigint, text) from public, anon, authenticated;

-- 2) única porta de escrita exposta: exige o dono e o compara com o usuário autenticado
create or replace function grade_ufrj.save_state(
  p_owner_uid uuid,
  p_state jsonb,
  p_schema_version integer,
  p_base_revision bigint,
  p_device_id text default null
) returns table (revision bigint, conflict boolean)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_owner_uid is null or p_owner_uid is distinct from auth.uid() then
    raise exception 'snapshot owner does not match the authenticated user' using errcode = '42501';
  end if;
  return query select * from grade_ufrj.save_state_unbound(p_state, p_schema_version, p_base_revision, p_device_id);
end;
$$;

revoke all on function grade_ufrj.save_state(uuid, jsonb, integer, bigint, text) from public, anon;
grant execute on function grade_ufrj.save_state(uuid, jsonb, integer, bigint, text) to authenticated;

-- 3) leitura vinculada ao dono: uma leitura pedida para A que chegue com o token de B é REJEITADA (42501) em vez de
--    parecer "nuvem vazia" (o RLS esconderia a linha de A) — "sem dados" passa a significar de fato "A não tem dados".
--    security invoker: o RLS continua valendo.
create or replace function grade_ufrj.load_state(p_owner_uid uuid)
returns table (state jsonb, revision bigint, schema_version integer, updated_at timestamptz)
language plpgsql
stable
security invoker
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_owner_uid is null or p_owner_uid is distinct from auth.uid() then
    raise exception 'snapshot owner does not match the authenticated user' using errcode = '42501';
  end if;
  return query select s.state, s.revision, s.schema_version, s.updated_at from grade_ufrj.user_state s where s.user_id = p_owner_uid;
end;
$$;

revoke all on function grade_ufrj.load_state(uuid) from public, anon;
grant execute on function grade_ufrj.load_state(uuid) to authenticated;
