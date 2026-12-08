# Boys & Girlz — Remediation engineering report

> **Out of date (December 2026):** this describes the earlier Supabase/Node version. The app now runs only on Cloudflare (Workers, D1, R2, Access). For setup and operations see [cloudflare-setup.md](cloudflare-setup.md).

Date: 19 November 2026, Asia/Beirut. Repository: `BOYS-GIRLZ-WEB-APP-`.

## 1. Executive summary

**CONDITIONALLY READY: code remediation and local checks are complete; hosted release gates remain.**

The confirmed audit defects have been addressed within the existing React Router,
Prisma/PostgreSQL, Supabase, and React state architecture. Final review also corrected
regressions around paginated returns, journal visibility, discounted exchanges,
zero-value returns, alternate route spellings, and database URL overrides.
Final browser review reproduced and corrected cold admin navigation accepting input before
hydration, draft/feedback loss after saves, and negative POS stock blocking unrelated product edits.
The real owner workflow and dedicated cold-navigation regression now pass.

Normal-access commands and Docker now work after the owner's authorization. The earlier
automatic approval-review `content-blocked` errors and missing platform CLI binary were
resolved without bypassing approvals. Locked optional dependencies were restored, and a
targeted development-linter dependency update resolved the reported advisories; the final
`npm audit --audit-level=moderate` reports zero vulnerabilities.

A final production build, lint, all 155 unit tests, all sixteen real database integration cases,
38 Edge storefront/admin fixture cases, and all three real Chrome owner browser cases passed.
The real checkout reviewed the $103 promotion/delivery boundary,
recovered its committed order after a lost response and bag reset, and verified repeated owner
cancellation released stock once. The dedicated test stack has applied both additive migrations
and passed repeatability. The dedicated test stack stopped with its data/volumes retained.
Actual commands, intermediate failures and final results are recorded in section 5.

Hosted HTTPS, RLS, Storage, backups, deploy/rollback, payment verification, and representative
load remain owner-operated acceptance gates. No hosted database access or deployment was
performed. Abandoned pending orders retain stock until owner cancellation; the owner's
chosen policy is daily review, with no invented automatic expiry duration.

## 2. Fixes implemented and remediation checklist

“Confirmed and fixed” below means the defect has supporting local executable evidence.
Unit fixtures, browser fixtures, real local database tests and hosted acceptance are distinguished;
source changes and prepared tests alone are not described as a verified hosted result.

### Commerce, inventory, and accounting

| Finding and root cause | Correction and principal files | Evidence and status |
| --- | --- | --- |
| Forwarded HTTPS became HTTP inside the route adapter, breaking valid Origin checks and Secure cookies. | `scripts/request-security.mjs` configures a concrete trusted proxy boundary before Router. Untrusted forwarding headers are removed; ambiguous forwarded origins are rejected. | Confirmed and fixed in `tests/request-security.test.mjs` through the actual Express/Router adapter, including same-origin success, foreign-origin denial, HTTP local behavior, and Secure cookie attributes. Hosted edge verification pending. |
| Checkout created an order before the customer reviewed authoritative promo and delivery amounts. | `sales.server.ts` exports the shared pricing path; `adapters.server.ts` signs its complete quote; `routes/checkout.tsx` requires confirmation; `pages/Checkout.tsx` displays the quote and reconfirms changes. | Commerce regressions pass for threshold boundaries, fixed/percentage/expired/minimum/use-limit promos, price/settings/promo changes, client delivery overrides, and retries. `tests/supabase-browser/online-owner.spec.ts` passed the actual $103 quote and order flow. |
| An owner-disabled color could be purchased with a handcrafted/stale request. | Product, active variant, owner color, visibility, publication, stock and quantity are checked inside the sale transaction. Public mapping retains owner color restrictions even if all listed variants are inactive. | Eligibility/combination regressions and real competing checkout tests passed. The real Chrome browser subscribed to catalog Realtime updates, then verified owner color disabling blocked Add and removed the bag line; re-enabling restored purchasing. |
| Duplicate stock-grid IDs applied the same delta repeatedly; stale recounts overwrote sales. | `operations.server.ts` validates the entire unique batch and expected stock before writing. `StockGrid.tsx` preserves unsaved counts and shows stale data explicitly. | Duplicate/foreign/stale/valid batch regressions and actual concurrent PostgreSQL recount tests passed. The Edge stock-grid component case verified unsaved counts survive refresh and stale stock requires explicit review. |
| Overview used order rows rather than dated posted refunds and cost reversals. | `domain/financials.ts`, `queries.server.ts`, `FinancialCards.tsx`, `Overview.tsx`, and `Finance.tsx` use parameterized journal activity aggregates. | Reporting/pricing regressions passed for partial/full and restocked/non-restocked refunds, retained delivery, later-period reversals, cumulative returns and zero amounts. Real DB integration executed aggregation SQL and checked original-cost reversals and balanced journals. |
| Zero-value repeated cancellation had no journal uniqueness guard and released stock again. | `sales.server.ts` checks durable order status before repeating effects, while allowing same-status tracking edits. | Unit and concurrent DB cancellation cases passed, including free orders without a journal guard. The real checkout browser verified tracking-only saves and repeated cancellation restoring stock once. |
| Checkout retries checked current catalog eligibility before looking up an already committed order. | A private durable fingerprint binds the request key to normalized input. Existing orders are recovered before catalog validation; UUID plus opaque proof supports refresh recovery without storing customer details. | Payload-binding/archival/recovery regressions and concurrent same-key DB cases passed. The real browser committed the order, lost its response, cleared the bag, reloaded, and recovered exactly one order with one promo use. |
| Exchange retries could repeat the replacement sale when a new sale key was sent. | `operations.server.ts` binds the replacement sale key to the durable return ID and reuses the existing sale fingerprint checks. | Unit regressions and real concurrent exchange/return tests passed, including distinct partial returns and competing returns for the last refundable unit. |
| Immediate Serializable retries could collide repeatedly under simultaneous catalog and return writes. | `sales.server.ts` waits with short bounded exponential delay and jitter between retryable conflicts, retaining four attempts and existing transaction isolation. | The combined DB run reproduced exhausted P2034 retries on a valid partial return. After correction, the latest full integration suite passed all sixteen cases; original accounting/stock assertions remain intact. |
| Pagination removed Returns' replacement selector and limited receipt search to current rows. | `queries.server.ts` loads a separately bounded complete replacement selector. `Orders.tsx` searches via URL/database predicates and normalizes current and legacy receipt links. | Confirmed and fixed by reporting regressions for receipt searches outside the displayed page and independent selector completeness. |
| Accounting displayed 40 of each 50 fetched journal rows; ten rows on every page were unreachable. | `Finance.tsx` renders the entire bounded page. | Confirmed and fixed by rendering the actual component in a regression fixture. |
| Exchange estimates ignored POS discounts; zero-value returns were disabled in the UI. | `Orders.tsx` reuses `finalPrice` for replacement estimates and enables a return when quantities are selected, including $0 refunds. | Actual-component rendering regressions passed; actual database return/exchange concurrency passed. The browser suite does not constitute a full audit of every returns/admin workflow. |
| Pending online orders reserve stock without an agreed automatic expiration. | Process-local checkout abuse limits were added. `docs/operations.md` documents owner cancellation with daily review. | Owner decision resolved: manual cancellation. No automatic expiry implemented. Durable edge limits remain required before public exposure. |

