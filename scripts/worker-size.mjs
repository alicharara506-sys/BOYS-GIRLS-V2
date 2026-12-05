import { readFile } from "node:fs/promises";
import { join, dirname, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import process from "node:process";
const directory = process.argv[2] || "dist-check";
let total = 0;
const seen = new Set();
async function measure(file) {
  const path = resolve(file);
  if (seen.has(path)) return;
  seen.add(path);
  const source = await readFile(path);
  const bytes = gzipSync(source).length;
  total += bytes;
  console.log(`${path}: ${bytes} gzip bytes`);
  if (/\.(?:js|mjs)$/.test(path))
    for (const match of source.toString().matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["'](\.[^"']+)["']/g)) {
      const target = match[1].split("?")[0];
      if (/\.(?:js|mjs|wasm)$/.test(target)) await measure(join(dirname(path), target));
    }
}
// Follow the current entry, excluding stale chunks from earlier dry runs.
await measure(join(directory, "index.js"));
console.log(`Total separately gzipped Worker modules: ${total} bytes (${(total / 1024 / 1024).toFixed(3)} MiB)`);
