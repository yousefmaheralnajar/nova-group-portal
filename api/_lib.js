import { createClient } from '@supabase/supabase-js';
import { timingSafeEqual } from 'node:crypto';

/* ---------------- settings from Vercel environment variables ----------------
 * Values are pasted by hand, so they are cleaned before use: surrounding quotes and
 * spaces are removed, a missing https:// is added, and a Supabase dashboard link is
 * turned into the project's API address. Each problem is described in plain words. */

const clean = v => String(v ?? '').trim().replace(/^['"`]+|['"`]+$/g, '').trim();

export function normalizeUrl(raw) {
  let s = clean(raw);
  if (!s) return { url: '', problem: 'SUPABASE_URL is missing. Add it in Vercel → Settings → Environment Variables (Supabase → Project Settings → API → Project URL).' };
  const dash = s.match(/supabase\.com\/dashboard\/project\/([a-z0-9]{10,40})/i);
  if (dash) return { url: `https://${dash[1].toLowerCase()}.supabase.co` };
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { u = null; }
  if (!u || !u.hostname.includes('.')) return { url: '', problem: 'SUPABASE_URL is not a valid address. It should look like https://abcdefghijklmnop.supabase.co' };
  return { url: u.origin };
}

/** 'public' (anon / publishable), 'secret' (service_role / secret), 'missing' or 'invalid'. */
export function keyKind(k) {
  if (!k) return 'missing';
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(k)) return 'public';
  if (/^sb_secret_[A-Za-z0-9_-]+$/.test(k)) return 'secret';
  const parts = k.split('.');
  if (parts.length === 3) {
    try {
      const p = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
      if (p.role === 'anon') return 'public';
      if (p.role === 'service_role') return 'secret';
    } catch { /* fall through */ }
  }
  return 'invalid';
}

const cleanKey = v => clean(v).replace(/\s+/g, '');

export function settings() {
  const { url, problem } = normalizeUrl(process.env.SUPABASE_URL);
  const anonKey = cleanKey(process.env.SUPABASE_ANON_KEY);
  const serviceKey = cleanKey(process.env.SUPABASE_SERVICE_ROLE_KEY);
  const setupToken = clean(process.env.SETUP_TOKEN);
  const pub = [], srv = [];
  if (problem) { pub.push(problem); srv.push(problem); }
  const ak = keyKind(anonKey), sk = keyKind(serviceKey);
  if (ak === 'missing') pub.push('SUPABASE_ANON_KEY is missing. Add the anon / publishable key from Supabase → Project Settings → API.');
  else if (ak === 'secret') pub.push('SUPABASE_ANON_KEY contains the secret service_role key. Put the anon / publishable key there instead (the two keys are swapped).');
  else if (ak === 'invalid') pub.push('SUPABASE_ANON_KEY doesn’t look like a Supabase key. Copy the anon / publishable key again.');
  if (sk === 'missing') srv.push('SUPABASE_SERVICE_ROLE_KEY is missing. Add the service_role / secret key from Supabase → Project Settings → API.');
  else if (sk === 'public') srv.push('SUPABASE_SERVICE_ROLE_KEY contains the public anon key. Put the service_role / secret key there instead (the two keys are swapped).');
  else if (sk === 'invalid') srv.push('SUPABASE_SERVICE_ROLE_KEY doesn’t look like a Supabase key. Copy the service_role / secret key again.');
  return { url, anonKey, serviceKey, setupToken, publicProblems: pub, serverProblems: srv };
}

/** Admin client, or null when settings are unusable (see settings().serverProblems). */
export function serviceClient() {
  const s = settings();
  if (s.serverProblems.length) return null;
  return createClient(s.url, s.serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** Turn a Supabase error into a sentence that says what to fix ('' when unknown). */
// Like explain(), but never hides the cause: unknown errors include Supabase's own message.
export function reason(err) {
  const known = explain(err);
  if (known) return known;
  const m = String(err?.message || err || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  return m ? `Something went wrong: ${m}` : 'Something went wrong. Try again.';
}

export function explain(err) {
  const m = String(err?.message || err || '');
  const code = String(err?.code || '');
  if (code === 'PGRST204' || code === '42703' || /column .* does not exist|Could not find the '.*' column/i.test(m))
    return 'The database needs the latest update. In Supabase open SQL Editor, paste all of the newest supabase/schema.sql and press Run.';
  if (code === '42501' || /permission denied for (table|schema|function)/i.test(m))
    return 'The database is missing permissions the portal needs. In Supabase open SQL Editor, paste all of the newest supabase/schema.sql and press Run.';
  if (/Database error (creating|saving|updating|deleting)/i.test(m))
    return 'The database rejected the new account. In Supabase open SQL Editor, paste all of the newest supabase/schema.sql and press Run, then try again.';
  if (code === 'PGRST205' || code === '42P01' || /does not exist|Could not find the table/i.test(m))
    return 'The database tables are missing. In Supabase open SQL Editor, paste all of supabase/schema.sql and press Run.';
  if (/Invalid API key|invalid.*jwt|JWSError|No API key/i.test(m))
    return 'Supabase rejected SUPABASE_SERVICE_ROLE_KEY. Copy the service_role / secret key again from Supabase → Project Settings → API, then redeploy.';
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|getaddrinfo|network/i.test(m))
    return 'The server can’t reach Supabase. Check SUPABASE_URL is your project’s address (https://….supabase.co) and that the project isn’t paused.';
  return '';
}

export function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

export function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  try { return JSON.parse(req.body || '{}'); } catch { return {}; }
}

export function safeEqual(a, b) {
  const x = Buffer.from(clean(a)), y = Buffer.from(clean(b));
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Resolve the caller from their access token and require an active admin. */
// Any signed-in, active (approved) account. Returns { id, role } or sends 401/403 and returns null.
export async function requireUser(req, res, sb) {
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) { send(res, 401, { error: 'Please sign in again.' }); return null; }
  const { data, error } = await sb.auth.getUser(token);
  if (error || !data?.user) { send(res, 401, { error: explain(error) || 'Please sign in again.' }); return null; }
  const { data: me, error: pe } = await sb.from('profiles').select('id, role, active').eq('id', data.user.id).single();
  if (pe && explain(pe)) { send(res, 500, { error: explain(pe) }); return null; }
  if (!me || !me.active) { send(res, 403, { error: 'Your account isn’t active.' }); return null; }
  return me;
}

export async function requireAdmin(req, res, sb) {
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) { send(res, 401, { error: 'Please sign in again.' }); return null; }
  const { data, error } = await sb.auth.getUser(token);
  if (error || !data?.user) { send(res, 401, { error: explain(error) || 'Please sign in again.' }); return null; }
  const { data: me, error: pe } = await sb.from('profiles').select('id, role, active').eq('id', data.user.id).single();
  if (pe && explain(pe)) { send(res, 500, { error: explain(pe) }); return null; }
  if (!me || me.role !== 'admin' || !me.active) { send(res, 403, { error: 'Only admins can do this.' }); return null; }
  return me;
}
