import { createClient } from '@supabase/supabase-js';
import { timingSafeEqual } from 'node:crypto';

export function serviceClient() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export function send(res, status, body) {
  res.status(status).setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
}

export function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  try { return JSON.parse(req.body || '{}'); } catch { return {}; }
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Resolve the caller from their access token and require an active admin. */
export async function requireAdmin(req, res, sb) {
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) { send(res, 401, { error: 'Please sign in again.' }); return null; }
  const { data, error } = await sb.auth.getUser(token);
  if (error || !data?.user) { send(res, 401, { error: 'Please sign in again.' }); return null; }
  const { data: me } = await sb.from('profiles').select('id, role, active').eq('id', data.user.id).single();
  if (!me || me.role !== 'admin' || !me.active) { send(res, 403, { error: 'Only admins can do this.' }); return null; }
  return me;
}
