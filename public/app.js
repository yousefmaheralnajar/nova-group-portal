(() => {
'use strict';
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STATES = ["Alabama","Alaska","Arizona","Arkansas","California","Colorado","Connecticut","Delaware","District of Columbia","Florida","Georgia","Hawaii","Idaho","Illinois","Indiana","Iowa","Kansas","Kentucky","Louisiana","Maine","Maryland","Massachusetts","Michigan","Minnesota","Mississippi","Missouri","Montana","Nebraska","Nevada","New Hampshire","New Jersey","New Mexico","New York","North Carolina","North Dakota","Ohio","Oklahoma","Oregon","Pennsylvania","Rhode Island","South Carolina","South Dakota","Tennessee","Texas","Utah","Vermont","Virginia","Washington","West Virginia","Wisconsin","Wyoming"];
const SLOTS = []; for (let m = 7 * 60; m <= 21 * 60; m += 15) SLOTS.push(m);
const hhmm = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const t12 = s => { if (!s) return ''; let [h, mi] = String(s).split(':').map(Number); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12; return h + ':' + String(mi).padStart(2, '0') + ' ' + ap; };
const ymd = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const today = () => ymd(new Date());
const dfmt = s => { if (!s) return ''; const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }); };
const ago = t => { if (!t) return ''; const ms = typeof t === 'number' ? t : Date.parse(t); const s = (Date.now() - ms) / 1000; if (s < 60) return 'just now'; if (s < 3600) return Math.floor(s / 60) + ' min ago'; if (s < 86400) return Math.floor(s / 3600) + ' h ago'; return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
const digits = s => String(s || '').replace(/\D/g, '');
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LBL = { pending: 'Pending', approved: 'Approved', rejected: 'Disapproved' };
const opts = (arr, f = x => [x, x]) => arr.map(x => { const [v, l] = f(x); return `<option value="${esc(v)}">${esc(l)}</option>`; }).join('');
const fmtPhone = v => { const d = digits(v).slice(0, 10); if (d.length < 4) return d; if (d.length < 7) return `(${d.slice(0, 3)}) ${d.slice(3)}`; return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`; };

$('#state').insertAdjacentHTML('beforeend', opts(STATES));
$('#campaign').insertAdjacentHTML('beforeend', opts(STATES));
$('#fc').insertAdjacentHTML('beforeend', opts(STATES));
$('#appt_time').insertAdjacentHTML('beforeend', opts(SLOTS, m => [hhmm(m), t12(hhmm(m))]));
$('#appt_date').min = today();

let sb = null, session = null, me = null, admin = false, recovery = false, setupToken = '', setupNeeded = false;
let appts = [], people = new Map(), users = [];
let editing = null, mFilter = 'all', rFilter = 'pending', campTouched = false, reviewDirty = false, channel = null;

const toast = t => { const e = $('#toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => e.classList.remove('on'), 3600); };
const note = t => { const n = $('#note'); n.hidden = !t; n.textContent = t || ''; };
const dbErr = (e, fallback) => {
  const m = String(e?.message || '');
  if (/reason is required|Approved appointments|Only admins/.test(m)) return m;
  if (/row-level security|permission denied/i.test(m)) return 'Your account isn’t allowed to do that. Ask an admin.';
  if (/JWT|session/i.test(m)) return 'Your session expired. Please sign in again.';
  return fallback;
};

/* ---------------- views ---------------- */
const VIEWS = {
  login: ['Welcome back', 'Sign in to submit and track appointments.'],
  forgot: ['Reset your password', 'We’ll email you a secure link.'],
  signup: ['Join Nova Group', 'Create your agent account. An admin approves new accounts.'],
  reset: ['Set a new password', 'You’re almost back in.'],
  setup: ['Set up Nova Group', 'Create the first admin account to get started.'],
  new: ['Submit an appointment', 'Fill in every field. Your submission goes straight to the admin team for approval.'],
  mine: ['My appointments', 'Everything you have submitted, with the admin decision and any comment.'],
  account: ['My account', 'Your profile and password.'],
  review: ['Review submissions', 'Approve or disapprove each appointment. A disapproval needs a reason, which the agent sees.'],
  team: ['Team', 'Agent performance, and the accounts that can sign in.'],
};
const AG = ['new', 'mine', 'account'], AD = ['review', 'team', 'account'];
function route() {
  let v = location.hash.slice(1);
  if (recovery) v = 'reset';
  else if (!session) v = (setupNeeded && setupToken) ? 'setup' : (v === 'forgot' || v === 'signup' ? v : 'login');
  else { const ok = admin ? AD : AG; if (!ok.includes(v)) v = ok[0]; }
  for (const k in VIEWS) $('#v-' + k).hidden = k !== v;
  document.querySelectorAll('nav a').forEach(a => a.toggleAttribute('aria-current', a.dataset.v === v));
  $('#title').textContent = v === 'new' && editing ? 'Edit and resubmit' : VIEWS[v][0];
  $('#sub').textContent = VIEWS[v][1];
  document.title = VIEWS[v][0] + ' · Nova Group';
}
addEventListener('hashchange', route);
document.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => { location.hash = b.dataset.go; route(); }));

/* ---------------- auth ---------------- */
$('#loginF').addEventListener('submit', async e => {
  e.preventDefault();
  const email = $('#lemail').value.trim(), password = $('#lpass').value, msg = $('#loginMsg');
  msg.textContent = '';
  if (!EMAIL_RE.test(email) || !password) { msg.textContent = 'Enter your email and password.'; return; }
  const b = $('#loginBtn'); b.disabled = true; b.textContent = 'Signing in…';
  const { error } = await sb.auth.signInWithPassword({ email, password });
  b.disabled = false; b.textContent = 'Sign in';
  if (error) {
    const m = String(error.message || '');
    msg.textContent = /banned/i.test(m) ? 'This account has been deactivated. Contact your admin.'
      : /not confirmed|confirm/i.test(m) ? 'This account isn’t confirmed yet. Contact your admin.'
      : /Invalid API key|No API key/i.test(m) ? 'The portal’s SUPABASE_ANON_KEY in Vercel is wrong. Copy the anon / publishable key again and redeploy.'
      : /fetch|network|Failed to/i.test(m) ? 'Can’t reach the database right now. Check your connection, or that the Supabase project isn’t paused.'
      : /Invalid login credentials/i.test(m) ? 'Email or password is incorrect.'
      : 'Couldn’t sign in: ' + m;
  }
  else $('#lpass').value = '';
});
$('#forgotBtn').addEventListener('click', () => { $('#femail').value = $('#lemail').value; location.hash = 'forgot'; route(); });
$('#gphone').addEventListener('input', e => { e.target.value = fmtPhone(e.target.value); });
$('#signupF').addEventListener('submit', async e => {
  e.preventDefault();
  const msg = $('#signupMsg'); msg.textContent = '';
  const body = { full_name: $('#gname').value.trim(), email: $('#gemail').value.trim(), phone: $('#gphone').value.trim(), password: $('#gpass').value, website: $('#gsite').value };
  if (body.full_name.length < 2) { msg.textContent = 'Enter your full name.'; $('#gname').focus(); return; }
  if (!EMAIL_RE.test(body.email)) { msg.textContent = 'Enter a valid email.'; $('#gemail').focus(); return; }
  if (digits(body.phone).length !== 10) { msg.textContent = 'Enter a 10-digit phone number.'; $('#gphone').focus(); return; }
  if (body.password.length < 8) { msg.textContent = 'Use at least 8 characters for your password.'; $('#gpass').focus(); return; }
  const b = $('#signupBtn'); b.disabled = true; b.textContent = 'Creating…';
  try {
    const r = await fetch('/api/signup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { msg.textContent = j.error || 'Couldn’t create the account. Try again.'; return; }
    $('#signupF').hidden = true; $('#signupDone').hidden = false;
    $('#lemail').value = body.email; $('#signupF').reset();
  } catch { msg.textContent = 'Couldn’t reach the server. Check your connection and try again.'; }
  finally { b.disabled = false; b.textContent = 'Create account'; }
});
document.querySelectorAll('[data-go=signup]').forEach(x => x.addEventListener('click', () => { $('#signupF').hidden = false; $('#signupDone').hidden = true; $('#signupMsg').textContent = ''; }));
$('#forgotF').addEventListener('submit', async e => {
  e.preventDefault();
  const email = $('#femail').value.trim(), msg = $('#forgotMsg');
  if (!EMAIL_RE.test(email)) { msg.className = 'msg'; msg.textContent = 'Enter a valid email.'; return; }
  await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + '/' });
  msg.className = 'msg ok'; msg.textContent = 'If that email has an account, a reset link is on its way. If it doesn’t arrive, ask your admin to set a new password for you.';
});
$('#resetF').addEventListener('submit', async e => {
  e.preventDefault();
  const pw = $('#rpass').value, msg = $('#resetMsg');
  if (pw.length < 8) { msg.textContent = 'Use at least 8 characters.'; return; }
  const { error } = await sb.auth.updateUser({ password: pw });
  if (error) { msg.textContent = 'Could not update the password. Request a new link.'; return; }
  recovery = false; $('#rpass').value = ''; toast('Password updated'); history.replaceState(null, '', location.pathname); onSession();
});
$('#setupF').addEventListener('submit', async e => {
  e.preventDefault();
  const msg = $('#setupMsg'); msg.textContent = '';
  const body = { token: setupToken, full_name: $('#sname').value.trim(), email: $('#semail').value.trim(), password: $('#spass').value };
  if (body.full_name.length < 2) { msg.textContent = 'Enter your full name.'; return; }
  if (!EMAIL_RE.test(body.email)) { msg.textContent = 'Enter a valid email.'; return; }
  if (body.password.length < 8) { msg.textContent = 'Use at least 8 characters.'; return; }
  const r = await fetch('/api/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { msg.textContent = j.error || 'Setup failed.'; return; }
  setupNeeded = false; setupToken = ''; history.replaceState(null, '', '/');
  const { error } = await sb.auth.signInWithPassword({ email: body.email, password: body.password });
  if (error) { route(); toast('Admin created — sign in'); }
  else toast('Welcome! Your admin account is ready');
});
const signOut = async () => { await sb.auth.signOut(); location.hash = ''; };

let sessionRun = 0;
async function onSession() {
  const run = ++sessionRun;
  if (channel) { sb.removeChannel(channel); channel = null; }
  if (!session || recovery) {
    me = null; admin = false; appts = []; people = new Map();
    document.body.classList.remove('admin', 'agent'); $('#nav').hidden = true; $('#who').innerHTML = '';
    route(); return;
  }
  const { data: prof, error } = await sb.from('profiles').select('*').eq('id', session.user.id).single();
  if (run !== sessionRun) return;
  if (error || !prof || !prof.active) {
    await sb.auth.signOut();
    const em = String(error?.message || '');
    $('#loginMsg').textContent = prof && prof.pending ? 'Your account is waiting for an admin to approve it. You can sign in once it’s approved.'
      : prof && !prof.active ? 'This account has been deactivated. Contact your admin.'
      : /does not exist|Could not find the table/i.test(em) ? 'The database tables are missing. Run supabase/schema.sql in the Supabase SQL Editor.'
      : 'Your account isn’t set up. Contact your admin.';
    return;
  }
  me = prof; admin = prof.role === 'admin';
  document.body.classList.toggle('admin', admin); document.body.classList.toggle('agent', !admin);
  $('#nav').hidden = false;
  $('#who').innerHTML = `<span>${esc(me.full_name || me.email)}</span><span class="role">${admin ? 'Admin' : 'Agent'}</span><button type="button" id="outBtn">Sign out</button>`;
  $('#outBtn').addEventListener('click', signOut);
  renderAccount(); route();
  await loadData();
  channel = sb.channel('appts-' + me.id)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'appointments' }, () => queueReload())
    .subscribe();
  if (admin) loadUsers();
}
let reloadT = 0;
const queueReload = () => { clearTimeout(reloadT); reloadT = setTimeout(loadData, 400); };
document.addEventListener('visibilitychange', () => { if (!document.hidden && me) queueReload(); });
setInterval(() => { if (me && !document.hidden) { loadData(); if (admin) loadUsers(); } }, 60000);

async function loadData() {
  if (!me) return;
  let q = sb.from('appointments').select('*');
  if (!admin) q = q.eq('agent_id', me.id);
  const { data, error } = await q.order('appt_date', { ascending: false }).limit(5000);
  if (error) { note('Couldn’t load appointments. Check your connection and reload.'); return; }
  note('');
  appts = data || [];
  if (admin) {
    const { data: ps } = await sb.from('profiles').select('id, email, full_name, phone, role, active');
    people = new Map((ps || []).map(p => [p.id, p]));
    renderReview(); renderTeam();
  } else {
    renderMine();
  }
}

/* ---------------- agent form ---------------- */
const F = ['lead_name', 'phone', 'email', 'state', 'zip', 'address', 'appt_date', 'appt_time', 'campaign'];
const typeVal = () => document.querySelector('input[name=appt_type]:checked')?.value || '';
const read = () => { const o = {}; F.forEach(k => o[k] = $('#' + k).value.trim()); o.appt_type = typeVal(); return o; };
const fill = o => {
  F.forEach(k => $('#' + k).value = k === 'appt_time' ? String(o[k] || '').slice(0, 5) : (o[k] || ''));
  document.querySelectorAll('input[name=appt_type]').forEach(r => r.checked = r.value === o.appt_type);
  campTouched = !!o.campaign && o.campaign !== o.state;
};
$('#phone').addEventListener('input', e => { e.target.value = fmtPhone(e.target.value); });
$('#pphone').addEventListener('input', e => { e.target.value = fmtPhone(e.target.value); });
$('#zip').addEventListener('input', e => { e.target.value = digits(e.target.value).slice(0, 5); });
$('#campaign').addEventListener('change', () => campTouched = true);
$('#state').addEventListener('change', e => { if (!campTouched) $('#campaign').value = e.target.value; });

function check(o) {
  const er = {};
  if (o.lead_name.length < 2) er.lead_name = 'Enter the lead’s full name';
  if (digits(o.phone).length !== 10) er.phone = 'Enter a 10-digit phone number';
  if (!EMAIL_RE.test(o.email)) er.email = 'Enter a valid email';
  if (!o.state) er.state = 'Choose a state';
  if (!/^\d{5}$/.test(o.zip)) er.zip = 'Zip must be 5 digits';
  if (o.address.length < 6) er.address = 'Enter the full street address';
  if (!o.appt_date) er.appt_date = 'Pick a date'; else if (!editing && o.appt_date < today()) er.appt_date = 'This date is in the past';
  if (!o.appt_time) er.appt_time = 'Pick a time';
  if (!o.campaign) er.campaign = 'Choose a campaign';
  if (!o.appt_type) er.appt_type = 'Choose in-person or virtual';
  document.querySelectorAll('[data-f]').forEach(w => { const m = er[w.dataset.f] || ''; w.classList.toggle('err', !!m); w.querySelector('.msg').textContent = m; });
  return er;
}
const dupOf = o => { const p = digits(o.phone); return appts.find(a => a.id !== editing && digits(a.phone) === p); };

const DK = 'nova-draft';
const saveDraft = () => { if (editing) return; try { localStorage.setItem(DK, JSON.stringify(read())); } catch {} };
$('#f').addEventListener('input', saveDraft); $('#f').addEventListener('change', saveDraft);
try { const d = JSON.parse(localStorage.getItem(DK) || 'null'); if (d) fill(d); } catch {}

function resetForm() {
  editing = null; fill({}); $('#editbar').hidden = true; $('#go').textContent = 'Submit appointment';
  document.querySelectorAll('[data-f]').forEach(w => { w.classList.remove('err'); w.querySelector('.msg').textContent = ''; });
  try { localStorage.removeItem(DK); } catch {}
  route();
}
$('#clear').addEventListener('click', resetForm);
$('#cancelEdit').addEventListener('click', () => { resetForm(); location.hash = 'mine'; });

let busy = false, warned = null;
$('#f').addEventListener('submit', async e => {
  e.preventDefault(); if (busy || !me) return;
  const o = read(); const er = check(o);
  if (Object.keys(er).length) { document.querySelector('.err input,.err select')?.focus(); toast('Please fix the highlighted fields'); return; }
  const d = dupOf(o);
  if (d && warned !== digits(o.phone)) { warned = digits(o.phone); toast(`You already submitted ${d.lead_name} with this phone. Press submit again to send anyway.`); return; }
  busy = true; $('#go').disabled = true; $('#go').textContent = 'Submitting…';
  const wasEdit = !!editing;
  const { error } = wasEdit
    ? await sb.from('appointments').update(o).eq('id', editing)
    : await sb.from('appointments').insert(o);
  busy = false; $('#go').disabled = false;
  if (error) { $('#go').textContent = wasEdit ? 'Resubmit for review' : 'Submit appointment'; toast(dbErr(error, 'Could not save. Try again.')); return; }
  resetForm(); warned = null;
  toast(wasEdit ? 'Resubmitted for review' : 'Appointment submitted');
  if (wasEdit) location.hash = 'mine';
  loadData();
});

/* ---------------- shared rendering ---------------- */
const count = rows => { const c = { total: rows.length, pending: 0, approved: 0, rejected: 0 }; rows.forEach(r => c[r.status]++); return c; };
const stats = (el, c, total = 'Total') => { el.innerHTML = [[total, c.total, 'gold'], ['Pending', c.pending, 'wait'], ['Approved', c.approved, 'ok'], ['Disapproved', c.rejected, 'bad']].map(([l, n, k]) => `<div class="stat ${k}"><b>${n}</b><span>${l}</span></div>`).join(''); };
const chips = (el, cur, c) => { el.innerHTML = [['all', 'All', c.total], ['pending', 'Pending', c.pending], ['approved', 'Approved', c.approved], ['rejected', 'Disapproved', c.rejected]].map(([k, l, n]) => `<button class="chip" data-k="${k}" aria-pressed="${k === cur}">${l} · ${n}</button>`).join(''); };
const bar = c => c.total ? `<i style="width:${c.approved / c.total * 100}%;background:var(--ok)"></i><i style="width:${c.pending / c.total * 100}%;background:var(--wait)"></i><i style="width:${c.rejected / c.total * 100}%;background:var(--bad)"></i>` : '';
const comment = a => {
  if (!a.admin_comment) return '';
  const label = a.status === 'pending' ? 'Previous admin comment' : 'Admin comment' + (a.reviewed_at ? ' · ' + ago(a.reviewed_at) : '');
  return `<p class="cm ${a.status === 'approved' ? 'okc' : ''}"><small>${esc(label)}</small>${esc(a.admin_comment)}</p>`;
};
const details = a => `<dl><div><dt>Phone</dt><dd>${esc(a.phone)}</dd></div><div><dt>Email</dt><dd>${esc(a.email)}</dd></div><div><dt>Address</dt><dd>${esc(a.address)}</dd></div><div><dt>State · Zip</dt><dd>${esc(a.state)} · ${esc(a.zip)}</dd></div></dl>`;
const resub = a => a.resubmitted && a.status === 'pending' ? '<span class="tag">Resubmitted</span>' : '';
const whenLine = a => `<strong>${esc(dfmt(a.appt_date))} · ${esc(t12(a.appt_time))}</strong> · ${esc(a.appt_type)} · ${esc(a.campaign)} campaign`;

/* ---------------- agent: my appointments ---------------- */
function renderMine() {
  const rows = [...appts].sort((a, b) => String(b.appt_date + b.appt_time).localeCompare(a.appt_date + a.appt_time));
  const c = count(rows); stats($('#mstats'), c); stats($('#astats'), c, 'Submitted'); $('#mrate').innerHTML = bar(c);
  const b = $('#b-mine'); b.hidden = !c.rejected; b.textContent = c.rejected;
  chips($('#mchips'), mFilter, c);
  const show = rows.filter(r => mFilter === 'all' || r.status === mFilter);
  $('#mlist').innerHTML = show.length ? show.map(a => `<article class="card">
    <div class="hd"><b>${esc(a.lead_name)}</b>${resub(a)}<span class="pill ${a.status}">${LBL[a.status]}</span></div>
    <div class="when">${whenLine(a)}</div>
    ${details(a)}${comment(a)}
    ${a.status !== 'approved' ? `<div class="act"><button class="btn sm" data-edit="${esc(a.id)}">${a.status === 'rejected' ? 'Fix and resubmit' : 'Edit'}</button></div>` : ''}
  </article>`).join('') : `<div class="empty">${appts.length ? 'Nothing here with this filter.' : 'No submissions yet. Your appointments show up here once you submit them.'}</div>`;
}
$('#mchips').addEventListener('click', e => { const b = e.target.closest('[data-k]'); if (b) { mFilter = b.dataset.k; renderMine(); } });
$('#mlist').addEventListener('click', e => {
  const b = e.target.closest('[data-edit]'); if (!b) return;
  const a = appts.find(x => x.id === b.dataset.edit); if (!a) return;
  editing = a.id; fill(a); $('#editbar').hidden = false;
  $('#edittxt').textContent = `Editing ${a.lead_name} — saving sends it back for review`;
  $('#go').textContent = 'Resubmit for review'; location.hash = 'new'; route(); scrollTo(0, 0);
});

/* ---------------- account ---------------- */
function renderAccount() {
  if (!me) return;
  if (document.activeElement !== $('#pname')) $('#pname').value = me.full_name || '';
  if (document.activeElement !== $('#pphone')) $('#pphone').value = me.phone || '';
  $('#acctRole').textContent = admin ? 'Admin account' : 'Agent account';
  $('#acctWho').textContent = `Signed in as ${me.email}.` + (admin ? '' : ' Admins see your name on every appointment you submit.');
}
$('#pf').addEventListener('submit', async e => {
  e.preventDefault();
  const full_name = $('#pname').value.trim(), phone = $('#pphone').value.trim();
  if (full_name.length < 2) { toast('Enter your name'); $('#pname').focus(); return; }
  const { data, error } = await sb.from('profiles').update({ full_name, phone }).eq('id', me.id).select().single();
  if (error) { toast(dbErr(error, 'Could not save. Try again.')); return; }
  me = data; renderAccount(); $('#who span').textContent = me.full_name; toast('Profile saved');
});
$('#pwf').addEventListener('submit', async e => {
  e.preventDefault();
  const pw = $('#newpw').value;
  if (pw.length < 8) { toast('Use at least 8 characters'); $('#newpw').focus(); return; }
  const { error } = await sb.auth.updateUser({ password: pw });
  if (error) { toast(/different/i.test(error.message) ? 'Choose a password different from your current one' : 'Could not update the password'); return; }
  $('#newpw').value = ''; toast('Password updated');
});

/* ---------------- admin: review ---------------- */
const nm = id => people.get(id)?.full_name || people.get(id)?.email || 'Unknown agent';
function renderReview() {
  if (!admin) return;
  const ae = document.activeElement;
  if (ae && ae.closest && ae.closest('#rlist .rj')) { reviewDirty = true; return; }
  reviewDirty = false;
  const c = count(appts); stats($('#rstats'), c);
  const b = $('#b-rev'); b.hidden = !c.pending; b.textContent = c.pending;
  const phones = {}; appts.forEach(a => { const p = digits(a.phone); phones[p] = (phones[p] || 0) + 1; });
  const fa = $('#fa'), cur = fa.value;
  const agentIds = [...new Set(appts.map(a => a.agent_id))].sort((x, y) => nm(x).localeCompare(nm(y)));
  fa.innerHTML = '<option value="">All agents</option>' + agentIds.map(id => `<option value="${esc(id)}">${esc(nm(id))}</option>`).join('');
  fa.value = agentIds.includes(cur) ? cur : '';
  chips($('#rchips'), rFilter, c);
  const q = $('#q').value.trim().toLowerCase(), qd = digits(q), fc = $('#fc').value;
  const show = appts.filter(a => (rFilter === 'all' || a.status === rFilter) && (!fa.value || a.agent_id === fa.value) && (!fc || a.campaign === fc)
    && (!q || [a.lead_name, a.email, a.address, a.zip, a.state, nm(a.agent_id)].join(' ').toLowerCase().includes(q) || (qd.length > 2 && digits(a.phone).includes(qd))));
  show.sort($('#fs').value === 'new' ? (x, y) => Date.parse(y.updated_at) - Date.parse(x.updated_at) : (x, y) => String(x.appt_date + x.appt_time).localeCompare(y.appt_date + y.appt_time));
  renderReview.last = show;
  $('#rlist').innerHTML = show.length ? show.map(a => `<article class="card" data-i="${esc(a.id)}">
    <div class="hd"><b>${esc(a.lead_name)}</b>${phones[digits(a.phone)] > 1 ? '<span class="tag">Possible duplicate</span>' : ''}${resub(a)}<span class="pill ${a.status}">${LBL[a.status]}</span></div>
    <div class="when">${whenLine(a)} · by ${esc(nm(a.agent_id))}, ${esc(ago(a.updated_at))}</div>
    ${details(a)}${comment(a)}
    <div class="act">${a.status !== 'approved' ? '<button class="btn sm ok" data-do="approve">Approve</button>' : ''}${a.status !== 'rejected' ? '<button class="btn sm bad" data-do="reject">Disapprove…</button>' : ''}${a.status !== 'pending' ? '<button class="btn sm" data-do="reset">Move back to pending</button>' : ''}<button class="btn sm" data-do="del">Delete</button></div>
    <div class="rj" hidden><label for="r-${esc(a.id)}">Reason for disapproval (the agent sees this) <i>*</i></label><textarea id="r-${esc(a.id)}" placeholder="e.g. Lead says they never agreed to a meeting"></textarea><div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn sm bad" data-do="confirm">Disapprove</button><button class="btn sm" data-do="cancel">Cancel</button></div></div>
  </article>`).join('') : `<div class="empty">${appts.length ? 'No submissions match these filters.' : 'No submissions yet.'}</div>`;
}
async function decide(id, status, admin_comment = '') {
  const { error } = await sb.from('appointments').update({ status, admin_comment }).eq('id', id);
  if (error) { toast(dbErr(error, 'Could not save the decision. Try again.')); return; }
  toast(status === 'approved' ? 'Approved' : status === 'rejected' ? 'Disapproved — the agent will see your reason' : 'Moved back to pending');
  loadData();
}
$('#rlist').addEventListener('click', async e => {
  const b = e.target.closest('[data-do]'); if (!b) return;
  const card = b.closest('.card'), id = card.dataset.i, rj = card.querySelector('.rj'), d = b.dataset.do;
  if (d === 'approve') decide(id, 'approved');
  else if (d === 'reset') decide(id, 'pending');
  else if (d === 'reject') { rj.hidden = false; rj.querySelector('textarea').focus(); }
  else if (d === 'cancel') { rj.hidden = true; b.blur(); if (reviewDirty) renderReview(); }
  else if (d === 'confirm') {
    const t = rj.querySelector('textarea');
    if (t.value.trim().length < 3) { t.focus(); toast('Add a reason so the agent knows what to fix'); return; }
    const cm = t.value.trim(); rj.hidden = true; b.blur(); decide(id, 'rejected', cm);
  } else if (d === 'del') {
    if (b.dataset.armed) {
      const { error } = await sb.from('appointments').delete().eq('id', id);
      if (error) toast(dbErr(error, 'Could not delete.')); else { toast('Appointment deleted'); loadData(); }
    } else { b.dataset.armed = '1'; b.textContent = 'Confirm delete'; b.classList.add('bad'); setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = 'Delete'; b.classList.remove('bad'); } }, 4000); }
  }
});
$('#rlist').addEventListener('focusout', () => setTimeout(() => { const ae = document.activeElement; if (reviewDirty && !(ae && ae.closest && ae.closest('#rlist .rj'))) renderReview(); }, 0));
$('#rchips').addEventListener('click', e => { const b = e.target.closest('[data-k]'); if (b) { rFilter = b.dataset.k; renderReview(); } });
['q', 'fa', 'fc', 'fs'].forEach(k => $('#' + k).addEventListener('input', () => renderReview()));
$('#csv').addEventListener('click', async () => {
  const rows = renderReview.last || [];
  const cols = ['Agent', 'Status', 'Lead name', 'Phone', 'Email', 'State', 'Zip', 'Address', 'Date', 'Time', 'Campaign', 'Type', 'Admin comment', 'Submitted'];
  const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const txt = [cols.map(q).join(',')].concat(rows.map(a => [nm(a.agent_id), LBL[a.status], a.lead_name, a.phone, a.email, a.state, a.zip, a.address, a.appt_date, t12(a.appt_time), a.campaign, a.appt_type, a.admin_comment, a.created_at].map(q).join(','))).join('\n');
  try { await navigator.clipboard.writeText(txt); toast(`Copied ${rows.length} rows — paste into Sheets or Excel`); } catch { toast('Copy was blocked by the browser'); }
});

/* ---------------- admin: team ---------------- */
async function api(path, method = 'GET', body) {
  const { data } = await sb.auth.getSession();
  const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (data.session?.access_token || '') }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j;
}
async function loadUsers() {
  try { users = (await api('/api/users')).users || []; renderUsers(); }
  catch (e) { $('#ulist').innerHTML = `<tr><td colspan="5">${esc(e.message)}</td></tr>`; }
}
function renderTeam() {
  const waiting = new Set(users.filter(u => u.pending).map(u => u.id));
  const ids = [...new Set([...[...people.values()].filter(p => p.role === 'agent' && !waiting.has(p.id)).map(p => p.id), ...appts.map(a => a.agent_id)])];
  const per = ids.map(id => { const rs = appts.filter(a => a.agent_id === id); return { id, last: rs.reduce((m, a) => Math.max(m, Date.parse(a.created_at)), 0), ...count(rs) }; }).sort((x, y) => y.total - x.total);
  $('#agents').innerHTML = per.length ? per.map(x => `<div class="ag"><div><b>${esc(nm(x.id))}</b><small>${esc(people.get(x.id)?.phone || '')}${x.last ? (people.get(x.id)?.phone ? ' · ' : '') + 'last ' + esc(ago(x.last)) : ''}</small></div><div class="bar">${bar(x)}</div><small>${x.total} submitted · ${x.total ? Math.round(x.approved / x.total * 100) : 0}% approved</small></div>`).join('')
    : '<div class="empty">No agents yet. Add one below.</div>';
}
function renderUsers() {
  const waiting = users.filter(u => u.pending);
  const bt = $('#b-team'); bt.hidden = !waiting.length; bt.textContent = waiting.length;
  $('#pendingPanel').hidden = !waiting.length;
  $('#plist').innerHTML = waiting.map(u => `<div class="preq" data-u="${esc(u.id)}">
    <div><b>${esc(u.full_name || '—')}</b><small>${esc(u.email)}${u.phone ? ' · ' + esc(u.phone) : ''} · signed up ${esc(ago(u.created_at))}</small></div>
    <button class="btn sm ok" data-act="approve">Approve</button><button class="btn sm bad" data-act="decline">Decline</button>
  </div>`).join('');
  renderTeam();
  $('#ulist').innerHTML = users.filter(u => !u.pending).map(u => `<tr data-u="${esc(u.id)}">
    <td><b>${esc(u.full_name || '—')}</b>${u.id === me.id ? ' <span class="tag">You</span>' : ''}</td>
    <td>${esc(u.email)}</td>
    <td><select data-act="role" aria-label="Account type" ${u.id === me.id ? 'disabled' : ''}><option value="agent" ${u.role === 'agent' ? 'selected' : ''}>Agent</option><option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Admin</option></select></td>
    <td><span class="${u.active ? 'on' : 'off'}">${u.active ? 'Active' : 'Deactivated'}</span></td>
    <td class="acts"><button class="btn sm" data-act="pw">Set password</button>${u.id === me.id ? '' : `<button class="btn sm ${u.active ? 'bad' : ''}" data-act="active">${u.active ? 'Deactivate' : 'Reactivate'}</button>`}</td>
  </tr>`).join('') || '<tr><td colspan="5">No accounts yet.</td></tr>';
}
$('#ulist').addEventListener('change', async e => {
  const s = e.target.closest('[data-act=role]'); if (!s) return;
  const id = s.closest('tr').dataset.u;
  try { await api('/api/users', 'PATCH', { id, role: s.value }); toast(s.value === 'admin' ? 'Now an admin' : 'Now an agent'); loadUsers(); loadData(); }
  catch (err) { toast(err.message); loadUsers(); }
});
$('#ulist').addEventListener('click', async e => {
  const b = e.target.closest('button[data-act]'); if (!b) return;
  const tr = b.closest('tr'), id = tr.dataset.u, u = users.find(x => x.id === id);
  if (b.dataset.act === 'active') {
    try { await api('/api/users', 'PATCH', { id, active: !u.active }); toast(u.active ? 'Account deactivated — they can no longer sign in' : 'Account reactivated'); loadUsers(); loadData(); }
    catch (err) { toast(err.message); }
  } else if (b.dataset.act === 'pw') {
    if (tr.nextElementSibling?.classList.contains('pwtr')) { tr.nextElementSibling.remove(); return; }
    tr.insertAdjacentHTML('afterend', `<tr class="pwtr"><td colspan="5"><div class="pwrow"><input aria-label="New password for ${esc(u.full_name || u.email)}" placeholder="New password (8+ characters)" value="${esc(genPw())}"><button class="btn sm dark" data-act="pwsave">Save</button></div></td></tr>`);
  } else if (b.dataset.act === 'pwsave') {
    const uid = tr.previousElementSibling.dataset.u, pw = tr.querySelector('input').value;
    if (pw.length < 8) { toast('Use at least 8 characters'); return; }
    try { await api('/api/users', 'PATCH', { id: uid, password: pw }); const uu = users.find(x => x.id === uid); tr.remove(); showCreds(uu.full_name, uu.email, pw, 'New password set'); }
    catch (err) { toast(err.message); }
  }
});
$('#plist').addEventListener('click', async e => {
  const b = e.target.closest('button[data-act]'); if (!b) return;
  const row = b.closest('.preq'), id = row.dataset.u, u = users.find(x => x.id === id);
  if (!u) return;
  if (b.dataset.act === 'approve') {
    b.disabled = true;
    try { await api('/api/users', 'PATCH', { id, active: true }); toast(`${u.full_name || u.email} approved — they can sign in now`); loadUsers(); loadData(); }
    catch (err) { toast(err.message); b.disabled = false; }
  } else if (b.dataset.act === 'decline') {
    if (!b.dataset.armed) {
      b.dataset.armed = '1'; b.textContent = 'Confirm decline';
      setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = 'Decline'; } }, 4000);
      return;
    }
    b.disabled = true;
    try { await api('/api/users', 'DELETE', { id }); toast('Sign-up declined and removed'); loadUsers(); }
    catch (err) { toast(err.message); b.disabled = false; }
  }
});
function genPw() {
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789', r = new Uint32Array(12);
  crypto.getRandomValues(r); return [...r].map(x => a[x % a.length]).join('');
}
$('#genpw').addEventListener('click', () => { $('#upass').value = genPw(); });
function showCreds(name, email, pw, title) {
  const txt = `Nova Group portal\n${location.origin}\nEmail: ${email}\nPassword: ${pw}\n(Change it under My account after signing in.)`;
  const box = $('#creds'); box.hidden = false;
  box.innerHTML = `<b>${esc(title)} for ${esc(name || email)}.</b> Send them these details:<pre></pre><button class="btn sm dark" type="button" id="copyCreds">Copy details</button>`;
  box.querySelector('pre').textContent = txt;
  $('#copyCreds').addEventListener('click', async () => { try { await navigator.clipboard.writeText(txt); toast('Copied'); } catch { toast('Copy was blocked — select the text'); } });
  box.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
$('#uf').addEventListener('submit', async e => {
  e.preventDefault();
  const body = { full_name: $('#uname').value.trim(), email: $('#uemail').value.trim(), password: $('#upass').value, role: document.querySelector('input[name=urole]:checked').value };
  const msg = $('#ufMsg'); msg.textContent = '';
  if (body.full_name.length < 2) { msg.textContent = 'Enter their full name.'; return; }
  if (!EMAIL_RE.test(body.email)) { msg.textContent = 'Enter a valid email.'; return; }
  if (body.password.length < 8) { msg.textContent = 'Password must be at least 8 characters (press Generate).'; return; }
  const b = $('#ufBtn'); b.disabled = true;
  try {
    await api('/api/users', 'POST', body);
    showCreds(body.full_name, body.email, body.password, (body.role === 'admin' ? 'Admin' : 'Agent') + ' account created');
    $('#uf').reset(); loadUsers(); loadData();
  } catch (err) { msg.textContent = err.message; }
  finally { b.disabled = false; }
});

/* ---------------- boot ----------------
 * Every path out of boot() removes the "booting" state and either shows a screen or
 * explains, in a message box, exactly what to fix. The page is never left blank. */
const unboot = () => document.body.classList.remove('booting');
function showProblems(title, items = []) {
  const n = $('#note'); n.hidden = false; n.textContent = '';
  const b = document.createElement('b'); b.textContent = title; n.append(b);
  if (items.length) {
    const ul = document.createElement('ul');
    items.forEach(t => { const li = document.createElement('li'); li.textContent = t; ul.append(li); });
    n.append(ul);
  }
}
function stopWith(title, items) {
  for (const k in VIEWS) $('#v-' + k).hidden = true;
  $('#title').textContent = 'Almost there'; $('#sub').textContent = 'The portal needs one more fix before anyone can sign in.';
  unboot(); showProblems(title, items);
}
async function getJson(url) {
  const r = await fetch(url, { cache: 'no-store' });
  let j = null; try { j = await r.json(); } catch {}
  return { ok: r.ok, status: r.status, j };
}
const REDEPLOY = 'After changing anything in Vercel, redeploy: Deployments → ⋯ next to the latest one → Redeploy.';

async function checkSetupLink() {
  let st = null;
  try { st = (await getJson('/api/setup?token=' + encodeURIComponent(setupToken))).j; } catch {}
  if (!st) { showProblems('The setup link couldn’t be checked.', ['Reload the page in a minute.']); return; }
  if (st.problems?.length) { showProblems('Setup can’t run yet:', [...st.problems, REDEPLOY]); return; }
  if (st.needed === false) { setupToken = ''; history.replaceState(null, '', '/'); showProblems('Setup is already done. Sign in with your admin account below.'); return; }
  if (!st.tokenSet) { showProblems('SETUP_TOKEN isn’t set in Vercel.', ['Add it under Vercel → Settings → Environment Variables (name: SETUP_TOKEN).', REDEPLOY]); return; }
  if (!st.tokenOk) { showProblems('This setup link doesn’t match SETUP_TOKEN in Vercel.', ['The text after ?setup= must be exactly the same as the SETUP_TOKEN value.', 'If you changed SETUP_TOKEN, redeploy before using the link.']); return; }
  setupNeeded = true;
}
async function hintFirstAdmin() {
  try {
    const st = (await getJson('/api/setup')).j;
    if (!st || session) return;
    if (st.problems?.length) showProblems('The portal isn’t fully set up yet:', [...st.problems, REDEPLOY]);
    else if (st.needed) showProblems('No admin account exists yet.', ['Open your setup link to create it: ' + location.origin + '/?setup=YOUR_SETUP_TOKEN (use the SETUP_TOKEN value from Vercel).']);
  } catch {}
}

async function boot() {
  setupToken = (new URLSearchParams(location.search).get('setup') || '').trim();

  let cfg = null;
  try { cfg = await getJson('/api/config'); } catch {}
  if (!cfg || !cfg.ok || !cfg.j?.url || !cfg.j?.anonKey) {
    if (cfg?.j?.problems?.length) return stopWith('The portal’s settings in Vercel need fixing:', [...cfg.j.problems, REDEPLOY]);
    if (cfg && cfg.status === 404) return stopWith('The portal’s server functions aren’t running.', ['In Vercel → Settings → Build and Deployment, set Framework Preset to “Other” and leave Root Directory empty.', REDEPLOY]);
    return stopWith('The portal’s server isn’t responding.', ['Open Vercel → Deployments and check the latest deployment finished without errors, then reload this page.']);
  }
  if (!window.supabase?.createClient) return stopWith('A required file didn’t load.', ['Reload the page. If this keeps happening, redeploy the latest version in Vercel.']);
  try {
    sb = window.supabase.createClient(cfg.j.url, cfg.j.anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  } catch (e) {
    return stopWith('The portal couldn’t start its database connection.', [String(e?.message || e), REDEPLOY]);
  }

  if (setupToken) await checkSetupLink();

  sb.auth.onAuthStateChange((event, s) => {
    if (event === 'PASSWORD_RECOVERY') recovery = true;
    const changed = (s?.user?.id || null) !== (session?.user?.id || null) || event === 'PASSWORD_RECOVERY';
    session = s;
    if (changed) setTimeout(onSession, 0);
  });
  try {
    const { data } = await sb.auth.getSession();
    session = data.session;
    await onSession();
  } catch (e) {
    console.error(e); session = null; route();
  } finally { unboot(); }
  if (!session && !setupToken) hintFirstAdmin();
}
boot().catch(e => {
  console.error(e);
  stopWith('Something went wrong while loading the portal.', [String(e?.message || e), 'Reload the page.']);
});
})();
