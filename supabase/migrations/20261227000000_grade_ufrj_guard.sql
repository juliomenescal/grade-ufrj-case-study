-- Grade UFRJ — o banco como última barreira da integridade acadêmica, com histórico ampliado
-- e recuperação administrativa de uma linha desaparecida.
--
-- O que garante, para QUALQUER caminho que escreva em user_state (RPC nova, antiga, ressuscitada ou SQL manual):
--  1. só grava quem passou por save_state_v2 nesta mesma transação (permissão em tabela sem acesso externo);
--  2. a diferença entre o que está gravado e o que chega, recalculada aqui, é EXATAMENTE a declarada: registro, valor
--     anterior e valor novo. Nada some, muda ou aparece sem ter sido declarado, e nada declarado deixa de acontecer;
--  3. estrutura e valores possíveis (notas 0–10, situações, tentativas, identificadores únicos, números);
--  4. revisão sempre a seguinte; conta que já teve dados nunca recomeça da revisão 1, mesmo que a linha suma.
--  5. nenhuma versão substituída, nem o estado de uma linha apagada, some sem ficar no histórico; e nada que a retenção
--     manda guardar pode ser removido ou alterado, seja qual for o caminho (inclusive a limpeza de 30 versões das funções antigas).
-- A RPC antiga deixa de gravar (não sabe declarar); a leitura dela não muda. Nada é apagado nem reescrito.
-- Restrita ao schema grade_ufrj. Idempotente. Cancela-se sozinha se alterar conteúdo ou expor função indevida.
begin;
set local lock_timeout = '10s';
set local statement_timeout = '60s';
-- espera gravações em curso e impede novas até o fim; leituras continuam
lock table grade_ufrj.user_state, grade_ufrj.state_history in share row exclusive mode;

-- impressão digital do que não pode mudar (conferida no final)
create temp table _grade_antes on commit drop as
  select 'estado' t, count(*) n, md5(coalesce(string_agg(md5(concat_ws('|', user_id, schema_version, state::text, revision, device_id, created_at, updated_at)), '' order by user_id), '')) h from grade_ufrj.user_state
  union all
  select 'historico', count(*), md5(coalesce(string_agg(md5(concat_ws('|', id, user_id, schema_version, state::text, revision, device_id, saved_at)), '' order by id), '')) from grade_ufrj.state_history;

-- último envio gravado: repetir o mesmo envio (resposta perdida) é reconhecido, não gravado de novo
alter table grade_ufrj.user_state add column if not exists last_op text;

-- quando a versão passou a valer (saved_at é quando deixou de valer) e se a mudança seguinte tirou algo dela.
-- Versões anteriores a esta migration: made_at nulo (usa-se saved_at) e before_loss falso. Valores constantes: nada é regravado
alter table grade_ufrj.state_history add column if not exists made_at timestamptz;
alter table grade_ufrj.state_history add column if not exists before_loss boolean not null default false;

-- maior revisão que cada conta já teve: sobrevive ao desaparecimento da linha de estado
create table if not exists grade_ufrj.ledger (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  max_revision bigint      not null check (max_revision > 0),
  updated_at   timestamptz not null default now()
);
insert into grade_ufrj.ledger (user_id, max_revision)
  select user_id, max(revision) from (select user_id, revision from grade_ufrj.user_state union all select user_id, revision from grade_ufrj.state_history) x group by user_id
  on conflict (user_id) do update set max_revision = greatest(grade_ufrj.ledger.max_revision, excluded.max_revision);

-- autorização de UMA gravação, escrita por save_state_v2 e consumida pelo gatilho na mesma transação
create table if not exists grade_ufrj.write_permit (
  user_id uuid primary key references auth.users (id) on delete cascade,
  txid    xid8  not null,
  changes jsonb not null
);
alter table grade_ufrj.ledger       enable row level security;
alter table grade_ufrj.write_permit enable row level security;
revoke all on grade_ufrj.ledger, grade_ufrj.write_permit from public, anon, authenticated;

