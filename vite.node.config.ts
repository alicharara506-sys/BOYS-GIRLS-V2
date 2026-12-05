import { defineConfig } from "vite";
import { reactRouter } from "@react-router/dev/vite";

export default defineConfig({
  plugins: [reactRouter(), {
    name: "node-request-runtime-entry",
    generateBundle(_options, bundle) {
      void _options;
      const entry = Object.values(bundle).find((chunk) => chunk.type === "chunk" && chunk.facadeModuleId?.replaceAll("\\", "/").endsWith("/src/server/node-runtime.server.ts"));
      if (!entry) return; // This entry exists only in the SSR environment.
      this.emitFile({ type: "asset", fileName: "runtime.js", source: `export * from "./${entry.fileName}";\n` });
    },
  }],
  environments: {
    ssr: { build: { rollupOptions: {
      input: { index: "virtual:react-router/server-build", runtime: "src/server/node-runtime.server.ts" },
      output: { entryFileNames: "[name].js" },
    } } },
  },
  server: { fs: { deny: ["**/.data/**", "**/.git/**", "**/.env*", "**/*.{crt,pem}"] } },
});
