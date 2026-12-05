import { AttemptLimiter } from "./attempt-limiter";
import { getServerEnv } from "./env.server";

const local = new Map<string, AttemptLimiter>();
export async function reserveAttempts(kind: "login" | "checkout", keys: { key: string; limit: number }[]) {
  const namespace = getServerEnv().REQUEST_LIMITER;
  if (!namespace) {
    let limiter = local.get(kind);
    if (!limiter) { limiter = new AttemptLimiter(); local.set(kind, limiter); }
    const finish = limiter.reserve(keys);
    return finish ? async (failed: boolean, clearKey?: string) => { if (!failed && clearKey) limiter.clearFailures(clearKey); finish(failed); } : null;
  }
  const stub = namespace.get(namespace.idFromName(kind));
  const call = async (body: unknown) => {
    const response = await stub.fetch("https://limiter.internal", { method: "POST", body: JSON.stringify(body) });
    if (!response.ok) throw new Error("The request limiter is unavailable.");
    return response.json() as Promise<{ id: string | null }>;
  };
  // Hash personal identifiers before writing rate-limit records to Cloudflare storage.
  const { sha256 } = await import("./crypto.server");
  const hashed = await Promise.all(keys.map(async ({ key, limit }) => ({ key: await sha256(key), limit })));
  const { id } = await call({ action: "reserve", keys: hashed });
  return id ? async (failed: boolean, clearKey?: string) => {
    await call({ action: "finish", id, failed, clearKey: clearKey ? await sha256(clearKey) : undefined });
  } : null;
}
