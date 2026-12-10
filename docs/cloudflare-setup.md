# Cloudflare setup (owner steps)

The whole shop runs on one Cloudflare account. There is no Supabase.

| Part | Cloudflare product | Binding in `wrangler.jsonc` |
| --- | --- | --- |
| Website and admin | Workers (with static assets) | `main`, `assets` |
| Database | D1 (SQLite) | `DB` |
| Product photos | R2, served at `/media/<file>` | `IMAGES` |
| Admin sign-in | Zero Trust Access | `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` |
| Rate limits and save lock | Durable Objects | `REQUEST_LIMITER`, `COMMERCE_LOCK` |

Durable Objects need the **Workers Paid** plan ($5/month).

## Run it locally

Everything runs on your computer with local copies of D1, R2 and the Durable Objects (in `.wrangler/state`). No Cloudflare account is needed.

```sh
npm ci
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
```

Open the address that `npm run dev` prints. `/admin` signs you in as `BNG_DEV_ADMIN_EMAIL` from `.dev.vars`. This shortcut never works when `NODE_ENV` is `production`.

## First deployment

The shop runs on **the shop's own Cloudflare account**, not the developer's:

1. The shop signs up at cloudflare.com with a long-term business email, adds its payment card (R2 photo storage needs one; the Workers Free plan is enough to start, switch to Workers Paid only if the logs show "exceeded CPU" errors) and turns on two-factor sign-in.
2. The shop invites the developer under **Manage Account → Members** with the **Administrator** role, and stays Super Administrator.
3. The developer accepts, then runs the steps below with `npx wrangler login` on their own login, choosing the shop's account when asked.

Run these in the project folder after `npx wrangler login`.

1. Create the database: `npx wrangler d1 create boys-and-girlz`. Paste the printed `database_id` into `wrangler.jsonc` in place of `<D1_DATABASE_ID>`.
2. Create the photo bucket: `npx wrangler r2 bucket create boys-and-girlz-images`.
3. Create the tables and starting data: `npm run db:migrate`.
4. Set the quote signing secret to a long random value: `npx wrangler secret put QUOTE_SECRET`.
5. Protect the admin with Cloudflare Access:
   - In **Zero Trust → Access → Applications**, add a **Self-hosted** application for the shop's domain with the path `admin` (this covers `/admin` and everything under it).
   - Add an **Allow** policy that includes only the owner's email address.
   - Copy the application's **AUD tag**. Copy your team domain from **Settings → Custom pages** (for example `boysandgirlz.cloudflareaccess.com`).
   - Put both into `wrangler.jsonc` as `ACCESS_AUD` and `ACCESS_TEAM_DOMAIN`.
6. Set `VITE_PUBLIC_SITE_URL` in `.env` to the shop's HTTPS address, then build and deploy: `npm run build` and `npx wrangler deploy`.

If the Access values are missing, the admin refuses everyone (403). It never falls back to an open admin.

## Later changes

- **New database change:** add the next numbered file to `d1/migrations/`, run `npm run db:migrate:local` to try it, then `npm run db:migrate` for the live database.
- **Backups:** D1 Time Travel restores the database to any minute in the last 30 days (`npx wrangler d1 time-travel restore boys-and-girlz --timestamp=...`).
- **Photos** are named by random ID and never overwritten, so the Worker serves them with a one-year cache.

## How saves stay safe on D1

D1 does not support multi-step database transactions. The app handles this in two ways:

- **One save at a time.** Every sale, return, purchase and stock change takes a shop-wide lock (the `CommerceLock` Durable Object) first. Two tills can never change the same stock at the same moment. If a save waits more than 15 seconds, the owner sees "The shop is busy saving another change. Please try again."
- **Check first, then write.** A sale checks stock, credit, gift cards and that the accounting entry balances before it writes anything. Most failures therefore stop before any data changes.

What is still possible: if the Worker crashes in the middle of writing a sale, part of the sale can be saved without the rest. This is rare. Check the journal and stock movements for that order if it happens.
