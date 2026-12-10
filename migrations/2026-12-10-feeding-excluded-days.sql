-- Days whose feedings weren't fully logged: they're left out of feeding statistics.
-- `day` is the local date the day starts on (per families.day_break_hour).
-- Days with no feedings at all are skipped automatically and need no row here.
create table if not exists feeding_excluded_days (
  family_id uuid not null references families(id) on delete cascade,
  day date not null,
  created_at timestamptz not null default now(),
  primary key (family_id, day)
);

alter table feeding_excluded_days enable row level security;

drop policy if exists "Members manage feeding_excluded_days" on feeding_excluded_days;
create policy "Members manage feeding_excluded_days" on feeding_excluded_days
  for all to authenticated using (public.is_family_member(family_id)) with check (public.is_family_member(family_id));

alter publication supabase_realtime add table feeding_excluded_days;
