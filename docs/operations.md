# Operating Boys & Girlz

> **Out of date (December 2026):** this describes the earlier Supabase/Node version. The app now runs only on Cloudflare (Workers, D1, R2, Access). For setup and operations see [cloudflare-setup.md](cloudflare-setup.md).

## Deployment boundary

Use Node.js 24, `npm ci`, `npm run setup`, `npm run build`, and `npm run start:production`.
`setup` applies each sorted migration once in its own transaction. Run it only after a reviewed
backup and against the intended project. This remediation did not deploy or access hosted data.
Historical migrations are not edited to retrofit new application behavior.

Production requires server-only `SUPABASE_URL`, `SUPABASE_ANON_KEY`,
`SUPABASE_SERVICE_ROLE_KEY`, and `DATABASE_URL` for the same project. Public environment
variables are limited to the documented `VITE_` values in `.env.example`. Use the existing
Supabase CA validation; do not disable TLS verification. `BNG_LOCAL_SUPABASE=true` is rejected
by production startup. Set `NODE_ENV=production` in the deployment environment.

The server defaults to `HOST=127.0.0.1` and `PORT=5181`. Configure the platform's required
bind address explicitly. The proxy must be the only publicly reachable path to the application.

## HTTPS proxy and request security

Set `TRUST_PROXY` to the actual proxy IP addresses or CIDRs supplied by the hosting provider.
Blank means no proxy trust. Do not use `true`, a hop count, or an unrestricted network range.
The trusted proxy must **replace** `X-Forwarded-Proto` and `X-Forwarded-Host`, and maintain
a trustworthy visitor `X-Forwarded-For` chain. Ambiguous protocol/host lists are rejected.
Untrusted sockets have forwarding headers removed. The server overwrites its internal visitor
address and request-ID headers before route code sees them.

Verify through the hosted HTTPS endpoint that an admin login GET sets a Secure, HttpOnly,
SameSite cookie, that matching-token same-origin admin POSTs succeed, and that foreign-origin
POSTs fail with 403. Repeat same-origin/foreign-origin checkout tests using disposable orders in
a test project. Direct requests with forged forwarding headers must not acquire a trusted origin.
Verify the final raw admin response has exactly one `X-Frame-Options: DENY`.
Public responses retain `SAMEORIGIN`.

CSP is report-only during observation: scripts, fonts and requests have narrow sources, and inline
Router scripts are intentionally reported pending tested nonce enforcement. Supabase uses its
configured origin, not a wildcard. Inline styles remain allowed for React/GSAP. Observe legitimate
analytics and images before enforcing the policy; this is an additional defense, not proof of a
complete XSS audit.

## Request limits and abuse protection

Checkout JSON has a 64 KiB streamed limit. Login/logout forms have a 16 KiB limit; other normal
admin forms have a 1 MiB limit. Multipart uploads retain the 16 MiB request and 15 MiB image
limits. Missing or false Content-Length cannot bypass stream limits. Oversize requests return
413. Request headers time out after 10 seconds and incomplete HTTP requests after 30 seconds.

Login permits five failures/in-flight attempts per email and twenty per visitor address for
15 minutes. Successful login clears that email's failures. Live entries are never discarded to
admit new keys. Public checkout permits sixty requests per visitor address per 15 minutes,
including quotations; a blocked request returns 429 and Retry-After. These are bounded,
concurrency-safe **process-local** controls.

Run one application instance with these controls. Restart clears them, so configure durable
edge/WAF login and checkout limits for public exposure. Shared enforcement is required before
multiple replicas; use the hosting platform's existing capability or a reviewed database limiter
rather than introducing an unneeded cache service. Verify legitimate shared-network customers
and owner login before tightening limits.

## Pending orders and reserved inventory

Online pending orders reserve stock immediately. Only the authenticated owner changes status
or cancels through administration. Cancellation releases inventory once, including zero-value
orders; repeated cancellation has no extra effects. A legitimate lost-response retry returns the
original order even when its product later becomes unavailable.

The owner chose manual cancellation and daily review on 18 November 2026 (Asia/Beirut).
There is no automatic expiry duration: inventory remains reserved until owner action. Each day,
review pending COD/Whish orders, contact customers through the owner's normal workflow, and
cancel abandoned orders in administration. An automatic expiry would require a new business
decision and tested implementation. Whish orders remain subject to owner verification;
there is no live card-payment integration or automatic payment-provider confirmation.

