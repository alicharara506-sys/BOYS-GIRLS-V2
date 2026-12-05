// Local UI fixtures only. Database, authentication, storage and real ordering fail closed.
import express from "express";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "vite";
import { createRequestHandler } from "@react-router/express";
import { drainServer } from "./server-lifecycle.mjs";

if (process.env.NODE_ENV === "production") throw new Error("The storefront fixture server is local testing only.");
for (const key of ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_DB_URL", "DATABASE_URL", "BNG_ADMIN_EMAIL"]) process.env[key] = "";

const disabled = `const disabled = () => { throw new Error("External services are disabled in the UI fixture server."); };`;
const fixturePlugin = {
  name: "isolated-storefront-fixtures", enforce: "pre",
  transform(_source, id) {
    const path = id.replaceAll("\\", "/").split("?")[0];
    if (path.endsWith("/src/server/commerce/db.server.ts")) return `${disabled} export const db = new Proxy({}, { get: disabled }); export const commerceEnabled = () => true; export async function closeDatabase() {}`;
    if (path.endsWith("/src/server/supabase.server.ts")) return `${disabled} export const supabaseConfig = disabled; export const publicSupabase = disabled; export const storageSupabase = disabled;`;
    if (path.endsWith("/src/components/Analytics.tsx")) return "export default function Analytics() { return null; }";
    if (path.endsWith("/src/server/site.server.ts")) return `
      import { DEFAULT_DELIVERY } from "/src/domain/delivery.ts";
      import { DEFAULT_MENU } from "/src/domain/menu.ts";
      export function clearSiteCache() {}
      export async function siteCategories() { return []; }
      export async function storefrontSite() { return { delivery: DEFAULT_DELIVERY, menu: DEFAULT_MENU, categories: [] }; }`;
    if (path.endsWith("/src/server/admin-auth.server.ts")) return `${disabled}
      export const adminHeaders = {"Cache-Control":"no-store","X-Frame-Options":"DENY"};
      export async function getLoginState() { return {email:null,csrfToken:"fixture-only",configured:false,headers:new Headers(adminHeaders)}; }
      export const requireAdmin = disabled; export const requireAdminMutation = disabled;
      export const loginAdmin = disabled; export const logoutAdmin = disabled;`;
    if (path.endsWith("/src/server/commerce/queries.server.ts")) return `${disabled}
      import {products} from "/src/data/products.ts";
      export async function storefrontCatalog() { return {enabled:true, products}; }
      export const commerceSnapshot = disabled; export const financialMetrics = disabled;
      export function clearCatalogCache() {}`;
    if (path.endsWith("/src/routes/checkout.tsx")) return `
      import Checkout from "../pages/Checkout";
      import {data} from "react-router";
      import {localizedMeta} from "../config/meta";
      import {createHash} from "node:crypto";
      export const meta = localizedMeta("Checkout", "Local storefront fixture", "/checkout");
      const attempts = new Map();
      const completed = new Map();
      const proof = (input) => {
        const {intent,quoteToken,requestKey,...fields} = input;
        return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
      };
      function quote(input, changed = false) {
        const totalCents = changed ? 10400 : 10300;
        return {subtotalCents:9900, discountCents:100, shippingCents:changed ? 600 : 500, totalCents,
          token:changed ? "fixture-updated" : "fixture-reviewed",
          recoveryProof:proof(input),
          items:input.items.map(item => ({...item,name:"Fixture quote",unitPriceCents:9900,netCents:9800}))};
      }
      export async function action({request}) {
        if (request.headers.get("origin") !== new URL(request.url).origin) return data({error:"This order request could not be verified."},{status:403});
        const input = await request.json();
        if (input.intent === "recover") {
          const saved = completed.get(input.requestKey);
          if (!saved) return data({recovered:false});
          return input.recoveryProof === saved.proof ? data(saved.reply) : data({error:"This request key was already used for a different order."},{status:409});
        }
        if (!input.promoCode.startsWith("FIXTURE")) return data({error:"Ordering is not configured yet. Please contact the shop before placing an order."},{status:503});
        if (completed.has(input.requestKey)) {
          const saved = completed.get(input.requestKey);
          return proof(input) === saved.proof ? data(saved.reply,{status:201}) : data({error:"This request key was already used for a different order."},{status:409});
        }
        if (input.intent === "quote") return data({quote:quote(input)});
        const count = attempts.get(input.requestKey) || 0;
        attempts.set(input.requestKey,count+1);
        const changed = input.promoCode === "FIXTURE-CHANGE";
        if ((changed && count === 0) || input.quoteToken !== (changed ? "fixture-updated" : "fixture-reviewed"))
          return data({errorCode:"quote_changed",error:"Please review the updated order total and confirm it again.",quote:quote(input,changed)},{status:409});
        const reply = {orderNumber:"TEST-FIXTURE-ONLY",totals:{totalCents:quote(input,changed).totalCents},paymentMethod:input.paymentMethod};
        completed.set(input.requestKey,{reply,proof:proof(input)});
        return data(reply,{status:201});
      }
      export default Checkout;`;
  },
};
const app = express();
app.disable("x-powered-by");
// Serve the fixture document over the loopback server so Edge assigns it the local
// network address space needed by Vite's same-origin WebSocket connection.
app.get("/__admin-fixture", (_request, response) => response.type("html").send(`
  <!doctype html><html><body><div id="admin-fixture-root"></div><script type="module">
  import "/@id/__x00__virtual:react-router/inject-hmr-runtime";
  await import("/tests/browser/admin-fixture.tsx");
  </script></body></html>
`));
const server = createHttpServer(app);
const vite = await createServer({
  configFile: "vite.node.config.ts",
  plugins: [fixturePlugin],
  // Owner and fixture servers can run together without replacing each other's React bundles.
  cacheDir: "node_modules/.vite-storefront",
  optimizeDeps: { entries: ["src/root.tsx", "src/routes/**/*.tsx", "tests/browser/admin-fixture.tsx"] },
  server: { middlewareMode: true, hmr: { server, clientPort: 5583 } },
  appType: "custom",
});
app.use(vite.middlewares);
app.use(createRequestHandler({build:() => vite.ssrLoadModule("virtual:react-router/server-build"),mode:"development", getLoadContext: () => ({ cloudflare: { env: {}, ctx: { waitUntil() {} } } })}));
server.listen(5583, "127.0.0.1", () => console.log("Isolated UI fixtures: http://127.0.0.1:5583 (no external services or real orders)"));
let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  await drainServer(server, () => vite.close(), 5000);
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
