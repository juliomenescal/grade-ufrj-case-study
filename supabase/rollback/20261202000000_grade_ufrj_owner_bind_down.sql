-- ROLLBACK de 20261202000000_grade_ufrj_owner_bind — NÃO é uma migration. Não apaga dados.
-- Restaura a assinatura anterior de save_state (sem dono). Use somente junto com a versão anterior do app.
drop function if exists grade_ufrj.load_state(uuid);
drop function if exists grade_ufrj.save_state(uuid, jsonb, integer, bigint, text);
do $$
begin
  if to_regprocedure('grade_ufrj.save_state_unbound(jsonb,integer,bigint,text)') is not null then
    alter function grade_ufrj.save_state_unbound(jsonb, integer, bigint, text) rename to save_state;
  end if;
end
$$;
revoke all on function grade_ufrj.save_state(jsonb, integer, bigint, text) from public, anon;
grant execute on function grade_ufrj.save_state(jsonb, integer, bigint, text) to authenticated;
