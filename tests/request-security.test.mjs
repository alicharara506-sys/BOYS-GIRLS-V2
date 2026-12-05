import test from "./test.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import process from "node:process";
import { setImmediate } from "node:timers";
import { readFileSync } from "node:fs";
import { Buffer } from "node:buffer";
import { URL } from "node:url";
import { transpileModule, ModuleKind, ScriptTarget } from "typescript";
import express from "express";
import helmet from "helmet";
import { createRequestHandler } from "@react-router/express";
import { register } from "tsx/esm/api";
import {
  configureTrustedProxy,
  AttemptLimiter,
  checkoutRateLimit,
  frameOptionsPolicy,
} from "../scripts/request-security.mjs";
import {
  drainServer,
  createReadinessProbe,
} from "../scripts/server-lifecycle.mjs";
import { enforceLocalTestEnvironment } from "../scripts/test-environment.mjs";
register();
const { Response, Request, Headers, fetch, ReadableStream, TextEncoder } =
  globalThis;
const { verifyAdminPost, getLoginState, adminHeaders } =
  await import("../src/server/admin-auth.server.ts");
const { readJsonBody, readFormBody } =
  await import("../src/server/request-body.server.ts");

// Compile the actual route action. Its presentation-only imports are omitted because
// the frontend's import.meta.env requires Vite; all validation/commerce imports stay real.
const checkoutSource = readFileSync(
  new URL("../src/routes/checkout.tsx", import.meta.url),
  "utf8",
)
  .replace(
    'import Checkout from "../pages/Checkout";',
    "const Checkout = null;",
  )
  .replace(
    'import { localizedMeta } from "../config/meta";',
    "const localizedMeta = () => ({});",
  )
  .replace(
    /from "(\.\.\/server\/[^"]+)"/g,
    (_match, path) =>
      `from "${new URL(`../src/routes/${path}.ts`, import.meta.url).href}"`,
  )
  .replace(
    'from "react-router"',
    `from "${import.meta.resolve("react-router")}"`,
  )
  .replace('from "zod"', `from "${import.meta.resolve("zod")}"`);
const checkoutCode = transpileModule(checkoutSource, {
  compilerOptions: { module: ModuleKind.ESNext, target: ScriptTarget.ES2022 },
}).outputText;
const { action: checkoutAction } = await import(
  `data:text/javascript;base64,${Buffer.from(checkoutCode).toString("base64")}`
);

function resourceBuild(path, module) {
  return {
    basename: "/",
    future: {},
    ssr: true,
    assets: { routes: {} },
    routeDiscovery: { mode: "initial", manifestPath: "/__manifest" },
    entry: { module: { default: () => new Response("unused") } },
    routes: { fixture: { id: "fixture", path, module } },
  };
}

