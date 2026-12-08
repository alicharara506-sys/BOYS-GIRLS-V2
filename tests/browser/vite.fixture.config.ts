import { defineConfig } from "vite";
import { reactRouter } from "@react-router/dev/vite";
// Plain Node dev server for the UI fixture suite only; the real app runs in workerd (vite.config.ts).
export default defineConfig({
  root: new URL("../..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
  plugins: [reactRouter()],
  server: { fs: { deny: ["**/.data/**", "**/.git/**", "**/.env*", "**/.dev.vars*", "**/*.{crt,pem}"] } },
});
