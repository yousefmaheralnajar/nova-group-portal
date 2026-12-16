// Public sign-up for agents. The new login waits for an admin to approve it
// (profiles.pending = true, active = false) and can't see or submit anything until then.
import { serviceClient, settings, send, readBody, explain, EMAIL_RE } from './_lib.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return send(res, 405, { error: 'Method not allowed' }); }
  const sb = serviceClient();
  if (!sb) return send(res, 500, { error: settings().serverProblems.join(' ') });

  const b = readBody(req);
  if (b.website) return send(res, 201, { ok: true });            // hidden field only bots fill in
  const full_name = String(b.full_name || '').trim().slice(0, 120);
  const email = String(b.email || '').trim().toLowerCase().slice(0, 200);
  const phone = String(b.phone || '').trim().slice(0, 30);
  const password = String(b.password || '');
  if (full_name.length < 2) return send(res, 400, { error: 'Enter your full name.' });
  if (!EMAIL_RE.test(email)) return send(res, 400, { error: 'Enter a valid email.' });
  if (phone.replace(/\D/g, '').length !== 10) return send(res, 400, { error: 'Enter a 10-digit phone number.' });
  if (password.length < 8) return send(res, 400, { error: 'Password must be at least 8 characters.' });

  try {
    const { data, error } = await sb.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name, phone } });
    if (error) {
      if (/already|exists|registered/i.test(error.message)) return send(res, 409, { error: 'An account with this email already exists. Sign in instead, or ask an admin to reset your password.' });
      return send(res, 400, { error: explain(error) || error.message });
    }
    const { error: pe } = await sb.from('profiles')
      .upsert({ id: data.user.id, email, full_name, phone, role: 'agent', active: false, pending: true });
    if (pe) {
      // Never leave a login behind that skipped approval.
      await sb.auth.admin.deleteUser(data.user.id).catch(() => {});
      throw pe;
    }
    return send(res, 201, { ok: true });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: explain(e) || 'Something went wrong. Try again.' });
  }
}
