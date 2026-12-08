import { defineConfig } from "vite";
import { reactRouter } from "@react-router/dev/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
// Dev runs inside the Workers runtime with local D1, R2 and Durable Objects (.wrangler/state).
export default defineConfig({
  plugins: [cloudflare({ viteEnvironment: { name: "ssr" } }), reactRouter()],
  server: { fs: { deny: ["**/.data/**", "**/.git/**", "**/.env*", "**/.dev.vars*", "**/*.{crt,pem}"] } },
});
