// One-time creation of the first admin account.
// Works only while no admin exists AND the caller has the SETUP_TOKEN set in Vercel.
import { serviceClient, send, readBody, safeEqual, EMAIL_RE } from './_lib.js';

async function adminExists(sb) {
  const { count, error } = await sb.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'admin');
  if (error) throw error;
  return (count || 0) > 0;
}

export default async function handler(req, res) {
  const sb = serviceClient();
  if (!sb) return send(res, 500, { error: 'Server not configured' });
  try {
    if (req.method === 'GET') return send(res, 200, { needed: !(await adminExists(sb)) });
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });

    const b = readBody(req);
    if (!process.env.SETUP_TOKEN || !safeEqual(b.token, process.env.SETUP_TOKEN))
      return send(res, 403, { error: 'This setup link is not valid.' });
    if (await adminExists(sb)) return send(res, 409, { error: 'Setup is already done. Sign in instead.' });

    const email = String(b.email || '').trim().toLowerCase();
    const full_name = String(b.full_name || '').trim();
    const password = String(b.password || '');
    if (full_name.length < 2) return send(res, 400, { error: 'Enter your full name.' });
    if (!EMAIL_RE.test(email)) return send(res, 400, { error: 'Enter a valid email.' });
    if (password.length < 8) return send(res, 400, { error: 'Password must be at least 8 characters.' });

    const { data, error } = await sb.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name } });
    if (error) return send(res, 400, { error: error.message });
    const { error: pe } = await sb.from('profiles').upsert({ id: data.user.id, email, full_name, role: 'admin', active: true });
    if (pe) throw pe;
    return send(res, 201, { ok: true });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: 'Something went wrong. Try again.' });
  }
}
