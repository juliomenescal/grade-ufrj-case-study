-- Verificação de segurança do schema grade_ufrj no seu projeto Supabase, depois da guarda, sem deixar rastros: o bloco termina com RAISE
-- EXCEPTION contendo os resultados e a transação inteira é desfeita (contas e estados sintéticos nunca são confirmados).
-- Executar como dono do banco (SQL Editor). Tudo deve sair "ok". Só usa contas criadas aqui; não lê dado de ninguém.
do $$
declare
  a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); x record; r text; i int; v_rev bigint; v_frase text; n int := 0; res text := '';
  s0 jsonb := '{"schemaVersion":1,"records":{"X":{"status":"aprovada","grade":8,"attempts":[]}},"electives":{},"customCourses":[],"activities":[],"occurrences":{},"otherAttempts":[],"boaSnapshot":{"date":"","cr":0,"completedPeriods":0},"settings":{"completedPeriods":0,"currentPeriod":1,"currentTerm":"2026/2","targetPeriods":10,"maxPeriods":15,"preferredLoad":27,"loadWarning":32,"theme":"system","gridView":"grid"}}';
  s1 jsonb := jsonb_set(s0, '{records,X,grade}', '9');
  d jsonb := jsonb_build_array(jsonb_build_object('p', 'r/X', 'a', s0->'records'->'X', 'b', s1->'records'->'X'));
  ja text := json_build_object('sub', a, 'role', 'authenticated'); jb text := json_build_object('sub', b, 'role', 'authenticated');
  q text[]; t text[];
