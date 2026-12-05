# Cloudflare migration draft

This branch is a local draft from `website-cleanup` at `c5b94a5` (the branch has advanced beyond the brief's `2309453`). Nothing has been pushed or deployed. `render.yaml` still selects `website-cleanup`; its build and start commands are preserved. No hosted Supabase data, Cloudflare resources, or DNS records were changed.

## Runtime and file changes

| Files | Change |
| --- | --- |
| `workers/app.ts`, `src/entry.server.tsx`, `vite.config.ts`, `wrangler.jsonc`, `react-router.config.ts`, `tsconfig.json` | Official React Router 7 + Cloudflare Vite integration, readable-stream SSR, typed bindings and request context. Compatibility date is 2026-12-05. |
| `src/server/env.server.ts`, `src/server/commerce/db.server.ts`, `src/server/node-runtime.server.ts` | Lazy, request-scoped Prisma client, pool maximum 1, cleanup after streamed responses finish or cancel. No Worker filesystem access or global Prisma singleton. |
| `prisma/schema.prisma`, `package.json` | Generator-only changes: separate Cloudflare and Node clients selected by the `#prisma` conditional import. Database models and SQL migrations are unchanged. Prisma remains on major 7 and React Router on major 7. |
| `src/server/supabase.server.ts`, `src/root.tsx`, `src/routes/admin.tsx` | Runtime secrets read from request bindings; only public Supabase URL/key are returned to the browser. |
| `src/server/crypto.server.ts`, `src/server/admin-auth.server.ts`, commerce adapters/sales/operations | Web Crypto for random values, UUIDs, SHA-256, HMAC and fixed-length digest comparisons. Async quote validation completes before writes. |
| Commerce `ledger.server.ts`, `export.server.ts`, `variantCodes.server.ts` | Import Prisma types/constants through the generated-client alias; their data behavior is unchanged. |
| `src/admin/prepare-image.ts`, both admin product editors, `src/domain/image.ts`, `src/server/admin-media.server.ts` | Browser EXIF orientation, maximum 1600 px, WebP quality 0.82, canvas metadata removal. GIF bytes are preserved below the storage limit. Server validates byte signatures, dimensions and byte limits, rejects unprepared static files and metadata-bearing/animated WebP. Native `sharp` is removed. |
| `src/server/http.server.ts`, `public/_headers` | SSR security headers and separate static cache rules: one hour generally, immutable one year under `/assets/*`. HSTS applies to production SSR. No CSP. Compression is left to Cloudflare. |
| `workers/attempt-limiter.ts`, `src/server/rate-limit.server.ts`, `src/server/attempt-limiter.js` | The newer base branch's checkout/login protections now coordinate globally through a SQLite Durable Object. Reservations include concurrent attempts, expiration and success handling; identifiers are hashed before storage. Node retains its bounded in-process limiter. |
| `src/server/site.server.ts`, `src/server/commerce/queries.server.ts` | Pending catalog queries stay within their request. Completed public catalog data retains the existing revision check and 60-second cache, partitioned by project. Site/admin settings are refreshed per request, so saves do not depend on invalidating every isolate. |
| `vite.node.config.ts`, `scripts/build-node.mjs`, `scripts/server.mjs` | Independent Node artifact at `build/node`, retaining the Render start path, trusted proxy handling, health checks, TLS certificate handling and graceful shutdown. |
| `prisma/seed.ts` | Wrap the existing seed in a Node request scope for compatibility with the new database lifetime. Seed data and database models are unchanged; the seed was not executed. |
| `.gitignore`, `.dev.vars.example`, `scripts/cloudflare-local.mjs` | Ignore local secrets, Wrangler state, generated clients/types and verification output. Bridge the local Hyperdrive CLI override from `.dev.vars` for Vite dev/preview. |
| `.github/workflows/verify.yml`, test files, `scripts/worker-size.mjs` | Unit checks, build, credential-free Wrangler dry run, gzip reporting, browser image checks and disposable loopback-only integration fixtures. |

The Node host still imports `express`, `helmet`, `dotenv` and `@react-router/express`, so those dependencies remain until cutover. `tsx` is development-only; the production Node host loads compiled code. `@react-router/node` is no longer a direct dependency, though the retained Express adapter requires it transitively. `compression`, `sharp` and `@react-router/serve` are removed.

## Differences from the brief

- The latest base already enforces admin `DENY` framing and `Referrer-Policy: same-origin`. Those stricter admin policies are retained; storefront responses get the requested `SAMEORIGIN` and `strict-origin-when-cross-origin` values.
- The latest Node base also had a diagnostic report-only CSP. Both hosts omit CSP to follow the brief's explicit no-CSP instruction.
- The latest base introduced Node-only rate limits and a per-process random quote-signing key. A global Worker deployment needs shared rate-limit state and a stable signing key. The draft adds a Durable Object declaration, without creating one. Quote HMACs use the existing server-only `SUPABASE_SERVICE_ROLE_KEY` with an explicit application-purpose prefix; no extra secret is required. Rotating that secret invalidates outstanding quotes, while completed-order recovery remains durable.
- `build` still runs typecheck before building, and also produces the retained Node artifact. Router type generation uses the Node Vite config so type generation does not start an unnecessary Worker runtime. Run build and the Vite browser test server sequentially: both generate `.react-router/types`.
- Current Cloudflare documentation says Node compatibility is automatic after 2026-08-04. The explicit `nodejs_compat` flag is retained because it remains accepted and is also prescribed by the Prisma 7 guide.
- The current [Workers limits documentation](https://developers.cloudflare.com/workers/platform/limits/) lists a 64 MiB Worker size limit for both plans, rather than the brief's older 3 MB Free-plan threshold. The draft also reports against the stricter requested threshold. Free CPU remains 10 ms per request.
- The official [Supabase/Hyperdrive guide](https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/postgres-database-providers/supabase/) recommends the **direct** connection, rather than adding another pooler. Use `db.<PROJECT_REF>.supabase.co:5432`, not Supavisor transaction pooling on 6543. A session-pooler URL on 5432 passes the original-project check, but direct is the documented setup here.

## Database guarantees

The Worker validates the original `DATABASE_URL` secret against `SUPABASE_URL`, including rejecting endpoint-overriding query parameters and the transaction pooler port. SQL connects through `env.HYPERDRIVE.connectionString`, never the original URL in Workers. Because Hyperdrive hides its origin host, the owner must set the binding and the original secret to the same project.

Create Hyperdrive with query caching **disabled**. Cached reads are not automatically invalidated after writes; that would change stock, admin and checkout behavior. Hyperdrive still supplies connection pooling without query caching. The local binding bypasses real Hyperdrive pooling and caching; successful local transactions do not establish production Hyperdrive connectivity.

Prisma's Serializable callback transactions and the category update's array transaction remain intact. No schema changes, migrations, seed scripts or setup commands have been run against a Supabase project.

## Local development and verification

Use Node 24 and install development dependencies:

```powershell
npm ci --include=dev
Copy-Item .dev.vars.example .dev.vars
# Fill .dev.vars locally; never commit it.
npm run dev
```

Use an isolated local database when testing mutations. The default `localConnectionString` is an inert loopback placeholder. Set `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` in `.dev.vars` to your local/test connection. The Vite config bridges this one tooling option into Wrangler's CLI environment; application code continues to read bindings.

```powershell
npm run typecheck
npm run lint
npm test
npm run build
npx wrangler deploy --dry-run --outdir dist-check
node scripts/worker-size.mjs dist-check
npm run test:worker
npm run test:e2e
npm run preview
```

`test:worker` refuses to replace an existing `.dev.vars`. It creates an in-memory PostgreSQL database and fake Auth/Storage endpoints bound only to loopback, generates SQL from the unchanged schema, and starts the actual Worker preview plus `start:production` against those fixtures. All records, credentials and uploads are disposable. It checks route/SEO parity, authentication, product/photo creation, stock, checkout, transactions and CSV streaming. Its report is written to ignored `.verification/cloudflare-smoke.json`.

`scripts/generate-seo.mjs` is unchanged. It runs on Node during prebuild, generates `robots.txt` into `public`, and deliberately removes static sitemap/llms copies so their live SSR routes remain authoritative. Vite copies `robots.txt`, `_headers`, fonts and public artwork into the client build. Arabic query variants remain SSR.

## Owner setup — only after reviewing this draft

The following commands are instructions for the owner; the migration agent has not run them.

1. Create or select a Cloudflare account. Review the final verification report and choose Workers Paid for the initial SSR/Prisma rollout unless production CPU measurements establish enough margin on Free.
2. Sign in and create Hyperdrive using the existing project's **direct** Postgres URL, with its password URL-encoded:

```powershell
npx wrangler login
npx wrangler hyperdrive create boys-and-girlz-db --connection-string="<SUPABASE_DIRECT_POSTGRES_URL>" --caching-disabled
```

3. Replace `<HYPERDRIVE_ID>` in `wrangler.jsonc` with the returned ID. Confirm the connection is the same project as `SUPABASE_URL` and `DATABASE_URL`. No Supabase schema migration is needed.
4. Configure the runtime values using interactive secret prompts:

```powershell
npx wrangler secret put SUPABASE_URL
npx wrangler secret put SUPABASE_ANON_KEY
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put DATABASE_URL
npx wrangler secret put BNG_ADMIN_EMAIL
```

`SUPABASE_ANON_KEY` must be a public publishable/anon key. The service-role key stays server-only. `NODE_ENV=production` is already a regular Wrangler variable. The local Hyperdrive override and `BNG_LOCAL_SUPABASE` belong only to local testing, never production secrets.

5. After an approved push, connect the repository to **Workers Builds**, not Pages. Use the reviewed migration branch as the initial deployment branch, repository root `/`, Node 24, install `npm ci --include=dev`, build `npm run build`, and deploy command `npx wrangler deploy`. The first approved deployment applies `rate-limiter-v1` and creates the declared SQLite Durable Object namespace. Bindings, secrets and resource provisioning must be reviewed before enabling automatic deployments.
6. Copy the existing Render **build environment** values exactly. At minimum set `VITE_PUBLIC_SITE_URL=https://boysandgirlz.com` and `VITE_CATALOG_VERIFIED=false`. Preserve all existing `VITE_SHOP_*`, `VITE_WHATSAPP_PHONE`, `VITE_DELIVERY_ESTIMATE`, `VITE_RETURNS_POLICY`, verification and analytics values when present. These values are compiled into the output and do not belong in Wrangler runtime `vars`. This preserves business facts and SEO.
7. Test on the Workers hostname with an approved test environment, including real Hyperdrive transactions and owner authentication. Record production CPU percentiles before deciding whether Free is appropriate. Local elapsed latency includes network/database waiting and is not billed CPU time.
8. When cutover is approved, add `boysandgirlz.com` as a Cloudflare zone, review imported DNS and existing mail records, then change the nameservers at GoDaddy to the two Cloudflare assigns. Once active, add `boysandgirlz.com` under the Worker's Settings → Domains & Routes → Custom Domain. Add the `www` alias and redirect it to the canonical apex if required. Recheck HTTPS, canonical redirects, both languages, sitemap and robots. No DNS changes have been made by this draft.
9. Keep Render running from `website-cleanup` through cutover verification. To roll back, restore routing to Render; there is no database migration to reverse. Retire the Node build/dependencies and Render service only after the owner approves.

The documented deployment script is `npm run deploy` (`npm run build && wrangler deploy`). It has not been executed.

## Verification results — 5 December 2026

| Check | Result |
| --- | --- |
| `npm run typecheck` | Passed, including Wrangler bindings and Router types; also passed inside the final build. |
| `npm run lint` | Passed. |
| `npm test` | 159 passed, no failures or skips. |
| `npm run test:e2e` | 41 passed in 5.1 minutes, using headless Edge and the existing isolated UI fixture server. |
| `npm run build` | Passed for both the Worker and `build/node` artifacts. |
| `npx wrangler deploy --dry-run --outdir dist-check` | Passed without credentials or uploading. Hyperdrive ID remains the required placeholder. |
| `npm run test:worker` | Passed against the final production artifacts in local workerd/Vite preview and the retained Node production host. |

The integration check compared `/`, `/?lang=ar`, `/shop`, `/category/boys`, `/product/fixture-romper`, `/cart`, `/checkout`, `/about`, `/faq`, `/contact`, `/brands`, `/sitemap.xml`, `/llms.txt` and `/robots.txt`: all returned 200. The unknown-path check returned 404. HTML titles, canonicals and JSON-LD matched the retained Node build; sitemap, llms and robots bodies/content types matched exactly. The product/category records were created only in the disposable local database.

The same check verified storefront and asset security headers, immutable one-year asset caching, one-hour general caching, no `x-powered-by`, and no production HSTS in the test environment. A unit check verifies production HSTS and retention of the stricter admin policy.

Playwright automated owner login, dashboard load, product creation, a 3000 × 2000 photo upload, stock edits, category updates, checkout and CSV export. The stored photo was **WebP, 1600 × 1067, 3,594 bytes, with no EXIF**. Separate real-browser checks exercised EXIF rotation, both canvas paths, metadata removal, unchanged GIF bytes and oversized GIF rejection. Prisma callback transactions and the category array transaction committed successfully in the local PostgreSQL fixture. Five failed logins were accepted for evaluation; the sixth received 429 from the SQLite Durable Object. No steps used manual/live credentials or changed hosted records.

### Bundle and CPU

Wrangler reports **8,889.85 KiB uncompressed / 2,235.64 KiB gzip**. The reproducible module-size script reports **2,289,128 separately gzipped bytes (2.183 MiB)**. This also fits the brief's stricter 3 MB threshold. The largest compressed pieces are Prisma's query-compiler WASM (1,143,351 bytes) and the SSR application module (724,779 bytes). No size-driven admin code split was necessary; charts, scanner and animation functionality remain intact.

Final local measurements, after one warm-up per route and five authenticated/request samples:

| Route | Median elapsed response time | Mean local workerd process CPU per request |
| --- | ---: | ---: |
| `/` | 120.05 ms | 146.88 ms |
| `/shop` | 65.82 ms | 84.38 ms |
| `/product/fixture-romper` | 78.71 ms | 143.75 ms |
| `/admin` | 174.99 ms | 178.13 ms |

CPU uses the change in Windows `TotalProcessorTime` for this test's own workerd child across each five-request batch. It includes runtime, simulator, Durable Object and background overhead, may span several threads, and has coarse timer resolution. It is **not Cloudflare-billed isolate CPU**; elapsed latency also includes local PostgreSQL/Auth/Storage waiting. An earlier run measured 53–72 ms process CPU and 45–76 ms median elapsed time, so local results vary substantially. V8 Inspector profiling timed out; no production CPU percentiles are available. Raw final results are in ignored `.verification/cloudflare-smoke.json`.

Start with **Workers Paid**. These local measurements do not establish enough margin under the [Free plan's 10 ms CPU limit](https://developers.cloudflare.com/workers/platform/limits/#cpu-time). Paid defaults to 30 seconds per request; there is no reason to raise that limit for this draft. Measure billed CPU percentiles with the real Hyperdrive/test project after an approved deployment before considering Free.

### Verification boundaries

No live Render endpoint or Supabase project was accessed. Parity is between the two local production artifacts using the same fixture data and unchanged SEO/business source. A real catalog slug/ID, live Auth/Storage policies, network TLS to Supabase, production Hyperdrive transactions/pooling, edge headers on HTTPS, deployment startup CPU and DNS/custom-domain routing remain owner checks. The local Hyperdrive override connects directly to loopback PostgreSQL and cannot verify Cloudflare's remote pool. This restriction follows the brief's prohibition on deploying, creating resources or touching the Supabase project.

`render.yaml`, public route definitions, SEO source/generator, storefront copy/styles and business configuration are unchanged. Prisma datasource/models and existing SQL migrations are unchanged; only client generators changed. Temporary dummy `.dev.vars` files were removed after verification; generated files, local state and reports are ignored.

Review branch: **`cloudflare-migration`**, based on **`c5b94a52ba53e0a2ce7bc074b26f9e9d9b38f822`**. List its local review commits with `git log --oneline c5b94a5..cloudflare-migration`. Nothing has been pushed.

## References checked

- [Cloudflare's React Router 7 migration guide](https://developers.cloudflare.com/workers/static-assets/migration-guides/vercel-to-workers/react-router/)
- [React Router Vite Environment API](https://reactrouter.com/upgrading/v7#futurev8_viteenvironmentapi)
- [Prisma 7 on Workers](https://www.prisma.io/docs/guides/v7/deployment/cloudflare-workers)
- [Hyperdrive connection/transaction pooling](https://developers.cloudflare.com/hyperdrive/concepts/connection-pooling/)
- [Hyperdrive query caching and read-after-write behavior](https://developers.cloudflare.com/hyperdrive/concepts/query-caching/)
- [Static asset header rule ordering and detachment](https://developers.cloudflare.com/workers/static-assets/headers/)
- [Durable Object SQLite storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)
- [Node compatibility defaults and retained flags](https://developers.cloudflare.com/workers/runtime-apis/nodejs/)
