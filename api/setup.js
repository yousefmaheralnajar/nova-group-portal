// One-time creation of the first admin account.
// Works only while no admin exists AND the caller has the SETUP_TOKEN set in Vercel.
//
// GET /api/setup?token=…  → { needed, tokenSet, tokenOk, problems[] }
//   needed:   true when no admin account exists yet (null if the database can't be checked)
//   tokenOk:  the token in the link matches SETUP_TOKEN (never echoes the token)
//   problems: plain-English reasons the setup can't work yet
// POST /api/setup { token, full_name, email, password } → creates the admin
import { settings, serviceClient, send, readBody, safeEqual, explain, reason, EMAIL_RE } from './_lib.js';

async function adminExists(sb) {
  // A normal GET (not HEAD) so Supabase's error message, if any, comes back in the body.
  const { data, error } = await sb.from('profiles').select('id').eq('role', 'admin').limit(1);
  if (error) throw error;
  return (data || []).length > 0;
}

export default async function handler(req, res) {
  const s = settings();
  const sb = serviceClient();

  if (req.method === 'GET') {
    const token = new URL(req.url, 'http://x').searchParams.get('token') || '';
    const tokenSet = !!s.setupToken;
    const tokenOk = tokenSet && !!token && safeEqual(token, s.setupToken);
    const problems = [...new Set([...s.publicProblems, ...s.serverProblems])];
    let needed = null;
    if (sb) {
      try { needed = !(await adminExists(sb)); }
      catch (e) { console.error(e); problems.push(explain(e) || 'The database couldn’t be checked. Make sure supabase/schema.sql has been run, then try again.'); }
    }
    return send(res, 200, { needed, tokenSet, tokenOk, problems });
  }

  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  if (!sb) return send(res, 500, { error: s.serverProblems.join(' ') });
  try {
    const b = readBody(req);
    if (!s.setupToken) return send(res, 403, { error: 'SETUP_TOKEN isn’t set in Vercel. Add it, redeploy, then open the setup link again.' });
    if (!safeEqual(b.token, s.setupToken)) return send(res, 403, { error: 'This setup link doesn’t match SETUP_TOKEN in Vercel.' });
    if (await adminExists(sb)) return send(res, 409, { error: 'Setup is already done. Sign in with your admin account.' });

    const email = String(b.email || '').trim().toLowerCase();
    const full_name = String(b.full_name || '').trim();
    const password = String(b.password || '');
    if (full_name.length < 2) return send(res, 400, { error: 'Enter your full name.' });
    if (!EMAIL_RE.test(email)) return send(res, 400, { error: 'Enter a valid email.' });
    if (password.length < 8) return send(res, 400, { error: 'Password must be at least 8 characters.' });

    let id, created = false;
    const { data, error } = await sb.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name } });
    if (!error) { id = data.user.id; created = true; }
    else if (/already|exists|registered/i.test(error.message)) {
      // The email already has a login (e.g. it signed up first, or an earlier setup attempt
      // stopped halfway). The setup token proves who you are and there is no admin yet,
      // so make that login the admin, with the password just entered.
      id = await findUserId(sb, email);
      if (!id) return send(res, 400, { error: 'An account with this email already exists, but it couldn’t be found. Use a different email.' });
      const { error: ue } = await sb.auth.admin.updateUserById(id, { password, email_confirm: true, ban_duration: 'none' });
      if (ue) throw ue;
    } else return send(res, 400, { error: reason(error) });

    const { error: pe } = await sb.from('profiles').upsert({ id, email, full_name, role: 'admin', active: true, pending: false });
    if (pe) {
      if (created) await sb.auth.admin.deleteUser(id).catch(() => {});   // don't leave a half-made login behind
      throw pe;
    }
    return send(res, 201, { ok: true });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: reason(e) });
  }
}

async function findUserId(sb, email) {
  const { data: p } = await sb.from('profiles').select('id').eq('email', email).limit(1);
  if (p && p[0]) return p[0].id;
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await sb.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    const u = (data?.users || []).find(x => String(x.email || '').toLowerCase() === email);
    if (u) return u.id;
    if ((data?.users || []).length < 1000) break;
  }
  return null;
}