-- ── registros de um estado: mesma regra de `leaves` em src/domain/changes.ts (igualdade testada nos dois sentidos) ──
create or replace function grade_ufrj.leaves(s jsonb) returns table (p text, v jsonb)
language sql immutable parallel safe set search_path = '' as $$
  select 'r/' || e.key, e.value from jsonb_each(case when jsonb_typeof(s->'records') = 'object' then s->'records' else '{}' end) e
  union all select 'e/' || e.key, e.value from jsonb_each(case when jsonb_typeof(s->'electives') = 'object' then s->'electives' else '{}' end) e
  union all select 'o/' || e.key, e.value from jsonb_each(case when jsonb_typeof(s->'occurrences') = 'object' then s->'occurrences' else '{}' end) e
  union all select 's/' || e.key, e.value from jsonb_each(case when jsonb_typeof(s->'settings') = 'object' then s->'settings' else '{}' end) e where e.key not in ('theme', 'gridView')
  union all select 'c/' || coalesce(e->>'code', ''), e from jsonb_array_elements(case when jsonb_typeof(s->'customCourses') = 'array' then s->'customCourses' else '[]' end) e
  union all select 'a/' || coalesce(e->>'id', ''), e from jsonb_array_elements(case when jsonb_typeof(s->'activities') = 'array' then s->'activities' else '[]' end) e
  union all select case e.key when 'boaSnapshot' then 'b' when 'otherAttempts' then 'x' when 'schemaVersion' then 'v' else 'z/' || e.key end, e.value
    from jsonb_each(case when jsonb_typeof(s) = 'object' then s else '{}' end) e
   where e.key not in ('records', 'electives', 'occurrences', 'settings', 'customCourses', 'activities')
$$;

/* registros cuja mudança real não é a declarada (vazio = idênticas). Declaração repetida, sobrando ou faltando também conta */
create or replace function grade_ufrj.undeclared(p_old jsonb, p_new jsonb, p_changes jsonb) returns text[]
language sql immutable parallel safe set search_path = '' as $$
  with real as (
    select coalesce(o.p, n.p) p, o.v a, n.v b from grade_ufrj.leaves(p_old) o full join grade_ufrj.leaves(p_new) n on n.p = o.p where o.v is distinct from n.v
  ), told as (
    select e->>'p' p, e->'a' a, e->'b' b from jsonb_array_elements(case when jsonb_typeof(p_changes) = 'array' then p_changes else '[]' end) e
  ), bad as (
    select coalesce(r.p, t.p, '?') p from real r full join told t on t.p = r.p
     where r.p is null or t.p is null or r.a is distinct from t.a or r.b is distinct from t.b
    union select coalesce(p, '?') from told group by p having count(*) > 1
  )
  select coalesce(array_agg(p order by p), '{}') from bad
$$;

/* a mudança tira algo? Registro que some, nota ou resultado que muda, tentativa perdida, anotação apagada, boletim trocado.
   Editar o texto de uma anotação NÃO conta: o app envia a cada pausa na digitação e isso esgotaria a reserva "antes de remoções" */
create or replace function grade_ufrj.loses(p_old jsonb, p_new jsonb) returns boolean
language sql immutable parallel safe set search_path = '' as $$
  select exists (
    select 1 from grade_ufrj.leaves(p_old) o left join grade_ufrj.leaves(p_new) n on n.p = o.p
     where o.v is distinct from n.v and case
       when n.v is null then o.v <> '{"status": "pendente", "attempts": []}'
       when o.p like 'r/%' then
         (o.v->>'status' in ('aprovada', 'reprovada') and o.v->'status' <> n.v->'status')
         or (o.v ? 'grade' and o.v->'grade' is distinct from n.v->'grade')
         or not (n.v->'attempts') @> (o.v->'attempts') or jsonb_array_length(n.v->'attempts') < jsonb_array_length(o.v->'attempts')
         or (coalesce(o.v->>'notes', '') <> '' and coalesce(n.v->>'notes', '') = '')
       when o.p = 'x' then not n.v @> o.v or jsonb_array_length(n.v) < jsonb_array_length(o.v)
       when o.p = 'b' then (o.v->>'date') <> ''
       else false end)
$$;

