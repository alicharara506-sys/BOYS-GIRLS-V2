import nodeTest from "node:test";
import { runNodeRequest, getRequestScope } from "../src/server/env.server.ts";
export const fixtureEnv = {
  SUPABASE_URL: "http://127.0.0.1:59999", SUPABASE_ANON_KEY: "sb_publishable_fixture",
  SUPABASE_SERVICE_ROLE_KEY: "fixture-only-quote-secret", DATABASE_URL: "postgresql://fixture:fixture@127.0.0.1:54322/postgres",
  BNG_LOCAL_SUPABASE: "true", NODE_ENV: "test",
};
export default function test(name, options, callback) {
  if (typeof options === "function") { callback = options; options = {}; }
  return nodeTest(name, options, (context) => runNodeRequest({ ...fixtureEnv }, () => callback(context)));
}
export const mockDb = {
  get client() { return getRequestScope().resources.get("prisma"); },
  set client(client) { getRequestScope().resources.set("prisma", client); },
};
