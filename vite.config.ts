import { defineConfig } from "vite";
import { reactRouter } from "@react-router/dev/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { configureLocalHyperdrive } from "./scripts/cloudflare-local.mjs";
export default defineConfig(({ command }) => {
  if (command === "serve") configureLocalHyperdrive();
  return {
  plugins: [cloudflare({ viteEnvironment: { name: "ssr" } }), reactRouter()],
  server: { fs: { deny: ["**/.data/**", "**/.git/**", "**/.env*", "**/*.{crt,pem}"] } },
  };
});
