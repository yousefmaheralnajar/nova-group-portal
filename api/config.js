// Public settings the browser needs: the Supabase URL and its public (anon) key.
// The anon key is safe to expose; row-level security in the database protects the data.
export default function handler(req, res) {
  const url = process.env.SUPABASE_URL || '';
  const anonKey = process.env.SUPABASE_ANON_KEY || '';
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.status(url && anonKey ? 200 : 500).end(JSON.stringify(url && anonKey ? { url, anonKey } : { error: 'Server not configured' }));
}