async function probe(trustedProxy, run) {
  const app = express();
  configureTrustedProxy(app, trustedProxy);
  app.use(helmet({ contentSecurityPolicy: false, xFrameOptions: false }));
  const reply = async ({ request }) => {
    if (request.method === "POST")
      await verifyAdminPost(request, await readFormBody(request, 16384));
    const state = await getLoginState(request);
    return Response.json(
      {
        url: request.url,
        address: request.headers.get("x-bng-client-address"),
      },
      {
        headers: new Headers({
          ...adminHeaders,
          "Set-Cookie": state.headers.get("set-cookie") || "",
        }),
      },
    );
  };
  app.use(
    createRequestHandler({
      mode: "production",
      build: resourceBuild("probe", { loader: reply, action: reply }),
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    await run(`http://127.0.0.1:${server.address().port}/probe`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("exact Express adapter preserves trusted HTTPS origin, CSRF and Secure cookies", async () => {
  process.env.SUPABASE_URL = "https://fixture.supabase.co";
  process.env.SUPABASE_ANON_KEY = "sb_publishable_fixture";
  await probe("127.0.0.1,::1", async (url) => {
    const headers = {
      "X-Forwarded-Proto": "https",
      "X-Forwarded-Host": "shop.example",
      "X-Forwarded-For": "192.0.2.1",
      "X-Bng-Client-Address": "forged",
    };
    const get = await fetch(url, { headers });
    assert.equal(get.status, 200);
    assert.equal(get.headers.get("x-frame-options"), "DENY");
    assert.match(get.headers.get("set-cookie"), /Secure/i);
    assert.equal((await get.json()).url, "https://shop.example/probe");
    const postHeaders = {
      ...headers,
      Origin: "https://shop.example",
      Cookie: "bng-csrf=fixture",
      "Content-Type": "application/x-www-form-urlencoded",
    };
    const post = await fetch(url, {
      method: "POST",
      headers: postHeaders,
      body: "csrfToken=fixture",
    });
    assert.equal(post.status, 200);
    assert.equal((await post.json()).address, "192.0.2.1");
    assert.equal(
      (
        await fetch(url, {
          method: "POST",
          headers: { ...postHeaders, Origin: "https://foreign.example" },
          body: "csrfToken=fixture",
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(url, {
          method: "POST",
          headers: postHeaders,
          body: "csrfToken=wrong",
        })
      ).status,
      403,
    );
  });
});

test("untrusted clients cannot forge forwarding protocol, host or address", async () => {
  await probe("192.0.2.5", async (url) => {
    const response = await fetch(url, {
      headers: {
        "X-Forwarded-Proto": "https",
        "X-Forwarded-Host": "evil.example:8443",
        "X-Forwarded-For": "192.0.2.1",
      },
    });
    assert.equal(response.status, 200);
    assert.doesNotMatch(response.headers.get("set-cookie"), /Secure/i);
    const body = await response.json();
    assert.equal(body.url, url);
    assert.equal(body.address, "127.0.0.1");
  });
  for (const setting of [
    "true",
    "1",
    "0.0.0.0/33",
    "::1/129",
    "0.0.0.0/0",
    "::/0",
  ])
    assert.throws(() => configureTrustedProxy(express(), setting));
});

test("ambiguous trusted forwarded origins are rejected", async () => {
  await probe("127.0.0.1", async (url) => {
    assert.equal(
      (await fetch(url, { headers: { "X-Forwarded-Proto": "https,http" } }))
        .status,
      400,
    );
    assert.equal(
      (
        await fetch(url, {
          headers: { "X-Forwarded-Host": "shop.example,evil.example" },
        })
      ).status,
      400,
    );
  });
});

function streamed(parts, headers = {}) {
  let cancelled = false;
  return {
    request: new Request("http://localhost/", {
      method: "POST",
      duplex: "half",
      headers,
      body: new ReadableStream({
        start(controller) {
          for (const part of parts)
            controller.enqueue(new TextEncoder().encode(part));
        },
        cancel() {
          cancelled = true;
        },
      }),
    }),
    cancelled: () => cancelled,
  };
}
test("request caps reject chunked and misleading lengths before JSON parsing", async () => {
  for (const headers of [{}, { "Content-Length": "1" }]) {
    const fixture = streamed(["12345", "67890", "padding"], headers);
    await assert.rejects(
      readJsonBody(fixture.request, 8),
      (error) => error.status === 413,
    );
    assert.equal(fixture.cancelled(), true);
  }
  await assert.rejects(
    readJsonBody(
      new Request("http://localhost", {
        method: "POST",
        body: "{}",
        headers: { "Content-Length": "99999" },
      }),
      8,
    ),
    (error) => error.status === 413,
  );
  await assert.rejects(
    readJsonBody(
      new Request("http://localhost", { method: "POST", body: "bad" }),
    ),
    (error) => error.status === 400,
  );
  assert.deepEqual(
    await readJsonBody(
      new Request("http://localhost", { method: "POST", body: '{"ok":true}' }),
    ),
    { ok: true },
  );
  await assert.rejects(
    readFormBody(
      new Request("http://localhost", {
        method: "POST",
        body: "x=" + "a".repeat(16384),
      }),
      16384,
    ),
    (error) => error.status === 413,
  );
});

test("actual checkout action returns safe JSON for malformed and oversized bodies", async () => {
  const app = express();
  app.use(
    createRequestHandler({
      mode: "production",
      build: resourceBuild("checkout", { action: checkoutAction }),
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}/checkout`;
  const headers = {
    Origin: new URL(url).origin,
    "Content-Type": "application/json",
  };
  try {
    const malformed = await fetch(url, {
      method: "POST",
      headers,
      body: "not JSON",
    });
    assert.equal(malformed.status, 400);
    assert.match(malformed.headers.get("content-type"), /application\/json/);
    assert.deepEqual(await malformed.json(), {
      errorCode: "details",
      error: "The submitted JSON could not be read.",
    });
    const oversized = await fetch(url, {
      method: "POST",
      headers,
      body: "x".repeat(64 * 1024 + 1),
    });
    assert.equal(oversized.status, 413);
    assert.match(oversized.headers.get("content-type"), /application\/json/);
    assert.deepEqual(await oversized.json(), {
      errorCode: "size",
      error: "The submitted request is too large or has an invalid length.",
    });
    const foreign = await fetch(url, {
      method: "POST",
      headers: { ...headers, Origin: "https://foreign.example" },
      body: "not JSON",
    });
    assert.equal(foreign.status, 403);
    assert.equal((await foreign.json()).errorCode, "origin");
    const valid = await fetch(url, { method: "POST", headers, body: "{}" });
    assert.equal(valid.status, 400);
    assert.equal((await valid.json()).errorCode, "details");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("actual adapter checkout and .data mutations share one rate limit with window recovery", async () => {
  let now = 0;
  let actions = 0;
  const limiter = new AttemptLimiter({ windowMs: 100, now: () => now });
  const app = express();
  configureTrustedProxy(app);
  app.use(checkoutRateLimit({ limiter, limit: 2 }));
  const reply = () => Response.json({ ok: true });
  app.use(
    createRequestHandler({
      mode: "production",
      build: resourceBuild("checkout", {
        loader: reply,
        action: () => {
          actions++;
          return reply();
        },
      }),
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { Origin: base, "X-Forwarded-For": "192.0.2.99" },
      body: "{}",
    });
  try {
    assert.equal((await post("/checkout")).status, 200);
    const alias = await post("/checkout.data");
    assert.equal(alias.status, 200);
    await alias.text();
    assert.equal(actions, 2, "the alias really executes the route action");
    for (const path of [
      "/checkout",
      "/checkout/",
      "/checkout.data",
      "/%63heckout",
      "/%63heckout.data",
      "/CHECKOUT",
      "/Checkout.data",
    ]) {
      const blocked = await post(path);
      assert.equal(blocked.status, 429);
      assert.equal(blocked.headers.get("retry-after"), "900");
      assert.equal((await blocked.json()).errorCode, "rate_limit");
    }
    assert.equal(actions, 2);
    assert.equal(
      (await fetch(`${base}/checkout`)).status,
      200,
      "GET is not counted",
    );
    now = 101;
    assert.equal((await post("/checkout.data")).status, 200);
    assert.equal(actions, 3);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("admin single-fetch requests preserve normalized login body limits and DENY framing", async () => {
  const { readAdminForm } = await import("../src/server/admin-media.server.ts");
  const app = express();
  app.use(helmet({ contentSecurityPolicy: false, xFrameOptions: false }));
  app.use(frameOptionsPolicy);
  const reply = async ({ request }) => {
    try {
      await readAdminForm(request);
      return Response.json(
        { path: new URL(request.url).pathname },
        { headers: adminHeaders },
      );
    } catch (error) {
      return new Response("limited", {
        status: error.status,
        headers: adminHeaders,
      });
    }
  };
  app.use(
    createRequestHandler({
      mode: "production",
      build: resourceBuild("admin/login", {
        action: reply,
        headers: () => adminHeaders,
      }),
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const path of [
      "/admin/login.data",
      "/%61dmin/%6Cogin.data",
      "/ADMIN/LOGIN.data",
    ]) {
      const response = await fetch(`${base}${path}`, {
        method: "POST",
        headers: {
          Origin: base,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: "x=" + "a".repeat(16384),
      });
      assert.equal(response.status, 413);
      assert.equal(response.headers.get("x-frame-options"), "DENY");
      await response.text();
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("login limiter counts concurrent attempts, retains live keys and releases successful attempts", () => {
  let now = 0;
  const limiter = new AttemptLimiter({
    capacity: 2,
    now: () => now,
    windowMs: 100,
  });
  const keys = [
    { key: "email", limit: 2 },
    { key: "ip", limit: 20 },
  ];
  const first = limiter.reserve(keys);
  const second = limiter.reserve(keys);
  assert.equal(limiter.reserve(keys), null);
  assert.equal(limiter.reserve([{ key: "new", limit: 2 }]), null);
  first(false);
  assert.ok(limiter.reserve(keys));
  second(true);
  assert.equal(limiter.reserve(keys), null);
  now = 101;
  const other = new AttemptLimiter({
    capacity: 1,
    now: () => now,
    windowMs: 100,
  });
  other.reserve([{ key: "one", limit: 1 }])(true);
  assert.equal(other.reserve([{ key: "two", limit: 1 }]), null);
  now += 101;
  assert.ok(other.reserve([{ key: "two", limit: 1 }]));
});

test("shutdown drains an active response before closing resources", async () => {
  let finishResponse;
  let resourcesClosed = false;
  const app = express();
  app.get("/slow", (_req, res) => {
    finishResponse = () => res.set("Connection", "close").send("completed");
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const response = fetch(`http://127.0.0.1:${server.address().port}/slow`);
  while (!finishResponse) await new Promise((resolve) => setImmediate(resolve));
  const drain = drainServer(
    server,
    async () => {
      resourcesClosed = true;
    },
    1000,
  );
  assert.equal(resourcesClosed, false);
  finishResponse();
  assert.equal(await (await response).text(), "completed");
  assert.equal(await drain, true);
  assert.equal(resourcesClosed, true);
});

test("shutdown has a total deadline even when resource cleanup never finishes", async () => {
  let cleanupStarted = false;
  const server = {
    close(done) {
      done();
    },
    closeAllConnections() {
      assert.fail("HTTP already drained");
    },
  };
  const result = await drainServer(
    server,
    () => {
      cleanupStarted = true;
      return new Promise(() => {});
    },
    20,
  );
  assert.equal(result, false);
  assert.equal(cleanupStarted, true);
});

test("forced shutdown closes active connections and starts cleanup exactly once", async () => {
  let forced = 0;
  let cleaned = 0;
  const server = {
    close() {},
    closeAllConnections() {
      forced++;
    },
  };
  assert.equal(
    await drainServer(
      server,
      async () => {
        cleaned++;
      },
      20,
    ),
    false,
  );
  assert.equal(forced, 1);
  assert.equal(cleaned, 1);
  await assert.rejects(
    drainServer(server, async () => {}, 0),
    /positive integer/,
  );
});

test("readiness coalesces slow checks and bounds outage responses without queuing queries", async () => {
  let complete;
  let calls = 0;
  const readiness = createReadinessProbe(() => {
    calls++;
    return new Promise((resolve) => {
      complete = resolve;
    });
  }, 20);
  const first = readiness();
  const simultaneous = readiness();
  assert.equal(first, simultaneous);
  assert.equal(await first, false);
  assert.equal(await readiness(), false);
  assert.equal(calls, 1);
  complete();
  await new Promise((resolve) => setImmediate(resolve));
  const recovered = readiness();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 2);
  complete();
  assert.equal(await recovered, true);
});

test("readiness returns failure on query rejection and permits a later successful probe", async () => {
  let attempts = 0;
  const readiness = createReadinessProbe(async () => {
    if (!attempts++) throw new Error("fixture outage");
  }, 20);
  assert.equal(await readiness(), false);
  assert.equal(await readiness(), true);
});

test("live integration guards reject hosted or mislabeled production targets", () => {
  assert.equal(enforceLocalTestEnvironment({}), false);
  const fixture = {
    BNG_TEST_SUPABASE: "1",
    BNG_LOCAL_SUPABASE: "true",
    SUPABASE_URL: "http://127.0.0.1:54321",
    DATABASE_URL: "postgresql://fixture@127.0.0.1:54322/postgres",
  };
  assert.equal(enforceLocalTestEnvironment(fixture), true);
  assert.throws(() =>
    enforceLocalTestEnvironment({
      ...fixture,
      DATABASE_URL: "postgresql://fixture@db.example.supabase.co/postgres",
    }),
  );
  assert.throws(() =>
    enforceLocalTestEnvironment({
      ...fixture,
      SUPABASE_URL: "https://example.supabase.co",
    }),
  );
  assert.throws(() =>
    enforceLocalTestEnvironment({ ...fixture, NODE_ENV: "production" }),
  );
  assert.throws(() =>
    enforceLocalTestEnvironment({
      ...fixture,
      DATABASE_URL:
        "postgresql://fixture@127.0.0.1:54322/postgres?host=production.example",
    }),
  );
});
