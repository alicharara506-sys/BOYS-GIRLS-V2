import { isIP } from "node:net";
import { routePathname } from "../src/domain/routePathname.mjs";
export { routePathname } from "../src/domain/routePathname.mjs";

// The admin route supplies DENY. Avoid appending the public policy to the same
// response, including route spellings that Router matches case-insensitively.
export function frameOptionsPolicy(req, res, next) {
  if (!/^\/admin(?:\/|\.data(?:\/|$)|$)/i.test(routePathname(req.path)))
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
  next();
}

// Require concrete proxy IPs/CIDRs. A hop count or `true` trusts direct clients on alternate paths.
export function configureTrustedProxy(app, value = "") {
  const ranges = value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  for (const range of ranges) {
    const [address, bits, ...extra] = range.split("/");
    const family = isIP(address);
    if (
      !family ||
      extra.length ||
      (bits !== undefined &&
        (!/^\d+$/.test(bits) || Number(bits) > (family === 4 ? 32 : 128)))
    )
      throw new Error(
        "TRUST_PROXY must contain comma-separated proxy IP addresses or CIDR ranges.",
      );
  }
  app.set("trust proxy", ranges.length ? ranges : false);
  app.use((req, res, next) => {
    const trusted = app.get("trust proxy fn")(req.socket.remoteAddress, 0);
    if (!trusted) {
      delete req.headers["x-forwarded-proto"];
      delete req.headers["x-forwarded-host"];
      delete req.headers["x-forwarded-for"];
    } else {
      // The configured edge must replace these headers, rather than append client values.
      const protocol = req.headers["x-forwarded-proto"];
      const authority = req.headers["x-forwarded-host"];
      if (
        (protocol && !["http", "https"].includes(protocol)) ||
        (authority &&
          (typeof authority !== "string" || !validAuthority(authority)))
      )
        return res.status(400).send("Invalid proxy request origin.");
      // The adapter falls back to Host's port when forwarded-host has no port. Normalize
      // both so an internal :5181 cannot contaminate the customer's external HTTPS origin.
      if (authority) req.headers.host = authority;
    }
    // Internal header is overwritten at the socket boundary; route code never trusts raw XFF.
    req.headers["x-bng-client-address"] =
      req.ip || req.socket.remoteAddress || "unknown";
    next();
  });
}

function validAuthority(authority) {
  if (/[\s,\\/?#@]/.test(authority)) return false;
  try {
    const parsed = new URL(`https://${authority}`);
    return (
      parsed.host.toLowerCase() === authority.toLowerCase() ||
      `${parsed.hostname}:443`.toLowerCase() === authority.toLowerCase()
    );
  } catch {
    return false;
  }
}

export { AttemptLimiter } from "../src/server/attempt-limiter.js";
import { AttemptLimiter } from "../src/server/attempt-limiter.js";

// React Router also accepts mutations through its .data single-fetch endpoint.
export function checkoutRateLimit({
  limiter = new AttemptLimiter(),
  limit = 60,
} = {}) {
  return (req, res, next) => {
    if (
      req.method !== "POST" ||
      !/^\/checkout(?:\.data)?\/?$/i.test(routePathname(req.path))
    )
      return next();
    const finish = limiter.reserve([{ key: req.ip, limit }]);
    if (!finish)
      return res.status(429).set("Retry-After", "900").json({
        error: "Too many checkout requests. Please try again later.",
        errorCode: "rate_limit",
      });
    finish(true);
    next();
  };
}
