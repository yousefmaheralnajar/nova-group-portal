// Admin-only account management: list, create, approve, update and decline logins.
//   GET               → all accounts (pending sign-ups included)
//   POST   {…}        → create an active account
//   PATCH  {id, …}    → change role / access / password; {active:true} also approves a sign-up
//   DELETE {id}       → decline a sign-up that is still waiting for approval
import { settings, serviceClient, send, readBody, requireAdmin, reason, EMAIL_RE } from './_lib.js';

const FOREVER = '876000h';

export default async function handler(req, res) {
  const sb = serviceClient();
  if (!sb) return send(res, 500, { error: settings().serverProblems.join(' ') });
  const me = await requireAdmin(req, res, sb);
  if (!me) return;

  try {
    if (req.method === 'GET') {
      const { data, error } = await sb.from('profiles').select('id, email, full_name, phone, role, active, pending, created_at').order('created_at');
      if (error) throw error;
      return send(res, 200, { users: data });
    }

    if (req.method === 'POST') {
      const b = readBody(req);
      const email = String(b.email || '').trim().toLowerCase();
      const full_name = String(b.full_name || '').trim();
      const password = String(b.password || '');
      const role = b.role === 'admin' ? 'admin' : 'agent';
      if (full_name.length < 2) return send(res, 400, { error: 'Enter their full name.' });
      if (!EMAIL_RE.test(email)) return send(res, 400, { error: 'Enter a valid email.' });
      if (password.length < 8) return send(res, 400, { error: 'Password must be at least 8 characters.' });
      const { data, error } = await sb.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name } });
      if (error) return send(res, 400, { error: /already|exists|registered/i.test(error.message) ? 'An account with this email already exists.' : reason(error) });
      const { data: prof, error: pe } = await sb.from('profiles')
        .upsert({ id: data.user.id, email, full_name, role, active: true, pending: false }).select().single();
      if (pe) { await sb.auth.admin.deleteUser(data.user.id).catch(() => {}); throw pe; }
      return send(res, 201, { user: prof });
    }

    if (req.method === 'PATCH') {
      const b = readBody(req);
      const id = String(b.id || '');
      if (!id) return send(res, 400, { error: 'Missing account.' });
      if (id === me.id && (b.role === 'agent' || b.active === false))
        return send(res, 400, { error: 'You can’t remove your own admin access.' });
      const patch = {};
      if (b.role === 'agent' || b.role === 'admin') patch.role = b.role;
      if (typeof b.active === 'boolean') patch.active = b.active;
      if (b.active === true) patch.pending = false;          // approving a sign-up
      if (typeof b.full_name === 'string' && b.full_name.trim().length >= 2) patch.full_name = b.full_name.trim();
      if (typeof b.phone === 'string') patch.phone = b.phone.trim();
      const authPatch = {};
      if (b.password != null) {
        if (String(b.password).length < 8) return send(res, 400, { error: 'Password must be at least 8 characters.' });
        authPatch.password = String(b.password);
      }
      if (typeof b.active === 'boolean') authPatch.ban_duration = b.active ? 'none' : FOREVER;
      if (Object.keys(authPatch).length) {
        const { error } = await sb.auth.admin.updateUserById(id, authPatch);
        if (error) return send(res, 400, { error: error.message });
      }
      let prof = null;
      if (Object.keys(patch).length) {
        const { data, error } = await sb.from('profiles').update(patch).eq('id', id).select().single();
        if (error) throw error;
        prof = data;
      }
      return send(res, 200, { user: prof });
    }

    if (req.method === 'DELETE') {
      const id = String(readBody(req).id || '');
      if (!id || id === me.id) return send(res, 400, { error: 'Missing account.' });
      const { data: p, error: ge } = await sb.from('profiles').select('id, pending').eq('id', id).single();
      if (ge || !p) return send(res, 404, { error: 'That account no longer exists.' });
      if (!p.pending) return send(res, 400, { error: 'Only sign-ups waiting for approval can be declined. Deactivate other accounts instead.' });
      const { error } = await sb.auth.admin.deleteUser(id);
      if (error) return send(res, 400, { error: error.message });
      return send(res, 200, { ok: true });
    }

    res.setHeader('Allow', 'GET, POST, PATCH, DELETE');
    return send(res, 405, { error: 'Method not allowed' });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: reason(e) });
  }
}
