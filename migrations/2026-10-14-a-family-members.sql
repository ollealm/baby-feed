-- Lock down data access, step A of B (additive: the old app keeps working).
-- Run in the Supabase SQL editor BEFORE deploying the app that signs in anonymously.
-- Requires: Authentication -> Sign In / Providers -> "Allow anonymous sign-ins" enabled.
-- Every statement is idempotent.

-- Devices (anonymous auth users) that have entered a family's code.
create table if not exists family_members (
  family_id uuid not null references families(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (family_id, user_id)
);
create index if not exists family_members_user_id_idx on family_members(user_id);
alter table family_members enable row level security;
drop policy if exists "Members read own memberships" on family_members;
create policy "Members read own memberships" on family_members
  for select to authenticated using (user_id = (select auth.uid()));

-- Wrong-code attempts, to throttle guessing.
create table if not exists join_attempts (
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists join_attempts_user_id_idx on join_attempts(user_id, created_at);
alter table join_attempts enable row level security; -- no policies: only the functions below touch it

create or replace function public.is_family_member(fid uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.family_members
    where family_id = fid and user_id = (select auth.uid())
  );
$$;

-- Join a family by code. Returns the family as JSON, or null when the code is wrong.
-- Always returns exactly one row: PostgREST rolls back a single-object request that gets
-- zero rows, which would also undo the join_attempts insert.
create or replace function public.join_family(join_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  f public.families;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if (select count(*) from public.join_attempts
      where user_id = auth.uid() and created_at > now() - interval '1 hour') >= 10 then
    raise exception 'Too many attempts, try again later';
  end if;

  select * into f from public.families where code = lower(trim(join_code));
  if not found then
    insert into public.join_attempts (user_id) values (auth.uid());
    return null;
  end if;

  -- Bump created_at so the most recently joined family is the one the device opens.
  insert into public.family_members (family_id, user_id) values (f.id, auth.uid())
    on conflict (family_id, user_id) do update set created_at = now();
  return to_jsonb(f);
end;
$$;

-- Random 10-character family code (no look-alike characters).
create or replace function public.random_family_code()
returns text language sql volatile set search_path = '' as $$
  select string_agg(substr('abcdefghjkmnpqrstuvwxyz23456789', 1 + get_byte(b, i) % 31, 1), '')
  from extensions.gen_random_bytes(10) as b, generate_series(0, 9) as i;
$$;

create or replace function public.create_family(formula text)
returns setof public.families language plpgsql security definer set search_path = '' as $$
declare
  f public.families;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  insert into public.families (code, current_formula) values (public.random_family_code(), formula)
    returning * into f;
  insert into public.family_members (family_id, user_id) values (f.id, auth.uid());
  return next f;
end;
$$;

revoke execute on function public.is_family_member(uuid) from public, anon;
revoke execute on function public.join_family(text) from public, anon;
revoke execute on function public.create_family(text) from public, anon;
revoke execute on function public.random_family_code() from public, anon, authenticated;
grant execute on function public.is_family_member(uuid) to authenticated;
grant execute on function public.join_family(text) to authenticated;
grant execute on function public.create_family(text) to authenticated;

-- Member-only policies. Until step B drops the "Allow all" policies these change nothing,
-- since permissive policies are OR'ed together.
drop policy if exists "Members read family" on families;
create policy "Members read family" on families
  for select to authenticated using (public.is_family_member(id));
-- Members may change settings, but not id or code.
revoke update on families from anon, authenticated;
grant update (default_amount_ml, feeding_interval_minutes, feeding_span_minutes,
  day_break_hour, current_formula, chart_rolling_days) on families to authenticated;
drop policy if exists "Members update family" on families;
create policy "Members update family" on families
  for update to authenticated using (public.is_family_member(id)) with check (public.is_family_member(id));

drop policy if exists "Members manage feedings" on feedings;
create policy "Members manage feedings" on feedings
  for all to authenticated using (public.is_family_member(family_id)) with check (public.is_family_member(family_id));
drop policy if exists "Members manage sleep_events" on sleep_events;
create policy "Members manage sleep_events" on sleep_events
  for all to authenticated using (public.is_family_member(family_id)) with check (public.is_family_member(family_id));
drop policy if exists "Members manage sleep_excluded_days" on sleep_excluded_days;
create policy "Members manage sleep_excluded_days" on sleep_excluded_days
  for all to authenticated using (public.is_family_member(family_id)) with check (public.is_family_member(family_id));