### Storefront, accessibility, and internationalization

| Finding and root cause | Correction and principal files | Evidence and status |
| --- | --- | --- |
| Filtering killed scroll reveals while leaving retained cards at opacity zero. | `pages/Shop.tsx` removes dependence on scroll completion for result visibility and clears/reverts animation state. | Edge desktop/mobile/tablet regressions in `tests/browser/remediation.spec.ts` passed, including retained cards after scrolling/filtering. |
| Maternity category and like-new condition were discarded during public mapping. | `queries.server.ts`, `data/products.ts`, the product editor, Prisma schema and additive migration preserve actual category, condition and creation date. Special collections do not enter unrelated children's gender collections. | Catalog/SEO unit fixtures, migration application, real public metadata/revision integration, and Edge Maternity/Outlet category cases passed. |
| Admin's intentionally empty catalog erased persisted public bag and wishlist. | `root.tsx` mounts the storefront store only in the public shell. Decoded and case-insensitive admin aliases use the same boundary as Router. | State unit checks and Edge navigation/refresh cases passed for `/admin/login`, `/ADMIN/login`, and `/%61dmin/login`, retaining public bag/wishlist state. |
| Separate size/color arrays matched combinations unavailable together. | `storeCore.ts` supplies the purchasable-combination rule reused by shop filtering and reconciliation. | Confirmed and fixed in `tests/storefront-remediation.test.mjs`, including Purple in a different size and disabled combinations. |
| “Newest first” sorted featured flags, not dates. | Actual `created_at` is mapped and sorting uses dates with deterministic ties. | Confirmed and fixed with an old featured/new unfeatured fixture. |
| Catalog updates retained invalid selections and displayed false “Added” success. | `ProductCard.tsx`, `ProductDetail.tsx`, and `Store.tsx` reconcile selections and use explicit add success. | State/selection regressions passed. The real Chrome browser verified actual catalog Realtime disable/re-enable updates, Add availability, and stale bag reconciliation against the dedicated database. |
| Fixed color chips could not expose arbitrary owner colors. | `Shop.tsx` derives stable color choices from eligible catalog combinations. | Combination/mapping fixtures passed. The real Chrome browser seeded an arbitrary Local lavender owner color, selected its actual shop filter chip, and completed the matching product/order flow. |
| Reduced motion was hardcoded false and CSS effects remained active. | `hooks/useExperience.ts` observes preference changes; `motion.css` simplifies nonessential effects. Shop/wishlist animations revert safely. | Edge cases passed for both motion preferences and live changes. Functionality remains available; no WCAG conformance level is claimed. |
| Arabic checkout omitted payment, confirmation and error copy. | `Checkout.tsx` and `Locale.tsx` translate payment/review/success/recovery/error states with the existing locale architecture. | Practical English/Arabic product/cart/checkout and RTL payment/error browser regressions passed in Edge. |
| Cart promised promo codes only reduce its estimate and said COD only. | `Cart.tsx` labels the amount Estimated total, explains final confirmation, and describes COD as available alongside Whish, in English and Arabic. | Bilingual cart-copy and quotation browser regressions passed; real Chrome placement matched the reviewed $103 total. |
| Collapsed filters stayed tabbable; sort Escape lost focus; composite chip semantics and price IDs were inconsistent. | `Shop.tsx` uses inert collapsed bodies, unique control IDs, native pressed buttons and focus restoration. | Edge keyboard, unique-ID, label, selected-state and mobile cases passed. |
| Search had suggestions without a discoverable full-results path. | `Layout.tsx` adds View all matching results while keeping suggestion keyboard behavior and native modal focus/backdrop handling. | Edge suggestion/full-results, keyboard/Escape, focus restoration and true-backdrop cases passed. |
| Existing SVG favicon was not declared; an absent Favorites selector generated warnings. | `root.tsx` declares the favicon; Favorites uses current card elements and safe animation cleanup. | Edge verified the actual SVG request/response and the targeted console/network regressions. |
| Admin date defaults used the UTC date immediately after Beirut midnight. | `domain/businessDate.ts` is reused by finance input defaults. Reporting's journal-period UTC policy stays explicit and separate. | Confirmed and fixed in a Beirut-midnight boundary test. |
| Rapid repeated commands and stale field defaults needed concrete handling. | `ui.tsx` guards immediate repeats; multipart product submission retains its file; selects/checks adopt updated defaults; expense/purchase forms reset only after success. `Products.tsx` keeps a stable product-ID key and refreshes saved-version state/descriptions without discarding save feedback. | Unit/component checks and real owner creation/edit/save/POS workflow passed. All nine admin Edge component cases passed for stock drafts/conflicts, repeat submits, nested focus, defaults, resets, cash history and upload feedback. |
| Nested admin dialogs could close their parent or lose focus and drafts. | `ui.tsx` tracks the active modal, traps focus, handles Escape once and restores focus; `AddProductModal.tsx` exposes native pressed/disabled states. | Edge focus/draft/selection cases and twelve photo-editor VM regressions passed. |
| Cash history pagination could hide the active session and its navigation. | `CommerceApp.tsx`, `Finance.tsx`, and `queries.server.ts` expose Cash drawer, paginate closed sessions, and load the active session independently. | Cash-history rendering, real DB pagination/count/active-session, and Edge navigation/current-session cases passed. |
| Upload cancellation/removal could discard a preview before failed cleanup completed. | `AddProductModal.tsx` waits for pending uploads, surfaces removal failures, allows retries, and preserves existing references; late unsaved uploads are cleaned after unmount. | Twelve VM photo-editor cases and two Edge upload/remove/cancel cases passed, including retry feedback, pending uploads and preserved references. |
| Cold admin navigation exposed usable-looking form controls before React hydration, losing early input and inline dialog actions. | `CommerceApp.tsx` disables its controls until mount in an `aria-busy` fieldset while retaining layout; `Products.tsx` keeps draft state stable across loader refreshes. | The real owner workflow and separate cold-navigation test in `tests/supabase-browser/owner.spec.ts` both passed: controls wait for hydration, the draft survives, and inline shop/category actions work without runtime errors. |
| Existing negative POS stock caused native pattern validation to block unrelated product saves. | `StockGrid.tsx` removes the redundant digit-only HTML pattern, retains digit filtering for edited counts, and preserves authoritative nonnegative recount validation on the server. | The real owner browser sold at zero stock, leaving -1 under existing POS policy, then successfully saved product publication/price edits. New recount inputs and transaction validation remain constrained. |
| Collapsed filter bodies remained exposed to accessibility queries. | `Shop.tsx` combines `aria-hidden={!open}` with `inert` on closed filter content. | The Edge keyboard/accessibility regression reproduced the gap and passed after correction. |