-- ── estrutura e valores possíveis. Regras que dependem do catálogo (gavetas, categorias) ficam só no aplicativo ──
create or replace function grade_ufrj.num_ok(v jsonb, lo numeric, hi numeric) returns boolean
language sql immutable parallel safe set search_path = '' as $$
  select case when jsonb_typeof(v) = 'number' then (v #>> '{}')::numeric between lo and hi else false end
$$;
create or replace function grade_ufrj.text_ok(o jsonb, variadic keys text[]) returns boolean -- ausente ou texto
language sql immutable parallel safe set search_path = '' as $$
  select not exists (select 1 from unnest(keys) k where o ? k and jsonb_typeof(o->k) <> 'string')
$$;
create or replace function grade_ufrj.state_problem(s jsonb, p_version integer) returns text
language plpgsql immutable set search_path = '' as $$
declare r record; t jsonb; k text;
begin
  if s is null or jsonb_typeof(s) <> 'object' then return 'estado'; end if;
  if p_version is distinct from 1 or s->'schemaVersion' is distinct from '1'::jsonb then return 'versao'; end if;
  foreach k in array array['records', 'electives', 'settings', 'occurrences', 'boaSnapshot'] loop
    if jsonb_typeof(s->k) is distinct from 'object' then return k; end if;
  end loop;
  foreach k in array array['customCourses', 'activities', 'otherAttempts'] loop
    if jsonb_typeof(s->k) is distinct from 'array' then return k; end if;
  end loop;
  for r in select e.key, e.value v from jsonb_each(s->'records') e loop
    if btrim(r.key) = '' or jsonb_typeof(r.v) <> 'object' or jsonb_typeof(r.v->'attempts') is distinct from 'array'
       or coalesce(r.v->>'status', '') not in ('aprovada', 'cursando', 'planejada', 'reprovada', 'pendente')
       or not grade_ufrj.text_ok(r.v, 'approvedTerm', 'notes')
       or (r.v ? 'grade' and not grade_ufrj.num_ok(r.v->'grade', 0, 10))
       or (r.v ? 'plannedPeriod' and not (grade_ufrj.num_ok(r.v->'plannedPeriod', 1, 1000) and (r.v->>'plannedPeriod')::numeric % 1 = 0)) then
      return 'r/' || r.key;
    end if;
    for t in select e from jsonb_array_elements(r.v->'attempts') e loop
      if jsonb_typeof(t) <> 'object' or jsonb_typeof(t->'term') is distinct from 'string' or coalesce(t->>'result', '') not in ('aprovada', 'reprovada')
         or not grade_ufrj.text_ok(t, 'id', 'code', 'note') or (t ? 'id' and btrim(t->>'id') = '') or (t ? 'grade' and not grade_ufrj.num_ok(t->'grade', 0, 10)) then
        return 'r/' || r.key;
      end if;
    end loop;
    if exists (select 1 from jsonb_array_elements(r.v->'attempts') e where e ? 'id' group by e->>'id' having count(*) > 1) then return 'r/' || r.key; end if;
  end loop;
  for t in select e from jsonb_array_elements(s->'customCourses') e loop
    if jsonb_typeof(t) <> 'object' or jsonb_typeof(t->'code') is distinct from 'string' or btrim(t->>'code') = '' or jsonb_typeof(t->'name') is distinct from 'string'
       or jsonb_typeof(t->'recognized') is distinct from 'boolean' or not grade_ufrj.text_ok(t, 'term', 'notes')
       or not grade_ufrj.num_ok(t->'credits', 0, 100) or not grade_ufrj.num_ok(t->'hours', 0, 10000) then return 'c/' || coalesce(t->>'code', ''); end if;
  end loop;
  if exists (select 1 from jsonb_array_elements(s->'customCourses') e group by e->>'code' having count(*) > 1) then return 'customCourses'; end if;
  for r in select e.key, e.value v from jsonb_each(s->'electives') e loop
    if jsonb_typeof(r.v) <> 'object' or r.v->>'code' is distinct from r.key or jsonb_typeof(r.v->'drawerId') is distinct from 'string'
       or coalesce(r.v->>'countsToward', '') not in ('condicionada', 'restrita', 'livre') then return 'e/' || r.key; end if;
  end loop;
  for t in select e from jsonb_array_elements(s->'activities') e loop
    if jsonb_typeof(t) <> 'object' or jsonb_typeof(t->'id') is distinct from 'string' or btrim(t->>'id') = '' or jsonb_typeof(t->'name') is distinct from 'string'
       or jsonb_typeof(t->'category') is distinct from 'string' or coalesce(t->>'status', '') not in ('planejada', 'andamento', 'concluida', 'reconhecida')
       or not grade_ufrj.text_ok(t, 'code', 'startDate', 'endDate', 'proofRef', 'notes') or not grade_ufrj.num_ok(t->'expectedHours', 0, 100000)
       or not grade_ufrj.num_ok(t->'completedHours', 0, 100000) or not grade_ufrj.num_ok(t->'recognizedHours', 0, 100000) then return 'a/' || coalesce(t->>'id', ''); end if;
  end loop;
  if exists (select 1 from jsonb_array_elements(s->'activities') e group by e->>'id' having count(*) > 1) then return 'activities'; end if;
  t := s->'settings';
  for r in select * from (values ('completedPeriods', 0, 100, true), ('currentPeriod', 1, 100, true), ('targetPeriods', 1, 100, true), ('maxPeriods', 0, 100, true),
                                 ('preferredLoad', 0, 1000, false), ('loadWarning', 0, 1000, false)) q (key, lo, hi, whole) loop
    if not grade_ufrj.num_ok(t->r.key, r.lo, r.hi) or (r.whole and (t->>r.key)::numeric % 1 <> 0) then return 's/' || r.key; end if;
  end loop;
  if jsonb_typeof(t->'currentTerm') is distinct from 'string' or coalesce(t->>'theme', '') not in ('system', 'light', 'dark') or coalesce(t->>'gridView', '') not in ('grid', 'period') then return 'settings'; end if;
  t := s->'boaSnapshot';
  if jsonb_typeof(t->'date') is distinct from 'string' or not grade_ufrj.num_ok(t->'cr', 0, 10) or not grade_ufrj.num_ok(t->'completedPeriods', 0, 1e300) then return 'boaSnapshot'; end if;
  if exists (select 1 from jsonb_each(s->'occurrences') e where jsonb_typeof(e.value) <> 'string') then return 'occurrences'; end if;
  for t in select e from jsonb_array_elements(s->'otherAttempts') e loop
    if jsonb_typeof(t) <> 'object' or jsonb_typeof(t->'code') is distinct from 'string' or btrim(t->>'code') = '' or jsonb_typeof(t->'name') is distinct from 'string'
       or jsonb_typeof(t->'term') is distinct from 'string' or coalesce(t->>'result', '') not in ('aprovada', 'reprovada')
       or (t ? 'credits' and not grade_ufrj.num_ok(t->'credits', 0, 100)) or (t ? 'grade' and not grade_ufrj.num_ok(t->'grade', 0, 10)) then return 'otherAttempts'; end if;
  end loop;
  return null;
end $$;

-- ── RETENÇÃO ────────────────────────────────────────────────────────────────
-- 50 últimas · a que valia no fim de cada dia, por 180 dias · 30 anteriores a remoções · a que valia no fim de cada mês,
-- por 36 meses. Grupos se sobrepõem: 296 é o teto. Dias e meses em UTC. Remover uma versão que não está aqui não muda o conjunto.
create or replace function grade_ufrj.kept(p_user uuid) returns setof bigint
language sql stable set search_path = '' as $$
  with h as (
    select x.id, x.revision, x.before_loss, (coalesce(x.made_at, x.saved_at) at time zone 'UTC')::date d, (now() at time zone 'UTC')::date today
      from grade_ufrj.state_history x where x.user_id = p_user
  ), r as (
    select h.*, row_number() over (order by revision desc, id desc) n,
           row_number() over (partition by d order by revision desc, id desc) nd,
           row_number() over (partition by date_trunc('month', d::timestamp) order by revision desc, id desc) nm,
           row_number() over (partition by before_loss order by revision desc, id desc) nl from h
  )
  select id from r where n <= 50 or (nd = 1 and d > today - 180) or (before_loss and nl <= 30)
                      or (nm = 1 and date_trunc('month', d::timestamp) > date_trunc('month', today::timestamp) - interval '36 months')
$$;

/* o histórico é imutável. Remover o que a retenção guarda é ignorado (com aviso), e não recusado: assim uma função antiga que ainda
   limpe em 30 versões continua funcionando sem destruir nada. Exceção: a própria conta de login foi excluída */
create or replace function grade_ufrj.guard_history() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then raise exception 'O histórico não pode ser alterado.' using errcode = 'GU005'; end if;
  if exists (select 1 from auth.users u where u.id = old.user_id) and old.id in (select grade_ufrj.kept(old.user_id)) then
    raise warning 'versão % mantida: faz parte da retenção', old.revision;
    return null;
  end if;
  return old;
end $$;
drop trigger if exists guard_history on grade_ufrj.state_history;
create trigger guard_history before update or delete on grade_ufrj.state_history for each row execute function grade_ufrj.guard_history();

/* linha de estado apagada (só por fora do app): o que valia vai para o histórico. A conta fica suspensa, nunca recomeça */
create or replace function grade_ufrj.keep_deleted() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from auth.users u where u.id = old.user_id) then
    insert into grade_ufrj.state_history (user_id, schema_version, state, revision, device_id, made_at, before_loss)
      values (old.user_id, old.schema_version, old.state, old.revision, old.device_id, old.updated_at, true);
  end if;
  return old;
