import { mockDb } from "./test.mjs";
import test from "./test.mjs";
import assert from "node:assert/strict";
import { URL } from "node:url";
const { commerceExport } = await import("../src/server/commerce/export.server.ts");

test("CSV export streams all pages and keeps formula-safe cell encoding", async () => {
  const previous = mockDb.client;
  const calls = [];
  const products = Array.from({ length: 501 }, (_, i) => ({
    id: `p${String(i).padStart(6, "0")}`,
    name: i ? `Product ${i}` : "=SUM(1,2)",
    slug: `product-${i}`,
    category: "Boys",
    gender: "Boys",
    condition: "new",
    price: 1000,
    onlinePrice: 1000,
    cost: 300,
    published: true,
    demo: true,
    variants: [],
  }));
  mockDb.client = {
    product: {
      findMany: async (args) => {
        calls.push(args);
        const start = args.cursor
          ? products.findIndex((p) => p.id === args.cursor.id) + 1
          : 0;
        return products.slice(start, start + args.take);
      },
    },
  };
  try {
    const response = await commerceExport(
      new URL("http://127.0.0.1/admin/export?kind=products"),
    );
    const csv = await response.text();
    assert.equal(csv.trimEnd().split("\r\n").length, 502);
    assert.ok(csv.includes('"\'=SUM(1,2)"'));
    assert.equal(calls.length, 2);
    assert.equal(calls[0].take, 500);
    assert.equal(calls[1].cursor.id, "p000499");
    assert.equal(response.headers.get("Cache-Control"), "no-store, private");
  } finally {
    if (previous) mockDb.client = previous;
    else mockDb.client = undefined;
  }
});
