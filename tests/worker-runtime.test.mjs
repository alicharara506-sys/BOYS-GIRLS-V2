import test from "node:test";
import assert from "node:assert/strict";
import { withServerEnv, getServerEnv, getRequestScope, runNodeRequest } from "../src/server/env.server.ts";
import { applySecurityHeaders } from "../src/server/http.server.ts";
import { validateDatabase, db } from "../src/server/commerce/db.server.ts";
import { commerceFixture, checkoutInput } from "./helpers/commerce-fixture.mjs";
import { quoteStorefrontOrder, placeStorefrontOrder } from "../src/server/commerce/adapters.server.ts";
const { Response, ReadableStream, TextEncoder } = globalThis;

test("concurrent responses and delayed stream pulls retain only their own request environment", async () => {
  const closed = [];
  const responses = await Promise.all(["one", "two"].map((key) => withServerEnv({ BNG_ADMIN_EMAIL: key }, async () => {
    getRequestScope().cleanup.add(async () => { closed.push(key); });
    let sent = false;
    return new Response(new ReadableStream({ pull(controller) {
      if (sent) return controller.close();
      controller.enqueue(new TextEncoder().encode(getServerEnv().BNG_ADMIN_EMAIL)); sent = true;
    } }));
  })));
  assert.deepEqual(await Promise.all(responses.map((response) => response.text())), ["one", "two"]);
  assert.deepEqual(closed.sort(), ["one", "two"]);
  assert.throws(() => getServerEnv(), /request context/);
});
test("cancelled streams release request resources once", async () => {
  let closed = 0;
  const response = await withServerEnv({}, async () => {
    getRequestScope().cleanup.add(async () => { closed++; });
    return new Response(new ReadableStream({ pull() {} }));
  });
  await response.body.cancel();
  assert.equal(closed, 1);
});
test("Prisma clients are shared within a request and never reused by another request", async () => {
  const env = { SUPABASE_URL: "https://fixture.supabase.co", DATABASE_URL: "postgresql://postgres:fixture@db.fixture.supabase.co:5432/postgres", HYPERDRIVE: { connectionString: "postgresql://fixture:fixture@127.0.0.1:55432/postgres" } };
  const clients = await Promise.all([1,2].map(() => runNodeRequest(env, async () => {
    void db.$disconnect;
    const client = getRequestScope().resources.get("prisma");
    void db.$disconnect;
    assert.equal(getRequestScope().resources.get("prisma"), client);
    return client;
  })));
  assert.notEqual(clients[0], clients[1]);
  assert.throws(() => validateDatabase({ ...env, DATABASE_URL: "postgresql://postgres:fixture@db.other.supabase.co/postgres" }), /same Supabase/);
  assert.throws(() => validateDatabase({ ...env, DATABASE_URL: "postgresql://postgres.fixture:fixture@pool.supabase.com:6543/postgres" }), /transaction pooler/);
});
test("quotes signed in one request can be placed in a different request", async () => {
  const fixture = commerceFixture(), input = checkoutInput();
  const env = { SUPABASE_SERVICE_ROLE_KEY: "fixture-purpose-separated-secret" };
  const { quote } = await runNodeRequest(env, () => quoteStorefrontOrder(fixture.tx, input));
  const result = await runNodeRequest(env, () => placeStorefrontOrder(fixture.tx, { ...input, quoteToken: quote.token }));
  assert.equal(result.totals.totalCents, 2500);
  assert.equal(fixture.state.orders.length, 1);
});
test("production SSR headers retain cookies/admin policy and apply HSTS only in production", () => {
  const response = new Response("ok", { headers: { "Set-Cookie":"fixture=one; HttpOnly", "X-Frame-Options":"DENY", "Referrer-Policy":"same-origin", "X-Powered-By":"Express" } });
  const production = applySecurityHeaders(response, true, "fixture");
  assert.equal(production.headers.get("X-Frame-Options"), "DENY");
  assert.equal(production.headers.get("Set-Cookie"), "fixture=one; HttpOnly");
  assert.equal(production.headers.get("Strict-Transport-Security"), "max-age=31536000; includeSubDomains");
  assert.equal(production.headers.has("X-Powered-By"), false);
  assert.equal(applySecurityHeaders(new Response("ok"), false, "fixture").headers.has("Strict-Transport-Security"), false);
});