end $$;
drop trigger if exists keep_deleted on grade_ufrj.user_state;
create trigger keep_deleted before delete on grade_ufrj.user_state for each row execute function grade_ufrj.keep_deleted();

-- ── GUARDA ÚNICA ────────────────────────────────────────────────────────────
create or replace function grade_ufrj.guard_state() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_changes jsonb; v_max bigint; v_bad text; v_items text[];
begin
  if tg_op = 'UPDATE' and new.user_id <> old.user_id then
    raise exception 'O dono dos dados não pode mudar.' using errcode = 'GU004';
  end if;
  delete from grade_ufrj.write_permit w where w.user_id = new.user_id and w.txid = pg_current_xact_id() returning w.changes into v_changes;
  if not found then
    raise exception 'Envio recusado para proteger seu histórico: esta versão do app está desatualizada. Suas alterações continuam neste aparelho. Feche e abra o app para atualizá-lo.' using errcode = 'GU010';
  end if;
  v_bad := grade_ufrj.state_problem(new.state, new.schema_version);
  if v_bad is not null then
    raise exception 'Envio recusado: dados incompletos ou inválidos.' using errcode = 'GU002', detail = to_jsonb(array[v_bad])::text;
  end if;
  select l.max_revision into v_max from grade_ufrj.ledger l where l.user_id = new.user_id for update;
  if tg_op = 'INSERT' then
    if v_max is not null then
      -- só a recuperação administrativa (recover_state) traz esta permissão, para uma revisão exata; save_state_v2 só aceita listas
      if jsonb_typeof(v_changes) <> 'object' or v_changes->>'recover' is distinct from new.revision::text or new.revision <> v_max + 1 then
        raise exception 'Envio suspenso: a nuvem já teve dados desta conta e eles não foram encontrados. Nada foi alterado.' using errcode = 'GU003';
      end if;
    elsif new.revision <> 1 then raise exception 'Revisão inicial inválida.' using errcode = 'GU004'; end if;
  else
    if new.revision <> old.revision + 1 or new.revision <= coalesce(v_max, 0) or new.schema_version < old.schema_version then
      raise exception 'Envio recusado: revisão incompatível com a nuvem.' using errcode = 'GU004';
    end if;
    v_items := grade_ufrj.undeclared(old.state, new.state, v_changes);
    if v_items <> '{}' then
      raise exception 'Envio recusado para proteger seu histórico: há mudanças que nenhuma ação declarou. Nada foi alterado na nuvem.' using errcode = 'GU001', detail = to_jsonb(v_items)::text;
    end if;
    -- arquivada aqui, e não na RPC: não existe gravação sem a versão anterior guardada
    insert into grade_ufrj.state_history (user_id, schema_version, state, revision, device_id, made_at, before_loss)
      values (old.user_id, old.schema_version, old.state, old.revision, old.device_id, old.updated_at, grade_ufrj.loses(old.state, new.state));
    delete from grade_ufrj.state_history h where h.user_id = old.user_id and h.id not in (select grade_ufrj.kept(old.user_id));
  end if;
  insert into grade_ufrj.ledger (user_id, max_revision) values (new.user_id, new.revision)
    on conflict (user_id) do update set max_revision = excluded.max_revision, updated_at = now();
  return new;
