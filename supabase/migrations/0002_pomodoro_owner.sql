-- Yuyito · v0.2.0 · dueño del pomodoro (F6 y §9 del roadmap)
--
-- Cómo usarla: Supabase Dashboard → SQL Editor → New query → pegar todo este
-- archivo → Run. Es idempotente: se puede volver a correr sin romper nada.
-- Requiere haber aplicado antes 0001_cloud_foundation.sql.
--
-- Qué agrega (no cambia la forma de PersistedV10):
--   · RPC get_pomodoro_contract()            lee el contrato propio y su frescura
--   · RPC claim_pomodoro_owner(...)          compare-and-swap sobre active_owner
--   · RPC heartbeat_pomodoro(p_device_id)    renueva el latido solo si sigue siendo dueño
--   · RPC release_pomodoro(p_device_id)      libera el contrato si es el dueño
--   · RPC abandon_pomodoro(...)              cierra un pomodoro vencido/sin dueño
--   · save_user_state(...) con la misma firma que 0001: si el estado nuevo deja
--     active en null y quien guarda es el dueño, limpia el contrato en la misma
--     escritura (evita dueños huérfanos sin pomodoro).
--
-- Frescura del contrato: el latido es fresco mientras tenga menos de 3 minutos,
-- calculado con now() del servidor; el cliente nunca compara relojes de máquinas
-- distintas. Permisos: solo authenticated ejecuta las RPC; security definer con
-- search_path = public y siempre sobre auth.uid().

-- Las columnas ya vienen en 0001; se aseguran por si la tabla es anterior.
alter table public.user_state add column if not exists active_owner text;
alter table public.user_state add column if not exists active_heartbeat_at timestamptz;

-- ---------------------------------------------------------------------------
-- Interno: ¿la fila tiene un pomodoro activo en state? y ¿el latido es fresco?
-- ---------------------------------------------------------------------------