### Security, operations, and performance

| Finding and root cause | Correction and principal files | Evidence and status |
| --- | --- | --- |
| Checkout, login/logout and normal forms could buffer oversized bodies. | `request-body.server.ts`, checkout/admin routes and media parsing enforce streamed limits: checkout 64 KiB, auth 16 KiB, normal admin 1 MiB, multipart 16 MiB and image 15 MiB. | Confirmed and fixed for malformed, chunked, false/missing-length and oversized requests, including actual checkout/admin single-fetch paths. |
| Login Map evicted live keys and undercounted concurrent attempts. | `AttemptLimiter` reserves in-flight capacity, retains live keys, releases success, and retains email/IP windows. | Confirmed and fixed by concurrent capacity/window tests. Restart and multi-instance enforcement require durable infrastructure controls. |
| Encoded/case checkout aliases bypassed rate limits; admin aliases received inconsistent limits, frame headers and route dispatch. | Pure `domain/routePathname.mjs` preserves Router's decoded segment boundaries. Security middleware, admin route/root and CommerceApp share it. | Actual adapter request tests and Edge shell-alias cases passed: encoded/uppercase checkout returns 429 after quota exhaustion; admin aliases preserve bounded parsing, one DENY header and public bag state. |
| Helmet SAMEORIGIN conflicted with admin DENY. | `frameOptionsPolicy` supplies the public policy and lets admin route headers supply DENY once. CSP is narrow and report-only pending nonce testing. | Confirmed and fixed by raw adapter-response tests. Hosted response/CSP compatibility pending. |
| Original-WebP optimization stored unsanitized bytes and storage removal errors were hidden. | `admin-media.server.ts` always stores the decoded/resized/re-encoded derivative and exposes removal failure; reference checks cover product covers and per-color references. | Confirmed and fixed in `tests/admin-image.test.mjs` and image tests for artificial metadata, resizing, rotation, animation, malformed/unsupported/oversized input and deletion error. Hosted Storage acceptance pending. |
| PostgreSQL URL options could override endpoint validation or pinned TLS. | `supabase-connection.mjs` strips TLS override options, rejects host/port/credential/database/connection-string overrides and masks malformed URL errors; test guards reuse its parser. | Confirmed and fixed with the actual `pg.Client` final configuration inspected without connecting. Hosted/local endpoint/TLS rules retained. |
| Shutdown exited before active work and resource cleanup completed. | `server-lifecycle.mjs` drains requests under a total deadline, refuses new work and starts cleanup once, even after forced connection closure. | Active-response, forced-shutdown and hanging-cleanup regressions passed; actual lost-response browser recovery passed. Hosted interrupted-checkout/deploy acceptance remains required. |
| No dependency-aware readiness or structured request visibility. | `server.mjs` emits generated request IDs, JSON method/path/status/duration logs, safe errors, liveness and bounded coalesced database readiness. | Readiness/timeout/failure-recovery tests pass. Hosted logging retention, alerts and operational exercises pending. |
| Admin loader fetched entire histories and rescanned orders per customer. | Module-specific 50-row pages, DB search/date predicates, SQL aggregates and independent detail lookups replace full-history snapshots. Complete transactional selectors have explicit limits. | Bounded query/page/search fixtures passed. Real DB cases executed report SQL and checked 61-record inventory pagination, SKU search, low-stock predicates and independent cash history. Hosted representative load remains pending. |
| Public catalog reads were repeated/uncached and PostgREST could silently truncate after 1,000 rows. | One revision-aware coalesced cache reads 500-record pages up to an explicit 5,000-product cap and refreshes within 60 seconds. Failed revision reads do not serve stale cache entries. | Revision/coalescing unit tests and `tests/catalog.integration.test.ts` passed: ordinary PostgREST returned 1,000 rows, while the actual catalog returned all 1,001 unique fixture products. Real price/stock/color/category/publication invalidation passed. |
| Offset catalog pages duplicated products when earlier rows changed between requests. | `queries.server.ts` uses stable ID cursors, then restores the original creation-date/ID ordering after assembling the bounded catalog. | Full concurrent DB execution reproduced 1,002 copies from 1,001 fixture products. Insert/delete-between-pages unit regression and the latest sixteen-case full DB suite passed. |
| Database safety needed explicit executable constraint evidence. | `tests/catalog.integration.test.ts` attempts isolated invalid foreign keys, duplicate SKU/barcode and product-condition writes, then checks fixture counts and exact-ID cleanup. | Real DB rejected the foreign key with P2003, duplicate SKU/barcode with P2002, and invalid condition with SQLSTATE 23514/product_condition. Product and variant counts stayed 1,001/1,001. |
| CSV exports inherited displayed-history truncation. | `export.server.ts` streams matching records in 500-row batches, retaining formula-safe escaping. | Confirmed and fixed in `tests/export-regressions.test.mjs` beyond one batch. |
| README scripts and CI did not execute isolated integration suites. | Local setup/stop scripts and package commands align; `verify.yml` separates checks, storefront browsers, and fresh Docker database/owner jobs with generated local credentials. A separate `--test` mode preserves the root environment and development stack. | Setup-isolation/hosted-target guards passed. The dedicated test stack started, applied migrations and passed repeatability. Linux/Node.js 24 GitHub Actions execution remains unobserved. |