end $$;
drop trigger if exists guard_state on grade_ufrj.user_state;
create trigger guard_state before insert or update on grade_ufrj.user_state for each row execute function grade_ufrj.guard_state();

-- ── RPC nova: única que grava ───────────────────────────────────────────────
-- outcome: saved (gravado, ou já estava) · conflict (outra revisão) · missing (a conta já teve dados e a linha sumiu) ·
-- undeclared / invalid (recusado; `items` diz o quê). Só `saved` altera alguma coisa.
create or replace function grade_ufrj.save_state_v2(
  p_owner_uid uuid, p_state jsonb, p_schema_version integer, p_base_revision bigint, p_device_id text, p_op text, p_changes jsonb
) returns table (outcome text, revision bigint, items jsonb)
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); c grade_ufrj.user_state%rowtype; v_code text; v_detail text;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '42501'; end if;
  if p_owner_uid is distinct from v_uid then raise exception 'snapshot owner does not match the authenticated user' using errcode = '42501'; end if;
  if p_state is null or octet_length(p_state::text) > 2000000 or p_changes is null or jsonb_typeof(p_changes) <> 'array' or octet_length(p_changes::text) > 4000000
     or coalesce(length(p_op), 0) not between 8 and 64 then
    raise exception 'invalid state payload' using errcode = '22023';
  end if;
  select * into c from grade_ufrj.user_state s where s.user_id = v_uid for update;
  if found and c.last_op = p_op then
    -- repetição do último envio gravado: confirma sem gravar. Mesmo identificador com outro conteúdo é erro do aplicativo
    if c.state = p_state and c.revision = coalesce(p_base_revision, 0) + 1 then return query select 'saved', c.revision, '[]'::jsonb; return; end if;
    return query select 'invalid', c.revision, '["envio repetido com outro conteúdo"]'::jsonb; return;
  end if;
  if c.user_id is null then
    if p_base_revision is not null or exists (select 1 from grade_ufrj.ledger l where l.user_id = v_uid) then return query select 'missing', null::bigint, '[]'::jsonb; return; end if;
  elsif p_base_revision is distinct from c.revision then
    return query select 'conflict', c.revision, '[]'::jsonb; return;
  end if;
  begin
    insert into grade_ufrj.write_permit (user_id, txid, changes) values (v_uid, pg_current_xact_id(), p_changes)
      on conflict (user_id) do update set txid = excluded.txid, changes = excluded.changes;
    if c.user_id is null then
      insert into grade_ufrj.user_state (user_id, schema_version, state, revision, device_id, last_op) values (v_uid, p_schema_version, p_state, 1, left(p_device_id, 64), p_op);
      return query select 'saved', 1::bigint, '[]'::jsonb;
    else
      update grade_ufrj.user_state s set state = p_state, schema_version = p_schema_version, revision = c.revision + 1, device_id = left(p_device_id, 64), last_op = p_op, updated_at = now() where s.user_id = v_uid;
      return query select 'saved', c.revision + 1, '[]'::jsonb;
    end if;
  exception
    when unique_violation then -- outro aparelho criou a linha no mesmo instante
      return query select 'conflict', s.revision, '[]'::jsonb from grade_ufrj.user_state s where s.user_id = v_uid;
    when sqlstate 'GU001' or sqlstate 'GU002' or sqlstate 'GU003' then -- desfaz tudo deste bloco e responde de modo distinguível
      get stacked diagnostics v_code = returned_sqlstate, v_detail = pg_exception_detail;
      return query select case v_code when 'GU001' then 'undeclared' when 'GU002' then 'invalid' else 'missing' end, c.revision, coalesce(nullif(v_detail, ''), '[]')::jsonb;
  end;