create or replace function public.pomodoro_row_has_active(p_state jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_state is not null
    and jsonb_typeof(p_state) = 'object'
    and p_state -> 'active' is not null
    and jsonb_typeof(p_state -> 'active') <> 'null';
$$;

create or replace function public.pomodoro_heartbeat_is_fresh(p_heartbeat_at timestamptz)
returns boolean
language sql
stable
set search_path = public
as $$
  select p_heartbeat_at is not null
    and (now() - p_heartbeat_at) < interval '3 minutes';
$$;

-- ---------------------------------------------------------------------------
-- RPC: get_pomodoro_contract()
-- Devuelve solo datos del contrato del usuario autenticado: dueño actual,
-- etiqueta de su dispositivo (join con public.devices), si hay active en state,
-- si el latido está fresco (< 3 min según now() del servidor) y hora del server.
-- ---------------------------------------------------------------------------

create or replace function public.get_pomodoro_contract()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  v_row public.user_state%rowtype;
  v_has_active boolean;
  v_fresh boolean;
  v_label text;
begin
  if uid is null then
    return jsonb_build_object('outcome', 'unauthenticated');
  end if;

  select * into v_row from public.user_state where user_id = uid;

  if not found then
    return jsonb_build_object('outcome', 'missing');
  end if;

  v_has_active := public.pomodoro_row_has_active(v_row.state);
  v_fresh := v_has_active and public.pomodoro_heartbeat_is_fresh(v_row.active_heartbeat_at);

  if v_row.active_owner is not null then
    select nullif(trim(d.label), '') into v_label
    from public.devices d
    where d.user_id = uid and d.device_id = v_row.active_owner;
  end if;

  return jsonb_build_object(
    'outcome', 'ok',
    'active_owner', v_row.active_owner,
      'active_id', v_row.state->'active'->>'id',
    'owner_label', v_label,
    'has_active', v_has_active,
    'fresh', v_fresh,
    'heartbeat_at', v_row.active_heartbeat_at,
    'heartbeat_at_ms',
      case when v_row.active_heartbeat_at is null then null
        else floor(extract(epoch from v_row.active_heartbeat_at) * 1000)::bigint end,
    'server_now_ms', floor(extract(epoch from now()) * 1000)::bigint,
    'revision', v_row.revision,
    'schema_version', v_row.schema_version
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: claim_pomodoro_owner(p_device_id, p_expected_owner, p_new_active)
-- Compare-and-swap sobre active_owner:
--   · solo permite reclamar si la fila ya tiene un active en state o si el
--     llamador declara p_new_active = true (su próximo save_user_state sube
--     el active nuevo justo después);
--   · p_expected_owner (puede ser null) debe coincidir con el dueño actual
--     (is not distinct from); si otro reclamó antes devuelve 'lost' con el
--     dueño vigente;
--   · excepción acotada para filas sin active: un dueño viejo con latido
--     vencido (o con latido nulo) no bloquea el reclamo; con latido fresco
--     sigue ganando el CAS.
-- No modifica state ni revision: el estado lo sube save_user_state.
-- ---------------------------------------------------------------------------

create or replace function public.claim_pomodoro_owner(
  p_device_id text,
  p_expected_owner text default null,
  p_new_active boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  v_device text := left(trim(coalesce(p_device_id, '')), 100);
  v_expected text := nullif(trim(coalesce(p_expected_owner, '')), '');
  v_row public.user_state%rowtype;
  v_has_active boolean;
  v_fresh boolean;
  v_matches boolean;
  v_label text;
begin
  if uid is null then
    return jsonb_build_object('outcome', 'unauthenticated');
  end if;

  if v_device = '' then
    return jsonb_build_object('outcome', 'invalid', 'reason', 'device_id');
  end if;

  select * into v_row
  from public.user_state
  where user_id = uid
  for update;

  if not found then
    return jsonb_build_object('outcome', 'missing');
  end if;

  v_has_active := public.pomodoro_row_has_active(v_row.state);

  if not v_has_active and not coalesce(p_new_active, false) then
    return jsonb_build_object('outcome', 'no_active');
  end if;

  v_fresh := public.pomodoro_heartbeat_is_fresh(v_row.active_heartbeat_at);
  v_matches := v_row.active_owner is not distinct from v_expected;

  -- El mismo dispositivo ya es dueño: reclamar de nuevo es idempotente.
  if not v_matches and v_row.active_owner = v_device then
    v_matches := true;
  end if;

  -- Sin active en state, un contrato viejo y vencido no impide reclamar; el
  -- mismo dispositivo puede reintentar su propio reclamo (idempotente).
  if not v_matches and not v_has_active then
    if v_row.active_owner = v_device
       or v_row.active_owner is null
       or v_row.active_heartbeat_at is null
       or not public.pomodoro_heartbeat_is_fresh(v_row.active_heartbeat_at) then
      v_matches := true;
    end if;
  end if;

  if not v_matches then
    select nullif(trim(d.label), '') into v_label
    from public.devices d
    where d.user_id = uid and d.device_id = v_row.active_owner;

    return jsonb_build_object(
      'outcome', 'lost',
      'active_owner', v_row.active_owner,
      'active_id', v_row.state->'active'->>'id',
      'owner_label', v_label,
      'has_active', v_has_active,
      'fresh', v_fresh,
      'heartbeat_at',
        case when v_row.active_heartbeat_at is null then null
          else to_jsonb(v_row.active_heartbeat_at) #>> '{}' end,
      'heartbeat_at_ms',
        case when v_row.active_heartbeat_at is null then null
          else floor(extract(epoch from v_row.active_heartbeat_at) * 1000)::bigint end,
      'server_now_ms', floor(extract(epoch from now()) * 1000)::bigint
    );
  end if;

  update public.user_state
  set active_owner = v_device,
      active_heartbeat_at = now()
  where user_id = uid;

  select nullif(trim(d.label), '') into v_label
  from public.devices d
  where d.user_id = uid and d.device_id = v_device;

  return jsonb_build_object(
    'outcome', 'claimed',
    'active_owner', v_device,
    'active_id', v_row.state->'active'->>'id',
    'owner_label', v_label,
    'has_active', v_has_active,
    'fresh', true,
    'heartbeat_at', to_jsonb(now()) #>> '{}',
    'heartbeat_at_ms', floor(extract(epoch from now()) * 1000)::bigint,
    'server_now_ms', floor(extract(epoch from now()) * 1000)::bigint
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: heartbeat_pomodoro(p_device_id)
-- Renueva active_heartbeat_at = now() solo si active_owner es el dispositivo
-- y hay active en state. Si otro dispositivo es dueño devuelve 'lost' con el
-- dueño actual; si no hay active devuelve 'inactive'.
-- ---------------------------------------------------------------------------

create or replace function public.heartbeat_pomodoro(p_device_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  v_device text := left(trim(coalesce(p_device_id, '')), 100);
  v_row public.user_state%rowtype;
  v_has_active boolean;
  v_fresh boolean;
  v_label text;
begin
  if uid is null then
    return jsonb_build_object('outcome', 'unauthenticated');
  end if;

  if v_device = '' then
    return jsonb_build_object('outcome', 'invalid', 'reason', 'device_id');
  end if;

  select * into v_row
  from public.user_state
  where user_id = uid
  for update;

  if not found then
    return jsonb_build_object('outcome', 'missing');
  end if;

  v_has_active := public.pomodoro_row_has_active(v_row.state);
  v_fresh := public.pomodoro_heartbeat_is_fresh(v_row.active_heartbeat_at);

  if not v_has_active then
    return jsonb_build_object(
      'outcome', 'inactive',
      'active_owner', v_row.active_owner,
      'active_id', v_row.state->'active'->>'id',
      'has_active', false,
      'fresh', false,
      'server_now_ms', floor(extract(epoch from now()) * 1000)::bigint
    );
  end if;

  if v_row.active_owner is distinct from v_device then
    select nullif(trim(d.label), '') into v_label
    from public.devices d
    where d.user_id = uid and d.device_id = v_row.active_owner;

    return jsonb_build_object(
      'outcome', 'lost',
      'active_owner', v_row.active_owner,
      'active_id', v_row.state->'active'->>'id',
      'owner_label', v_label,
      'has_active', true,
      'fresh', v_fresh,
      'heartbeat_at', to_jsonb(v_row.active_heartbeat_at) #>> '{}',
      'heartbeat_at_ms',
        case when v_row.active_heartbeat_at is null then null
          else floor(extract(epoch from v_row.active_heartbeat_at) * 1000)::bigint end,
      'server_now_ms', floor(extract(epoch from now()) * 1000)::bigint
    );
  end if;

  update public.user_state
  set active_heartbeat_at = now()
  where user_id = uid;

  select nullif(trim(d.label), '') into v_label
  from public.devices d
  where d.user_id = uid and d.device_id = v_device;

  return jsonb_build_object(
    'outcome', 'ok',
    'active_owner', v_device,
    'active_id', v_row.state->'active'->>'id',
    'owner_label', v_label,
    'has_active', true,
    'fresh', true,
    'heartbeat_at', to_jsonb(now()) #>> '{}',
    'heartbeat_at_ms', floor(extract(epoch from now()) * 1000)::bigint,
    'server_now_ms', floor(extract(epoch from now()) * 1000)::bigint
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: release_pomodoro(p_device_id)
-- Libera el contrato (active_owner y active_heartbeat_at en null) solo si el
-- dispositivo es el dueño vigente. Si es otro, devuelve 'not_owner' sin tocar.
-- ---------------------------------------------------------------------------

create or replace function public.release_pomodoro(p_device_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  v_device text := left(trim(coalesce(p_device_id, '')), 100);
  v_row public.user_state%rowtype;
  v_label text;
begin
  if uid is null then
    return jsonb_build_object('outcome', 'unauthenticated');
  end if;

  if v_device = '' then
    return jsonb_build_object('outcome', 'invalid', 'reason', 'device_id');
  end if;

  select * into v_row
  from public.user_state
  where user_id = uid
  for update;

  if not found then
    return jsonb_build_object('outcome', 'missing');
  end if;

  if v_row.active_owner is distinct from v_device then
    select nullif(trim(d.label), '') into v_label
    from public.devices d
    where d.user_id = uid and d.device_id = v_row.active_owner;

    return jsonb_build_object(
      'outcome', 'not_owner',
      'active_owner', v_row.active_owner,
      'active_id', v_row.state->'active'->>'id',
      'owner_label', v_label,
      'has_active', public.pomodoro_row_has_active(v_row.state),
      'fresh', public.pomodoro_row_has_active(v_row.state)
        and public.pomodoro_heartbeat_is_fresh(v_row.active_heartbeat_at),
      'heartbeat_at', to_jsonb(v_row.active_heartbeat_at) #>> '{}',
      'heartbeat_at_ms',
        case when v_row.active_heartbeat_at is null then null
          else floor(extract(epoch from v_row.active_heartbeat_at) * 1000)::bigint end,
      'revision', v_row.revision,
      'schema_version', v_row.schema_version,
      'server_now_ms', floor(extract(epoch from now()) * 1000)::bigint
    );
  end if;

  update public.user_state
  set active_owner = null,
      active_heartbeat_at = null
  where user_id = uid;

  return jsonb_build_object(
    'outcome', 'released',
    'server_now_ms', floor(extract(epoch from now()) * 1000)::bigint
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: abandon_pomodoro(p_device_id, p_expected_owner)
-- Cierra el active directamente en state (active = null), sin tocar árboles,
-- sesiones ni planes, y limpia el contrato. Solo permitido si:
--   · el CAS sobre el dueño coincide con p_expected_owner, y
--   · el contrato no es de otro dispositivo con latido fresco.
-- Así un seguidor puede abandonar un pomodoro vencido/sin dueño sin registrar
-- nada propio y sin doble cierre. Guarda respaldo remoto previo y bumpa revisión.
-- ---------------------------------------------------------------------------

create or replace function public.abandon_pomodoro(
  p_device_id text,
  p_expected_owner text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  v_device text := left(trim(coalesce(p_device_id, '')), 100);
  v_expected text := nullif(trim(coalesce(p_expected_owner, '')), '');
  v_row public.user_state%rowtype;
  v_has_active boolean;
  v_fresh boolean;
  v_matches boolean;
  v_label text;
  v_revision bigint;
  v_state jsonb;
begin
  if uid is null then
    return jsonb_build_object('outcome', 'unauthenticated');
  end if;

  if v_device = '' then
    return jsonb_build_object('outcome', 'invalid', 'reason', 'device_id');
  end if;

  select * into v_row
  from public.user_state
  where user_id = uid
  for update;

  if not found then
    return jsonb_build_object('outcome', 'missing');
  end if;

  v_has_active := public.pomodoro_row_has_active(v_row.state);

  if not v_has_active then
    return jsonb_build_object(
      'outcome', 'inactive',
      'revision', v_row.revision,
      'active_owner', v_row.active_owner,
      'active_id', v_row.state->'active'->>'id',
      'server_now_ms', floor(extract(epoch from now()) * 1000)::bigint
    );
  end if;

  v_fresh := public.pomodoro_heartbeat_is_fresh(v_row.active_heartbeat_at);
  v_matches := v_row.active_owner is not distinct from v_expected;

  if not v_matches then
    select nullif(trim(d.label), '') into v_label
    from public.devices d
    where d.user_id = uid and d.device_id = v_row.active_owner;

    return jsonb_build_object(
      'outcome', 'lost',
      'active_owner', v_row.active_owner,
      'active_id', v_row.state->'active'->>'id',
      'owner_label', v_label,
      'fresh', v_fresh,
      'revision', v_row.revision,
      'server_now_ms', floor(extract(epoch from now()) * 1000)::bigint
    );
  end if;

  if v_row.active_owner is not null
     and v_row.active_owner <> v_device
     and v_fresh then
    select nullif(trim(d.label), '') into v_label
    from public.devices d
    where d.user_id = uid and d.device_id = v_row.active_owner;

    return jsonb_build_object(
      'outcome', 'fresh',
      'active_owner', v_row.active_owner,
      'active_id', v_row.state->'active'->>'id',
      'owner_label', v_label,
      'fresh', true,
      'revision', v_row.revision,
      'server_now_ms', floor(extract(epoch from now()) * 1000)::bigint
    );
  end if;

  if v_row.schema_version > 0 then
    insert into public.user_state_backup (user_id, state, schema_version, revision)
    values (uid, v_row.state, v_row.schema_version, v_row.revision);

    delete from public.user_state_backup
    where user_id = uid
      and id not in (
        select id
        from public.user_state_backup
        where user_id = uid
        order by id desc
        limit 5
      );
  end if;

  v_revision := v_row.revision + 1;
  v_state := jsonb_set(v_row.state, '{active}', 'null'::jsonb, true);

  update public.user_state
  set state = v_state,
      revision = v_revision,
      updated_at = now(),
      updated_by_device = v_device,
      active_owner = null,
      active_heartbeat_at = null
  where user_id = uid;

  return jsonb_build_object(
    'outcome', 'abandoned',
    'revision', v_revision,
    'state', v_state,
    'schema_version', v_row.schema_version,
    'server_now_ms', floor(extract(epoch from now()) * 1000)::bigint
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- save_user_state(...) — misma firma que 0001.
-- Único cambio: si el estado nuevo deja active en null y quien guarda es el
-- dueño vigente (p_device_id = active_owner), limpia active_owner y
-- active_heartbeat_at en la misma escritura. Así terminar/abandonar libera el
-- contrato aunque release_pomodoro() no llegue (sin red o pestaña cerrada).
-- ---------------------------------------------------------------------------

create or replace function public.save_user_state(
  p_expected_revision bigint,
  p_state jsonb,
  p_schema_version int,
  p_device_id text default null,
  p_entity_meta jsonb default null,
  p_tombstones jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  v_bytes int;
  v_row public.user_state%rowtype;
  v_revision bigint;
  v_device text := nullif(left(trim(coalesce(p_device_id, '')), 100), '');
  v_state_has_active boolean;
  v_owner_label text;
begin
  if uid is null then
    return jsonb_build_object('outcome', 'unauthenticated');
  end if;

  if p_state is null or jsonb_typeof(p_state) <> 'object' then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  if p_schema_version is null or p_schema_version < 1 then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  if p_expected_revision is null or p_expected_revision < 1 then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  v_bytes := octet_length(p_state::text);
  if v_bytes > 4 * 1024 * 1024 then
    return jsonb_build_object(
      'outcome', 'too_large',
      'bytes', v_bytes,
      'limit', 4 * 1024 * 1024
    );
  end if;

  select * into v_row
  from public.user_state
  where user_id = uid
  for update;

  if not found then
    return jsonb_build_object('outcome', 'missing');
  end if;

  if p_schema_version < v_row.schema_version then
    return jsonb_build_object(
      'outcome', 'version_too_old',
      'revision', v_row.revision,
      'schema_version', v_row.schema_version,
      'state', v_row.state
    );
  end if;

  if p_expected_revision <> v_row.revision then
    return jsonb_build_object(
      'outcome', 'conflict',
      'revision', v_row.revision,
      'schema_version', v_row.schema_version,
      'state', v_row.state
    );
  end if;

  -- F6: un dispositivo que no es dueno no puede cambiar, borrar ni reemplazar
  -- el active ajeno. Si el active es exactamente el mismo que ya esta en la
  -- fila (por ejemplo un seguidor subiendo otros datos) se permite y el dueno
  -- no cambia; si intenta subir otro active o dejarlo en null se rechaza con
  -- el contrato vigente.
  v_state_has_active := public.pomodoro_row_has_active(p_state);

  if v_row.active_owner is not null
     and v_row.active_owner is distinct from v_device
     and public.pomodoro_row_has_active(v_row.state)
     and (
       not v_state_has_active
       or (v_row.state->'active') is distinct from (p_state->'active')
     ) then
    select nullif(trim(d.label), '') into v_owner_label
    from public.devices d
    where d.user_id = uid and d.device_id = v_row.active_owner;

    return jsonb_build_object(
      'outcome', 'owner_lost',
      'active_owner', v_row.active_owner,
      'active_id', v_row.state->'active'->>'id',
      'owner_label', v_owner_label,
      'has_active', true,
      'fresh', public.pomodoro_heartbeat_is_fresh(v_row.active_heartbeat_at),
      'heartbeat_at', to_jsonb(v_row.active_heartbeat_at) #>> '{}',
      'heartbeat_at_ms',
        case when v_row.active_heartbeat_at is null then null
          else floor(extract(epoch from v_row.active_heartbeat_at) * 1000)::bigint end,
      'server_now_ms', floor(extract(epoch from now()) * 1000)::bigint,
      'revision', v_row.revision,
      'schema_version', v_row.schema_version
    );
  end if;

  -- Respaldo de la versión que se va a reemplazar (solo si ya tenía datos).
  if v_row.schema_version > 0 then
    insert into public.user_state_backup (user_id, state, schema_version, revision)
    values (uid, v_row.state, v_row.schema_version, v_row.revision);

    delete from public.user_state_backup
    where user_id = uid
      and id not in (
        select id
        from public.user_state_backup
        where user_id = uid
        order by id desc
        limit 5
      );
  end if;

  v_revision := v_row.revision + 1;
  v_state_has_active := public.pomodoro_row_has_active(p_state);

  update public.user_state
  set state = p_state,
      schema_version = p_schema_version,
      revision = v_revision,
      updated_at = now(),
      updated_by_device = v_device,
      entity_meta = coalesce(p_entity_meta, entity_meta),
      tombstones = coalesce(p_tombstones, tombstones),
      active_owner = case
        when not v_state_has_active
             and v_device is not null
             and active_owner = v_device
        then null
        else active_owner
      end,
      active_heartbeat_at = case
        when not v_state_has_active
             and v_device is not null
             and active_owner = v_device
        then null
        else active_heartbeat_at
      end
  where user_id = uid;

  return jsonb_build_object(
    'outcome', 'saved',
    'revision', v_revision,
    'schema_version', p_schema_version
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Permisos de las RPC: solo authenticated; nada para anon ni public.
-- ---------------------------------------------------------------------------

revoke all on function public.pomodoro_row_has_active(jsonb) from public, anon, authenticated;
revoke all on function public.pomodoro_heartbeat_is_fresh(timestamptz) from public, anon, authenticated;
revoke all on function public.get_pomodoro_contract() from public, anon;
revoke all on function public.claim_pomodoro_owner(text, text, boolean) from public, anon;
revoke all on function public.heartbeat_pomodoro(text) from public, anon;
revoke all on function public.release_pomodoro(text) from public, anon;
revoke all on function public.abandon_pomodoro(text, text) from public, anon;
revoke all on function public.save_user_state(bigint, jsonb, int, text, jsonb, jsonb) from public, anon;

grant execute on function public.get_pomodoro_contract() to authenticated;
grant execute on function public.claim_pomodoro_owner(text, text, boolean) to authenticated;
grant execute on function public.heartbeat_pomodoro(text) to authenticated;
grant execute on function public.release_pomodoro(text) to authenticated;
grant execute on function public.abandon_pomodoro(text, text) to authenticated;
grant execute on function public.save_user_state(bigint, jsonb, int, text, jsonb, jsonb) to authenticated;

-- Pedirle a PostgREST que recargue el esquema para ver las RPC nuevas.
notify pgrst, 'reload schema';
