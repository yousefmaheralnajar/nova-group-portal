-- Nova Group appointments — database schema for Supabase.
-- Safe to run more than once.

create extension if not exists pgcrypto;

-- ---------- profiles (one per login) ----------
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  email       text not null default '',
  full_name   text not null default '',
  phone       text not null default '',
  role        text not null default 'agent' check (role in ('agent','admin')),
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
-- pending = signed up and waiting for an admin to approve (added in v2; safe on existing projects)
alter table public.profiles add column if not exists pending boolean not null default false;

-- ---------- appointments ----------
create table if not exists public.appointments (
  id            uuid primary key default gen_random_uuid(),
  agent_id      uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  lead_name     text not null check (length(trim(lead_name)) >= 2),
  phone         text not null check (length(regexp_replace(phone,'\D','','g')) = 10),
  email         text not null check (email ~* '^[^\s@]+@[^\s@]+\.[^\s@]+$'),
  state         text not null,
  zip           text not null check (zip ~ '^\d{5}$'),
  address       text not null check (length(trim(address)) >= 6),
  appt_date     date not null,
  appt_time     time not null,
  campaign      text not null,
  appt_type     text not null check (appt_type in ('In-person','Virtual')),
  status        text not null default 'pending' check (status in ('pending','approved','rejected')),
  admin_comment text not null default '',
  reviewed_by   uuid references public.profiles(id) on delete set null,
  reviewed_at   timestamptz,
  rev           int not null default 1,
  resubmitted   boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists appointments_agent_idx on public.appointments(agent_id);
create index if not exists appointments_status_idx on public.appointments(status);

-- v3: call recording, transcript, AI quality check, appointment outcome (safe on existing projects)
alter table public.appointments add column if not exists recording_path text;      -- file in the private "recordings" bucket
alter table public.appointments add column if not exists recording_link text;      -- original link, if the agent pasted one
alter table public.appointments add column if not exists recording_seconds int;
alter table public.appointments add column if not exists transcript text not null default '';
alter table public.appointments add column if not exists transcript_chunks jsonb;
alter table public.appointments add column if not exists qa_status text not null default 'none';
alter table public.appointments add column if not exists qa_verdict text;
alter table public.appointments add column if not exists qa_score int;
alter table public.appointments add column if not exists qa_report jsonb;
alter table public.appointments add column if not exists qa_rev int;
alter table public.appointments add column if not exists qa_at timestamptz;
alter table public.appointments add column if not exists qa_error text;
alter table public.appointments add column if not exists decided_by text;           -- 'ai' or 'admin'
alter table public.appointments add column if not exists outcome text;              -- after the appointment happened
alter table public.appointments add column if not exists outcome_at timestamptz;
alter table public.appointments add column if not exists outcome_by uuid references public.profiles(id) on delete set null;
do $$ begin
  alter table public.appointments add constraint appointments_qa_status_chk check (qa_status in ('none','waiting','running','done','error','skipped'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.appointments add constraint appointments_qa_verdict_chk check (qa_verdict is null or qa_verdict in ('pass','fail'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.appointments add constraint appointments_decided_by_chk check (decided_by is null or decided_by in ('ai','admin'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.appointments add constraint appointments_outcome_chk check (outcome is null or outcome in ('showed','no_show','sold','cancelled'));
exception when duplicate_object then null; end $$;
create index if not exists appointments_date_idx on public.appointments(appt_date);

-- ---------- settings (one row, edited by admins) ----------
create table if not exists public.settings (
  id                int primary key default 1 check (id = 1),
  qa_enabled        boolean not null default true,
  require_recording boolean not null default true,
  qa_criteria       text not null default
'1. The lead clearly agreed to the appointment: they said yes to a specific date and time, and were not pressured, confused or misled.
2. The details in the submission match the call: the lead''s name, the appointment date and time, the address (for in-person appointments) and the appointment type (in-person or virtual).
3. The lead is qualified: they own the home or are the decision maker (or the decision maker will be there), and they showed real interest in the offer.',
  updated_at        timestamptz not null default now()
);
insert into public.settings (id) values (1) on conflict (id) do nothing;

-- ---------- helpers ----------
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from public.profiles where id = auth.uid() and role = 'admin' and active);
$$;

create or replace function public.is_active() returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from public.profiles where id = auth.uid() and active);
$$;

-- new login -> profile. Every new login starts as an agent WAITING FOR APPROVAL (not active),
-- however it was created. Admin-created accounts and the first admin are activated by the
-- server straight after creation; self sign-ups stay pending until an admin approves them.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles(id, email, full_name, phone, role, active, pending)
  values (new.id, coalesce(new.email,''), coalesce(new.raw_user_meta_data->>'full_name',''),
          coalesce(new.raw_user_meta_data->>'phone',''), 'agent', false, true)
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- non-admins may only change their own name and phone
create or replace function public.guard_profile() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    if new.role is distinct from old.role or new.active is distinct from old.active
       or new.pending is distinct from old.pending
       or new.email is distinct from old.email or new.id is distinct from old.id then
      raise exception 'Only admins can change roles or access';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists guard_profile on public.profiles;
create trigger guard_profile before update on public.profiles
  for each row execute function public.guard_profile();

-- appointment rules:
--  * agents create pending appointments for themselves only
--  * an agent editing their own appointment sends it back to pending (rev + 1) and to a new AI check
--  * only admins set status / comment / outcome, and a review never rewrites lead details or the call
--  * the AI check's results are written only by the portal's server (service role)
create or replace function public.guard_appointment() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  admin boolean := public.is_admin();
  me uuid := auth.uid();
  reviewing boolean;
begin
  if me is null then return new; end if;                     -- service role / SQL editor
  if new.recording_path is not null and split_part(new.recording_path, '/', 1) <> coalesce(
       case when tg_op = 'UPDATE' then old.agent_id::text end, me::text) then
    raise exception 'Recording must be your own upload';
  end if;
  if tg_op = 'INSERT' then
    new.agent_id := me;
    new.status := 'pending'; new.admin_comment := ''; new.reviewed_by := null; new.reviewed_at := null;
    new.rev := 1; new.resubmitted := false; new.created_at := now(); new.updated_at := now();
    new.qa_status := case when length(trim(coalesce(new.transcript, ''))) > 0 then 'waiting' else 'none' end;
    new.qa_verdict := null; new.qa_score := null; new.qa_report := null; new.qa_rev := null;
    new.qa_at := null; new.qa_error := null; new.decided_by := null;
    new.outcome := null; new.outcome_at := null; new.outcome_by := null;
    return new;
  end if;
  new.id := old.id; new.agent_id := old.agent_id; new.created_at := old.created_at;
  -- AI check results come only from the server
  new.qa_status := old.qa_status; new.qa_verdict := old.qa_verdict; new.qa_score := old.qa_score;
  new.qa_report := old.qa_report; new.qa_rev := old.qa_rev; new.qa_at := old.qa_at; new.qa_error := old.qa_error;
  new.decided_by := old.decided_by;
  reviewing := admin and (old.agent_id <> me
                          or new.status is distinct from old.status
                          or new.admin_comment is distinct from old.admin_comment
                          or new.outcome is distinct from old.outcome);
  if reviewing then
    new.lead_name := old.lead_name; new.phone := old.phone; new.email := old.email; new.state := old.state;
    new.zip := old.zip; new.address := old.address; new.appt_date := old.appt_date; new.appt_time := old.appt_time;
    new.campaign := old.campaign; new.appt_type := old.appt_type; new.rev := old.rev;
    new.resubmitted := old.resubmitted; new.updated_at := old.updated_at;
    new.recording_path := old.recording_path; new.recording_link := old.recording_link;
    new.recording_seconds := old.recording_seconds; new.transcript := old.transcript; new.transcript_chunks := old.transcript_chunks;
    if new.status is distinct from old.status or new.admin_comment is distinct from old.admin_comment then
      if new.status = 'rejected' and length(trim(new.admin_comment)) < 3 then
        raise exception 'A reason is required to disapprove';
      end if;
      if new.status = 'pending' then new.reviewed_by := null; new.reviewed_at := null; new.decided_by := null;
      else new.reviewed_by := me; new.reviewed_at := now(); new.decided_by := 'admin'; end if;
    else
      new.reviewed_by := old.reviewed_by; new.reviewed_at := old.reviewed_at;
    end if;
    if new.status <> 'approved' then new.outcome := null; end if;  -- outcomes only for approved appointments
    if new.outcome is distinct from old.outcome then
      new.outcome_at := case when new.outcome is null then null else now() end;
      new.outcome_by := case when new.outcome is null then null else me end;
    else
      new.outcome_at := old.outcome_at; new.outcome_by := old.outcome_by;
    end if;
    return new;
  end if;
  -- agent editing their own appointment
  if old.status = 'approved' then raise exception 'Approved appointments can''t be edited'; end if;
  new.status := 'pending'; new.reviewed_by := null; new.reviewed_at := null;
  new.admin_comment := old.admin_comment;                    -- last reason stays visible until re-reviewed
  new.resubmitted := old.status = 'rejected' or old.resubmitted;
  new.rev := old.rev + 1; new.updated_at := now();
  new.outcome := old.outcome; new.outcome_at := old.outcome_at; new.outcome_by := old.outcome_by;
  new.qa_status := case when length(trim(coalesce(new.transcript, ''))) > 0 then 'waiting' else 'none' end;
  new.qa_verdict := null; new.qa_score := null; new.qa_error := null; new.decided_by := null;
  return new;
end $$;
-- The AI check claims an appointment before it runs, so it runs once per submission.
-- Only the portal's server (service role) may call this.
create or replace function public.qa_claim(p_id uuid, p_rev int, p_force boolean, p_started timestamptz)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update public.appointments set qa_status = 'running', qa_at = p_started, qa_error = null
  where id = p_id and rev = p_rev
    and case when p_force then (qa_status <> 'running' or qa_at < now() - interval '5 minutes')
             else status = 'pending' and (qa_status = 'waiting' or (qa_status = 'running' and qa_at < now() - interval '5 minutes')) end;
  return found;
end $$;
revoke all on function public.qa_claim(uuid, int, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.qa_claim(uuid, int, boolean, timestamptz) to service_role;

drop trigger if exists guard_appointment on public.appointments;
create trigger guard_appointment before insert or update on public.appointments
  for each row execute function public.guard_appointment();

-- ---------- row level security ----------
alter table public.profiles enable row level security;
alter table public.appointments enable row level security;
alter table public.settings enable row level security;

drop policy if exists "profiles read" on public.profiles;
create policy "profiles read" on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_admin());
drop policy if exists "profiles update" on public.profiles;
create policy "profiles update" on public.profiles for update to authenticated
  using (id = auth.uid() or public.is_admin()) with check (id = auth.uid() or public.is_admin());

drop policy if exists "appts read" on public.appointments;
create policy "appts read" on public.appointments for select to authenticated
  using (public.is_active() and (agent_id = auth.uid() or public.is_admin()));
drop policy if exists "appts insert" on public.appointments;
create policy "appts insert" on public.appointments for insert to authenticated
  with check (public.is_active() and agent_id = auth.uid());
drop policy if exists "appts update" on public.appointments;
create policy "appts update" on public.appointments for update to authenticated
  using (public.is_active() and (agent_id = auth.uid() or public.is_admin()))
  with check (public.is_active() and (agent_id = auth.uid() or public.is_admin()));
drop policy if exists "settings read" on public.settings;
create policy "settings read" on public.settings for select to authenticated using (public.is_active());
drop policy if exists "settings update" on public.settings;
create policy "settings update" on public.settings for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists "appts delete" on public.appointments;
create policy "appts delete" on public.appointments for delete to authenticated
  using (public.is_admin());

-- Permissions are granted explicitly, so this also works on projects created with
-- "automatically expose new tables" turned off. service_role is only ever used by the
-- portal's server (account setup, sign-ups, the Team page) and bypasses row security.
grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on public.appointments to authenticated;
grant select, update on public.profiles to authenticated;
grant select, update on public.settings to authenticated;
grant all on public.appointments, public.profiles, public.settings to service_role;
grant execute on function public.is_admin(), public.is_active() to authenticated, service_role;
revoke all on public.appointments, public.profiles, public.settings from anon;

-- ---------- call recordings (private storage bucket) ----------
-- Agents upload into a folder named after their own id; admins can play everyone's.
do $$ begin
  if exists (select 1 from information_schema.tables where table_schema = 'storage' and table_name = 'buckets') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('recordings', 'recordings', false, 52428800,
            array['audio/mpeg','audio/mp3','audio/wav','audio/x-wav','audio/wave','audio/mp4','audio/x-m4a','audio/m4a','audio/aac','audio/ogg','audio/webm','audio/flac','audio/x-flac','video/mp4','video/webm'])
    on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
                                   allowed_mime_types = excluded.allowed_mime_types;
    drop policy if exists "recordings upload own" on storage.objects;
    create policy "recordings upload own" on storage.objects for insert to authenticated
      with check (bucket_id = 'recordings' and (storage.foldername(name))[1] = auth.uid()::text and public.is_active());
    drop policy if exists "recordings read" on storage.objects;
    create policy "recordings read" on storage.objects for select to authenticated
      using (bucket_id = 'recordings' and (((storage.foldername(name))[1] = auth.uid()::text and public.is_active()) or public.is_admin()));
    drop policy if exists "recordings delete admin" on storage.objects;
    create policy "recordings delete admin" on storage.objects for delete to authenticated
      using (bucket_id = 'recordings' and public.is_admin());
  end if;
end $$;

-- make the API see changes straight away
notify pgrst, 'reload schema';

-- live updates for the admin queue
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.appointments;
    exception when duplicate_object then null;
    end;
  end if;
end $$;
