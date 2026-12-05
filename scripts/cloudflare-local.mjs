import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import process from "node:process";

// Wrangler reads Hyperdrive's local override from the CLI environment, before its
// .dev.vars bindings. Bridge ONLY this tooling option for Vite dev/preview.
export function configureLocalHyperdrive() {
  const name = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
  if (!process.env[name] && existsSync(".dev.vars")) {
    const value = parseEnv(readFileSync(".dev.vars", "utf8"))[name];
    if (value) process.env[name] = value;
  }
}
