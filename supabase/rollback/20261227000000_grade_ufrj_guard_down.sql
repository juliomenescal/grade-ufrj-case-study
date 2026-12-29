-- ROLLBACK de 20261227000000_grade_ufrj_guard — NÃO é uma migration. Não apaga estado nem histórico.
-- RETIRA a guarda e, com ela, TODA gravação: sozinho, este arquivo deixa a nuvem somente para leitura, em qualquer versão do app.
-- Último recurso. Voltar o app NÃO exige isto (a versão antiga lê tudo com a guarda ativa) e uma recusa nunca se contorna assim. O registro de revisões (ledger) é mantido: reaplicar a migration volta a usá-lo.
-- O histórico ampliado também fica protegido: `guard_history`, `kept` e `keep_deleted` NÃO são removidos, porque a função antiga
-- limpa tudo além de 30 versões na primeira gravação; com eles, essa limpeza só alcança o que a retenção já dispensaria.
-- Reexecutar em seguida 20261130000000_grade_ufrj_init.sql e 20261202000000_grade_ufrj_owner_bind.sql devolve a gravação antiga SEM
-- proteção (aceita grade vazia e valores impossíveis): decisão separada, com autorização própria.
begin;
lock table grade_ufrj.user_state in share row exclusive mode;
drop trigger if exists guard_state on grade_ufrj.user_state;
drop function if exists grade_ufrj.recover_state(uuid, text, bigint, jsonb, bigint, bigint, boolean, text);
drop function if exists grade_ufrj.recovery_status(uuid, bigint);
drop function if exists grade_ufrj.save_state_v2(uuid, jsonb, integer, bigint, text, text, jsonb);
drop function if exists grade_ufrj.save_state(uuid, jsonb, integer, bigint, text);
drop function if exists grade_ufrj.guard_state();
drop function if exists grade_ufrj.loses(jsonb, jsonb);
drop function if exists grade_ufrj.undeclared(jsonb, jsonb, jsonb);
drop function if exists grade_ufrj.state_problem(jsonb, integer);
drop function if exists grade_ufrj.text_ok(jsonb, text[]);
drop function if exists grade_ufrj.num_ok(jsonb, numeric, numeric);
drop function if exists grade_ufrj.leaves(jsonb);
drop table if exists grade_ufrj.write_permit;
commit;
