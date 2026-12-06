# GEMORIA — Retailer-Gated Wholesale Catalogue

A zero-server, free-tier wholesale jewellery catalogue and admin system built with plain HTML/CSS/ES modules, **Supabase** (Auth, Postgres + RLS, private license storage), **Cloudflare R2** (private catalogue photos), **Cloudflare Workers** (HMAC-signed image delivery & uploads), and **Cloudflare Pages** (static hosting + security headers).

---

## Folder Structure

```text
/index.html                 Public showcase (hides catalogue, shows Register/Login CTAs)
/register.html              Retailer sign-up + license upload (PDF/JPG/PNG, max 5 MB)
/login.html                 Sign in + forgot password
/reset.html                 Set new password / change password
/pending.html               Verification status screen (pending / rejected / suspended)
/catalog.html               Approved retailers only: categories, search, lightbox, WhatsApp enquire
/admin/index.html           Admin dashboard + add/remove admins
/admin/retailers.html       Review retailers, open 60s license links, approve/reject/suspend
/admin/catalog.html         Category manager + batch drag-and-drop WebP photo uploader
/assets/css/app.css         Shared burgundy + Playfair Display + Inter design system
/assets/js/                 config.js, supabase.js, auth.js, api.js, ui.js
/worker/                    Cloudflare Worker (src/index.js, wrangler.toml)
/supabase/schema.sql        Postgres tables, RLS policies, triggers, private storage bucket
/_headers                   Cloudflare Pages security headers & CSP
/.github/workflows/         Optional keep-awake cron for Supabase free tier
```

---

## Click-by-Click Setup Guide