### Audit corrections and evidence still required

| Audit assertion | Final disposition |
| --- | --- |
| Supabase CLI is undeclared. | Already present in current package; not treated as a defect. CLI binary resolution/local setup was reviewed separately. |
| Existing CI already ran opt-in E2E. | Incorrect for the initial workflow. Integration execution was added; its success remains unobserved. |
| Every original upload stripped metadata. | Incorrect: the original-byte WebP path was reproduced and removed. |
| Cited ProductDetail copy lacked an Arabic branch. | Already translated at the cited behavior. Actual checkout/cart omissions were corrected. |
| Ordinary barcode renders always regenerate the barcode. | Not reproducible from the existing effect dependencies; no speculative barcode rewrite. Large label-mount performance still needs profiling. |
| Every admin form lacked loading states. | Incorrect broad claim. Existing states retained; concrete repeat-submit/stale-state paths reviewed and adjusted. |
| General duplicate product IDs, universal false-backdrop closing, or footer hydration mismatches. | Requires additional evidence. Specific filter IDs and native dialog interactions have focused tests; no blanket rewrite or conformance claim. |
| Move all mutable settings outside Serializable transactions. | Rejected as a blanket correction. Pricing and applicable settings retain a consistent transaction snapshot. |
| Old browser/audit assertions required Organization-only metadata, a removed newsletter route, or outdated homepage text. | `tests/browser/seo.spec.ts`, `localization.spec.ts`, `storefront.spec.ts`, and `scripts/audit-seo.py` now assert the current SEO heading/slogan, removed-route 404/noindex metadata, and the confirmed `business.ts` ClothingStore location. These Edge cases passed. Historical `.data` audit evidence is preserved. |

## 3. Existing behavior preserved

- Money remains integer cents; ledger entries remain balanced and validated; financial and stock
  writes retain Serializable transactions and bounded retries.
- POS may sell known variants at zero/negative stock. Online orders require stock and owner-enabled
  combinations. Quick sales never fabricate inventory and may retain unknown cost as null.
- Free delivery uses goods after discounts. A $99 basket with a $1 promo is explicitly reviewed
  as $98 goods plus $5 delivery, total $103, before placement. Delivery is not silently waived.
- Refunds use original sale line costs. Non-restocked returns keep COGS; posted reversals remain
  in their posting period. Retained delivery revenue is not erased by a goods-only full return.
- Online COD/Whish reserves stock immediately. Whish settlement requires owner verification;
  no card gateway or automatic provider confirmation was introduced.
- Owner-only administration, Origin/CSRF validation, timing-safe tokens, private cost columns,
  RLS, storage authorization and hosted certificate verification were preserved.
- Cart quantities, distinct size/color lines, wishlist persistence, English/Arabic navigation,
  existing category/menu behavior, and formula-safe CSV output were retained.
- The initial uncommitted setup/connection/server/documentation work was preserved. No reset,
  clean, volume deletion, evidence deletion, historical financial rewrite, or production secret
  change occurred.

## 4. Database and migration changes

