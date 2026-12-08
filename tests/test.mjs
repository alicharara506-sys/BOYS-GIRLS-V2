import nodeTest from "node:test";
import { runInRequest, getRequestScope } from "../src/server/env.server.ts";
export const fixtureEnv = { QUOTE_SECRET: "fixture-only-quote-secret", NODE_ENV: "test" };
export default function test(name, options, callback) {
  if (typeof options === "function") { callback = options; options = {}; }
  return nodeTest(name, options, (context) => runInRequest({ ...fixtureEnv }, () => callback(context)));
}
export const mockDb = {
  get client() { return getRequestScope().resources.get("prisma"); },
  set client(client) { getRequestScope().resources.set("prisma", client); },
};