### 1. Create Supabase Project
1. Go to [supabase.com](https://supabase.com) and create a new **Free** project.
2. Open **Project Settings → API** and copy:
   - **Project URL** (`https://<ref>.supabase.co`)
   - **anon / public key** (safe for browser & Worker)
3. Open **Authentication → Providers → Email** and ensure **Confirm email** is **Enabled**.
4. Open **Authentication → URL Configuration**:
   - **Site URL**: `https://gemoriajewels.com`
   - **Redirect URLs**: add `https://gemoriajewels.com/pending.html`, `https://gemoriajewels.com/reset.html`, and `http://localhost:8080/*`.

### 2. Run `supabase/schema.sql`
1. Open **SQL Editor** in your Supabase Dashboard.
2. Paste the entire contents of `supabase/schema.sql` and click **Run**.
3. This creates `profiles`, `categories`, `items`, helper functions (`is_admin()`, `is_approved()`), Row Level Security policies, the sign-up trigger, and the private `licenses` storage bucket.

### 3. Verify the `licenses` Bucket
1. Open **Storage → Buckets**.
2. Confirm `licenses` exists and is marked **Private** (not Public).
3. Policies are already applied by `schema.sql`: retailers can upload only to `licenses/<their-uid>/...`, and only admins can generate 60-second signed links to read them.

### 4. Create the Cloudflare R2 Bucket
1. Log in to the [Cloudflare Dashboard](https://dash.cloudflare.com) → **R2 Object Storage → Create bucket**.
2. Name it `gemoria-catalog`.
3. **Do NOT** enable the `r2.dev` public URL — the bucket must remain private.

### 5. Deploy the Cloudflare Worker (`api.gemoriajewels.com`)
1. Install Wrangler if needed: `npm install -g wrangler` and run `wrangler login`.
2. Generate a 64-character random signing secret:
   ```bash
   openssl rand -hex 32
   ```
3. From the `worker/` directory, set the three Worker secrets:
   ```bash
   cd worker
   wrangler secret put SUPABASE_URL
   wrangler secret put SUPABASE_ANON_KEY
   wrangler secret put IMAGE_SIGNING_SECRET
   ```
4. Deploy the Worker:
   ```bash
   wrangler deploy
   ```
5. In Cloudflare Dashboard → **Workers & Pages → `gemoria-api` → Settings → Domains & Routes → Add → Custom Domain**, add `api.gemoriajewels.com`.

### 6. Configure the Front End & Deploy Cloudflare Pages
1. Edit `/assets/js/config.js` and fill in:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `WHATSAPP_NUMBER` (digits only with country code, e.g. `9198XXXXXXXX`)
   - `CONTACT_EMAIL`
2. Also update `CONFIG` at the bottom of `/index.html` with your `whatsapp` and `email`.
3. Push this folder to GitHub (or upload directly in **Cloudflare Dashboard → Workers & Pages → Create → Pages**):
   - Build command: *(leave empty — no build step)*
   - Build output directory: `/`
4. Under **Custom domains**, add `gemoriajewels.com` and `www.gemoriajewels.com`.

### 7. Create Your First Admin
1. Open `https://gemoriajewels.com/register.html` and register your own personal admin account (confirm your email if prompted).
2. In Supabase Dashboard → **Authentication → Users**, copy your User `UID`.
3. In **SQL Editor**, run:
   ```sql
   update public.profiles
   set role = 'admin', status = 'approved'
   where id = '<YOUR-USER-UID>';
   ```
4. Sign in at `/login.html` — you will be routed to `/admin/index.html`.

---

## Free-Tier Guardrails & Limits

- **Supabase Free**: 500 MB Postgres database, 1 GB Storage (used only for small retailer licenses), 50,000 MAUs. Projects pause after ~7 days of inactivity — add `SUPABASE_URL` and `SUPABASE_ANON_KEY` as GitHub repository secrets to enable `.github/workflows/keepalive.yml`.
- **Supabase Built-in Email**: Rate-limited (approx. 2–4 emails/hour on the default sender). For reliable registration, reset, and approval emails, plug in a free SMTP provider (**Brevo** — 300 emails/day free, or **Resend** — 100 emails/day free) under **Supabase → Project Settings → Authentication → SMTP Settings**.
- **Cloudflare R2 Free**: 10 GB storage, 1M Class A writes/month, 10M Class B reads/month, **$0 egress**.
- **Cloudflare Workers Free**: 100,000 requests/day (check current limits in Cloudflare Dashboard). Batch `/sign` requests (up to 100 keys per call) and hourly-rounded `Cache-Control: private, max-age=3600` keep Worker requests minimal.

---

## Manual Test Checklist

1. **Register**: Sign up at `/register.html` with a PDF/JPG/PNG license (<= 5 MB); confirm email; verify redirect to `/pending.html`.
2. **Pending**: Confirm `/catalog.html` and `/admin/index.html` redirect back to `/pending.html`.
3. **Reject**: As admin in `/admin/retailers.html`, click **View License** (verify 60s link works), then **Reject** with a reason. Log in as the retailer and verify `/pending.html` shows `REJECTED` + reason.
4. **Approve**: As admin, click **Approve** on the retailer (and optionally **Email Approved**).
5. **View Catalogue**: Log in as the approved retailer -> `/catalog.html` loads categories, thumbnails, search, lightbox, and pre-filled WhatsApp enquiry.
6. **Upload 10 Photos**: In `/admin/catalog.html`, drag-and-drop 10 photos into a category; verify WebP compression, per-file progress, and parallel upload.
7. **Reorder & Hide**: Reorder items (`↑`/`↓`), toggle **Hide**/**Show**, and verify changes appear immediately in `/catalog.html`.
8. **Delete**: Delete an item in `/admin/catalog.html` and confirm it disappears from both DB and R2.
9. **Expired Image Link**: Take a signed `/img/...` URL and change `?e=` or `?s=`; confirm Worker returns `403 Forbidden`.
10. **Logged-Out Access**: Visit `/catalog.html`, `/admin/index.html`, or call `POST /sign` without a token; confirm redirect to `/login.html` / `403`.
11. **Wrong-Role Access**: As an approved retailer, visit `/admin/index.html` or call `POST /upload`; confirm redirect / `403`.
12. **Role Escalation Test**: Try updating `profiles.role` or `profiles.status` directly via Supabase JS as a retailer; confirm the `protect_profile_fields` trigger blocks it.
13. **Password Reset**: Test **Forgot password?** on `/login.html` -> email link -> `/reset.html`.

---

## How to Change Things Later

- **Add a category**: Go to `/admin/catalog.html`, enter the category name, and click **Add Category**.
- **Change a photo**: Delete the old item in `/admin/catalog.html` and drop the new photo in the same category.
- **Add another admin**: Have the staff member register at `/register.html`, then enter their email in **Manage Admins** on `/admin/index.html` and click **Grant Admin Access**.
- **Rotate the signing secret**: Run `openssl rand -hex 32` and `wrangler secret put IMAGE_SIGNING_SECRET` inside `worker/`. Existing cached image URLs expire at the top of the hour and new ones are signed automatically.