| New migration | Impact | Verification and rollback |
| --- | --- | --- |
| `supabase/migrations/202611180002_checkout_fingerprint.sql` | Adds private nullable `orders.request_fingerprint`; existing historical orders remain intact. New recovery requires a matching fingerprint. | Applied successfully to the dedicated local database; migration repeatability, actual order recovery and anonymous/private-column denial passed. Keep additive column during application rollback. |
| `supabase/migrations/202611180003_product_condition.sql` | Adds `products.condition`, default `new`, with `new`/`like-new` CHECK and anonymous column grants needed by the published catalog query. | Applied successfully to the dedicated local database; catalog reads and local authorization checks passed. Retain metadata on app rollback. |

`prisma/schema.prisma` maps both additions. Historical migrations were not rewritten.
`setup-supabase.mjs` applies sorted unapplied migrations transactionally and records application;
repeatability passed locally and must also pass in the fresh CI database before release. No
migrations were applied to hosted data. The owner must apply the reviewed additive migrations
through the documented backup/deployment procedure before deploying the updated app.

## 5. Test results

The interrupted implementation's initial suite had 57 passing tests. The latest unit suite has
155 passing tests, including commerce/reporting/security/state and photo-editor regressions.
The workstation ran **Node.js 26.13.1 on Windows**; Linux/Node.js 24 CI was not observed.
Final results and resolved intermediate failures are distinguished below.

| Executed command | Actual result |
| --- | --- |
| `npm test` | Passed latest run: 155 passed, 0 failed, 0 skipped, 5.844 seconds. |
| `npm run lint` | Passed final run. |
| `node node_modules/typescript/bin/tsc --noEmit` | Passed after final server and fixture corrections. |
| `node node_modules/prisma/build/index.js validate` | Passed. |
| `git diff --check` | Passed; Git emitted existing LF/CRLF conversion and restricted global-ignore warnings. |
| `npm run build` | Passed final build after every source correction: Prisma generation, fresh Router typegen, TypeScript, client and SSR bundles. Admin 588.38 kB/165.89 kB gzip; server index 767.03 kB. Vite client 58.03 s and SSR 6.34 s under concurrent checks; these are build durations, not user-latency benchmarks. |
| `npm ci --include=optional` | Passed; restored exact locked dependencies and the declared Windows Supabase CLI binary. |
| `npm update typescript-eslint` | Passed targeted development dependency update to locked 8.73.0; resolved the reported moderate advisories. No blanket audit fix. |
| `npm audit --audit-level=moderate` | Passed: 0 vulnerabilities. |
| `docker info --format '{{.ServerVersion}}'` | Passed after owner-enabled access/Docker; daemon version 29.8.2. |
| `npm run local:setup -- --test` | Passed. Started only `boys-girlz-tests` on API 55321/PostgreSQL 55322 and applied migrations; root `.env`, development stack and audit login were preserved. |
| `node --env-file=.data/test-supabase/test.env scripts/setup-supabase.mjs` | Passed migration repeatability against the dedicated local test database. |
| `node --env-file=.data/test-supabase/test.env --import tsx --test tests/*.integration.test.ts` | Passed latest full run: 16 passed, 0 failed, 0 skipped, 3.851 seconds. Actual FK/unique/CHECK constraints, rollback, competing checkout/cancellation/recount/returns/exchanges, scoped SQL, catalog pagination/invalidation and anonymous/non-owner/owner RLS/Storage checks. |
| `node --env-file=.data/test-supabase/test.env --import tsx --test tests/catalog.integration.test.ts` | Passed latest standalone: 4 passed, 0 failed, 0 skipped, 7.30 seconds. Ordinary PostgREST 1,000 rows; complete catalog 1,001 unique fixtures; cold 168 ms, warm revision-checked 12 ms. Earlier 3-case standalone sample passed in 3.370 seconds at 121/7 ms. |
| `node --env-file=.data/test-supabase/test.env node_modules/@playwright/test/cli.js test --config playwright.supabase.config.ts tests/supabase-browser/online-owner.spec.ts` | Earlier focused Chrome run passed: 1 passed, 0 failed, 0 skipped, 19.9 seconds. This is a subset of the final full owner suite below, not an additional independent browser count. |
| `node --env-file=.data/test-supabase/test.env node_modules/@playwright/test/cli.js test --config playwright.supabase.config.ts` | Passed final Chrome suite: 3 passed, 0 failed, 0 skipped, 42.1 seconds (online 13.2 s, owner 17.0 s, cold navigation 1.8 s). Real custom color/filter/Realtime disabling and reconciliation, $103 quote/placement/lost-response recovery, owner cancellation, product/shop/category/POS saves and hydration/draft regression; no runtime errors. |
| `npm run test:storefront` | Passed final Edge suite: 38 passed, 0 failed, 0 skipped, 0 retries, 4.0 minutes. Includes 29 storefront responsive/RTL/motion/keyboard/state/SEO cases and nine admin component cases. Fixture server stopped cleanly; the desktop hero screenshot was visually inspected. |
| `npm run local:stop -- --test` | Passed. Stop targeted only project `boys-girlz-tests` with `backup: true`; test data and volumes were retained. |
| Python `ast.parse` of `scripts/audit-seo.py` | Passed with authorized normal access after the sandbox could not load Python's standard library. |

Resolved intermediate failures are retained as evidence:

- Initial normal-access build/Docker requests were not executed because automatic approval review
  returned `content-blocked`. Usable approvals later allowed the checks to execute.
- Initial local setup lacked the declared platform CLI binary. Restoring locked optional
  dependencies corrected startup.
