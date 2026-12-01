-- Triggers on event_registrations queue rows in `notifications` in the same
-- transaction as the change, so every path that confirms or cancels a
-- registration (free registration, the Stripe webhook, admins) queues its email.
-- The send-notifications edge function claims queued rows, sends them through
-- Resend and records the outcome.
--
-- The function is started two ways:
--   * right away, by pg_net, when a confirmation or cancellation is queued.
--     pg_net sends the request after the transaction commits, never on rollback.
--   * every minute, by pg_cron, which also queues class reminders and retries
--     failed sends.
--
-- Both read the function's URL and a shared secret from Vault. Until a tier has
-- them, emails are queued but nothing is sent.

begin;

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  type text not null
    check (type in ('registration_confirmed', 'registration_cancelled', 'session_reminder')),
  channel text not null default 'email' check (channel in ('email')),
  profile_id uuid references public.profiles(id) on delete set null,
  -- copied when queued, so later profile edits don't change where an email went
  to_address text not null,
  event_id uuid references public.events(id) on delete set null,
  order_id uuid references public.orders(id) on delete set null,
  -- the registrations (one per part) the email is about
  registration_ids uuid[] not null,
  -- one email per key: a second insert with the same key does nothing
  dedupe_key text not null unique,
  status text not null default 'pending'
    check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts int not null default 0,
  claimed_at timestamptz,
  provider_message_id text,
  last_error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);

create index notifications_claimable_idx on public.notifications(created_at)
  where status in ('pending', 'failed', 'sending');
create index notifications_profile_id_idx on public.notifications(profile_id);

alter table public.notifications enable row level security;

-- Admins can read. Only the database's own functions and the service role
-- (the edge function) write.
revoke all on public.notifications from public, anon, authenticated;
grant select on public.notifications to authenticated;
grant select, insert, update, delete on public.notifications to service_role;

create policy notifications_admin_select on public.notifications
  for select to authenticated
  using (public.is_admin());

-- ---------------------------------------------------------------------------
-- Queueing
-- ---------------------------------------------------------------------------

-- One confirmation or cancellation per person per class per change. A class
-- registration is one row per part, and register_for_sessions inserts them one
-- at a time, so the parts changed in one transaction share a dedupe key and
-- are collected into one email. Registering again later (after a
-- cancellation) is a new transaction, so it gets its own email.
create or replace function public.queue_registration_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text;
  v_email text;
  v_event_id uuid;
begin
  if new.status = 'confirmed' and (tg_op = 'INSERT' or old.status <> 'confirmed') then
    v_type := 'registration_confirmed';
  elsif tg_op = 'UPDATE' and new.status = 'cancelled' and old.status = 'confirmed' then
    v_type := 'registration_cancelled';
  else
    return null;  -- pending holds, and holds that lapse, send nothing
  end if;

  select nullif(lower(trim(p.email)), '') into v_email
  from public.profiles p where p.id = new.profile_id;
  if v_email is null then
    return null;  -- phone-only guests get no email
  end if;

  select s.event_id into v_event_id
  from public.event_sessions s where s.id = new.session_id;

  insert into public.notifications
    (type, profile_id, to_address, event_id, order_id, registration_ids, dedupe_key)
  values (
    v_type, new.profile_id, v_email, v_event_id, new.order_id, array[new.id],
    v_type || ':' || new.profile_id || ':' || v_event_id || ':' || txid_current()
  )
  on conflict (dedupe_key) do update
    set registration_ids = public.notifications.registration_ids || excluded.registration_ids;

  return null;
end;
$$;

create trigger event_registrations_queue_notification
  after insert or update of status on public.event_registrations
  for each row execute function public.queue_registration_notification();

-- A reminder the day before each part, for people who registered before then.
-- Run every minute by cron. The dedupe key makes repeats do nothing.
create or replace function public.queue_session_reminders()
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.notifications
    (type, profile_id, to_address, event_id, order_id, registration_ids, dedupe_key)
  select
    'session_reminder',
    r.profile_id,
    lower(trim(p.email)),
    s.event_id,
    r.order_id,
    array[r.id],
    'session_reminder:' || r.profile_id || ':' || r.session_id
  from public.event_registrations r
  join public.event_sessions s on s.id = r.session_id
  join public.events e on e.id = s.event_id
  join public.profiles p on p.id = r.profile_id
  where r.status = 'confirmed'
    and s.status = 'published'
    and e.status = 'published'
    and s.start_at > now()
    and s.start_at <= now() + interval '24 hours'
    and r.created_at <= s.start_at - interval '24 hours'
    and nullif(trim(p.email), '') is not null
  on conflict (dedupe_key) do nothing;
