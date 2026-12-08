import { defineConfig } from "prisma/config";
// The app talks to Cloudflare D1 through its binding; this URL only serves Prisma CLI tooling.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "d1/migrations" },
  datasource: { url: "file:./.data/prisma-cli.db" },
});
