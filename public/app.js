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
const OUT = { showed: 'Showed', no_show: 'No-show', sold: 'Sold', cancelled: 'Cancelled' };
const opts = (arr, f = x => [x, x]) => arr.map(x => { const [v, l] = f(x); return `<option value="${esc(v)}">${esc(l)}</option>`; }).join('');
const fmtPhone = v => { const d = digits(v).slice(0, 10); if (d.length < 4) return d; if (d.length < 7) return `(${d.slice(0, 3)}) ${d.slice(3)}`; return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`; };

$('#state').insertAdjacentHTML('beforeend', opts(STATES));
$('#campaign').insertAdjacentHTML('beforeend', opts(STATES));
$('#fc').insertAdjacentHTML('beforeend', opts(STATES));
$('#appt_time').insertAdjacentHTML('beforeend', opts(SLOTS, m => [hhmm(m), t12(hhmm(m))]));
$('#appt_date').min = today();

let sb = null, session = null, me = null, admin = false, recovery = false, setupToken = '', setupNeeded = false;
let appts = [], people = new Map(), users = [];
let editing = null, mFilter = 'all', rFilter = 'all', campTouched = false, reviewDirty = false, channel = null;
let aiReady = false, qaCfg = { qa_enabled: true, require_recording: true, qa_criteria: '' };

const toast = t => { const e = $('#toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => e.classList.remove('on'), 3600); };
const note = t => { const n = $('#note'); n.hidden = !t; n.textContent = t || ''; };
const dbErr = (e, fallback) => {
  const m = String(e?.message || '');
  if (/reason is required|Approved appointments|Only admins|Recording must be|Only approved/.test(m)) return m;
  if (/schema cache|does not exist|PGRST20[45]/i.test(m + ' ' + (e?.code || ''))) return 'The database needs its latest update. An admin must run the newest supabase/schema.sql in Supabase (SQL Editor).';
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
  new: ['Submit an appointment', 'Fill in every field and add the call recording. The AI checks the call and approves or disapproves it; admins can override.'],
  mine: ['My appointments', 'Everything you have submitted, with the decision, the reason and the AI report.'],
  calendar: ['Calendar', 'Appointments by day. Pick a day to see who is booked.'],
  settings: ['Settings', 'How the AI quality check works.'],
  account: ['My account', 'Your profile and password.'],
  review: ['Review submissions', 'The AI checks every call and decides. Read its report, listen to the call, and override any decision.'],
  team: ['Team', 'Agent performance, and the accounts that can sign in.'],
};
const AG = ['new', 'mine', 'calendar', 'account'], AD = ['review', 'calendar', 'team', 'settings', 'account'];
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
  await loadSettings();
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

let needsUpdate = false;
async function loadSettings() {
  const { data, error } = await sb.from('settings').select('*').eq('id', 1).maybeSingle();
  if (data) qaCfg = data;
  needsUpdate = !!error && /schema cache|does not exist|PGRST20[45]/i.test(String(error.message) + ' ' + (error.code || ''));
  renderRecLead();
  if (admin) renderSettings();
}

async function loadData() {
  if (!me) return;
  let q = sb.from('appointments').select('*');
  if (!admin) q = q.eq('agent_id', me.id);
  const { data, error } = await q.order('appt_date', { ascending: false }).limit(5000);
  if (error) { note('Couldn’t load appointments. Check your connection and reload.'); return; }
  note(needsUpdate ? (admin
    ? 'Database update needed: in Supabase open SQL Editor, paste all of the newest supabase/schema.sql (from GitHub) and press Run. Until then, recordings and the AI check can’t work.'
    : 'The portal is being updated. If submitting fails, tell your admin.') : '');
  appts = data || [];
  if (admin) {
    const { data: ps } = await sb.from('profiles').select('id, email, full_name, phone, role, active');
    people = new Map((ps || []).map(p => [p.id, p]));
    renderReview(); renderTeam();
  } else {
    renderMine(); autoRunQa();
  }
  renderCalendar();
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
  if (REC.state === 'working') er.recording = 'Wait until the recording has been turned into text';
  else if (REC.state === 'error') er.recording = 'Fix the recording (or remove it) before submitting';
  else if (REC.state === 'none' && qaCfg.require_recording !== false) er.recording = 'Add the call recording';
  document.querySelectorAll('[data-f]').forEach(w => { const m = er[w.dataset.f] || ''; w.classList.toggle('err', !!m); w.querySelector(':scope > .msg').textContent = m; });
  return er;
}
const dupOf = o => { const p = digits(o.phone); return appts.find(a => a.id !== editing && digits(a.phone) === p); };

/* ---------------- call recording → transcript (runs in this browser) ---------------- */
const MAX_MB = 50, MAX_MIN = 60;
const MIME = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', webm: 'audio/webm', flac: 'audio/flac', mp4: 'video/mp4' };
const EXT_OF = { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a', 'audio/aac': 'aac', 'audio/ogg': 'ogg', 'audio/webm': 'webm', 'audio/flac': 'flac', 'audio/x-flac': 'flac', 'video/mp4': 'mp4', 'video/webm': 'webm' };
// state: none | working | ready | error | kept (editing: keep the recording already saved)
let REC = { state: 'none', job: 0 };
let worker = null;
const recSrc = () => document.querySelector('input[name=recsrc]:checked')?.value || 'file';
function renderRecLead() {
  const ai = qaCfg.qa_enabled !== false;
  $('#recLead').textContent = (qaCfg.require_recording !== false ? 'Required. ' : 'Optional. ')
    + 'Add the call recording. It’s turned into text on this computer' + (ai ? ', then the AI checks the call against this appointment.' : '.');
}
function recUi(text, pct = null, kind = '') {
  $('#recStat').hidden = REC.state === 'none';
  $('#recTxt').textContent = text; $('#recStat').className = 'recstat ' + kind;
  $('#recProg').hidden = pct == null; $('#recBar').style.width = (pct || 0) + '%';
  $('#recRetry').hidden = REC.state !== 'error' || !REC.blob;
  const showTx = (REC.state === 'ready' || REC.state === 'kept') && REC.transcript;
  $('#recPrev').hidden = !showTx; if (showTx) $('#recTx').textContent = REC.transcript;
  $('#recFileBox').hidden = REC.state !== 'none' || recSrc() !== 'file';
  $('#recLinkBox').hidden = REC.state !== 'none' || recSrc() !== 'link';
  $('#recSrc').hidden = REC.state !== 'none';
  const w = document.querySelector('[data-f=recording]'); w.classList.remove('err'); w.querySelector(':scope > .msg').textContent = '';
}
const stopWorker = () => { if (worker && worker._job != null) { worker.terminate(); worker = null; } };
function clearRec() { stopWorker(); REC = { state: 'none', job: REC.job + 1 }; $('#recfile').value = ''; $('#reclink').value = ''; recUi(''); }
document.querySelectorAll('input[name=recsrc]').forEach(r => r.addEventListener('change', () => recUi('')));
$('#recClear').addEventListener('click', clearRec);
$('#recRetry').addEventListener('click', () => { if (REC.blob) processRec(REC.blob, REC.name, { path: REC.path, link: REC.link }); });
$('#recfile').addEventListener('change', e => { const f = e.target.files?.[0]; if (f) processRec(f, f.name, {}); });
$('#recLinkBtn').addEventListener('click', useLink);
$('#reclink').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); useLink(); } });

async function useLink() {
  const link = $('#reclink').value.trim();
  if (!/^https?:\/\/\S+$/i.test(link)) { toast('Paste the full link, starting with https://'); $('#reclink').focus(); return; }
  const job = ++REC.job; REC = { state: 'working', job, link };
  recUi('Getting the recording from the link…', null);
  try {
    const r = await api('/api/fetch-recording', 'POST', { link });
    if (job !== REC.job) return;
    const { data: blob, error } = await sb.storage.from('recordings').download(r.path);
    if (error || !blob) throw new Error('The recording was saved but couldn’t be opened. Try again.');
    if (job !== REC.job) return;
    processRec(blob, link.split('/').pop() || 'recording', { path: r.path, link });
  } catch (err) {
    if (job !== REC.job) return;
    REC.state = 'error'; recUi(err.message || 'Couldn’t use that link.', null, 'bad');
  }
}

async function decodeAudio(blob) {
  const C = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!C || !window.Worker) throw new Error('This browser can’t turn recordings into text. Use a recent Chrome, Edge, Safari or Firefox.');
  const buf = await blob.arrayBuffer();
  let ab;
  try { ab = await new C(1, 1, 16000).decodeAudioData(buf); }
  catch { throw new Error('This file couldn’t be read as audio. Use an MP3, WAV or M4A recording.'); }
  const n = ab.length, ch = ab.numberOfChannels, out = new Float32Array(n);
  for (let c = 0; c < ch; c++) { const d = ab.getChannelData(c); for (let i = 0; i < n; i++) out[i] += d[i] / ch; }   // both sides of the call
  return { audio: out, seconds: n / 16000 };
}
function transcribe(audio, job, onStatus) {
  return new Promise((resolve, reject) => {
    stopWorker();   // a previous recording still being transcribed
    if (!worker) {
      worker = new Worker('/transcribe-worker.js', { type: 'module' });
      worker.onerror = e => { const h = worker._h; worker.terminate(); worker = null; h?.reject(new Error('The transcriber couldn’t start in this browser. Reload the page and try again.')); };
    }
    worker._h = { resolve, reject };
    worker.onmessage = ({ data }) => {
      if (data.id !== job) return;
      if (data.type === 'status') onStatus(data);
      else if (data.type === 'done') { worker._job = null; resolve(data); }
      else if (data.type === 'error') { worker._job = null; reject(new Error(/fetch|network|load/i.test(data.message) ? 'Couldn’t download the speech model. Check your internet connection and try again.' : 'Transcription failed: ' + data.message)); }
    };
    worker._job = job;
    worker.postMessage({ type: 'run', id: job, audio }, [audio.buffer]);
  });
}
async function processRec(blob, name, { path = null, link = null }) {
  const job = ++REC.job;
  REC = { state: 'working', job, blob, name, path, link };
  if (blob.size > MAX_MB * 1024 * 1024) { REC.state = 'error'; REC.blob = null; recUi(`This file is bigger than ${MAX_MB} MB. Use a smaller or compressed recording.`, null, 'bad'); return; }
  recUi('Reading the recording…', null);
  try {
    const { audio, seconds: rawSeconds } = await decodeAudio(blob); let seconds = rawSeconds;
    if (job !== REC.job) return;
    if (seconds < 3) throw new Error('This recording is too short to be a call.');
    if (seconds > MAX_MIN * 60) throw new Error(`This recording is longer than ${MAX_MIN} minutes. Trim it to the part where the appointment is booked.`);
    REC.seconds = Math.round(seconds); seconds = REC.seconds;
    // upload (files only; a link is already saved) while the transcript is made
    const up = path ? Promise.resolve(path) : uploadRec(blob, name);
    const est = Math.max(1, Math.round(seconds / 60 * 0.6));
    const tx = transcribe(audio, job, st => {
      if (job !== REC.job) return;
      if (st.stage === 'download') recUi(`Downloading the speech model (one time only, about 80 MB)… ${st.pct}%`, st.pct);
      else if (st.stage === 'load') recUi('Starting the transcriber…', 100);
      else recUi(`Turning the ${mmss(seconds)} call into text… ${st.pct}% (about ${est} min, keep this page open)`, st.pct);
    });
    const [p, t] = await Promise.all([up, tx]);
    if (job !== REC.job) return;
    if (!t.text || t.text.length < 10) throw new Error('No speech was found in this recording. Check it’s the right file.');
    Object.assign(REC, { state: 'ready', path: p, transcript: t.text, chunks: t.chunks || null });
    recUi(`Transcript ready · ${mmss(seconds)} call${link ? ' (from link)' : ''}`, null, 'ok');
  } catch (err) {
    if (job !== REC.job) return;
    REC.state = 'error'; recUi(err.message || 'Something went wrong with the recording.', null, 'bad');
  }
}
async function uploadRec(blob, name) {
  const ext = (String(name).split('.').pop() || '').toLowerCase();
  const type = EXT_OF[blob.type] ? blob.type : (MIME[ext] || 'audio/mpeg');
  const path = `${me.id}/${crypto.randomUUID()}.${EXT_OF[type] || 'mp3'}`;
  const { error } = await sb.storage.from('recordings').upload(path, blob, { contentType: type, upsert: false });
  if (error) {
    const m = String(error.message || '');
    throw new Error(/bucket/i.test(m) ? 'Recording storage isn’t set up yet. Ask your admin to run the newest schema.sql in Supabase.'
      : /mime|type/i.test(m) ? 'This type of file can’t be saved. Use an MP3, WAV or M4A recording.'
      : /size|large/i.test(m) ? `This file is too big. Use a recording under ${MAX_MB} MB.`
      : 'Couldn’t save the recording: ' + m);
  }
  return path;
}
// AI check after submitting; the result also arrives live in the lists
const qaAsked = new Set();
async function runQa(id, lead, quiet = false) {
  const a = appts.find(x => x.id === id); qaAsked.add(id + ':' + (a?.rev ?? ''));
  try {
    const r = await api('/api/qa', 'POST', { id });
    if (r.skipped) { if (!quiet) toast(r.message); }
    else toast(r.verdict === 'pass' ? `AI approved ${lead}` : `AI disapproved ${lead}: ${r.reason}`);
  } catch (err) { if (!quiet) toast('AI check: ' + err.message); }
  loadData();
}
// if the page closed before the check started, start it now (once per submission)
function autoRunQa() {
  appts.filter(a => a.status === 'pending' && a.transcript && a.qa_status === 'waiting' && Date.now() - Date.parse(a.updated_at) > 20000 && !qaAsked.has(a.id + ':' + a.rev))
    .slice(0, 3).forEach(a => runQa(a.id, a.lead_name, true));
}

const DK = 'nova-draft';
const saveDraft = () => { if (editing) return; try { localStorage.setItem(DK, JSON.stringify(read())); } catch {} };
$('#f').addEventListener('input', saveDraft); $('#f').addEventListener('change', saveDraft);
try { const d = JSON.parse(localStorage.getItem(DK) || 'null'); if (d) fill(d); } catch {}

function resetForm() {
  editing = null; fill({}); $('#editbar').hidden = true; $('#go').textContent = 'Submit appointment';
  clearRec();
  document.querySelectorAll('[data-f]').forEach(w => { w.classList.remove('err'); w.querySelector(':scope > .msg').textContent = ''; });
  try { localStorage.removeItem(DK); } catch {}
  route();
}
$('#clear').addEventListener('click', resetForm);
$('#cancelEdit').addEventListener('click', () => { resetForm(); location.hash = 'mine'; });

let busy = false, warned = null;
$('#f').addEventListener('submit', async e => {
  e.preventDefault(); if (busy || !me) return;
  const o = read(); const er = check(o);
  if (Object.keys(er).length) { document.querySelector('.err input,.err select')?.focus(); toast(er.recording && Object.keys(er).length === 1 ? er.recording : 'Please fix the highlighted fields'); return; }
  const d = dupOf(o);
  if (d && warned !== digits(o.phone)) { warned = digits(o.phone); toast(`You already submitted ${d.lead_name} with this phone. Press submit again to send anyway.`); return; }
  busy = true; $('#go').disabled = true; $('#go').textContent = 'Submitting…';
  const wasEdit = !!editing;
  if (REC.state === 'ready') Object.assign(o, { recording_path: REC.path, recording_link: REC.link || null, recording_seconds: REC.seconds ?? null, transcript: REC.transcript, transcript_chunks: REC.chunks });
  else if (REC.state === 'none') Object.assign(o, { recording_path: null, recording_link: null, recording_seconds: null, transcript: '', transcript_chunks: null });
  // 'kept': leave the saved recording and transcript as they are
  const { data: saved, error } = wasEdit
    ? await sb.from('appointments').update(o).eq('id', editing).select('id, transcript').single()
    : await sb.from('appointments').insert(o).select('id, transcript').single();
  busy = false; $('#go').disabled = false;
  if (error) { $('#go').textContent = wasEdit ? 'Resubmit for review' : 'Submit appointment'; toast(dbErr(error, 'Could not save. Try again.')); return; }
  resetForm(); warned = null;
  const aiOn = qaCfg.qa_enabled !== false && saved?.transcript;
  toast((wasEdit ? 'Resubmitted' : 'Appointment submitted') + (aiOn ? ' — the AI is checking the call' : ' for review'));
  location.hash = 'mine';
  await loadData();
  if (saved?.transcript) runQa(saved.id, o.lead_name);
});

/* ---------------- shared rendering ---------------- */
const count = rows => { const c = { total: rows.length, pending: 0, approved: 0, rejected: 0 }; rows.forEach(r => c[r.status]++); return c; };
const stats = (el, c, total = 'Total') => { el.innerHTML = [[total, c.total, 'gold'], ['Pending', c.pending, 'wait'], ['Approved', c.approved, 'ok'], ['Disapproved', c.rejected, 'bad']].map(([l, n, k]) => `<div class="stat ${k}"><b>${n}</b><span>${l}</span></div>`).join(''); };
const chips = (el, cur, c) => { el.innerHTML = [['all', 'All', c.total], ['pending', 'Pending', c.pending], ['approved', 'Approved', c.approved], ['rejected', 'Disapproved', c.rejected]].map(([k, l, n]) => `<button class="chip" data-k="${k}" aria-pressed="${k === cur}">${l} · ${n}</button>`).join(''); };
const bar = c => c.total ? `<i style="width:${c.approved / c.total * 100}%;background:var(--ok)"></i><i style="width:${c.pending / c.total * 100}%;background:var(--wait)"></i><i style="width:${c.rejected / c.total * 100}%;background:var(--bad)"></i>` : '';
const comment = a => {
  if (!a.admin_comment) return '';
  const who = a.decided_by === 'ai' ? 'AI reviewer' : 'Admin comment';
  const label = a.status === 'pending' ? 'Previous comment' : who + (a.reviewed_at ? ' · ' + ago(a.reviewed_at) : '');
  return `<p class="cm ${a.status === 'approved' ? 'okc' : ''}"><small>${esc(label)}</small>${esc(a.admin_comment)}</p>`;
};
const STALE = 5 * 60 * 1000;
const qaRunning = a => a.qa_status === 'running' && Date.now() - Date.parse(a.qa_at || 0) < STALE;
// one line saying where the AI check stands
function aiLine(a) {
  if (a.qa_status === 'none' || !a.qa_status) return a.recording_path || a.transcript ? '' : '<div class="ai muted">No call recording</div>';
  if (qaRunning(a)) return '<div class="ai run"><span class="dot"></span>AI is checking the call…</div>';
  if (a.qa_status === 'waiting' || a.qa_status === 'running') return '<div class="ai run"><span class="dot"></span>Waiting for the AI check</div>';
  if (a.qa_status === 'skipped') return `<div class="ai muted">AI check skipped${a.qa_error ? ' — ' + esc(a.qa_error) : ''}. An admin reviews it.</div>`;
  if (a.qa_status === 'error') return `<div class="ai badc">AI check didn’t finish: ${esc(a.qa_error || 'unknown error')}${admin ? '' : ' An admin will review it.'}</div>`;
  const pass = a.qa_verdict === 'pass';
  const over = a.decided_by === 'admin' && ((pass && a.status === 'rejected') || (!pass && a.status === 'approved'));
  return `<div class="ai ${pass ? 'okc' : 'badc'}"><b>AI: ${pass ? 'Pass' : 'Fail'}</b>${a.qa_score != null ? ` · score ${esc(a.qa_score)}/100` : ''}${a.qa_rev && a.qa_rev !== a.rev ? ' · earlier version' : ''}${over ? ' · <span class="tag">Admin overrode the AI</span>' : ''}</div>`;
}
const MET = { yes: ['✓', 'ok'], no: ['✗', 'bad'], unclear: ['?', 'wait'] };
function aiReport(a) {
  const r = a.qa_report; if (!r) return '';
  const rules = (r.rules || []).map(x => `<li class="${(MET[x.met] || MET.unclear)[1]}"><span class="mk" aria-label="${esc(x.met)}">${(MET[x.met] || MET.unclear)[0]}</span><div><b>${esc(x.rule)}</b>${x.evidence ? `<q>${esc(x.evidence)}</q>` : ''}</div></li>`).join('');
  const det = (r.details || []).map(x => `<tr class="${(MET[x.matches] || MET.unclear)[1]}"><td>${esc(x.field)}</td><td>${esc(x.form_value)}</td><td>${esc(x.call_value)}</td><td>${(MET[x.matches] || MET.unclear)[0]}</td></tr>`).join('');
  const flags = (r.red_flags || []).filter(Boolean);
  return `<details class="rep" data-k="${esc(a.id)}:r"${openKeys.has(a.id + ':r') ? ' open' : ''}><summary>AI report</summary>
    <p>${esc(r.summary || '')}</p>
    ${rules ? `<h4>Rules</h4><ul class="rules">${rules}</ul>` : ''}
    ${det ? `<h4>Form vs. call</h4><div class="scroll"><table class="cmp"><thead><tr><th>Field</th><th>Form</th><th>Call</th><th></th></tr></thead><tbody>${det}</tbody></table></div>` : ''}
    ${flags.length ? `<h4>Look at</h4><ul class="flags">${flags.map(f => `<li>${esc(f)}</li>`).join('')}</ul>` : ''}
    <p class="small muted">Transcript quality: ${esc(r.transcript_quality || '—')}${r.checked_at ? ' · checked ' + esc(ago(r.checked_at)) : ''}</p>
  </details>`;
}
const mmss = t => t == null ? '' : Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0');
function callBlock(a) {
  const hasT = a.transcript && a.transcript.trim();
  if (!a.recording_path && !hasT) return '';
  const tx = Array.isArray(a.transcript_chunks) && a.transcript_chunks.length
    ? a.transcript_chunks.map(c => `<p><time>${esc(mmss(c.start))}</time>${esc(c.text)}</p>`).join('')
    : `<p>${esc(a.transcript || '')}</p>`;
  const play = !a.recording_path ? ''
    : `<span class="aslot" data-rp="${esc(a.recording_path)}">${playUrls.get(a.recording_path)?.exp > Date.now() ? `<audio controls preload="none" src="${esc(playUrls.get(a.recording_path).url)}"></audio>`
    : `<button class="btn sm" type="button" data-play="${esc(a.id)}">▶ Play call${a.recording_seconds ? ' · ' + esc(mmss(a.recording_seconds)) : ''}</button>`}</span>`;
  return `<div class="call">${play}
    ${hasT ? `<details class="rep" data-k="${esc(a.id)}:t"${openKeys.has(a.id + ':t') ? ' open' : ''}><summary>Transcript</summary><div class="tx">${tx}</div><p class="small muted">Made automatically, so names and numbers may be misheard.</p></details>` : ''}</div>`;
}
// keep open reports and playing calls as they are when the list refreshes
const openKeys = new Set(), playUrls = new Map();
document.addEventListener('toggle', e => { const d = e.target; if (d.matches && d.matches('details[data-k]')) d.open ? openKeys.add(d.dataset.k) : openKeys.delete(d.dataset.k); }, true);
// Re-render a list but move the existing <audio> players into the new cards, so a call that is
// playing keeps playing (moving a media element within the same task doesn't pause it).
function keepAudio(el, html) {
  const live = new Map([...el.querySelectorAll('.aslot audio')].map(x => [x.closest('.aslot').dataset.rp, x]));
  el.innerHTML = html;
  if (live.size) el.querySelectorAll('.aslot').forEach(slot => { const x = live.get(slot.dataset.rp); if (x) slot.replaceChildren(x); });
}
const outcomePill = a => a.outcome ? `<span class="pill out ${esc(a.outcome)}">${esc(OUT[a.outcome] || a.outcome)}</span>` : '';
// play a recording: signed link from the private bucket, made when asked
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-play]'); if (!b) return;
  const a = appts.find(x => x.id === b.dataset.play); if (!a?.recording_path) return;
  b.disabled = true;
  const { data, error } = await sb.storage.from('recordings').createSignedUrl(a.recording_path, 3600);
  b.disabled = false;
  if (error || !data?.signedUrl) { toast('Couldn’t open the recording.'); return; }
  playUrls.set(a.recording_path, { url: data.signedUrl, exp: Date.now() + 50 * 60 * 1000 });
  const au = document.createElement('audio'); au.controls = true; au.src = data.signedUrl; au.preload = 'auto';
  b.replaceWith(au); au.play().catch(() => {});
});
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
  keepAudio($('#mlist'), show.length ? show.map(a => `<article class="card">
    <div class="hd"><b>${esc(a.lead_name)}</b>${resub(a)}${outcomePill(a)}<span class="pill ${a.status}">${LBL[a.status]}</span></div>
    <div class="when">${whenLine(a)}</div>
    ${details(a)}${aiLine(a)}${comment(a)}${callBlock(a)}${aiReport(a)}
    ${a.status !== 'approved' && !qaRunning(a) ? `<div class="act"><button class="btn sm" data-edit="${esc(a.id)}">${a.status === 'rejected' ? 'Fix and resubmit' : 'Edit'}</button></div>` : ''}
  </article>`).join('') : `<div class="empty">${appts.length ? 'Nothing here with this filter.' : 'No submissions yet. Your appointments show up here once you submit them.'}</div>`);
}
$('#mchips').addEventListener('click', e => { const b = e.target.closest('[data-k]'); if (b) { mFilter = b.dataset.k; renderMine(); } });
$('#mlist').addEventListener('click', e => {
  const b = e.target.closest('[data-edit]'); if (!b) return;
  const a = appts.find(x => x.id === b.dataset.edit); if (!a) return;
  editing = a.id; fill(a); $('#editbar').hidden = false;
  REC = a.recording_path || a.transcript ? { state: 'kept', job: REC.job + 1, transcript: a.transcript } : { state: 'none', job: REC.job + 1 };
  recUi(REC.state === 'kept' ? 'Keeping the recording you already added. Remove it to add a different one.' : '', null, 'ok');
  $('#edittxt').textContent = `Editing ${a.lead_name} — saving sends it back for review`;
  $('#go').textContent = 'Resubmit for review'; location.hash = 'new'; route(); scrollTo(0, 0);
});

/* ---------------- calendar ---------------- */
let calMonth = (() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); })(), calDay = today();
function renderCalendar() {
  if (!me) return;
  const y = calMonth.getFullYear(), m = calMonth.getMonth();
  $('#calTitle').textContent = calMonth.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const by = {}; appts.forEach(a => (by[a.appt_date] ||= []).push(a));
  let h = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => `<div class="dow" role="columnheader">${d}</div>`).join('');
  for (let i = 0; i < 42; i++) {
    const d = new Date(y, m, 1 - new Date(y, m, 1).getDay() + i), k = ymd(d), rs = by[k] || [];
    if (i === 35 && d.getMonth() !== m) break;
    const c = count(rs);
    h += `<button type="button" class="day${d.getMonth() !== m ? ' other' : ''}${k === today() ? ' today' : ''}" data-day="${k}" aria-pressed="${k === calDay}" aria-label="${esc(d.toDateString())}: ${rs.length} appointment${rs.length === 1 ? '' : 's'}"><span class="dn">${d.getDate()}</span>${rs.length ? `<span class="dots">${c.approved ? `<i class="ok">${c.approved}</i>` : ''}${c.pending ? `<i class="wait">${c.pending}</i>` : ''}${c.rejected ? `<i class="bad">${c.rejected}</i>` : ''}</span>` : ''}</button>`;
  }
  $('#cal').innerHTML = h;
  renderDay();
}
function renderDay() {
  const box = $('#dayList');
  const rs = appts.filter(a => a.appt_date === calDay).sort((x, y) => String(x.appt_time).localeCompare(y.appt_time));
  $('#dayTitle').textContent = dfmt(calDay) + (rs.length ? ` · ${rs.length} appointment${rs.length === 1 ? '' : 's'}` : '');
  box.innerHTML = rs.length ? rs.map(a => `<article class="card" data-i="${esc(a.id)}">
    <div class="hd"><b>${esc(t12(a.appt_time))} · ${esc(a.lead_name)}</b>${outcomePill(a)}<span class="pill ${a.status}">${LBL[a.status]}</span></div>
    <div class="when">${esc(a.appt_type)} · ${esc(a.campaign)} campaign${admin ? ' · by ' + esc(nm(a.agent_id)) : ''}</div>
    ${details(a)}${aiLine(a)}
    ${admin && a.status === 'approved' ? `<div class="outc" role="group" aria-label="Outcome"><span>Outcome:</span>${Object.entries(OUT).map(([k, l]) => `<button class="chip" type="button" data-out="${k}" aria-pressed="${a.outcome === k}">${l}</button>`).join('')}</div>` : ''}
  </article>`).join('') : '<div class="empty">No appointments on this day.</div>';
}
$('#cal').addEventListener('click', e => { const b = e.target.closest('[data-day]'); if (!b) return; calDay = b.dataset.day; const [yy, mm] = calDay.split('-').map(Number); if (mm - 1 !== calMonth.getMonth()) calMonth = new Date(yy, mm - 1, 1); renderCalendar(); });
$('#calPrev').addEventListener('click', () => { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() - 1, 1); renderCalendar(); });
$('#calNext').addEventListener('click', () => { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 1); renderCalendar(); });
$('#calToday').addEventListener('click', () => { const d = new Date(); calMonth = new Date(d.getFullYear(), d.getMonth(), 1); calDay = today(); renderCalendar(); });

/* ---------------- admin: settings ---------------- */
function renderSettings() {
  $('#aiState').textContent = !aiReady ? 'Not set up' : qaCfg.qa_enabled !== false ? 'On' : 'Off';
  $('#aiHelp').textContent = aiReady
    ? 'Each call is transcribed in the agent’s browser, then Claude (Anthropic’s AI) compares the call with the submission and these rules. It decides straight away; you can override any decision on the Review page.'
    : 'The AI can’t run yet: add ANTHROPIC_API_KEY in Vercel (Settings → Environment Variables), then redeploy. Until then, submissions wait for an admin.';
  if (document.activeElement?.closest?.('#setF')) return;
  $('#sQa').checked = qaCfg.qa_enabled !== false; $('#sRec').checked = qaCfg.require_recording !== false;
  $('#sRules').value = qaCfg.qa_criteria || '';
}
$('#setF').addEventListener('submit', async e => {
  e.preventDefault();
  const msg = $('#setMsg'); msg.className = 'msg'; msg.textContent = '';
  const body = { qa_enabled: $('#sQa').checked, require_recording: $('#sRec').checked, qa_criteria: $('#sRules').value.trim(), updated_at: new Date().toISOString() };
  if (body.qa_enabled && body.qa_criteria.length < 10) { msg.textContent = 'Write at least one rule for the AI to check.'; $('#sRules').focus(); return; }
  const b = $('#setBtn'); b.disabled = true;
  const { data, error } = await sb.from('settings').update(body).eq('id', 1).select().single();
  b.disabled = false;
  if (error) { msg.textContent = dbErr(error, 'Couldn’t save the settings.'); return; }
  qaCfg = data; document.activeElement?.blur(); renderSettings(); renderRecLead(); toast('Settings saved');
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
  keepAudio($('#rlist'), show.length ? show.map(a => `<article class="card" data-i="${esc(a.id)}">
    <div class="hd"><b>${esc(a.lead_name)}</b>${phones[digits(a.phone)] > 1 ? '<span class="tag">Possible duplicate</span>' : ''}${resub(a)}${outcomePill(a)}<span class="pill ${a.status}">${LBL[a.status]}${a.status !== 'pending' && a.decided_by ? (a.decided_by === 'ai' ? ' · AI' : ' · admin') : ''}</span></div>
    <div class="when">${whenLine(a)} · by ${esc(nm(a.agent_id))}, ${esc(ago(a.updated_at))}</div>
    ${details(a)}${aiLine(a)}${comment(a)}${callBlock(a)}${aiReport(a)}
    ${a.status === 'approved' ? `<div class="outc" role="group" aria-label="Outcome"><span>Outcome:</span>${Object.entries(OUT).map(([k, l]) => `<button class="chip" type="button" data-out="${k}" aria-pressed="${a.outcome === k}">${l}</button>`).join('')}</div>` : ''}
    <div class="act">${a.status !== 'approved' ? '<button class="btn sm ok" data-do="approve">Approve</button>' : ''}${a.status !== 'rejected' ? '<button class="btn sm bad" data-do="reject">Disapprove…</button>' : ''}${a.status !== 'pending' ? '<button class="btn sm" data-do="reset">Move back to pending</button>' : ''}${a.transcript && !qaRunning(a) ? '<button class="btn sm" data-do="rerun">Run AI check again</button>' : ''}<button class="btn sm" data-do="del">Delete</button></div>
    <div class="rj" hidden><label for="r-${esc(a.id)}">Reason for disapproval (the agent sees this) <i>*</i></label><textarea id="r-${esc(a.id)}" placeholder="e.g. Lead says they never agreed to a meeting"></textarea><div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn sm bad" data-do="confirm">Disapprove</button><button class="btn sm" data-do="cancel">Cancel</button></div></div>
  </article>`).join('') : `<div class="empty">${appts.length ? 'No submissions match these filters.' : 'No submissions yet.'}</div>`);
}
async function decide(id, status, admin_comment = '') {
  const { error } = await sb.from('appointments').update({ status, admin_comment }).eq('id', id);
  if (error) { toast(dbErr(error, 'Could not save the decision. Try again.')); return; }
  toast(status === 'approved' ? 'Approved' : status === 'rejected' ? 'Disapproved — the agent will see your reason' : 'Moved back to pending');
  loadData();
}
async function setOutcome(id, outcome) {
  const a = appts.find(x => x.id === id);
  const { error } = await sb.from('appointments').update({ outcome: a?.outcome === outcome ? null : outcome }).eq('id', id);
  if (error) { toast(dbErr(error, 'Could not save the outcome.')); return; }
  toast(a?.outcome === outcome ? 'Outcome cleared' : 'Outcome saved: ' + OUT[outcome]); loadData();
}
document.addEventListener('click', e => { const b = e.target.closest('[data-out]'); if (b) setOutcome(b.closest('[data-i]').dataset.i, b.dataset.out); });
async function rerunQa(id, b) {
  b.disabled = true; b.textContent = 'AI is checking…';
  try {
    const r = await api('/api/qa', 'POST', { id, force: true });
    toast(r.skipped ? r.message : `AI: ${r.verdict === 'pass' ? 'pass — approved' : 'fail — disapproved'} (score ${r.score})`);
  } catch (err) { toast('AI check: ' + err.message); }
  loadData();
}
$('#rlist').addEventListener('click', async e => {
  const b = e.target.closest('[data-do]'); if (!b) return;
  if (b.dataset.do === 'rerun') return rerunQa(b.closest('.card').dataset.i, b);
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
  const cols = ['Agent', 'Status', 'Decided by', 'AI verdict', 'AI score', 'Outcome', 'Lead name', 'Phone', 'Email', 'State', 'Zip', 'Address', 'Date', 'Time', 'Campaign', 'Type', 'Comment', 'Submitted'];
  const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const txt = [cols.map(q).join(',')].concat(rows.map(a => [nm(a.agent_id), LBL[a.status], a.decided_by === 'ai' ? 'AI' : a.decided_by === 'admin' ? 'Admin' : '', a.qa_verdict || '', a.qa_score ?? '', OUT[a.outcome] || '', a.lead_name, a.phone, a.email, a.state, a.zip, a.address, a.appt_date, t12(a.appt_time), a.campaign, a.appt_type, a.admin_comment, a.created_at].map(q).join(','))).join('\n');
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
  const per = ids.map(id => {
    const rs = appts.filter(a => a.agent_id === id);
    const showed = rs.filter(a => a.outcome === 'showed' || a.outcome === 'sold').length, noshow = rs.filter(a => a.outcome === 'no_show').length;
    const sold = rs.filter(a => a.outcome === 'sold').length, ai = rs.filter(a => a.qa_verdict), aiPass = ai.filter(a => a.qa_verdict === 'pass').length;
    return { id, last: rs.reduce((m, a) => Math.max(m, Date.parse(a.created_at)), 0), showed, noshow, sold, aiN: ai.length, aiPass, ...count(rs) };
  }).sort((x, y) => y.total - x.total);
  $('#agents').innerHTML = per.length ? per.map(x => `<div class="ag"><div><b>${esc(nm(x.id))}</b><small>${esc(people.get(x.id)?.phone || '')}${x.last ? (people.get(x.id)?.phone ? ' · ' : '') + 'last ' + esc(ago(x.last)) : ''}</small></div><div class="bar">${bar(x)}</div><small>${x.total} submitted · ${x.total ? Math.round(x.approved / x.total * 100) : 0}% approved${x.aiN ? ` · AI pass ${Math.round(x.aiPass / x.aiN * 100)}%` : ''}${x.showed + x.noshow ? ` · show rate ${Math.round(x.showed / (x.showed + x.noshow) * 100)}%` : ''}${x.sold ? ` · ${x.sold} sold` : ''}</small></div>`).join('')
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
    aiReady = !!cfg.j.aiReady;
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