## Checkout quotation and recovery

The customer first requests `intent: quote` from `/checkout` with delivery details, selections
and a UUID request key. The server reads current products, promotions and delivery settings in
a Serializable transaction without reserving stock or consuming a promotion. The quote contains
integer-cent line amounts, discounts, delivery, total, a signed confirmation token and an opaque
recovery proof. Placement sends `intent: place-order` with the same payload and token. Changes
to the reviewed amounts return HTTP 409 with the updated quote and require another confirmation.
Goods after discounts determine free-delivery eligibility: $99 minus a $1 promotion becomes
$98 of goods plus $5 delivery, visibly quoted as $103 before an order can be placed.

The browser stores only the UUID and opaque proof in session storage. On refresh, even with an
empty or stale bag, `intent: recover` looks up the already committed order using those values.
The durable server fingerprint binds every request-key retry to its original normalized payload.
Recovery returns only the order number, confirmed total and payment method; it does not reserve
stock, consume credit/promotions, or create another customer/order. Successful recovery clears
both session values. Session storage is tab-scoped: losing those values requires the owner's
normal order lookup. Older orders without a fingerprint cannot use this new recovery protocol.

Quote signing uses a process-local random key. Restart requires another quote review for an
unplaced order; committed-order recovery survives restart. Run one instance. Before adding
replicas, provide a reviewed shared signing key/rotation strategy and shared abuse enforcement.
Exchanges bind their replacement-sale key to the durable return ID, so a lost response cannot
create another replacement sale by supplying a new client sale key.

## Logging, readiness and shutdown

The server emits JSON logs with generated request ID, method, path, response status and duration.
Query strings, request bodies, passwords, cookies and authentication/payment secrets are omitted.
Unexpected Express errors expose a safe message and request ID. Forward these logs to the
hosting platform's existing log retention/alerting service and alert on 5xx, repeated 429, readiness
failure and forced shutdown. Route-specific expected validation remains visible to the owner.

`/health/live` confirms the process responds. `/health/ready` executes `SELECT 1` against the
critical database and returns 503 on failure or after a two-second probe deadline. Concurrent
probes share one check. A timed-out underlying query may finish later; no new query is queued
until it settles. Responses are not cached. It does not prove Auth,
Storage, RLS, payment verification or backup correctness. Verify those independently.

SIGINT/SIGTERM stops accepting work, refuses new keep-alive requests and waits for active
HTTP requests. `SHUTDOWN_TIMEOUT_MS` defaults to 30000 and covers HTTP draining plus resource
cleanup. On timeout remaining connections are closed, cleanup starts, and shutdown exits
nonzero even if cleanup hangs. Vite and the existing Prisma pool close after draining.
Set the platform's termination grace period longer than this drain period plus pool cleanup.
Exercise an interrupted checkout in a test deployment and retry with its unchanged request key.

## Local and CI environments

`npm run local:setup` starts a dedicated Docker Supabase stack under `.data/local-supabase`,
preserves an existing hosted `.env`, applies migrations and creates a local owner. It never
deletes volumes. `npm run local:stop` stops the stack and retains data. Credentials remain in
ignored local files. If the CLI binary is unavailable, run `npm ci` with optional dependencies
enabled; the scripts resolve the installed CLI package's actual bin entry.

Integration commands require `BNG_TEST_SUPABASE=1`, `BNG_LOCAL_SUPABASE=true`, loopback
API/database endpoints, and local owner variables. They reject hosted endpoints and production
mode. Use a **dedicated disposable** local stack for these tests, not a business database.

For local acceptance testing, `npm run local:setup -- --test` creates the independent
`boys-girlz-tests` stack in `.data/test-supabase`, using API port 55321, database port 55322,
and the other default service ports rebased to 5532x. It writes generated credentials only to
`.data/test-supabase/test.env` and its own `admin-login.txt`; the root `.env`, audit login, and
development stack are preserved. It refuses production mode, hosted CLI connection output,
conflicting `--test --ci` flags, or an existing test config with the wrong identity/primary ports.

Use Node.js 24 in the repository root and a normal local terminal with Docker available:

