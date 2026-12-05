# Boys & Girlz

Developer handoff · 26 November 2026  
**Edits by Zeina Mouslmany**

Boys & Girlz is a bilingual English/Arabic children's storefront and a single-owner retail system. The storefront, inventory, POS, online checkout, returns, and financial reporting use one Supabase PostgreSQL database. React 19, TypeScript, and React Router 7 provide the server-rendered interface. Node.js 24 and Express 5 serve the application. Prisma 7 handles transactional writes. Supabase provides Auth, Storage, row-level security, and Realtime catalog updates.

## Cloudflare migration draft

The `cloudflare-migration` branch builds a Cloudflare Worker with static assets and also retains a separate Node build for Render. See [the migration and owner setup guide](docs/cloudflare-migration.md) for `.dev.vars`, Hyperdrive, verification, and cutover instructions. No deployment is performed by the verification commands.

## Run the full app locally

Install **Node.js 24** with npm and start **Docker Desktop** or a compatible Docker engine. Extract the ZIP and open a terminal in the folder containing `package.json`. The first setup downloads the Supabase containers.

```sh
npm ci --include=dev --include=optional
npm run local:setup
npm start
```

- Open the [storefront](http://127.0.0.1:5181/) or [owner administration](http://127.0.0.1:5181/admin). Local Supabase Studio is at [port 54323](http://127.0.0.1:54323/).
- Setup writes the local connection settings to `.env`, generates the Prisma client, applies migrations, and provisions the owner account. Read the generated login from `.data/admin-login.txt` on your machine. A fresh local stack starts with an empty product catalog and sample-sale mode enabled.
- Stop the web server with Ctrl+C. Run `npm run local:stop` to stop the local database services and preserve their data. Use `npm run local:setup` to restart them.

## Find the code

| Location | Responsibility |
| --- | --- |
| `src/routes.ts`, `src/routes/` | Public and owner routes, server loaders and form actions |
| `src/pages/`, `src/components/`, `src/state/`, `src/i18n/` | Storefront, bag, wishlist, language and RTL presentation |
| `src/admin/commerce/` | POS, camera reader, inventory labels, product editor, orders and reporting |
| `src/domain/`, `src/server/commerce/` | Pricing, delivery, variant identifiers, sale transactions, stock and ledger |
| `src/server/admin-auth.server.ts`, `src/server/admin-media.server.ts` | Owner sessions, form protection and image uploads |
| `prisma/schema.prisma`, `supabase/migrations/` | Data model and ordered PostgreSQL schema and policy changes |
| `scripts/`, `.github/workflows/verify.yml` | Setup, server lifecycle, build and CI |

## Verify the source

```sh
npm run typecheck
npm run lint
npm test
npm run build
```

The build regenerates Prisma and Router types, checks TypeScript, and produces the Worker and retained Node artifacts. CI also runs unit/regression tests and a credential-free Worker dry run. `npm run test:worker` checks both hosts against a disposable loopback-only PostgreSQL/Auth/Storage fixture; `npm run test:e2e` runs the browser suite.

For a local acceptance check, create a product with two variants, apply an in-store discount, and open **Inventory → Print labels**. Print the matching label. In **Point of sale**, scan it with the camera or enter its SKU or barcode in the search field and press Enter. Check the variant and price, complete the sample sale, and compare the receipt and stock movement. The camera needs HTTPS or localhost and camera permission. A held label counts once. Remove it briefly before scanning another unit. **Review barcodes** links to variants skipped because their barcode is invalid or shared.

## Configure the release environment

1. Set `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and `DATABASE_URL` for the same Supabase project in the server's private environment. The variable template is `.env.example`. Use the project's direct or session-pooler PostgreSQL URL. The supplied public CA certificate in `supabase/certs/` enables TLS verification.
2. Back up the target project before applying changes. Run `npm run setup` with the target configuration. The setup script records each migration in `public.bng_migrations` and runs each unapplied migration in its own transaction.
3. Create the owner's user in Supabase Auth. In the SQL editor, substitute that user's UUID and run `INSERT INTO public.owners (id) VALUES ('<owner-auth-uuid>') ON CONFLICT DO NOTHING;`. This allowlist grants administration access.
4. Supply the canonical HTTPS origin in `VITE_PUBLIC_SITE_URL` before building. Use `VITE_CATALOG_VERIFIED=true` only after catalog approval. Variables prefixed with `VITE_` are public. Keep database credentials and service-role keys in server settings.
5. Install the development and optional dependencies during the build stage, run `npm run build`, and launch with `npm run start:production`. Set `NODE_ENV=production`, `BNG_LOCAL_SUPABASE=false`, the required `HOST` and `PORT`, and the real proxy IPs or CIDRs in `TRUST_PROXY`. Match the configured branch to the receiving repository's release branch.

The health endpoints are `/health/live` for the process and `/health/ready` for database readiness. Quotes use a stable server-only signing key. The retained Node request limiter assumes a single app instance; the Worker uses a shared Durable Object. Confirm the production proxy, HTTPS cookies, owner and public data access, Storage, persistent edge rate limits, backup restoration, and rollback before public release.

## Retail behavior to preserve

- Money is stored in integer USD cents. Online checkout and owner-created online orders require server-priced confirmation. If the total changes, the buyer or owner reviews it again.
- Online orders reserve eligible stock. The owner reviews pending orders daily and cancels abandoned orders to release inventory. In-store POS can sell a known variant at zero or negative stock. Whish payments need owner verification.
- Each new size and color combination receives a stable `BG` code. Product edits preserve existing identifiers. Labels encode the stored barcode in Code 128 and show the discounted in-store price. Camera and keyboard scans use the same variant lookup.
- Product photos belong to their selected color. A square transparent PNG up to 1600 × 1600 with the full item centered works across phone and desktop. The upload pipeline converts it to WebP. Storefront WhatsApp links open a prefilled message for the customer to send.