- The first fixture browser run lost its server because site defaults were not stubbed. This
  caused 29 failed cases and did not establish 29 independent application defects. The isolated
  server now supplies existing site defaults and disables external services.
- A non-owner Auth fixture exceeded the provider's password length limit. A UUID password
  corrected the fixture; the actual authorization rerun passed.
- The first final build caught a test-only crypto UUID array typing mismatch. An explicit string
  array fixed it; TypeScript and the final production build passed.
- The cursor conversion exposed two fixture assertions tied to incidental array ordering and an
  inferred Supabase projection type. Stable fixture IDs, identity-based assertions and the existing
  row buffer fixed those issues; the final unit suite and TypeScript passed.
- Two complete concurrent DB runs each passed 14/15: first, a partial return exhausted immediate
  P2034 retries; next, concurrent catalog inserts produced an offset-page duplicate. Bounded retry
  jitter and stable ID cursor pagination corrected the respective causes. The latest full run
  passed all 16 with the original stock, accounting and uniqueness assertions intact.
- The real owner browser reproduced early-input hydration loss. Mount-gated controls and stable
  product draft/save state fixed it. The same workflow exposed a negative-stock HTML pattern
  blocking unrelated product saves; digit filtering/server validation remain while the redundant
  pattern is removed. Final owner and dedicated cold-navigation cases both passed.
- A combined Chrome run passed 2/3 because its new custom-color test targeted the wrong label.
  The locator now uses the actual Color fieldset/filter label; the final full run passed 3/3.
- Edge fixture runs passed 30/38, then 36/38 during diagnosis. Corrections cover real HTTP-served
  fixture HTML, proper Router/React runtime initialization, attached HMR, an isolated Vite cache,
  separate owner/storefront result directories, and current SEO/homepage/removed-route assertions.
  Edge's fulfilled-document private-network WebSocket restriction was a harness issue. The actual
  collapsed-filter accessibility gap was fixed with aria-hidden/inert. The search geometry test
  waits for a visible dialog before measuring its true backdrop. The final full Edge run passed
  all 38 cases without retries, failures or skips.

Earlier opt-out commerce/owner runs skipped their live cases without test credentials; those
skips are not acceptance evidence. Final unit/database/Chrome/Edge runs have zero failures and
skips. Final lint, production build, migration repeatability and dedicated test-stack stop passed.
Linux/Node.js 24 CI and hosted production checks were not executed and remain separate gates.

Focused commerce/reporting, storefront/state, security/image/connection checks were also run
while reviewing changes. Their results are subsets of the unit suite, not additional independent
database/browser evidence. Tests cover real functions/components/adapters with deterministic
fixtures; they do not simulate full PostgreSQL constraints, rollback, RLS or contention.

The authenticated non-owner integration case creates a unique local Auth user, checks private
row visibility/write denial, ownership-escalation denial and image upload denial, and cleans up
only its generated resources. It passed against the dedicated local test stack.

Three new local-setup regressions verify independent project/ports/credential paths while retaining
development files, production/conflicting-mode rejection before writes, and hosted/overridden or
wrong-port CLI output rejection. Setup and stop share the same stack identity; CLI stop supports
both JavaScript wrappers and executables.

## 6. Security and operational status

Local anonymous, authenticated non-owner and owner RLS/Storage cases passed against the
dedicated test stack. Private costs, orders and accounting data stayed protected; non-owner
upload/ownership escalation was denied and owner access retained. Hosted policy state must
still be checked separately. Upload tests confirmed decoded/resized/re-encoded WebP storage,
metadata removal, malformed/oversized input rejection, protected references and visible removal
failures. Existing historical/replaced media was not bulk-deleted.

Streamed limits are checkout 64 KiB, login/logout 16 KiB, normal admin forms 1 MiB, multipart
16 MiB and images 15 MiB. Missing/false lengths and chunked requests cannot bypass the caps.
Login allows five failures/in-flight attempts per email and twenty per visitor for 15 minutes;
checkout allows sixty requests per visitor per 15 minutes, including quotations. Rejections
expose 413 or 429 with retry guidance. Actual adapter/request-boundary tests passed.

The repaired request boundary has executable local evidence. Run one application instance:
login/checkout limiters and quote signing are process-local. Restart clears abuse windows and
requires a new quote review for an unplaced order; durable committed-order recovery survives.
Durable edge/WAF limits are required before public exposure; shared enforcement and a shared
quote-signing/rotation strategy are prerequisites for multiple replicas.

`TRUST_PROXY` must contain the provider's actual addresses/CIDRs. The trusted edge must replace
forwarded host/protocol values and preserve a trustworthy visitor chain. Do not make the app
directly public alongside that proxy. Verify final headers/cookies and cross-origin rejection
through the intended hosted HTTPS endpoint.

CSP remains report-only; enforcing inline Router scripts needs tested nonce support. Logs omit
query strings, bodies, passwords, cookies and tokens. Connect logs to the existing host's retention
and alerting service. Readiness checks critical DB connectivity under a deadline; it does not
establish Auth, Storage, payment, backup or RLS correctness.

Liveness and coalesced two-second DB readiness tests passed, including outage/recovery without
queued probes. Active-request draining, forced shutdown and hanging cleanup tests passed under
the total 30-second default shutdown budget. Actual lost-response checkout recovery passed in the
browser; a hosted drain/deploy/rollback exercise remains outstanding. Serializable retries retain
four attempts with short bounded delay/jitter rather than weakening isolation.

See `docs/operations.md` for timeout/limit values, daily pending-order review, shutdown grace,
local setup, backup/restore, rollback, media-reference handling and hosted acceptance.

