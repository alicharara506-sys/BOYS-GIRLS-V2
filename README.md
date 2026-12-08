# Boys & Girlz

Developer handoff · 26 November 2026  
**Edits by Zeina Mouslmany**

Boys & Girlz is a bilingual English/Arabic children's storefront and a single-owner retail system. The storefront, inventory, POS, online checkout, returns, and financial reporting share one Cloudflare D1 database. React 19, TypeScript, and React Router 7 provide the server-rendered interface, running as a Cloudflare Worker. Prisma 7 talks to D1, product photos live in R2, and Cloudflare Access protects the owner admin. Everything is on one Cloudflare account; there is no Supabase.

## Run the full app locally

Install **Node.js 24** with npm. No Docker or Cloudflare account is needed locally.

```sh
npm ci
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
```

- Open the address `npm run dev` prints, for the storefront and `/admin`. Locally the admin signs you in as `BNG_DEV_ADMIN_EMAIL` from `.dev.vars`.
- The local database, photos and Durable Objects live in `.wrangler/state`. A fresh database starts with the shop, its categories and the chart of accounts, and no products.

## Find the code

| Location | Responsibility |
| --- | --- |
| `src/routes.ts`, `src/routes/` | Public and owner routes, server loaders and form actions |
| `src/pages/`, `src/components/`, `src/state/`, `src/i18n/` | Storefront, bag, wishlist, language and RTL presentation |
| `src/admin/commerce/` | POS, camera reader, inventory labels, product editor, orders and reporting |
| `src/domain/`, `src/server/commerce/` | Pricing, delivery, variant identifiers, sale transactions, stock and ledger |
| `src/server/admin-auth.server.ts`, `src/server/admin-media.server.ts` | Cloudflare Access sign-in check, form protection, R2 photo uploads and `/media/` delivery |
| `prisma/schema.prisma`, `d1/migrations/` | Data model and ordered D1 (SQLite) schema changes |
| `workers/` | Worker entry, rate limiter and the shop-wide save lock (Durable Objects) |
| `scripts/`, `.github/workflows/verify.yml` | SEO generation, UI fixture server and CI |

## Verify the source

```sh
npm run typecheck
npm run lint
npm test
npm run build
```

The build regenerates the Worker, Prisma and Router types, checks TypeScript, and produces the Worker bundle. CI also runs a Worker dry run without uploading. `npm run test:e2e` runs the browser suite against a database-free UI fixture server.

For a local acceptance check, create a product with two variants, apply an in-store discount, and open **Inventory → Print labels**. Print the matching label. In **Point of sale**, scan it with the camera or enter its SKU or barcode in the search field and press Enter. Check the variant and price, complete the sample sale, and compare the receipt and stock movement. The camera needs HTTPS or localhost and camera permission. A held label counts once. Remove it briefly before scanning another unit. **Review barcodes** links to variants skipped because their barcode is invalid or shared.

## Configure the release environment

Follow [docs/cloudflare-setup.md](docs/cloudflare-setup.md): create the D1 database and R2 bucket, apply `d1/migrations`, set `QUOTE_SECRET`, and put the admin behind Cloudflare Access. Supply the canonical HTTPS origin in `VITE_PUBLIC_SITE_URL` before building. Use `VITE_CATALOG_VERIFIED=true` only after catalog approval. Variables prefixed with `VITE_` are public.

The health endpoints are `/health/live` and `/health/ready`. Quotes use a stable server-only signing key. Saves run one at a time through a Durable Object lock because D1 has no multi-step transactions; the setup guide explains what that covers.

## Retail behavior to preserve

- Money is stored in integer USD cents. Online checkout and owner-created online orders require server-priced confirmation. If the total changes, the buyer or owner reviews it again.
- Online orders reserve eligible stock. The owner reviews pending orders daily and cancels abandoned orders to release inventory. In-store POS can sell a known variant at zero or negative stock. Whish payments need owner verification.
- Each new size and color combination receives a stable `BG` code. Product edits preserve existing identifiers. Labels encode the stored barcode in Code 128 and show the discounted in-store price. Camera and keyboard scans use the same variant lookup.
- Product photos belong to their selected color. A square transparent PNG up to 1600 × 1600 with the full item centered works across phone and desktop. The upload pipeline converts it to WebP. Storefront WhatsApp links open a prefilled message for the customer to send.