$$;

-- ---------------------------------------------------------------------------
-- Sending
-- ---------------------------------------------------------------------------

-- Asks the send-notifications function to run. Does nothing until this tier's
-- Vault has 'notifications_function_url' and 'notifications_secret'.
create or replace function public.request_notification_send()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_url text;
  v_secret text;
begin
  select decrypted_secret into v_url
  from vault.decrypted_secrets where name = 'notifications_function_url';
  select decrypted_secret into v_secret
  from vault.decrypted_secrets where name = 'notifications_secret';
  if v_url is null or v_secret is null then
    return;
  end if;

  perform net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-notifications-secret', v_secret),
    timeout_milliseconds := 10000
  );
end;
$$;

-- Confirmations and cancellations are sent right away. Reminders wait for cron.
-- A row trigger on insert only: collecting another part into an existing
-- email (the on conflict update above) doesn't ask again.
create or replace function public.send_urgent_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.request_notification_send();
  return null;
end;
$$;

create trigger notifications_send_urgent
  after insert on public.notifications
  for each row
  when (new.type in ('registration_confirmed', 'registration_cancelled'))
  execute function public.send_urgent_notification();

-- What the email needs, so the edge function only renders and sends.
create or replace function public.notification_payload(n public.notifications)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', n.id,
    'type', n.type,
    'to', n.to_address,
    'name', (select public.profile_display_name(p) from public.profiles p where p.id = n.profile_id),
    'event_name', (select e.name from public.events e where e.id = n.event_id),
    'amount_paid', (select o.amount from public.orders o where o.id = n.order_id and o.status = 'paid'),
    -- any part's token manages the whole class registration
    'manage_token', (
      select r.manage_token from public.event_registrations r
      where r.id = n.registration_ids[1]
    ),
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object('part', s.part, 'start_at', s.start_at, 'end_at', s.end_at)
        order by s.start_at)
      from public.event_registrations r
      join public.event_sessions s on s.id = r.session_id
      where r.id = any(n.registration_ids)
    ), '[]'::jsonb)
  );
$$;

-- Claims up to p_limit emails for one run of the edge function. Rows another run
-- holds are skipped, so overlapping runs never send the same email. A row left
-- 'sending' for 10 minutes (the run crashed) is offered again; Resend's
-- idempotency key stops it being sent twice. Failed rows are retried up to 5
-- attempts in all.
create or replace function public.claim_notifications(p_limit int default 20)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  with picked as (
    select id from public.notifications
    where status = 'pending'
       or (status = 'failed' and attempts < 5)
       or (status = 'sending' and claimed_at < now() - interval '10 minutes')
    order by created_at
    limit p_limit
    for update skip locked
  ), claimed as (
    update public.notifications n
    set status = 'sending', attempts = n.attempts + 1, claimed_at = now()
    from picked
    where n.id = picked.id
    returning n.*
  )
  select coalesce(jsonb_agg(public.notification_payload(c) order by c.created_at), '[]'::jsonb)
  into v_result
  from claimed c;

  return v_result;
end;
$$;

-- Every minute: queue reminders, then start the function if anything is waiting.
create or replace function public.notifications_tick()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.queue_session_reminders();
  if exists (
    select 1 from public.notifications
    where status = 'pending'
       or (status = 'failed' and attempts < 5)
       or (status = 'sending' and claimed_at < now() - interval '10 minutes')
  ) then
    perform public.request_notification_send();
  end if;
end;
$$;

revoke execute on function public.queue_registration_notification() from public, anon, authenticated;
revoke execute on function public.queue_session_reminders() from public, anon, authenticated;
revoke execute on function public.request_notification_send() from public, anon, authenticated;
revoke execute on function public.send_urgent_notification() from public, anon, authenticated;
revoke execute on function public.notification_payload(public.notifications) from public, anon, authenticated;
revoke execute on function public.claim_notifications(int) from public, anon, authenticated;
revoke execute on function public.notifications_tick() from public, anon, authenticated;
grant execute on function public.claim_notifications(int) to service_role;
grant execute on function public.queue_session_reminders() to service_role;

select cron.schedule('notifications', '* * * * *', 'select public.notifications_tick()');

commit;