The documented local acceptance commands begin with `npm ci --include=optional` to restore the
declared platform CLI dependency, then build and storefront checks, `local:setup -- --test`,
and migration/integration/owner checks preloaded with `.data/test-supabase/test.env`. This test
mode uses `boys-girlz-tests` on ports 5532x and writes login/settings only inside its own workdir.
It never replaces the root `.env` or audit login, and stop retains volumes. These commands
executed successfully with the owner's authorized normal-access approvals.

## 7. Performance results and limits

The justified improvements are complexity reductions, verified by deterministic query fixtures:

- Ordinary module histories are bounded to 50 displayed records with DB filtering and counts;
  detail lookups do not depend on the current page. Returns/POS/purchase selectors fail explicitly
  beyond their completeness bound rather than silently dropping choices.
- Journal/account/customer/report aggregates execute in parameterized SQL with date predicates,
  replacing repeated full-history scans and copied snapshot payloads.
- Public reads share one revision-checked cache and in-flight load. Catalog pagination crosses
  PostgREST response limits without silent loss, with a 5,000-product ceiling and 60-second freshness.
- CSV exports stream 500-record batches instead of truncating to a displayed page.

The final production build measured the admin JavaScript chunk at **588.38 kB**, **165.89 kB
gzip**. The initial audit measured approximately 579 kB; the remediation adds functional controls
and has not established a download/render performance improvement. Vite's large-chunk warning
and Router v8 future-flag notices remain visible. Empty browser chunks for server-only endpoints
are expected. No warning suppression or speculative dependency replacement, virtualization,
distributed cache or broad memoization was introduced. The existing five-connection Prisma pool
remains bounded.

The latest standalone 1,001-product run measured **168 ms cold** and **12 ms warm** for the
revision-checked cache; an earlier standalone sample was 121/7 ms. Ordinary PostgREST returned
1,000 rows; the actual paged catalog returned all 1,001 unique
fixtures. During the full concurrent suite the corresponding reads were 126/93 ms, with other
writers invalidating the cache. These are measured local loopback samples, not hosted latency,
representative user load or an SLA. There is no production memory, load or connection benchmark
from this run. Barcode effects already run on mount/value changes; large label-mount and JS
navigation costs require representative profiling before deciding whether to change them.

Real database runs emitted the pg@8 deprecation warning about issuing `client.query()` while a
query is active. The current Prisma adapter/database suite passed; the call site has not been
traced to application code. Review adapter/pg compatibility before a pg@9 upgrade. The warning
was not hidden and is not described as an established application concurrency defect.

## 8. Remaining issues

### Must pass before launch

Local remediation and the final checks in section 5 are complete. Remaining release gates are:

1. Obtain passing separate GitHub Actions jobs against their fresh isolated Linux/Node.js 24
   environment. This workstation ran Node.js 26.13.1; a local pass does not establish CI success.
2. Complete the hosted checks in section 9, including trusted HTTPS/security configuration,
   durable abuse controls, payment verification, restoration and deployment/load acceptance.

### Requires external configuration or owner execution

Trusted HTTPS edge/cookies/headers, durable abuse protection, actual anonymous/non-owner/owner
RLS/Storage verification, Whish confirmation workflow, environment validation, restore exercises,
drained deployment/rollback, and realistic connection/load measurement. The pending-order decision
is resolved; daily owner review still needs to be followed operationally.

### Recommended after the launch gates pass

Observe CSP reports before tested enforcement; connect structured logs to alerts; profile real
bundle/label/catalog/record costs; tune limits with legitimate shared-network customers and owner
usage. These observations are not substitutes for prelaunch financial/security checks.
Review the Prisma adapter/pg warning before upgrading to pg@9.

### Intentionally deferred

Automatic pending-order expiry was not selected. Multiple replicas, Redis, external workers,
bulk orphan deletion and speculative barcode rewrites lack a demonstrated current need. Historical
or replaced media is retained until safe ownership/reference evidence supports cleanup; no shared
bucket objects were bulk-deleted. Loyalty points remain disabled and documentation says so.

## 9. Manual production checklist

Use consenting/disposable data and an isolated acceptance project where a check writes records.
The owner operates hosted configuration and production release after local gates pass.

- [ ] Validate server-only Supabase/service/database credentials belong to the intended project;
  expose only documented public keys/values and keep hosted TLS certificate verification enabled.
- [ ] Configure the actual trusted proxy addresses and exclusive edge path. Verify HTTPS admin
  GET yields Secure/HttpOnly/SameSite cookies; valid token/Origin admin POST succeeds; foreign
  Origin fails. Repeat checkout same/foreign-origin checks and forged-forwarding denial.
- [ ] Inspect raw admin response for exactly one `X-Frame-Options: DENY`, public SAMEORIGIN,
  no-store/private behavior, and legitimate CSP report-only resource behavior.
- [ ] Verify anonymous, authenticated non-owner and owner access independently: public catalog
  fields only; private product costs/orders/journals/customer data denied; protected admin actions
  denied without ownership; owner permissions retained.
- [ ] Verify Storage read/upload/remove policy, sanitation of artificial metadata-bearing uploads,
  reference protection, and clear failure feedback in the intended hosted configuration.
- [ ] Install durable edge login/checkout limits, verify visitor identity through the proxy, and
  exercise owner login and customers on shared networks before tuning.
- [ ] Confirm owner daily pending COD/Whish review and cancellation. Use Whish's supported test
  workflow or a consenting test account; verify owner-recorded settlement without real customer
  charges. There is no automatic payment-gateway confirmation to certify.
