// Disposable loopback-only PostgreSQL/Auth/Storage fixture. Never uses environment credentials.
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaClient } from "#prisma";
import { PrismaPg } from "@prisma/adapter-pg";
import { createServer } from "node:http";
import { createServer as createTcpServer, connect } from "node:net";
import { setTimeout } from "node:timers";
import { spawnSync } from "node:child_process";
import { Buffer } from "node:buffer";
import process from "node:process";
import { URL } from "node:url";
import console from "node:console";
import { accounts } from "../../src/server/commerce/ledger.server.ts";

export async function createCloudflareFixture() {
  const database = await PGlite.create();
  const schema = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "diff", "--from-empty", "--to-schema", "prisma/schema.prisma", "--script"], { encoding: "utf8", env: { ...process.env, DATABASE_URL: "" } });
  if (schema.status !== 0) throw new Error(schema.stderr);
  await database.exec(schema.stdout);
  // PGlite has one backend: multiplexing separate clients' unnamed prepared
  // statements is unsafe. Queue whole sessions instead of interleaving messages.
  const socket = new PGLiteSocketServer({ db: database, host: "127.0.0.1", port: 55433, maxConnections: 1 });
  await socket.start();
  // Keep waiting clients paused until the single backend is free. This is only
  // fixture transport; the deployed app still uses Hyperdrive's real pool.
  const queued = [];
  let active, stopping = false;
  function pump() {
    if (active || stopping) return;
    const client = queued.shift();
    if (!client) return;
    if (client.destroyed) return pump();
    const backend = connect({ host: "127.0.0.1", port: 55433 });
    active = { client, backend };
    backend.once("connect", () => { client.pipe(backend); backend.pipe(client); client.resume(); });
    backend.once("error", () => client.destroy());
    client.once("error", () => backend.destroy());
    client.once("close", () => backend.destroy());
    backend.once("close", () => { client.destroy(); active = undefined; setTimeout(pump, 10); });
  }
  const gateway = createTcpServer((client) => { client.pause(); queued.push(client); pump(); });
  await new Promise((resolve, reject) => { gateway.once("error", reject); gateway.listen(55432, "127.0.0.1", resolve); });
  const connectionString = "postgresql://postgres:fixture@127.0.0.1:55432/postgres";
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString, max: 1, idleTimeoutMillis: 1 }) });
  for (const [code, name, type] of accounts) await prisma.account.create({ data: { code, name, type } });
  const shop = await prisma.shop.create({ data: { name: "Fixture shop" } });
  const category = await prisma.category.create({ data: { name: "Boys", slug: "boys", shopId: shop.id } });
  const product = await prisma.product.create({ data: {
    name: "Fixture Romper", slug: "fixture-romper", category: "Boys", categoryId: category.id, shopId: shop.id,
    price: 2000, onlinePrice: 2000, cost: 300, published: true,
    variants: { create: { size: "One size", color: "Default", sku: "FIXTURE-1", barcode: "FIXTURE-1", stock: 20, averageCost: 300 } },
  }, include: { variants: true } });
  const user = { id: "00000000-0000-4000-8000-000000000001", email: "fixture@example.test", aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
  const token = [Buffer.from('{"alg":"HS256"}').toString("base64url"), Buffer.from(JSON.stringify({ sub: user.id, exp: Math.floor(Date.now()/1000)+3600 })).toString("base64url"), "fixture-only"].join(".");
  const objects = new Map();
  let catalogRows = [], revision = 0;
  async function refreshCatalog() {
    const rows = await prisma.product.findMany({ where: { published: true, archived: false, visibility: "website_and_pos" }, include: { variants: true, colorDetails: true }, orderBy: { id: "asc" } });
    catalogRows = rows.map((p) => ({ ...p, price_cents: p.price, online_price_cents: p.onlinePrice, discount_type: p.discountType, discount_value: p.discountValue, created_at: p.createdAt, image_url: p.imageUrl, image_index: p.imageIndex, name_ar: p.nameAr, description_ar: p.descriptionAr, color_mode: p.colorMode, product_variants: p.variants, product_colors: p.colorDetails.map((c) => ({ ...c, name_ar: c.nameAr })) }));
    revision++;
    await prisma.$disconnect();
  }
  await refreshCatalog();
  const api = createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1:55431");
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    const json = (body, status = 200) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(body)); };
    try {
      if (url.pathname === "/auth/v1/token") {
        const input = JSON.parse(bytes.toString());
        if (input.email !== user.email || input.password !== "fixture-password") return json({ msg: "Invalid login credentials" }, 400);
        return json({ access_token: token, refresh_token: "fixture-refresh", token_type: "bearer", expires_in: 3600, user });
      }
      if (url.pathname === "/auth/v1/user") return request.headers.authorization === `Bearer ${token}` ? json(user) : json({ msg: "Invalid token" }, 401);
      if (url.pathname === "/auth/v1/logout") return json({});
      if (url.pathname === "/rest/v1/owners") return json([{ id: user.id }]);
      if (url.pathname === "/rest/v1/catalog_revision") return json({ updated_at: String(revision) });
      if (url.pathname === "/rest/v1/products") {
        return json(catalogRows.filter((p) => !url.searchParams.get("id")?.startsWith("gt.") || p.id > url.searchParams.get("id").slice(3)).slice(0,500));
      }
      const objectPath = "/storage/v1/object/product-images/";
      if (url.pathname.startsWith(objectPath) && request.method === "POST") {
        const file = url.pathname.slice(objectPath.length);
        objects.set(file, { bytes, type: request.headers["content-type"] });
        return json({ Key: `product-images/${file}` });
      }
      if (url.pathname === "/storage/v1/object/product-images" && request.method === "DELETE") {
        for (const prefix of JSON.parse(bytes.toString()).prefixes) objects.delete(prefix);
        return json([]);
      }
      const stored = objects.get(url.pathname.split("/").at(-1));
      if (stored && request.method === "GET") { response.writeHead(200, { "Content-Type": stored.type }); return response.end(stored.bytes); }
      return json({ error: "Fixture endpoint not found" }, 404);
    } catch (error) { console.error(error); return json({ error: "Fixture failure" }, 500); }
  });
  await new Promise((resolve, reject) => { api.once("error", reject); api.listen(55431, "127.0.0.1", resolve); });
  return {
    env: { SUPABASE_URL: "http://127.0.0.1:55431", SUPABASE_ANON_KEY: "sb_publishable_fixture", SUPABASE_SERVICE_ROLE_KEY: "fixture-storage-and-quote-secret", DATABASE_URL: connectionString, BNG_LOCAL_SUPABASE: "true", BNG_ADMIN_EMAIL: user.email, NODE_ENV: "test", CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: connectionString },
    prisma, product, category, shop, objects, refreshCatalog,
    async close() {
      await new Promise((resolve) => api.close(resolve));
      await prisma.$disconnect();
      stopping = true;
      for (const client of queued) client.destroy();
      active?.client.destroy(); active?.backend.destroy();
      await new Promise((resolve) => gateway.close(resolve));
      await socket.stop(); await database.close();
    },
  };
}
