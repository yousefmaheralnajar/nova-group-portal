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
--  * an agent editing their own appointment sends it back to pending (rev + 1)
--  * only admins set status / comment, and a review never rewrites lead details
create or replace function public.guard_appointment() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  admin boolean := public.is_admin();
  reviewing boolean;
begin
  if auth.uid() is null then return new; end if;            -- service role / SQL editor
  if tg_op = 'INSERT' then
    new.agent_id := auth.uid();
    new.status := 'pending'; new.admin_comment := ''; new.reviewed_by := null; new.reviewed_at := null;
    new.rev := 1; new.resubmitted := false; new.created_at := now(); new.updated_at := now();
    return new;
  end if;
  new.id := old.id; new.agent_id := old.agent_id; new.created_at := old.created_at;
  reviewing := admin and (old.agent_id <> auth.uid()
                          or new.status is distinct from old.status
                          or new.admin_comment is distinct from old.admin_comment);
  if reviewing then
    new.lead_name := old.lead_name; new.phone := old.phone; new.email := old.email; new.state := old.state;
    new.zip := old.zip; new.address := old.address; new.appt_date := old.appt_date; new.appt_time := old.appt_time;
    new.campaign := old.campaign; new.appt_type := old.appt_type; new.rev := old.rev;
    new.resubmitted := old.resubmitted; new.updated_at := old.updated_at;
    if new.status = 'rejected' and length(trim(new.admin_comment)) < 3 then
      raise exception 'A reason is required to disapprove';
    end if;
    if new.status = 'pending' then new.reviewed_by := null; new.reviewed_at := null;
    else new.reviewed_by := auth.uid(); new.reviewed_at := now(); end if;
    return new;
  end if;
  -- agent editing their own appointment
  if old.status = 'approved' then raise exception 'Approved appointments can''t be edited'; end if;
  new.status := 'pending'; new.reviewed_by := null; new.reviewed_at := null;
  new.admin_comment := old.admin_comment;                    -- last reason stays visible until re-reviewed
  new.resubmitted := old.status = 'rejected' or old.resubmitted;
  new.rev := old.rev + 1; new.updated_at := now();
  return new;
end $$;
drop trigger if exists guard_appointment on public.appointments;
create trigger guard_appointment before insert or update on public.appointments
  for each row execute function public.guard_appointment();

-- ---------- row level security ----------
alter table public.profiles enable row level security;
alter table public.appointments enable row level security;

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
drop policy if exists "appts delete" on public.appointments;
create policy "appts delete" on public.appointments for delete to authenticated
  using (public.is_admin());

-- Permissions are granted explicitly, so this also works on projects created with
-- "automatically expose new tables" turned off. service_role is only ever used by the
-- portal's server (account setup, sign-ups, the Team page) and bypasses row security.
grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on public.appointments to authenticated;
grant select, update on public.profiles to authenticated;
grant all on public.appointments, public.profiles to service_role;
grant execute on function public.is_admin(), public.is_active() to authenticated, service_role;
revoke all on public.appointments, public.profiles from anon;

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