```text
npm ci --include=optional
npm run build
npm run test:storefront
npm run local:setup -- --test
node --env-file=.data/test-supabase/test.env scripts/setup-supabase.mjs
node --env-file=.data/test-supabase/test.env --import tsx --test tests/*.integration.test.ts
node --env-file=.data/test-supabase/test.env node_modules/@playwright/test/cli.js test --config playwright.supabase.config.ts
npm run local:stop -- --test
```

The second migration command verifies repeatability against the dedicated test stack. Preloading
`test.env` makes generated local settings take precedence over the root dotenv file for the test
process and its app-server child. Stop retains this test stack's data/volumes. Repeated browser
runs may accumulate sample records there; no reset or volume deletion is performed by these commands.

CI uses a fresh runner, separate `boys-girlz-ci` project and `.data/ci-supabase` state. Generated
credentials are passed through the masked GitHub environment file. No production secrets are
used. Jobs run unit/lint/type/build, database-free storefront browser regressions, and local
database/owner integration separately. The test fixture data is never published to production.
The Supabase job must pass on a runner with Docker before treating it as verified.

## Supported query limits

Ordinary displayed admin histories use pages of 50 with URL-based search and pagination.
Individual record lookup is independent of the current page. Inventory search, including
SKU/barcode/size/color and low-stock filtering, runs across the database before paging results.
Transactional selection lists have explicit completeness bounds rather than silently omitting
choices. The public catalog is read in 500-record PostgREST pages, supports at most 5,000 products,
and fails explicitly above that limit. Its single process-local cache checks the authoritative
catalog revision and refreshes after at most 60 seconds; failed revision reads do not serve stale
entries. Concurrent catalog reads are coalesced. CSV record exports use batches of 500 and stream
all matching pages. These bounds reduce query/payload complexity; they are not load benchmarks.

## Backup, restore and rollback

1. Enable the provider's supported database backups/PITR and confirm retention for the paid
   plan actually selected. Record recovery point and recovery time requirements with the owner.
2. For an additional logical backup, use a restricted PostgreSQL service/passfile rather than
   putting credentials in command history. Run `pg_dump --dbname=service=bng_backup
   --format=custom --no-owner --file=bng-backup.dump` over verified TLS. Encrypt the dump,
   store it separately from the host, and record its checksum and timestamp.
3. Back up Storage object **bytes** separately; database storage metadata is not an image backup.
   Record every object's path/checksum and use the provider's supported export process. Include
   the required Auth/ownership recovery procedure, platform environment settings and app version.
4. Restore into an isolated nonproduction project using the provider's supported restore flow,
   or `pg_restore --dbname=service=bng_restore --no-owner bng-backup.dump` against an empty
   disposable database. Do not restore over the live shop. Reapply least-privilege grants/RLS
   and verify anonymous, non-owner and owner behavior, image bytes, order totals and journal
   balances. Test a completed sale, return and cancellation in that isolated project.
5. Record actual recovery timings and the accepted data-loss window. A successful dump alone
   does not establish recoverability.

Deploy only after migrations and both local/hosted verification gates pass. Keep the previous
build available, drain before switching instances, and verify readiness plus a test storefront
session after release. Roll back the app to a schema-compatible build if needed; do not remove
additive columns or rewrite financial records to reverse a deployment. Review any destructive
database rollback independently with a backup and restore plan.

## Media cleanup

Every upload is decoded, resized and re-encoded before storage. Original WebP bytes are never
used as an optimization shortcut. Storage removal errors are surfaced. The authenticated
unsaved-photo remove endpoint checks both product covers and per-color JSON references before
removing a file. Existing historical/replaced uploads are retained conservatively until an owner
can identify them as unreferenced; automated bulk deletion without an ownership/reference
lifecycle is intentionally deferred. No shared or historical bucket objects were deleted here.

## Hosted acceptance checklist

Before launch, verify trusted HTTPS origin and cookies; anonymous/non-owner/owner RLS;
Storage uploads/denials and image sanitation; all environment values; the accepted pending-order
policy and edge abuse controls; Whish owner verification using a consenting test account; a real
backup restoration; drained deploy/rollback and lost-response recovery; realistic checkout,
return and inventory concurrency; and representative load/connection usage. Local fixtures or
a green build do not substitute for these checks.
