import { spawnSync } from "node:child_process";
import process from "node:process";
const result = spawnSync(process.execPath, ["node_modules/@react-router/dev/bin.js", "build", "--config", "vite.node.config.ts"], {
  stdio: "inherit", env: { ...process.env, BNG_BUILD_TARGET: "node" },
});
process.exit(result.status ?? 1);
