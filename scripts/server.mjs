// Retained Node/Express host until the owner approves cutover.
import "dotenv/config";
import express from "express";
import helmet from "helmet";
import { createRequestHandler } from "@react-router/express";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { configureTrustedProxy, checkoutRateLimit, frameOptionsPolicy } from "./request-security.mjs";
import { drainServer, createReadinessProbe } from "./server-lifecycle.mjs";
import { supabaseDatabaseConfig } from "./supabase-connection.mjs";
import { enforceLocalTestEnvironment } from "./test-environment.mjs";
const production = process.argv.includes("--production");
const port = Number(process.env.PORT || 5181);
const host = process.env.HOST || "127.0.0.1";
if (production && process.env.BNG_LOCAL_SUPABASE === "true" && !enforceLocalTestEnvironment()) throw new Error("Local Supabase is available only in development mode.");
const app = express();
const serverEnv = { ...process.env, NODE_DATABASE_OPTIONS: process.env.DATABASE_URL ? supabaseDatabaseConfig() : undefined };
app.disable("x-powered-by");
configureTrustedProxy(app, process.env.TRUST_PROXY || "");
let closing = false;
const log = (event, fields = {}) => console.log(JSON.stringify({ event, ...fields }));
app.use((req, res, next) => {
  req.headers["x-request-id"] = randomUUID();
  res.setHeader("X-Request-ID", req.headers["x-request-id"]);
  const started = performance.now();
  res.on("finish", () => log("request", { requestId: req.headers["x-request-id"], method: req.method, path: req.path, status: res.statusCode, durationMs: Math.round(performance.now() - started) }));
  if (closing) return res.status(503).set("Retry-After", "5").send("Server is restarting. Please retry shortly.");
  next();
});
app.use(helmet({
  contentSecurityPolicy: false, xFrameOptions: false,
  referrerPolicy: { policy: "strict-origin-when-cross-origin" },
  crossOriginResourcePolicy: { policy: "cross-origin" },
  strictTransportSecurity: production ? { maxAge: 31536000, includeSubDomains: true } : false,
}));
app.use(frameOptionsPolicy);
app.use(checkoutRateLimit());
let vite;
if (!production) {
  const { createServer } = await import("vite");
  vite = await createServer({ configFile: "vite.node.config.ts", server: { middlewareMode: true, hmr: { port: port + 100 } }, appType: "custom" });
  app.use(vite.middlewares);
} else {
  app.use("/assets", express.static("build/node/client/assets", { immutable: true, maxAge: "1y" }));
  app.use(express.static("build/node/client", { maxAge: "1h" }));
}
const runtime = production ? await import("../build/node/server/runtime.js") : await vite.ssrLoadModule("/src/server/node-runtime.server.ts");
app.use((req, res, next) => {
  const finished = new Promise((resolve) => { res.once("finish", resolve); res.once("close", resolve); });
  runtime.runNodeRequest(serverEnv, async () => { next(); await finished; }).catch(next);
});
app.get("/health/live", (_req, res) => res.set("Cache-Control", "no-store").json({ status: "ok" }));
const readiness = createReadinessProbe(() => runtime.db.$queryRaw`SELECT 1`);
app.get("/health/ready", async (_req, res) => {
  res.set("Cache-Control", "no-store");
  if (await readiness()) res.json({ status: "ready" });
  else res.status(503).json({ status: "unavailable" });
});
app.use(createRequestHandler({
  build: production ? await import("../build/node/server/index.js") : () => vite.ssrLoadModule("virtual:react-router/server-build"),
  mode: production ? "production" : "development",
  getLoadContext: () => ({ cloudflare: { env: serverEnv, ctx: { waitUntil: (promise) => promise.catch(() => {}) } } }),
}));
app.use((error, req, res, _next) => {
  void _next;
  log("request_error", { requestId: req.headers["x-request-id"], name: error?.name || "Error" });
  if (!res.headersSent) res.status(500).json({ error: "The request could not be completed. Please retry.", requestId: req.headers["x-request-id"] });
  else res.end();
});
const server = app.listen(port, host, () => log("server_started", { host, port, mode: production ? "production" : "development" }));
server.headersTimeout = 10000;
server.requestTimeout = 30000;
const stop = async () => {
  if (closing) return;
  closing = true;
  const drained = await drainServer(server, async () => { await vite?.close(); }, Number(process.env.SHUTDOWN_TIMEOUT_MS || 30000));
  process.exit(drained ? 0 : 1);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
