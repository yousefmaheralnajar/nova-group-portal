// Public settings the browser needs: the Supabase URL and its public (anon) key.
// The anon key is safe to expose; row-level security in the database protects the data.
// A secret key is never sent, even if the two keys were swapped in Vercel.
import { settings, send } from './_lib.js';

export default function handler(req, res) {
  const s = settings();
  if (s.publicProblems.length) return send(res, 500, { error: 'config', problems: s.publicProblems });
  return send(res, 200, { url: s.url, anonKey: s.anonKey });
}
