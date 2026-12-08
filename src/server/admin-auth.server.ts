import { randomHex, equalTokens } from "./crypto.server";
import { readFormBody } from "./request-body.server";
import { getServerEnv } from "./env.server";

export const adminHeaders = {
  "Cache-Control": "no-store, private",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "same-origin",
};

function cookie(request: Request, name: string) {
  for (const part of (request.headers.get("Cookie") || "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return decodeURIComponent(value.join("="));
  }
  return "";
}
const csrf = (request: Request) => cookie(request, "bng-csrf");

export async function verifyAdminPost(request: Request, form: FormData) {
  const url = new URL(request.url);
  const received = String(form.get("csrfToken") || "");
  const expected = csrf(request);
  if (
    request.method !== "POST" ||
    request.headers.get("Origin") !== url.origin ||
    !expected ||
    !received ||
    !(await equalTokens(received, expected))
  )
    throw new Response(
      "The page expired or the request could not be verified. Reload and try again.",
      { status: 403, headers: adminHeaders },
    );
}

// ---- Cloudflare Access ----
// Access stands in front of /admin and only lets the owner's email through. It forwards a
// signed token; the Worker checks the signature, audience, issuer and expiry before trusting it.
type Jwk = JsonWebKey & { kid: string };
let keyCache: { team: string; at: number; keys: Jwk[] } | null = null;
async function accessKeys(team: string) {
  if (keyCache?.team === team && Date.now() - keyCache.at < 3600_000) return keyCache.keys;
  const response = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!response.ok) throw new Error("Cloudflare Access keys are unavailable.");
  const { keys } = await response.json() as { keys: Jwk[] };
  keyCache = { team, at: Date.now(), keys };
  return keys;
}
const decode = (part: string) =>
  Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export async function verifyAccessToken(token: string, team: string, audience: string, keys?: Jwk[]) {
  const [head, body, signature] = token.split(".");
  if (!head || !body || !signature) return null;
  try {
    const header = JSON.parse(new TextDecoder().decode(decode(head))) as { alg: string; kid: string };
    if (header.alg !== "RS256") return null;
    const jwk = (keys ?? await accessKeys(team)).find((key) => key.kid === header.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, decode(signature), new TextEncoder().encode(`${head}.${body}`));
    if (!valid) return null;
    const claims = JSON.parse(new TextDecoder().decode(decode(body))) as { aud?: string | string[]; iss?: string; exp?: number; nbf?: number; email?: string };
    const now = Date.now() / 1000;
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audiences.includes(audience) || claims.iss !== `https://${team}` || !claims.exp || claims.exp < now || (claims.nbf && claims.nbf > now + 60) || !claims.email)
      return null;
    return claims.email;
  } catch {
    return null;
  }
}

async function ownerEmail(request: Request) {
  const env = getServerEnv();
  if (env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD) {
    const token = request.headers.get("Cf-Access-Jwt-Assertion") || cookie(request, "CF_Authorization");
    return token ? verifyAccessToken(token, env.ACCESS_TEAM_DOMAIN, env.ACCESS_AUD) : null;
  }
  // Local development without Access: an explicit dev email, never in production.
  if (env.NODE_ENV !== "production" && env.BNG_DEV_ADMIN_EMAIL) return env.BNG_DEV_ADMIN_EMAIL;
  return null;
}

export async function requireAdmin(request: Request) {
  const email = await ownerEmail(request);
  if (!email)
    throw new Response(
      "Open the admin through Cloudflare Access (it was not configured or your sign-in has expired).",
      { status: 403, headers: adminHeaders },
    );
  const headers = new Headers(adminHeaders);
  let token = csrf(request);
  if (!token) {
    token = randomHex();
    const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
    headers.append("Set-Cookie", `bng-csrf=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800${secure}`);
  }
  return { email, id: email, csrfToken: token, headers };
}
export async function requireAdminMutation(request: Request, form: FormData) {
  await verifyAdminPost(request, form);
  return requireAdmin(request);
}
// Sign-out ends the Cloudflare Access session.
export async function logoutAdmin(request: Request) {
  const form = await readFormBody(request, 16 * 1024);
  await verifyAdminPost(request, form);
  return new Response(null, { status: 303, headers: { ...adminHeaders, Location: "/cdn-cgi/access/logout" } });
}
