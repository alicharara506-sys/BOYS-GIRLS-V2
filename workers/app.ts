import { createRequestHandler } from "react-router";
import { withServerEnv, type ServerEnv } from "../src/server/env.server";
import { applySecurityHeaders, handleInfrastructure } from "../src/server/http.server";
export { AttemptRateLimiter } from "./attempt-limiter";
export { CommerceLock } from "./commerce-lock";
import { serveMedia } from "../src/server/admin-media.server";

declare module "react-router" {
  interface AppLoadContext {
    cloudflare: { env: ServerEnv; ctx: Pick<ExecutionContext, "waitUntil"> };
  }
}
const handle = createRequestHandler(() => import("virtual:react-router/server-build"), import.meta.env.MODE);
export default {
  async fetch(original, env, ctx) {
    const headers = new Headers(original.headers);
    headers.set("x-request-id", crypto.randomUUID());
    // These internal headers must come from the platform, never the visitor.
    headers.set("x-bng-client-address", original.headers.get("cf-connecting-ip") || "local");
    headers.delete("x-forwarded-host");
    headers.delete("x-forwarded-proto");
    const request = new Request(original, { headers });
    return withServerEnv(env, async () => {
      let response: Response;
      try {
        const { pathname } = new URL(request.url);
        response = (pathname.startsWith("/media/") ? await serveMedia(pathname, env.IMAGES) : null)
          ?? await handleInfrastructure(request) ?? await handle(request, { cloudflare: { env, ctx } });
      } catch (error) {
        console.error(JSON.stringify({ event: "request_error", requestId: headers.get("x-request-id"), name: error instanceof Error ? error.name : "Error" }));
        response = new Response("The request could not be completed. Please retry.", { status: 500, headers: { "Cache-Control": "no-store" } });
      }
      return applySecurityHeaders(response, env.NODE_ENV === "production", headers.get("x-request-id")!);
    }, (promise) => ctx.waitUntil(promise));
  },
} satisfies ExportedHandler<Cloudflare.Env & ServerEnv>;