end $$;

-- ── RECUPERAÇÃO de uma linha de estado desaparecida: só quem administra o banco, uma conta por vez ──
-- Passo a passo em docs/cloud-sync.md. Não sobrescreve nada (recusa se a linha existe), não desliga a guarda (passa por ela) e não
-- reaproveita revisão: continua da maior já conhecida, inclusive nos aparelhos (p_known). Uma chamada = uma transação.
/* situação da conta, sem conteúdo acadêmico, e a frase que autoriza a recuperação NESTA situação */
create or replace function grade_ufrj.recovery_status(p_user uuid, p_known bigint default null)
returns table (login boolean, linha_existe boolean, versoes bigint, ultima_no_historico bigint, ultima_valida bigint, maior_revisao bigint, proxima_revisao bigint, frase text)
language sql stable set search_path = '' as $$
  with h as (select count(*) n, max(x.revision) m from grade_ufrj.state_history x where x.user_id = p_user),
  k as (select greatest(h.m, (select l.max_revision from grade_ufrj.ledger l where l.user_id = p_user), (select s.revision from grade_ufrj.user_state s where s.user_id = p_user), p_known) m from h)
  select exists (select 1 from auth.users u where u.id = p_user), exists (select 1 from grade_ufrj.user_state s where s.user_id = p_user), h.n, h.m,
         (select max(x.revision) from grade_ufrj.state_history x where x.user_id = p_user and grade_ufrj.state_problem(x.state, x.schema_version) is null),
         k.m, k.m + 1, 'recuperar ' || p_user || ' como revisão ' || (k.m + 1) from h, k
