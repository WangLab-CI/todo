// Supabase client + shared data helpers.
// Same Supabase project as the lab paper portal: sign-in, the member allowlist
// and profiles are shared. To-do tables are defined in supabase/todo_schema.sql.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';

const cfg = window.PORTAL_CONFIG || {};
export const configured = !!cfg.SUPABASE_URL && !String(cfg.SUPABASE_URL).startsWith('__');
export const sb = configured ? createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY) : null;

export const state = { user: null, profile: null, profiles: new Map() };

export function check({ data, error, count }) {
  if (error) throw error;
  return count !== undefined && count !== null ? { data, count } : data;
}

export async function loadProfiles() {
  const rows = check(await sb.from('profiles').select('id,email,full_name,avatar_url,role,created_at').order('full_name'));
  state.profiles = new Map(rows.map((r) => [r.id, r]));
  return rows;
}

// Fetch all rows of a query in pages of 1000 (PostgREST default max).
export async function fetchAll(table, select, modify = (q) => q) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const rows = check(await modify(sb.from(table).select(select)).range(from, from + 999));
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

// Record a sign-in / visit / sign-out in the portal's admin-only access log
// (public.access_log, defined in the paper portal's schema.sql). The database
// fills in who, when, IP, country and browser. Never blocks the page.
export async function logAccess(event, site = 'todo') {
  try {
    const { error } = await sb.from('access_log').insert({ event, site });
    if (error) console.warn('Access log not written:', error.message);
  } catch (e) { console.warn('Access log not written:', e); }
}
