import { PrismaClient } from "#prisma";
import { PrismaD1 } from "@prisma/adapter-d1";
import { getRequestScope, getServerEnv } from "../env.server";

function client() {
  const scope = getRequestScope();
  const existing = scope.resources.get("prisma") as PrismaClient | undefined;
  if (existing) return existing;
  const env = getServerEnv();
  if (!env.DB) throw new Error("The D1 database binding (DB) is not configured.");
  const instance = new PrismaClient({ adapter: new PrismaD1(env.DB) });
  scope.resources.set("prisma", instance);
  scope.cleanup.add(() => instance.$disconnect());
  return instance;
}
// This proxy owns no client outside the request scope.
export const db = new Proxy({} as PrismaClient, {
  get(_target, key) {
    const instance = client();
    const value = Reflect.get(instance, key);
    return typeof value === "function" ? value.bind(instance) : value;
  },
});
export const commerceEnabled = () => true;
// D1 runs each statement on its own, so save actions take the shop-wide lock instead of a
// database transaction. Outside the Worker (tests, scripts) an in-process queue stands in.
let localQueue: Promise<unknown> = Promise.resolve();
export async function withCommerceLock<T>(work: () => Promise<T>): Promise<T> {
  const namespace = getServerEnv().COMMERCE_LOCK;
  if (!namespace) {
    const run = localQueue.then(work, work);
    localQueue = run.catch(() => undefined);
    return run;
  }
  const stub = namespace.get(namespace.idFromName("shop")) as unknown as {
    acquire(waitMs?: number): Promise<string | null>;
    release(id: string): Promise<void>;
  };
  const lease = await stub.acquire();
  if (!lease) throw new Error("The shop is busy saving another change. Please try again.");
  try { return await work(); }
  finally { await stub.release(lease); }
}
