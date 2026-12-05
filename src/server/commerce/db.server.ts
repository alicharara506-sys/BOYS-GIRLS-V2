import { PrismaClient } from "#prisma";
import { PrismaPg } from "@prisma/adapter-pg";
import { getRequestScope, getServerEnv, isLocalSupabase, type ServerEnv } from "../env.server";

export function validateDatabase(env: ServerEnv) {
  let connection: URL;
  try { connection = new URL(env.DATABASE_URL || ""); }
  catch { throw new Error("DATABASE_URL must be a valid PostgreSQL connection."); }
  if (!["postgres:", "postgresql:"].includes(connection.protocol)) throw new Error("DATABASE_URL must be a PostgreSQL connection.");
  for (const key of ["host", "port", "user", "password", "database", "connectionString"])
    if (connection.searchParams.has(key)) throw new Error("DATABASE_URL query parameters cannot override its connection endpoint or credentials.");
  if (connection.port === "6543") throw new Error("Use the Supabase direct connection on 5432, not the transaction pooler on 6543.");
  if (isLocalSupabase(env.SUPABASE_URL || "", env)) {
    if (!["localhost", "127.0.0.1", "[::1]"].includes(connection.hostname)) throw new Error("Local Supabase requires a loopback database connection.");
  } else {
    const reference = new URL(env.SUPABASE_URL || "https://unconfigured.supabase.co").hostname.split(".")[0];
    if (!/(?:\.supabase\.co|\.supabase\.com)$/.test(connection.hostname) ||
      (connection.hostname !== `db.${reference}.supabase.co` && !decodeURIComponent(connection.username).endsWith(`.${reference}`)))
      throw new Error("The database connection must belong to the same Supabase project as Auth and Storage.");
  }
  return connection;
}
function client() {
  const scope = getRequestScope();
  const existing = scope.resources.get("prisma") as PrismaClient | undefined;
  if (existing) return existing;
  const env = getServerEnv();
  if (scope.runtime === "worker" && !env.HYPERDRIVE) throw new Error("The Hyperdrive binding is not configured.");
  // Hyperdrive hides the original host. Validate the ORIGINAL secret against Auth/Storage,
  // then use only the binding for Worker queries. The owner must configure it to that same DB.
  const original = validateDatabase(env);
  const adapter = new PrismaPg({
    ...(!env.HYPERDRIVE ? env.NODE_DATABASE_OPTIONS : {}),
    connectionString: env.HYPERDRIVE?.connectionString ?? env.NODE_DATABASE_OPTIONS?.connectionString ?? original.toString(),
    max: 1, min: 0, idleTimeoutMillis: 5000, connectionTimeoutMillis: 10000,
  });
  const instance = new PrismaClient({ adapter });
  scope.resources.set("prisma", instance);
  scope.cleanup.add(() => instance.$disconnect());
  return instance;
}
// This proxy owns no client or connection outside the request scope.
export const db = new Proxy({} as PrismaClient, {
  get(_target, key) {
    const instance = client();
    const value = Reflect.get(instance, key);
    return typeof value === "function" ? value.bind(instance) : value;
  },
});
export const commerceEnabled = () => true;
export async function closeDatabase() {
  const scope = getRequestScope();
  await (scope.resources.get("prisma") as PrismaClient | undefined)?.$disconnect();
  scope.resources.delete("prisma");
}