$$;
/* fonte: OU uma revisão do histórico (imutável), OU um estado de fora (cópia independente, exportação do aparelho), que só vale com a
   impressão digital do conteúdo escolhido (p_state_sha256). A revisão que acompanha um estado de fora é só uma alegação: quem comprova
   é o histórico. Sem prova de que a fonte é a última versão conhecida, p_accept_loss tem de ser true; nulo ou ausente é "não" */
create or replace function grade_ufrj.recover_state(p_user uuid, p_confirm text, p_history_revision bigint default null, p_state jsonb default null,
  p_state_revision bigint default null, p_known bigint default null, p_accept_loss boolean default false, p_state_sha256 text default null) returns bigint
language plpgsql set search_path = '' as $$
declare st record; v_state jsonb; v_version integer := 1; v_source bigint; v_sha text; v_bad text; v_known bigint := greatest(p_known, p_state_revision);
begin
  if (p_history_revision is null) = (p_state is null) then raise exception 'recuperação cancelada: escolha exatamente uma fonte' using errcode = 'GU006'; end if;
  if v_known is not null and v_known not between 1 and 10000000 then raise exception 'recuperação cancelada: revisão informada impossível' using errcode = 'GU006'; end if;
  perform 1 from grade_ufrj.ledger l where l.user_id = p_user for update; -- duas recuperações simultâneas: a segunda espera e encontra a linha
  select * into st from grade_ufrj.recovery_status(p_user, v_known);
  if not st.login then raise exception 'recuperação cancelada: conta de login inexistente' using errcode = 'GU006'; end if;
  if st.linha_existe then raise exception 'recuperação cancelada: a conta já tem dados na nuvem (nada é sobrescrito)' using errcode = 'GU006'; end if;
  if st.maior_revisao is null then raise exception 'recuperação cancelada: nenhum indício de histórico; conta nova começa pelo aplicativo' using errcode = 'GU006'; end if;
  if p_confirm is distinct from st.frase then raise exception 'recuperação cancelada: a autorização não corresponde à situação atual. Consulte recovery_status' using errcode = 'GU006'; end if;
  if p_state is null then
    select x.state, x.schema_version, x.revision into v_state, v_version, v_source from grade_ufrj.state_history x where x.user_id = p_user and x.revision = p_history_revision order by x.id desc limit 1;
    if not found then raise exception 'recuperação cancelada: revisão % não está no histórico', p_history_revision using errcode = 'GU006'; end if;
    if exists (select 1 from grade_ufrj.state_history x where x.user_id = p_user and x.revision = p_history_revision and x.state <> v_state) then
      raise exception 'recuperação cancelada: o histórico tem conteúdos diferentes para a revisão %. Escolha um deles pela cópia independente', p_history_revision using errcode = 'GU006';
    end if;
  else
    v_state := p_state; v_source := p_state_revision; v_sha := encode(sha256(convert_to(p_state::text, 'UTF8')), 'hex');
    if p_state_sha256 is distinct from v_sha then
      raise exception 'recuperação cancelada: o conteúdo não é o da fonte escolhida (impressão digital ausente ou diferente)' using errcode = 'GU006';
    end if;
  end if;
  v_bad := grade_ufrj.state_problem(v_state, v_version);
  if v_bad is not null then raise exception 'recuperação cancelada: a fonte tem dados inválidos (%)', v_bad using errcode = 'GU002'; end if;
  if p_accept_loss is not true and (v_source is distinct from st.maior_revisao
     or not exists (select 1 from grade_ufrj.state_history x where x.user_id = p_user and x.revision = v_source and x.state = v_state)
     or exists (select 1 from grade_ufrj.state_history x where x.user_id = p_user and x.revision = v_source and x.state <> v_state)) then
    raise exception 'recuperação cancelada: a fonte (revisão %) não é comprovadamente a última conhecida (%). Exporte antes os dados de cada aparelho; para seguir assim mesmo, p_accept_loss => true', coalesce(v_source::text, 'desconhecida'), st.maior_revisao using errcode = 'GU006';
  end if;
  insert into grade_ufrj.ledger (user_id, max_revision) values (p_user, st.maior_revisao)
    on conflict (user_id) do update set max_revision = greatest(grade_ufrj.ledger.max_revision, excluded.max_revision);
  insert into grade_ufrj.write_permit (user_id, txid, changes) values (p_user, pg_current_xact_id(), jsonb_build_object('recover', st.proxima_revisao))
    on conflict (user_id) do update set txid = excluded.txid, changes = excluded.changes;
  insert into grade_ufrj.user_state (user_id, schema_version, state, revision, device_id, last_op)
    values (p_user, v_version, v_state, st.proxima_revisao, 'recuperacao', 'recuperacao-da-revisao-' || coalesce(v_source::text, 'desconhecida') || coalesce('-arquivo-' || left(v_sha, 12), ''));
  return st.proxima_revisao;
