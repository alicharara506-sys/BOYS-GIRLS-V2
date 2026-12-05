import { db } from "./commerce/db.server";
import { reserveAttempts } from "./rate-limit.server";
import { routePathname } from "../domain/routePathname.mjs";

export function applySecurityHeaders(response: Response, production: boolean, requestId: string) {
  const headers = new Headers(response.headers);
  if (headers.get("Content-Type") === "text/html") headers.set("Content-Type", "text/html; charset=utf-8");
  if (!headers.has("Referrer-Policy")) headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Cross-Origin-Resource-Policy", "cross-origin");
  headers.set("X-Content-Type-Options", "nosniff");
  if (!headers.has("X-Frame-Options")) headers.set("X-Frame-Options", "SAMEORIGIN");
  if (production) headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  else headers.delete("Strict-Transport-Security");
  headers.delete("X-Powered-By");
  headers.set("X-Request-ID", requestId);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
export async function handleInfrastructure(request: Request): Promise<Response | null> {
  const path = routePathname(new URL(request.url).pathname);
  if (request.method === "POST" && /^\/checkout(?:\.data)?\/?$/i.test(path)) {
    const finish = await reserveAttempts("checkout", [{ key: request.headers.get("x-bng-client-address") || "local", limit: 60 }]);
    if (!finish) return Response.json({ error: "Too many checkout requests. Please try again later.", errorCode: "rate_limit" }, { status: 429, headers: { "Retry-After": "900" } });
    await finish(true);
  }
  if (request.method === "GET" && path === "/health/live") return Response.json({ status: "ok" }, { headers: { "Cache-Control": "no-store" } });
  if (request.method === "GET" && path === "/health/ready") {
    try { await db.$queryRaw`SELECT 1`; return Response.json({ status: "ready" }, { headers: { "Cache-Control": "no-store" } }); }
    catch { return Response.json({ status: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } }); }
  }
  return null;
}
