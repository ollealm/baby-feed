-- Lock down data access, step B of B.
-- Run AFTER the app from step A is deployed AND every device has opened it once
-- (that is when a device becomes a family member; after this step, it keeps access without the code).

-- 1. Until this step anyone could read every code and join any family. Check that every
--    membership is one of your own devices (one row per device that opened the app),
--    and delete any you don't recognise before continuing:
--      select f.current_formula, m.user_id, m.created_at
--      from family_members m join families f on f.id = m.family_id
--      order by f.id, m.created_at;
--      delete from family_members where user_id = '<unknown user id>';

-- 2. Only members may read or change a family's data. Families are created via create_family().
drop policy if exists "Allow all on families" on families;
drop policy if exists "Allow all on feedings" on feedings;
drop policy if exists "Allow all on sleep_events" on sleep_events;
drop policy if exists "Allow all on sleep_excluded_days" on sleep_excluded_days;

-- Members may change settings, but not id or code.
revoke update on families from anon, authenticated;
grant update (default_amount_ml, feeding_interval_minutes, feeding_span_minutes,
  day_break_hour, current_formula, chart_rolling_days) on families to authenticated;

-- 3. Every code was readable by anyone until now, so give every family a new 10-character code.
-- Find yours afterwards under Settings in the app.
update families set code = public.random_family_code();