end $$;

-- ── RPC antiga: mesma assinatura, já não grava ──────────────────────────────
-- O app publicado mostra esta mensagem, mantém tudo no aparelho e não insiste; atualizado, envia pela RPC nova.
create or replace function grade_ufrj.save_state(p_owner_uid uuid, p_state jsonb, p_schema_version integer, p_base_revision bigint, p_device_id text default null)
returns table (revision bigint, conflict boolean)
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '42501'; end if;
  if p_owner_uid is distinct from auth.uid() then raise exception 'snapshot owner does not match the authenticated user' using errcode = '42501'; end if;
  raise exception 'Envio recusado para proteger seu histórico: esta versão do app está desatualizada. Suas alterações continuam neste aparelho. Feche e abra o app para atualizá-lo.' using errcode = 'GU010';
end $$;
drop function if exists grade_ufrj.save_state(jsonb, integer, bigint, text);
drop function if exists grade_ufrj.save_state_unbound(jsonb, integer, bigint, text);

-- função nova nasce executável por todos: revoga tudo e libera só as três portas
revoke all on all functions in schema grade_ufrj from public, anon, authenticated;
grant execute on function grade_ufrj.load_state(uuid), grade_ufrj.save_state(uuid, jsonb, integer, bigint, text),
  grade_ufrj.save_state_v2(uuid, jsonb, integer, bigint, text, text, jsonb) to authenticated;

-- ── autoconferência: qualquer divergência cancela a migration inteira ───────
do $$
declare v_bad text;
begin
  if exists (
    select 1 from _grade_antes a join (
      select 'estado' t, count(*) n, md5(coalesce(string_agg(md5(concat_ws('|', user_id, schema_version, state::text, revision, device_id, created_at, updated_at)), '' order by user_id), '')) h from grade_ufrj.user_state
      union all
      select 'historico', count(*), md5(coalesce(string_agg(md5(concat_ws('|', id, user_id, schema_version, state::text, revision, device_id, saved_at)), '' order by id), '')) from grade_ufrj.state_history
    ) d using (t) where a.n <> d.n or a.h <> d.h) then
    raise exception 'migration cancelada: o conteúdo gravado mudou';
  end if;
  select string_agg(f.oid::regprocedure::text, ', ') into v_bad from pg_proc f
   where f.pronamespace = 'grade_ufrj'::regnamespace
     and (has_function_privilege('anon', f.oid, 'execute')
       or (has_function_privilege('authenticated', f.oid, 'execute') and f.proname not in ('load_state', 'save_state', 'save_state_v2'))
       or (f.prosecdef and not coalesce(f.proconfig, '{}') @> array['search_path=""']));
  if v_bad is not null then raise exception 'migration cancelada: função exposta ou sem search_path fixo: %', v_bad; end if;
  select string_agg(c.relname || ':' || p, ', ') into v_bad from pg_class c cross join unnest(array['insert', 'update', 'delete', 'truncate']) p
   where c.relnamespace = 'grade_ufrj'::regnamespace and c.relkind = 'r' and (has_table_privilege('authenticated', c.oid, p) or has_table_privilege('anon', c.oid, p));
  if v_bad is not null then raise exception 'migration cancelada: escrita direta possível: %', v_bad; end if;
  if (select count(*) from pg_class c where c.relnamespace = 'grade_ufrj'::regnamespace and c.relkind = 'r' and not c.relrowsecurity) > 0 then
    raise exception 'migration cancelada: tabela sem RLS';
  end if;
end $$;
notify pgrst, 'reload schema'; -- a Data API só enxerga a função nova depois de reler o schema (entregue no commit)
commit;
