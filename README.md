# Nova Group — appointment portal

Agents submit appointments and track whether each one is approved or disapproved.
Admins review every submission, approve or disapprove it with a reason, see each
agent's numbers, and manage who can sign in.

- **Hosting:** Vercel (static site + three serverless functions in `api/`)
- **Logins and database:** Supabase (email + password accounts, Postgres with row-level security)

## Go live (about 10 minutes)

### 1. Create the database (Supabase)
1. Sign in at [supabase.com](https://supabase.com) → **New project**. Name it `nova-group`, pick the region closest to your team, set a database password (keep it somewhere safe) and create it.
2. When it's ready, open **SQL Editor** → **New query**, paste the whole of [`supabase/schema.sql`](supabase/schema.sql) and press **Run**. You should see "Success. No rows returned".
3. Open **Authentication → Sign In / Providers** and turn **off** "Allow new users to sign up". (Only admins create accounts, from the portal's Team page.)
4. Open **Project Settings → API Keys** (or **Data API**) and keep this tab open. You need:
   - **Project URL** (looks like `https://abcd1234.supabase.co`)
   - **anon / publishable** key
   - **service_role / secret** key — never share this one.

### 2. Deploy the site (Vercel)
1. Sign in at [vercel.com](https://vercel.com) → **Add New… → Project** → import this GitHub repository.
2. Leave **Framework Preset** as **Other** and every build setting as it is (`vercel.json` handles them).
3. Open **Environment Variables** and add:

   | Name | Value |
   |---|---|
   | `SUPABASE_URL` | the Project URL |
   | `SUPABASE_ANON_KEY` | the anon / publishable key |
   | `SUPABASE_SERVICE_ROLE_KEY` | the service_role / secret key |
   | `SETUP_TOKEN` | any long random text you make up, e.g. `nova-7Kp2-xQ9m-41aa` |

4. Press **Deploy**. You get an address like `https://nova-group-portal.vercel.app`.

### 3. Create your admin account
Open `https://<your-site>/?setup=<your SETUP_TOKEN>` and fill in your name, email and password.
This works only once, while no admin exists. You're then signed in as admin.

### 4. Point password-reset emails at your site
In Supabase → **Authentication → URL Configuration**, set **Site URL** to your Vercel address
and add the same address to **Redirect URLs**.

### 5. Add your team
In the portal go to **Team → Add an account**. Choose Agent or Admin, press **Generate** for a
temporary password, then **Copy details** and send them to the person. They can change their
password under **My account**.

## Who can do what
Enforced by the database itself (`supabase/schema.sql`), not just the screens:

| | Agent | Admin |
|---|---|---|
| Submit appointments | ✓ (as themselves only) | |
| See appointments | only their own | all |
| Edit an appointment | their own, until approved; editing sends it back to pending | |
| Approve / disapprove | | ✓ (disapproving needs a reason) |
| Delete appointments | | ✓ |
| Create accounts, change roles, deactivate, reset passwords | | ✓ |

Deactivated accounts can't sign in and lose access straight away.

## Custom domain
Vercel → your project → **Settings → Domains** → add e.g. `portal.yourdomain.com` and follow
the DNS instructions. Then update the Site URL in step 4.

## Project layout
```
public/          the site (index.html, app.js, styles.css)
api/config.js    gives the browser the public Supabase URL + anon key
api/users.js     admin-only account management (uses the service key)
api/setup.js     one-time first-admin creation (needs SETUP_TOKEN)
supabase/schema.sql   tables, security rules and triggers (safe to re-run)
```

## Later: confirmation emails
With a work email on your domain, add an email service such as Resend and send the
confirmation from a new `api/` function right after an appointment is inserted.
