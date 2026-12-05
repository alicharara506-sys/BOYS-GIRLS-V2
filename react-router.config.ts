import type { Config } from "@react-router/dev/config";

export default {
  appDirectory: "src",
  ssr: true,
  buildDirectory: process.env.BNG_BUILD_TARGET === "node" ? "build/node" : "build",
  future: { v8_viteEnvironmentApi: true },
  // Query-specific language variants must reach the server. Static path-only HTML
  // would otherwise serve the English document for ?lang=ar as well.
} satisfies Config;
