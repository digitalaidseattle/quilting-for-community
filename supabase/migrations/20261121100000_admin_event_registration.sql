-- Staff-assisted event registration (QUIL-102).
--
-- An admin finds or creates a participant record (no login) and registers that
-- person for event sessions on their behalf. No payment: registrations are
-- confirmed right away. No waiver is collected here either; when none is on
-- file the participant signs a paper copy at class.
--
-- register_for_sessions is deliberately left untouched.

begin;

-- ---------------------------------------------------------------------------
-- Helper: raise unless p_profile_id may take a seat in p_session_id. Locks the
-- session row until the transaction ends, so the seat cannot be taken twice.
-- Anything not cancelled counts as taken.
-- ---------------------------------------------------------------------------

create or replace function public.assert_session_open_for(
  p_profile_id uuid,
  p_session_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session record;
  v_taken int;
begin
  select
    s.id,
    s.event_id,
    s.part,
    s.start_at,
    s.status,
    s.max_seats,
    e.status as event_status,
    e.max_seats as event_max_seats,
    e.volunteer_seat_count
  into v_session
  from public.event_sessions s
  join public.events e on e.id = s.event_id
  where s.id = p_session_id
  for update of s;

  if not found
    or v_session.status <> 'published'
    or v_session.event_status <> 'published'
    or v_session.start_at <= now() then
    raise exception 'This session is not open for registration.'
      using errcode = 'P0001', hint = 'SESSION_UNAVAILABLE';
  end if;

  if exists (
    select 1 from public.event_registrations r
    where r.session_id = v_session.id
      and r.profile_id = p_profile_id
      and r.status <> 'cancelled'
  ) then
    raise exception 'This participant is already registered for this session.'
      using errcode = 'P0001', hint = 'ALREADY_REGISTERED';
  end if;

  if exists (
    select 1
    from public.event_registrations r
    join public.event_sessions other on other.id = r.session_id
    where r.profile_id = p_profile_id
      and r.status <> 'cancelled'
      and other.event_id = v_session.event_id
      and other.part = v_session.part
      and other.id <> v_session.id
  ) then
    raise exception 'This participant is already registered for another session of this part.'
      using errcode = 'P0001', hint = 'PART_ALREADY_REGISTERED';
  end if;

  select count(*) into v_taken
  from public.event_registrations r
  where r.session_id = v_session.id
    and r.status <> 'cancelled'
    and r.registration_type = 'participant';

  if v_taken >= coalesce(v_session.max_seats, v_session.event_max_seats) - v_session.volunteer_seat_count then
    raise exception 'This session is full.'
      using errcode = 'P0001', hint = 'SESSION_FULL';
  end if;
end;
$$;

revoke execute on function public.assert_session_open_for(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- RPC: admin_search_participants. All matching rules live here.
-- Name, email and phone match as substrings; a phone-like query also matches
-- on digits alone. A match never prevents creating a new record.
-- ---------------------------------------------------------------------------

create or replace function public.admin_search_participants(p_query text)
returns table (
  id uuid,
  name text,
  first_name text,
  last_name text,
  email text,
  phone text,
  has_account boolean,
  waiver_on_file boolean
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_query text := trim(coalesce(p_query, ''));
  v_pattern text;
  v_digits text;
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'Only staff can search participants.'
      using errcode = '42501', hint = 'NOT_AUTHORIZED';
  end if;

  if v_query = '' then
    return;
  end if;

  -- treat the input literally: escape the LIKE wildcards
  v_pattern := '%' || replace(replace(replace(v_query, '\', '\\'), '%', '\%'), '_', '\_') || '%';

  -- only for queries made of phone characters, so "jane2" does not match every
  -- phone number containing a 2
  if v_query ~ '^[0-9 ()+.-]+$' then
    v_digits := regexp_replace(v_query, '[^0-9]', '', 'g');
    if length(v_digits) < 3 then
      v_digits := null;
    end if;
  end if;

  return query
  select
    p.id,
    public.profile_display_name(p),
    p.first_name,
    p.last_name,
    p.email,
    p.phone,
    p.auth_id is not null,
    p.waiver_accepted
  from public.profiles p
  where p.name ilike v_pattern
    or concat_ws(' ', p.first_name, p.last_name) ilike v_pattern
    or p.email ilike v_pattern
    or p.phone ilike v_pattern
    or regexp_replace(p.phone, '[^0-9]', '', 'g') like '%' || v_digits || '%'
  order by public.profile_display_name(p), p.created_at
  limit 20;
end;
$$;

revoke execute on function public.admin_search_participants(text) from public, anon;
grant execute on function public.admin_search_participants(text) to authenticated;

-- ---------------------------------------------------------------------------
-- RPC: admin_register_for_sessions
--
-- Registers an existing profile (p_profile_id) or a new login-less one
-- (p_new_person: {name, email?, phone?}) for each session. Errors carry a code
-- in HINT: NOT_AUTHORIZED, SESSION_REQUIRED, PARTICIPANT_REQUIRED,
-- PARTICIPANT_INFO_REQUIRED, PROFILE_NOT_FOUND, SESSION_UNAVAILABLE,
-- ALREADY_REGISTERED, PART_ALREADY_REGISTERED, SESSION_FULL
-- The whole call is one transaction: if any session fails, nothing is saved,
-- including a new profile.
-- ---------------------------------------------------------------------------

create or replace function public.admin_register_for_sessions(
  p_session_ids uuid[],
  p_profile_id uuid default null,
  p_new_person jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile_id uuid;
  v_name text;
  v_email text;
  v_phone text;
  v_first_name text;
  v_actor text := coalesce(auth.jwt()->>'email', auth.uid()::text);
  v_session_ids uuid[];
  v_session_id uuid;
  v_registration public.event_registrations%rowtype;
  v_result jsonb := '[]'::jsonb;
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'Only staff can register participants.'
      using errcode = '42501', hint = 'NOT_AUTHORIZED';
  end if;

  -- de-duplicate and sort so concurrent calls lock sessions in the same order
  select array_agg(distinct ids.id order by ids.id)
  into v_session_ids
  from unnest(coalesce(p_session_ids, '{}'::uuid[])) as ids(id);

  if v_session_ids is null then
    raise exception 'Choose at least one session.'
      using errcode = 'P0001', hint = 'SESSION_REQUIRED';
  end if;

  if (p_profile_id is null) = (p_new_person is null) then
    raise exception 'Choose an existing participant or enter a new one.'
      using errcode = 'P0001', hint = 'PARTICIPANT_REQUIRED';
  end if;

  if p_profile_id is not null then
    select p.id into v_profile_id from public.profiles p where p.id = p_profile_id;
    if not found then
      raise exception 'Participant not found.'
        using errcode = 'P0001', hint = 'PROFILE_NOT_FOUND';
    end if;
  else
    v_name := nullif(trim(coalesce(p_new_person->>'name', '')), '');
    v_email := nullif(lower(trim(coalesce(p_new_person->>'email', ''))), '');
    v_phone := nullif(trim(coalesce(p_new_person->>'phone', '')), '');

    if v_name is null or (v_email is null and v_phone is null) then
      raise exception 'Enter a name and an email address or phone number.'
        using errcode = 'P0001', hint = 'PARTICIPANT_INFO_REQUIRED';
    end if;

    v_first_name := split_part(v_name, ' ', 1);

    -- always a new record: names, emails and phones can all be shared
    insert into public.profiles (name, first_name, last_name, email, phone, created_by, updated_by)
    values (
      v_name,
      v_first_name,
      nullif(trim(substr(v_name, length(v_first_name) + 1)), ''),
      v_email,
      v_phone,
      v_actor,
      v_actor
    )
    returning profiles.id into v_profile_id;
  end if;

  foreach v_session_id in array v_session_ids loop
    perform public.assert_session_open_for(v_profile_id, v_session_id);

    -- created_by is set to the admin's email by the audit trigger
    insert into public.event_registrations (session_id, profile_id, registration_type, status)
    values (v_session_id, v_profile_id, 'participant', 'confirmed')
    returning * into v_registration;

    v_result := v_result || jsonb_build_array(jsonb_build_object(
      'id', v_registration.id,
      'session_id', v_registration.session_id,
      'manage_token', v_registration.manage_token,
      'status', v_registration.status
    ));
  end loop;

  return v_result;
end;
$$;

revoke execute on function public.admin_register_for_sessions(uuid[], uuid, jsonb) from public, anon;
grant execute on function public.admin_register_for_sessions(uuid[], uuid, jsonb) to authenticated;

commit;