begin
  insert into auth.users (id, aud, role, email) values (a, 'authenticated', 'authenticated', 'grade-test-a-' || a || '@example.invalid'), (b, 'authenticated', 'authenticated', 'grade-test-b-' || b || '@example.invalid');

  -- o que tem de ser NEGADO a cada papel
  foreach t slice 1 in array array[
    array['anon', 'select 1 from grade_ufrj.user_state'], array['anon', 'select 1 from grade_ufrj.state_history'], array['anon', format('select grade_ufrj.load_state(%L)', a)],
    array['anon', format('select grade_ufrj.save_state_v2(%L, ''{}'', 1, null, null, ''op-teste-1'', ''[]'')', a)],
    array['authenticated', 'select 1 from grade_ufrj.ledger'], array['authenticated', 'select 1 from grade_ufrj.write_permit'],
    array['authenticated', 'update grade_ufrj.user_state set revision = 50'], array['authenticated', format('insert into grade_ufrj.user_state (user_id, schema_version, state) values (%L, 1, ''{}'')', a)],
    array['authenticated', 'delete from grade_ufrj.user_state'], array['authenticated', 'delete from grade_ufrj.state_history'], array['authenticated', 'update grade_ufrj.state_history set revision = 1'],
    array['authenticated', format('insert into grade_ufrj.write_permit values (%L, pg_current_xact_id(), ''[]'')', a)],
    array['authenticated', format('select grade_ufrj.recover_state(%L, ''x'', 1)', a)], array['authenticated', format('select * from grade_ufrj.recovery_status(%L)', a)],
    array['authenticated', format('select grade_ufrj.kept(%L)', a)], array['authenticated', 'select grade_ufrj.state_problem(''{}'', 1)'], array['authenticated', 'select grade_ufrj.loses(''{}'', ''{}'')'],
    array['authenticated', 'select grade_ufrj.leaves(''{}'')'], array['authenticated', 'select grade_ufrj.undeclared(''{}'', ''{}'', ''[]'')'],
    array['authenticated', format('select grade_ufrj.save_state_v2(%L, ''{}'', 1, null, null, ''op-teste-1'', ''[]'')', b)], array['authenticated', format('select grade_ufrj.load_state(%L)', b)]] loop
    n := n + 1;
    begin
      execute 'set local role ' || t[1]; perform set_config('request.jwt.claims', ja, true); perform set_config('request.jwt.claim.sub', a::text, true);
      execute t[2]; r := 'FALHA: permitido';
    exception when insufficient_privilege then r := 'ok: negado'; when others then r := 'FALHA: ' || sqlerrm; end;
    execute 'reset role'; res := res || format(E'\n%s. %s: %s → %s', n, t[1], left(t[2], 70), r);
  end loop;

  -- o que a conta A pode e não pode gravar
  execute 'set local role authenticated'; perform set_config('request.jwt.claims', ja, true); perform set_config('request.jwt.claim.sub', a::text, true);
  select * into x from grade_ufrj.save_state_v2(a, s0, 1, null, 't', 'op-teste-01', '[]'); res := res || E'\nprimeiro envio → ' || case when x.outcome = 'saved' and x.revision = 1 then 'ok' else 'FALHA ' || x::text end;
  select * into x from grade_ufrj.save_state_v2(a, s1, 1, 1, 't', 'op-teste-02', '[]'); res := res || E'\nnota mudada sem declarar → ' || case when x.outcome = 'undeclared' then 'ok: recusado' else 'FALHA ' || x::text end;
  select * into x from grade_ufrj.save_state_v2(a, '{}', 1, 1, 't', 'op-teste-03', '[]'); res := res || E'\nestado vazio → ' || case when x.outcome = 'invalid' then 'ok: recusado' else 'FALHA ' || x::text end;
  select * into x from grade_ufrj.save_state_v2(a, s1, 1, 1, 't', 'op-teste-04', d); res := res || E'\nnota mudada e declarada → ' || case when x.outcome = 'saved' and x.revision = 2 then 'ok' else 'FALHA ' || x::text end;
  select * into x from grade_ufrj.save_state_v2(a, s1, 1, 1, 't', 'op-teste-04', d); res := res || E'\nmesmo envio repetido → ' || case when x.outcome = 'saved' and x.revision = 2 then 'ok: reconhecido' else 'FALHA ' || x::text end;
  select * into x from grade_ufrj.save_state_v2(a, s0, 1, 1, 't', 'op-teste-05', '[]'); res := res || E'\nrevisão antiga → ' || case when x.outcome = 'conflict' then 'ok: conflito' else 'FALHA ' || x::text end;
  begin perform * from grade_ufrj.save_state(a, s0, 1, 2, 'antigo'); r := 'FALHA: gravou'; exception when sqlstate 'GU010' then r := 'ok: recusada'; end; res := res || E'\nRPC da versão antiga do app → ' || r;
  select count(*) into i from grade_ufrj.state_history; res := res || E'\nA vê o próprio histórico → ' || case when i = 1 then 'ok' else 'FALHA ' || i end;
  perform set_config('request.jwt.claims', jb, true); perform set_config('request.jwt.claim.sub', b::text, true);
  select (select count(*) from grade_ufrj.user_state) + (select count(*) from grade_ufrj.state_history) into i; res := res || E'\nB vê dados de A → ' || case when i = 0 then 'ok: nada' else 'FALHA ' || i end;
  execute 'reset role';

  -- linha desaparecida: fica suspensa e só a recuperação administrativa a repõe, na revisão seguinte
  delete from grade_ufrj.user_state where user_id = a;
  execute 'set local role authenticated'; perform set_config('request.jwt.claims', ja, true); perform set_config('request.jwt.claim.sub', a::text, true);
  select * into x from grade_ufrj.save_state_v2(a, s0, 1, null, 't', 'op-teste-06', '[]'); res := res || E'\nrecriar conta desaparecida → ' || case when x.outcome = 'missing' then 'ok: suspensa' else 'FALHA ' || x::text end;
  execute 'reset role';
  select frase into v_frase from grade_ufrj.recovery_status(a); v_rev := grade_ufrj.recover_state(a, v_frase, 2);
  res := res || E'\nrecuperação administrativa → ' || case when v_rev = 3 and (select state = s1 from grade_ufrj.user_state where user_id = a) then 'ok: revisão 3' else 'FALHA' end;
  raise exception E'% (transação desfeita)%', case when res like '%FALHA%' then 'HÁ FALHAS' else 'TUDO OK' end, res;
end $$;
