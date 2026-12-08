import { AsyncLocalStorage } from "node:async_hooks";
import type { AppLoadContext } from "react-router";

export interface ServerEnv {
  NODE_ENV?: string;
  DB?: D1Database;
  IMAGES?: R2Bucket;
  REQUEST_LIMITER?: DurableObjectNamespace;
  COMMERCE_LOCK?: DurableObjectNamespace;
  // Cloudflare Access guards /admin: team domain (e.g. olon.cloudflareaccess.com) and app AUD tag.
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  // Local development only: sign in as this email without Access (ignored in production).
  BNG_DEV_ADMIN_EMAIL?: string;
  // Server-only key that signs checkout quotes.
  QUOTE_SECRET?: string;
}
export type RequestScope = {
  runtime: "worker";
  env: ServerEnv;
  resources: Map<string, unknown>;
  cleanup: Set<() => Promise<void>>;
};
// The storage holds request state, never a cross-request database client or socket.
const requests = new AsyncLocalStorage<RequestScope>();
// Runs work inside a request scope outside the Worker fetch handler (tests and scripts).
export async function runInRequest<T>(env: ServerEnv, work: () => Promise<T>) {
  const scope: RequestScope = { runtime: "worker", env, resources: new Map(), cleanup: new Set() };
  return requests.run(scope, async () => {
    try { return await work(); }
    finally { await Promise.allSettled([...scope.cleanup].map((cleanup) => cleanup())); }
  });
}
export function getRequestScope() {
  const scope = requests.getStore();
  if (!scope) throw new Error("Server services require a request context.");
  return scope;
}
export function getServerEnv(context?: AppLoadContext): ServerEnv {
  return context?.cloudflare?.env ?? getRequestScope().env;
}

// Keep the scope (and its pool) alive through streaming CSV/SSR, including cancellation.
export async function withServerEnv(env: ServerEnv, work: () => Promise<Response>, waitUntil?: (promise: Promise<void>) => void) {
  const scope: RequestScope = { runtime: "worker", env, resources: new Map(), cleanup: new Set() };
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    const finishing = Promise.allSettled([...scope.cleanup].map((cleanup) => cleanup())).then(() => { scope.resources.clear(); });
    waitUntil?.(finishing);
    await finishing;
  };
  return requests.run(scope, async () => {
    try {
      const response = await work();
      if (!response.body) { await close(); return response; }
      const reader = response.body.getReader();
      const body = new ReadableStream<Uint8Array>({
        pull: (controller) => requests.run(scope, async () => {
          try {
            const chunk = await reader.read();
            if (chunk.done) { await close(); controller.close(); }
            else controller.enqueue(chunk.value);
          } catch (error) { controller.error(error); await close(); }
        }),
        cancel: (reason) => requests.run(scope, async () => {
          try { await reader.cancel(reason); } finally { await close(); }
        }),
      });
      return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
    } catch (error) { await close(); throw error; }
  });
}