- [ ] Complete a real isolated restore of database, Storage object bytes and ownership/Auth;
  verify counts, balances, media, order/return/cancellation flows, grants/RLS, recovery timing
  and the accepted data-loss window. Record checksums/retention separately from the app host.
- [ ] Apply reviewed additive migrations only after backup/local gates. Deploy with a termination
  grace longer than the drain/cleanup period, verify readiness and storefront, interrupt/retry an
  acceptance checkout, and exercise app rollback without deleting additive columns/financial data.
- [ ] Measure realistic catalog/history/load/connection use and competing checkout/refund/recount
  operations. Record results and resolve failures before changing readiness status.

## 10. Final Git status

Current branch: `website-cleanup`. Changes remain uncommitted; no commit, push, PR or deployment
was requested or performed. Both new migrations and all regression sources remain in the workspace.

The initial working tree already contained `.env.example`, `README.md`, `scripts/server.mjs`,
`scripts/setup-supabase.mjs`, `src/server/commerce/db.server.ts`, `src/server/supabase.server.ts`,
and untracked local setup/stop/connection scripts plus their test. That work was preserved while
the remediation extended related behavior. Final status includes those initial changes.

The file inventory below includes the preserved initial work. Test/runtime artifacts are ignored:
generated Prisma files, Router types, production `build/`, Playwright `test-results/owner` and
`test-results/storefront` outputs, the inspected `test-results/logo-hero-desktop.png`, and the
dedicated `.data/test-supabase` stack configuration/credentials. Acceptance records remain in that
test database for inspection; disposable integration fixtures remove only their own generated IDs.
Historical `.data/` audit scripts, screenshots, credentials and development volumes were preserved.

No hosted production data, secrets, settings, storage objects, infrastructure or deployment was
changed. Final status is **CONDITIONALLY READY**: local remediation/verification is complete;
hosted production checks, observed Linux/Node.js 24 CI and release approval remain outstanding.

Working-tree inventory (M modified, ?? untracked; includes preserved initial work):

```text
 M .env.example
 M .github/workflows/verify.yml
 M README.md
 M docs/commerce-admin.md
 M package-lock.json
 M package.json
 M playwright.supabase.config.ts
 M prisma/schema.prisma
 M public/robots.txt
 M scripts/audit-seo.py
 M scripts/server.mjs
 M scripts/setup-supabase.mjs
 M src/admin/commerce/AddProductModal.tsx
 M src/admin/commerce/CommerceApp.tsx
 M src/admin/commerce/Finance.tsx
 M src/admin/commerce/FinancialCards.tsx
 M src/admin/commerce/MenuCategories.tsx
 M src/admin/commerce/Orders.tsx
 M src/admin/commerce/Overview.tsx
 M src/admin/commerce/POS.tsx
 M src/admin/commerce/Products.tsx
 M src/admin/commerce/StockGrid.tsx
 M src/admin/commerce/commerce.css
 M src/admin/commerce/ui.tsx
 M src/components/Favorites.tsx
 M src/components/Layout.tsx
 M src/components/ProductCard.tsx
 M src/data/products.ts
 M src/domain/financials.ts
 M src/hooks/useExperience.ts
 M src/i18n/Locale.tsx
 M src/motion.css
 M src/pages/Cart.tsx
 M src/pages/Checkout.tsx
 M src/pages/ProductDetail.tsx
 M src/pages/Shop.tsx
 M src/root.tsx
 M src/routes.ts
 M src/routes/admin.tsx
 M src/routes/checkout.tsx
 M src/server/admin-auth.server.ts
 M src/server/admin-media.server.ts
 M src/server/commerce/adapters.server.ts
 M src/server/commerce/db.server.ts
 M src/server/commerce/export.server.ts
 M src/server/commerce/operations.server.ts
 M src/server/commerce/queries.server.ts
 M src/server/commerce/sales.server.ts
 M src/server/supabase.server.ts
 M src/state/Store.tsx
 M src/state/storeCore.ts
 M tests/browser/localization.spec.ts
 M tests/browser/seo.spec.ts
 M tests/browser/storefront.spec.ts
 M tests/migration-syntax.test.mjs
 M tests/pricing-financials.test.mjs
 M tests/supabase-browser/owner.spec.ts
 M tests/supabase.integration.test.ts
 M tsconfig.json
?? docs/operations.md
?? docs/remediation-report.md
?? playwright.storefront.config.ts
?? scripts/local-supabase.mjs
?? scripts/preview-storefront.mjs
?? scripts/request-security.mjs
?? scripts/server-lifecycle.mjs
?? scripts/setup-local.mjs
?? scripts/stop-local.mjs
?? scripts/supabase-connection.mjs
?? scripts/test-environment.mjs
?? src/domain/businessDate.ts
?? src/domain/routePathname.mjs
?? src/routes/admin-financial-metrics.tsx
?? src/server/request-body.server.ts
?? supabase/migrations/202611180002_checkout_fingerprint.sql
?? supabase/migrations/202611180003_product_condition.sql
?? tests/admin-image.test.mjs
?? tests/admin-product-modal.test.mjs
?? tests/browser/admin-fixture.tsx
?? tests/browser/admin-remediation.spec.ts
?? tests/browser/remediation.spec.ts
?? tests/catalog.integration.test.ts
?? tests/commerce-regressions.test.mjs
?? tests/commerce.integration.test.ts
?? tests/export-regressions.test.mjs
?? tests/helpers/commerce-fixture.mjs
?? tests/local-supabase.test.mjs
?? tests/reporting-regressions.test.mjs
?? tests/request-security.test.mjs
?? tests/storefront-remediation.test.mjs
?? tests/supabase-browser/online-owner.spec.ts
?? tests/supabase-connection.test.mjs
```
