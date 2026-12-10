// Dump every table to backups/<date>/<table>.json (gitignored).
// Usage: npm run backup [-- <label>]
// Reads NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from .env.local.
// The service role key bypasses row level security; the anon key only sees rows its session may read.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local');
  process.exit(1);
}

// Table -> a unique sort order, so paging never skips or repeats rows.
const TABLES = {
  families: 'id',
  family_members: 'family_id,user_id',
  feedings: 'id',
  sleep_events: 'id',
  sleep_excluded_days: 'family_id,day',
  feeding_excluded_days: 'family_id,day',
};
const PAGE = 1000;

async function dump(table, order) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const res = await fetch(`${url}/rest/v1/${table}?select=*&order=${order}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}`, Range: `${from}-${from + PAGE - 1}` },
    });
    if (res.status === 404) return null; // table doesn't exist (yet)
    if (!res.ok) throw new Error(`${table}: ${res.status} ${await res.text()}`);
    const page = await res.json();
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

const label = process.argv[2];
const stamp = new Date().toISOString().slice(0, 10);
const dir = join('backups', label ? `${stamp}-${label}` : stamp);
mkdirSync(dir, { recursive: true });

for (const [table, order] of Object.entries(TABLES)) {
  const rows = await dump(table, order);
  if (rows === null) { console.log(`${table}: skipped (no table)`); continue; }
  writeFileSync(join(dir, `${table}.json`), JSON.stringify(rows, null, 2));
  console.log(`${table}: ${rows.length} rows`);
}
console.log(`Saved to ${dir}`);
