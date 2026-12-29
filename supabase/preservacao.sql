-- SOMENTE LEITURA: impressão digital do conteúdo do Grade UFRJ, sem mostrar nada dele. Executar imediatamente ANTES e DEPOIS da
-- migration, com o app fechado em todos os aparelhos: as linhas têm de sair idênticas (a migration também confere sozinha).
-- `partes` diz qual seção mudou; o `updated_at`/`revisao` diferentes = alguém gravou no intervalo.
select 'estado' o_que, md5(user_id::text) conta, revision revisao, schema_version formato, updated_at quando, md5(concat_ws('|', state::text, device_id, created_at)) digital,
       (select jsonb_object_agg(k, md5(v::text) order by k) from jsonb_each(state) e(k, v)) partes, 1 linhas
  from grade_ufrj.user_state
union all
select 'historico', md5(user_id::text), max(revision), max(schema_version), max(saved_at), md5(string_agg(concat_ws('|', id, revision, schema_version, md5(state::text), device_id, saved_at), ',' order by id)), null, count(*)::int
  from grade_ufrj.state_history group by user_id
order by 1, 2;
