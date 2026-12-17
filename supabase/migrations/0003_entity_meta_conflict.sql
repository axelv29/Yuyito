-- Yuyito · v0.2.0 · metadatos de fusión en la respuesta de conflicto (F5)
--
-- Cómo usarla: Supabase Dashboard → SQL Editor → New query → pegar todo este
-- archivo → Run. Es idempotente: se puede volver a correr sin romper nada.
-- Requiere haber aplicado antes 0001_cloud_foundation.sql y
-- 0002_pomodoro_owner.sql.
--
-- Qué agrega:
--   · save_user_state(...) con la misma firma que 0002. En las respuestas
--     'conflict' y 'version_too_old' devuelve además entity_meta y tombstones
--     de la fila vigente, para que la fusión por entidad (F5) pueda resolver
--     marcas de tiempo y lápidas sin una lectura extra ni una carrera entre
--     leer y fusionar.
--   · No cambia tablas ni la forma de PersistedV10.
--
-- Cliente compatible: si la función vieja (0002) sigue aplicada, la app
-- funciona igual; ante un conflicto sin metadatos usa el respaldo local.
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
      'state', v_row.state,
      'entity_meta', v_row.entity_meta,
      'tombstones', v_row.tombstones
    );
  end if;

  if p_expected_revision <> v_row.revision then
    return jsonb_build_object(
      'outcome', 'conflict',
      'revision', v_row.revision,
      'schema_version', v_row.schema_version,
      'state', v_row.state,
      'entity_meta', v_row.entity_meta,
      'tombstones', v_row.tombstones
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

revoke all on function public.save_user_state(bigint, jsonb, int, text, jsonb, jsonb) from public, anon;
grant execute on function public.save_user_state(bigint, jsonb, int, text, jsonb, jsonb) to authenticated;

notify pgrst, 'reload schema';
