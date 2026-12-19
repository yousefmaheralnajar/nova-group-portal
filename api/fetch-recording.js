// Saves a call recording from a link the agent pasted into the private "recordings" bucket,
// so the browser can transcribe it (most dialer links can't be read by a web page directly).
//
// POST /api/fetch-recording { link }   (Authorization: Bearer <user access token>)
//   → { path, contentType, size }
// Safety: http(s) only, public internet addresses only (checked at connect time, on every
// redirect), at most 50 MB, 45 seconds.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { serviceClient, settings, send, readBody, reason, requireUser } from './_lib.js';

const MAX_BYTES = 50 * 1024 * 1024;
const TIMEOUT_MS = 45_000;
const EXT = { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav',
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a', 'audio/aac': 'aac', 'audio/ogg': 'ogg', 'audio/webm': 'webm',
  'audio/flac': 'flac', 'audio/x-flac': 'flac', 'video/mp4': 'mp4', 'video/webm': 'webm' };
const BY_EXT = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg',
  opus: 'audio/ogg', webm: 'audio/webm', flac: 'audio/flac', mp4: 'video/mp4' };

class LinkError extends Error {}

export function isPublicAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;        // carrier-grade NAT
    if (a === 169 && b === 254) return false;                  // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 168 || (b === 0 && ip.startsWith('192.0.0.')))) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    return true;
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    if (x === '::' || x === '::1') return false;
    const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPublicAddress(mapped[1]);
    if (/^(fc|fd|fe8|fe9|fea|feb|ff)/.test(x)) return false;  // unique-local, link-local, multicast
    if (x.startsWith('64:ff9b:') || x.startsWith('2001:db8') || x.startsWith('100::')) return false;
    return true;
  }
  return false;
}

// DNS lookup that refuses private addresses, used for the actual connection (no rebinding gap).
function safeLookup(host, opts, cb) {
  dns.lookup(host, { all: true }, (err, list) => {
    if (err) return cb(err);
    const ok = (list || []).filter(r => isPublicAddress(r.address));
    if (!ok.length) return cb(new LinkError('That link points to a private address, so it can’t be used.'));
    if (opts && opts.all) return cb(null, ok);
    cb(null, ok[0].address, ok[0].family);
  });
}

function get(url, hops = 0) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch { return reject(new LinkError('That doesn’t look like a link. Copy the full address, starting with https://')); }
    if (!['http:', 'https:'].includes(u.protocol)) return reject(new LinkError('Only http:// and https:// links can be used.'));
    if (u.username || u.password) return reject(new LinkError('Links with a username or password in them can’t be used.'));
    if (net.isIP(u.hostname.replace(/^\[|\]$/g, '')) && !isPublicAddress(u.hostname.replace(/^\[|\]$/g, '')))
      return reject(new LinkError('That link points to a private address, so it can’t be used.'));
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.get(u, { lookup: safeLookup, timeout: TIMEOUT_MS, headers: { 'User-Agent': 'NovaGroupPortal/1.0', Accept: 'audio/*,video/*,*/*;q=0.5' } }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (hops >= 5) return reject(new LinkError('That link redirects too many times.'));
        return resolve(get(new URL(res.headers.location, u).href, hops + 1));
      }
      if (res.statusCode === 401 || res.statusCode === 403)
        { res.resume(); return reject(new LinkError('That link needs a login. Download the recording and upload the file instead.')); }
      if (res.statusCode !== 200) { res.resume(); return reject(new LinkError(`The link didn’t work (error ${res.statusCode}). Check it, or upload the file instead.`)); }
      const len = Number(res.headers['content-length'] || 0);
      if (len > MAX_BYTES) { res.destroy(); return reject(new LinkError('That recording is bigger than 50 MB. Upload a smaller file.')); }
      const parts = []; let size = 0;
      res.on('data', c => { size += c.length; if (size > MAX_BYTES) { res.destroy(); reject(new LinkError('That recording is bigger than 50 MB. Upload a smaller file.')); } else parts.push(c); });
      res.on('end', () => resolve({ buf: Buffer.concat(parts), type: String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase(), finalUrl: u }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new LinkError('The link took too long to download. Upload the file instead.')));
    req.on('error', e => reject(e instanceof LinkError ? e : new LinkError(/ENOTFOUND|EAI_AGAIN/.test(e.code || '') ? 'That link’s website couldn’t be found. Check the link.' : 'Couldn’t download from that link. Upload the file instead.')));
  });
}

// Recognise audio by its first bytes when the server doesn't say what it is.
function sniff(buf) {
  const s = buf.subarray(0, 12);
  if (s.toString('latin1', 0, 3) === 'ID3' || (s[0] === 0xff && (s[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (s.toString('latin1', 0, 4) === 'RIFF' && s.toString('latin1', 8, 12) === 'WAVE') return 'audio/wav';
  if (s.toString('latin1', 4, 8) === 'ftyp') return 'audio/mp4';
  if (s.toString('latin1', 0, 4) === 'OggS') return 'audio/ogg';
  if (s.toString('latin1', 0, 4) === 'fLaC') return 'audio/flac';
  if (s[0] === 0x1a && s[1] === 0x45 && s[2] === 0xdf && s[3] === 0xa3) return 'audio/webm';
  return '';
}

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return send(res, 405, { error: 'Method not allowed' }); }
  const sb = serviceClient();
  if (!sb) return send(res, 500, { error: settings().serverProblems.join(' ') });
  try {
    const me = await requireUser(req, res, sb); if (!me) return;
    const link = String(readBody(req).link || '').trim();
    if (!link) return send(res, 400, { error: 'Paste the recording link first.' });
    const { buf, type, finalUrl } = await get(link);
    let ct = EXT[type] ? type : '';
    if (!ct) ct = sniff(buf) || BY_EXT[(finalUrl.pathname.split('.').pop() || '').toLowerCase()] || '';
    if (!ct || /text\/html/.test(type) && !sniff(buf))
      return send(res, 400, { error: 'That link opens a web page, not the audio file. Use the recording’s direct download link, or download it and upload the file.' });
    if (buf.length < 1000) return send(res, 400, { error: 'That file is too small to be a call recording.' });
    const path = `${me.id}/${randomUUID()}.${EXT[ct] || 'mp3'}`;
    const { error } = await sb.storage.from('recordings').upload(path, buf, { contentType: ct, upsert: false });
    if (error) throw error;
    return send(res, 200, { path, contentType: ct, size: buf.length });
  } catch (e) {
    if (e instanceof LinkError) return send(res, 400, { error: e.message });
    console.error(e);
    if (/bucket not found/i.test(String(e?.message))) return send(res, 500, { error: 'The recordings storage isn’t set up. In Supabase open SQL Editor, paste all of the newest supabase/schema.sql and press Run.' });
    return send(res, 500, { error: reason(e) });
  }
}
