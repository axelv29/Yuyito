-- Yuyito · v0.2.0 · base de la nube (F1 y §6 del roadmap)
--
-- Cómo usarla: Supabase Dashboard → SQL Editor → New query → pegar todo este
-- archivo → Run. Es idempotente: se puede volver a correr sin romper nada.
--
-- Qué crea:
--   · public.user_state         un documento PersistedV10 por usuario
--   · public.user_state_backup  últimas copias antes de cada escritura
--   · public.devices            dispositivos conocidos de cada usuario
--   · RLS: cada usuario solo ve y toca sus propias filas
--   · RPC ensure_user_state()   crea (o reusa) la fila del usuario al entrar
--   · RPC register_device()     upsert del dispositivo actual
--   · RPC save_user_state()     escritura con compare-and-swap, guardia de
--                               versión, tope de 4 MB y respaldo previo
--
-- Las escrituras de user_state pasan solo por save_user_state(): no hay
-- políticas de insert/update/delete directas sobre la tabla para que ningún
-- cliente pueda saltearse la revisión ni la guardia de versión.

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------

create table if not exists public.user_state (
  user_id uuid primary key references auth.users (id) on delete cascade,
  state jsonb not null default '{}'::jsonb, -- PersistedV10 tal cual lo escribe partialize
  schema_version int not null default 0,    -- PERSIST_VERSION del cliente que escribió; 0 = fila reservada sin datos
  revision bigint not null default 1,
  updated_at timestamptz not null default now(),
  updated_by_device text,
  -- contrato del pomodoro (§9)
  active_owner text,
  active_heartbeat_at timestamptz,
  -- metadatos de fusión (§8)
  entity_meta jsonb not null default '{}'::jsonb,
  tombstones jsonb not null default '{}'::jsonb
);

create table if not exists public.user_state_backup (
  id bigserial primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  state jsonb not null,
  schema_version int not null,
  revision bigint not null,
  saved_at timestamptz not null default now()
);

create index if not exists user_state_backup_user_idx
  on public.user_state_backup (user_id, id desc);

create table if not exists public.devices (
  user_id uuid not null references auth.users (id) on delete cascade,
  device_id text not null,
  label text,
  last_seen_at timestamptz not null default now(),
  primary key (user_id, device_id)
);

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------

alter table public.user_state enable row level security;
alter table public.user_state_backup enable row level security;
alter table public.devices enable row level security;

-- user_state: solo lectura de la fila propia. Las escrituras van por RPC.
drop policy if exists "user_state_select_own" on public.user_state;
create policy "user_state_select_own"
  on public.user_state
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- user_state_backup: solo lectura de las copias propias. Las escribe la RPC.
drop policy if exists "user_state_backup_select_own" on public.user_state_backup;
create policy "user_state_backup_select_own"
  on public.user_state_backup
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- devices: CRUD completo sobre las filas propias.
drop policy if exists "devices_select_own" on public.devices;
create policy "devices_select_own"
  on public.devices
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "devices_insert_own" on public.devices;
create policy "devices_insert_own"
  on public.devices
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "devices_update_own" on public.devices;
create policy "devices_update_own"
  on public.devices
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "devices_delete_own" on public.devices;
create policy "devices_delete_own"
  on public.devices
  for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- ---------------------------------------------------------------------------
-- Permisos
-- ---------------------------------------------------------------------------

revoke all on public.user_state, public.user_state_backup, public.devices from anon, authenticated;

grant select on public.user_state to authenticated;
grant select on public.user_state_backup to authenticated;
grant select, insert, update, delete on public.devices to authenticated;

-- ---------------------------------------------------------------------------
-- RPC: ensure_user_state()
-- Crea la fila del usuario si no existe (schema_version 0 = sin datos aún) y
-- la reusa si ya existe. La llama el cliente al iniciar sesión con Google.
-- ---------------------------------------------------------------------------

create or replace function public.ensure_user_state()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  v_inserted int := 0;
  v_row public.user_state%rowtype;
begin
  if uid is null then
    return jsonb_build_object('outcome', 'unauthenticated');
  end if;

  insert into public.user_state (user_id)
  values (uid)
  on conflict (user_id) do nothing;

  get diagnostics v_inserted = row_count;

  select * into v_row from public.user_state where user_id = uid;

  return jsonb_build_object(
    'outcome', 'ready',
    'created', v_inserted > 0,
    'revision', v_row.revision,
    'schema_version', v_row.schema_version,
    'updated_at', v_row.updated_at
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: register_device(p_device_id, p_label)
-- Registra o actualiza el dispositivo actual del usuario.
-- ---------------------------------------------------------------------------

create or replace function public.register_device(
  p_device_id text,
  p_label text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  v_device_id text := left(trim(coalesce(p_device_id, '')), 100);
  v_label text := left(nullif(trim(coalesce(p_label, '')), ''), 100);
begin
  if uid is null then
    return jsonb_build_object('outcome', 'unauthenticated');
  end if;

  if v_device_id = '' then
    return jsonb_build_object('outcome', 'invalid_device');
  end if;

  insert into public.devices (user_id, device_id, label, last_seen_at)
  values (uid, v_device_id, v_label, now())
  on conflict (user_id, device_id) do update
    set label = coalesce(excluded.label, public.devices.label),
        last_seen_at = now();

  return jsonb_build_object('outcome', 'saved', 'device_id', v_device_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: save_user_state(...)
-- Compare-and-swap por revision + guardia de versión + tope de 4 MB +
-- respaldo de la versión anterior (se conservan las últimas 5).
--
-- Devuelve siempre un jsonb con "outcome":
--   saved            → revision nueva
--   conflict         → la revisión no coincide; incluye state/revision vigentes
--   version_too_old  → esta app es más vieja que lo guardado en la nube;
--                      incluye state/schema_version vigentes
--   too_large        → el documento supera el tope; no se escribió
--   missing          → no hay fila para el usuario (llamar antes a ensure_user_state)
--   invalid          → parámetros inválidos
--   unauthenticated  → sin sesión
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

  update public.user_state
  set state = p_state,
      schema_version = p_schema_version,
      revision = v_revision,
      updated_at = now(),
      updated_by_device = left(p_device_id, 100),
      entity_meta = coalesce(p_entity_meta, entity_meta),
      tombstones = coalesce(p_tombstones, tombstones)
  where user_id = uid;

  return jsonb_build_object(
    'outcome', 'saved',
    'revision', v_revision,
    'schema_version', p_schema_version
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Permisos de las RPC
-- ---------------------------------------------------------------------------

revoke all on function public.ensure_user_state() from public, anon;
revoke all on function public.register_device(text, text) from public, anon;
revoke all on function public.save_user_state(bigint, jsonb, int, text, jsonb, jsonb) from public, anon;

grant execute on function public.ensure_user_state() to authenticated;
grant execute on function public.register_device(text, text) to authenticated;
grant execute on function public.save_user_state(bigint, jsonb, int, text, jsonb, jsonb) to authenticated;

-- Pedirle a PostgREST que recargue el esquema para ver tablas y RPC nuevas.
notify pgrst, 'reload schema';
