import test from "node:test";
import assert from "node:assert/strict";
import { withServerEnv, getServerEnv, getRequestScope, runInRequest } from "../src/server/env.server.ts";
import { applySecurityHeaders } from "../src/server/http.server.ts";
import { db } from "../src/server/commerce/db.server.ts";
import { verifyAccessToken, requireAdmin } from "../src/server/admin-auth.server.ts";
import { commerceFixture, checkoutInput } from "./helpers/commerce-fixture.mjs";
import { quoteStorefrontOrder, placeStorefrontOrder } from "../src/server/commerce/adapters.server.ts";
const { Response, Request, ReadableStream, TextEncoder, Buffer, crypto } = globalThis;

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
  const env = { DB: {} };
  const clients = await Promise.all([1,2].map(() => runInRequest(env, async () => {
    void db.$disconnect;
    const client = getRequestScope().resources.get("prisma");
    void db.$disconnect;
    assert.equal(getRequestScope().resources.get("prisma"), client);
    return client;
  })));
  assert.notEqual(clients[0], clients[1]);
  await assert.rejects(runInRequest({}, async () => db.$disconnect), /D1 database binding/);
});
test("quotes signed in one request can be placed in a different request", async () => {
  const fixture = commerceFixture(), input = checkoutInput();
  const env = { QUOTE_SECRET: "fixture-purpose-separated-secret" };
  const { quote } = await runInRequest(env, () => quoteStorefrontOrder(fixture.tx, input));
  const result = await runInRequest(env, () => placeStorefrontOrder(fixture.tx, { ...input, quoteToken: quote.token }));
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

// Cloudflare Access: a locally signed RS256 token stands in for one from the team domain.
const team = "fixture.cloudflareaccess.com", aud = "fixture-aud";
const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1,0,1]), hash: "SHA-256" }, true, ["sign","verify"]);
const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
const b64 = (value) => Buffer.from(typeof value === "string" ? value : value).toString("base64url");
async function sign(claims, header = { alg: "RS256", kid: "k1" }, key = pair.privateKey) {
  const body = `${b64(JSON.stringify(header))}.${b64(JSON.stringify(claims))}`;
  return `${body}.${b64(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(body))))}`;
}
const good = () => ({ aud: [aud], iss: `https://${team}`, exp: Date.now() / 1000 + 600, email: "owner@fixture.test" });
test("Access tokens are accepted only with a valid signature, audience, issuer, expiry and email", async () => {
  assert.equal(await verifyAccessToken(await sign(good()), team, aud, [jwk]), "owner@fixture.test");
  const other = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1,0,1]), hash: "SHA-256" }, true, ["sign","verify"]);
  for (const token of [
    await sign(good(), undefined, other.privateKey),
    await sign({ ...good(), aud: ["other"] }),
    await sign({ ...good(), iss: "https://evil.cloudflareaccess.com" }),
    await sign({ ...good(), exp: Date.now() / 1000 - 10 }),
    await sign({ ...good(), email: undefined }),
    await sign(good(), { alg: "none", kid: "k1" }),
    await sign(good(), { alg: "RS256", kid: "unknown" }),
    "not.a.token", "",
  ]) assert.equal(await verifyAccessToken(token, team, aud, [jwk]), null);
});
test("admin pages refuse requests without Access, and the dev email never works in production", async () => {
  const request = new Request("https://shop.fixture/admin");
  await assert.rejects(runInRequest({ ACCESS_TEAM_DOMAIN: team, ACCESS_AUD: aud }, () => requireAdmin(request)), (r) => r.status === 403);
  await assert.rejects(runInRequest({ NODE_ENV: "production", BNG_DEV_ADMIN_EMAIL: "dev@fixture.test" }, () => requireAdmin(request)), (r) => r.status === 403);
  const local = await runInRequest({ NODE_ENV: "development", BNG_DEV_ADMIN_EMAIL: "dev@fixture.test" }, () => requireAdmin(request));
  assert.equal(local.email, "dev@fixture.test");
});
