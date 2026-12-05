import { mockDb } from "./test.mjs";
import test from "./test.mjs";
import assert from "node:assert/strict";
import { commerceFixture, checkoutInput } from "./helpers/commerce-fixture.mjs";
const { priceSale, sell, transitionOnlineOrder, returnItems } = await import("../src/server/commerce/sales.server.ts");
const { quoteStorefrontOrder, placeStorefrontOrder, QuoteChangedError } =
  await import("../src/server/commerce/adapters.server.ts");
const { saveStockCounts, runCommand } = await import("../src/server/commerce/operations.server.ts");
const orderInput = {
  requestKey: "test-pos-sale",
  items: [{ variantId: "v1", quantity: 2 }],
  payments: [{ method: "whish", amount: 4000 }],
};

for (const [price, shipping] of [
  [9800, 500],
  [9900, 0],
  [10000, 0],
]) {
  test(`server quotation includes the delivery threshold at ${price} cents`, async () => {
    const f = commerceFixture({ price });
    const { quote } = await quoteStorefrontOrder(f.tx, checkoutInput());
    assert.equal(quote.shippingCents, shipping);
    assert.equal(quote.totalCents, price + shipping);
    assert.equal(f.state.orders.length, 0);
    assert.equal(f.state.calls.customerWrites, 0);
    assert.equal(f.state.variant.stock, 5);
  });
}
test("promo that makes delivery payable and increases the total is rejected without writes", async () => {
  const f = commerceFixture({ price: 9900 });
  f.state.promo = { code: "ONE", active: true, minimum: 0, amount: 100, kind: "fixed", limit: 0, used: 0 };
  await assert.rejects(() => quoteStorefrontOrder(f.tx, checkoutInput({ promoCode: "ONE" })), /increase your total/);
  assert.equal(f.state.promo.used, 0);
  assert.equal(f.state.variant.stock, 5);
  assert.equal(f.state.calls.customerWrites, 0);
});
for (const change of ["price", "shipping", "promo"]) {
  test(`a ${change} change requires a new review and makes no writes`, async () => {
    const f = commerceFixture();
    const input = checkoutInput();
    const { quote } = await quoteStorefrontOrder(f.tx, input);
    if (change === "price") f.state.product.onlinePrice++;
    if (change === "shipping") f.state.config.shipping++;
    const submission = {
      ...input,
      quoteToken: quote.token,
      ...(change === "promo" ? { promoCode: "NEW" } : {}),
    };
    if (change === "promo")
      f.state.promo = {
        code: "NEW",
        active: true,
        minimum: 0,
        amount: 10,
        kind: "fixed",
        used: 0,
      };
    await assert.rejects(
      () => f.transaction((tx) => placeStorefrontOrder(tx, submission)),
      QuoteChangedError,
    );
    assert.equal(f.state.orders.length, 0);
    assert.equal(f.state.calls.customerWrites, 0);
    assert.equal(f.state.variant.stock, 5);
  });
}
test("disabled free delivery and percentage promos use the existing server settings", async () => {
  const f = commerceFixture({ price: 10000 });
  f.state.config.freeShippingEnabled = false;
  f.state.promo = {
    code: "TEN",
    active: true,
    minimum: 0,
    kind: "percent",
    amount: 10,
    used: 0,
  };
  const { quote } = await quoteStorefrontOrder(
    f.tx,
    checkoutInput({ promoCode: "TEN" }),
  );
  assert.equal(quote.discountCents, 1000);
  assert.equal(quote.shippingCents, 500);
  assert.equal(quote.totalCents, 9500);
});
for (const promo of [
  null,
  { active: false },
  { expiresAt: new Date(0) },
  { minimum: 5000 },
  { used: 1, limit: 1 },
]) {
  test(`unavailable promo is rejected (${JSON.stringify(promo)})`, async () => {
    const f = commerceFixture();
    f.state.promo = promo && {
      code: "BAD",
      kind: "fixed",
      amount: 1,
      active: true,
      minimum: 0,
      used: 0,
      ...promo,
    };
    await assert.rejects(
      () => quoteStorefrontOrder(f.tx, checkoutInput({ promoCode: "BAD" })),
      /promotion/,
    );
    assert.equal(f.state.orders.length, 0);
  });
}
for (const disable of [
  "color",
  "published",
  "archived",
  "visibility",
  "variant",
  "stock",
]) {
  test(`online eligibility rejects unavailable ${disable} atomically`, async () => {
    const f = commerceFixture();
    const input = checkoutInput();
    const { quote } = await quoteStorefrontOrder(f.tx, input);
    if (disable === "color") f.state.product.colorDetails[0].available = false;
    if (disable === "published") f.state.product.published = false;
    if (disable === "archived") f.state.product.archived = true;
    if (disable === "visibility") f.state.product.visibility = "pos_only";
    if (disable === "variant") f.state.variant.active = false;
    if (disable === "stock") f.state.variant.stock = 0;
    const stock = f.state.variant.stock;
    await assert.rejects(() =>
      f.transaction((tx) =>
        placeStorefrontOrder(tx, { ...input, quoteToken: quote.token }),
      ),
    );
    assert.equal(f.state.variant.stock, stock);
    assert.equal(f.state.orders.length, 0);
    assert.equal(f.state.journals.length, 0);
  });
}
test("invalid size/color combination and excessive quantity are refused", async () => {
  const f = commerceFixture();
  for (const items of [
    [{ ...checkoutInput().items[0], size: "12-18M" }],
    [{ ...checkoutInput().items[0], quantity: 11 }],
  ])
    await assert.rejects(() =>
      quoteStorefrontOrder(f.tx, checkoutInput({ items })),
    );
});
test("online shipping overrides cannot replace authoritative delivery charges", async () => {
  const f = commerceFixture();
  const priced = await priceSale(f.tx, {
    ...orderInput,
    channel: "online",
    payments: [],
    shipping: 0,
  });
  assert.equal(priced.shipping, 500);
});
test("successful request-key retries recover before catalog validation and reject changed payloads", async () => {
  const f = commerceFixture();
  const input = checkoutInput();
  const { quote } = await quoteStorefrontOrder(f.tx, input);
  const first = await f.transaction((tx) =>
    placeStorefrontOrder(tx, { ...input, quoteToken: quote.token }),
  );
  f.state.product.archived = true;
  f.state.variant.active = false;
  f.state.variant.stock = 0;
  const reads = f.state.calls.catalogReads;
  const retry = await placeStorefrontOrder(f.tx, input);
  assert.deepEqual(retry, first);
  assert.equal(f.state.calls.catalogReads, reads);
  assert.equal(f.state.orders.length, 1);
  assert.equal(f.state.movements.length, 1);
  await assert.rejects(
    () =>
      placeStorefrontOrder(f.tx, {
        ...input,
        streetBuilding: "Different delivery",
      }),
    /different order/,
  );
});
test("same-key POS retry is payload-bound and preserves negative stock policy", async () => {
  const f = commerceFixture({ stock: 0 });
  const order = await sell(f.tx, orderInput);
  assert.equal(f.state.variant.stock, -2);
  assert.equal((await sell(f.tx, orderInput)).id, order.id);
  await assert.rejects(
    () => sell(f.tx, { ...orderInput, note: "different" }),
    /different order/,
  );
});
test("zero-value cancellation uses durable status and releases stock only once", async () => {
  const f = commerceFixture({ price: 0, cost: 0 });
  f.state.config.shipping = 0;
  const input = checkoutInput();
  const { quote } = await quoteStorefrontOrder(f.tx, input);
  await placeStorefrontOrder(f.tx, { ...input, quoteToken: quote.token });
  assert.equal(f.state.variant.stock, 4);
  assert.equal(f.state.journals.length, 0);
  await transitionOnlineOrder(f.tx, "o1", "cancelled", "", "", "whish");
  await transitionOnlineOrder(f.tx, "o1", "cancelled", "", "", "whish");
  assert.equal(f.state.variant.stock, 5);
  assert.equal(f.state.movements.length, 2);
  await assert.rejects(() =>
    transitionOnlineOrder(f.tx, "o1", "packed", "", "", "whish"),
  );
});
for (const restock of [false, true]) {
  test(`partial/full returns keep cumulative cents and COGS reversals (restock ${restock})`, async () => {
    const f = commerceFixture();
    const order = await sell(f.tx, orderInput);
    const input = {
      requestKey: "return-1",
      orderId: order.id,
      items: [{ lineId: order.items[0].id, quantity: 1, restock }],
      method: "whish",
      reason: "Test return",
    };
    const first = await returnItems(f.tx, input);
    assert.equal(first.amount, 2000);
    assert.equal(f.state.variant.stock, restock ? 4 : 3);
    const second = await returnItems(f.tx, {
      ...input,
      requestKey: "return-2",
    });
    assert.equal(second.amount, 2000);
    assert.equal(f.state.orders[0].status, "returned");
    assert.equal((await returnItems(f.tx, input)).id, first.id);
    await assert.rejects(
      () => returnItems(f.tx, { ...input, method: "credit" }),
      /different return/,
    );
    await assert.rejects(
      () => returnItems(f.tx, { ...input, requestKey: "return-3" }),
      /completed/,
    );
    const returns = f.state.journals.filter((j) =>
      j.reference.startsWith("return:"),
    );
    assert.equal(
      returns.reduce(
        (sum, j) =>
          sum + (j.lines.find((l) => l.accountId === "5000")?.credit || 0),
        0,
      ),
      restock ? 600 : 0,
    );
    for (const j of f.state.journals)
      assert.equal(
        j.lines.reduce((sum, l) => sum + l.debit - l.credit, 0),
        0,
      );
  });
}
for (const counts of [
  [
    { variantId: "v1", onHand: 7, expectedStock: 5 },
    { variantId: "v1", onHand: 7, expectedStock: 5 },
  ],
  [{ variantId: "v1", onHand: 7, expectedStock: 4 }],
  [
    { variantId: "v1", onHand: 7, expectedStock: 5 },
    { variantId: "other", onHand: 7, expectedStock: 5 },
  ],
]) {
  test("malformed/stale stock grids are fully validated before any adjustment", async () => {
    const f = commerceFixture();
    await assert.rejects(() =>
      saveStockCounts(f.tx, { productId: "p1", counts, reason: "correction" }),
    );
    assert.equal(f.state.variant.stock, 5);
    assert.equal(f.state.movements.length, 0);
    assert.equal(f.state.journals.length, 0);
  });
}
test("one valid stock recount adjusts to the reviewed on-hand amount", async () => {
  const f = commerceFixture();
  const result = await saveStockCounts(f.tx, {
    productId: "p1",
    counts: [{ variantId: "v1", onHand: 7, expectedStock: 5 }],
    reason: "correction",
  });
  assert.equal(result.changed, 1);
  assert.equal(f.state.variant.stock, 7);
  assert.equal(f.state.movements.length, 1);
});

test("quote and opaque-proof recovery survive catalog archival and empty bag after lost response", async () => {
  const f = commerceFixture();
  const input = checkoutInput();
  const { quote } = await quoteStorefrontOrder(f.tx, input);
  const first = await placeStorefrontOrder(f.tx, {
    ...input,
    quoteToken: quote.token,
  });
  f.state.product.archived = true;
  f.state.variant.stock = 0;
  assert.deepEqual(await quoteStorefrontOrder(f.tx, input), first);
  const { recoverStorefrontOrder } = await import("../src/server/commerce/adapters.server.ts");
  assert.deepEqual(
    await recoverStorefrontOrder(f.tx, {
      requestKey: input.requestKey,
      recoveryProof: quote.recoveryProof,
    }),
    first,
  );
  await assert.rejects(
    () =>
      recoverStorefrontOrder(f.tx, {
        requestKey: input.requestKey,
        recoveryProof: "0".repeat(64),
      }),
    /different order/,
  );
  assert.deepEqual(
    await recoverStorefrontOrder(f.tx, {
      requestKey: "other-request-key",
      recoveryProof: quote.recoveryProof,
    }),
    { recovered: false },
  );
  assert.equal(f.state.orders.length, 1);
  assert.equal(f.state.movements.length, 1);
});

test("Serializable and request-key conflicts retry the actual atomic wrapper without live database access", async () => {
  const { Prisma } = await import("#prisma");
  const { atomic } = await import("../src/server/commerce/sales.server.ts");
  const previous = mockDb.client;
  try {
    for (const [code, meta] of [
      ["P2034", {}],
      ["P2002", { target: ["request_key"] }],
      ["P2002", { modelName: "Order" }],
    ]) {
      let attempts = 0;
      const f = commerceFixture();
      mockDb.client = {
        $transaction: async (work, options) => {
          assert.equal(options.isolationLevel, "Serializable");
          if (++attempts === 1)
            throw new Prisma.PrismaClientKnownRequestError(
              "Isolated conflict",
              { code, clientVersion: "test", meta },
            );
          return work(f.tx);
        },
      };
      assert.equal(await atomic(async () => "committed"), "committed");
      assert.equal(attempts, 2);
    }
  } finally {
    if (previous) mockDb.client = previous;
    else mockDb.client = undefined;
  }
});

test("same-status tracking updates preserve metadata without repeating order effects", async () => {
  const f = commerceFixture();
  const input = checkoutInput();
  const { quote } = await quoteStorefrontOrder(f.tx, input);
  await placeStorefrontOrder(f.tx, { ...input, quoteToken: quote.token });
  await transitionOnlineOrder(f.tx, "o1", "packed", "", "", "whish");
  const before = [
    f.state.variant.stock,
    f.state.movements.length,
    f.state.journals.length,
  ];
  const updated = await transitionOnlineOrder(
    f.tx,
    "o1",
    "packed",
    "TRACK-1",
    "Courier",
    "whish",
  );
  assert.equal(updated.tracking, "TRACK-1");
  assert.equal(updated.carrier, "Courier");
  await transitionOnlineOrder(
    f.tx,
    "o1",
    "packed",
    "TRACK-1",
    "Courier",
    "whish",
  );
  assert.deepEqual(
    [f.state.variant.stock, f.state.movements.length, f.state.journals.length],
    before,
  );
});

for (const collected of [false, true]) {
  test(`cancellation reverses goods, delivery and original cost once (collected ${collected})`, async () => {
    const f = commerceFixture();
    const input = checkoutInput();
    const { quote } = await quoteStorefrontOrder(f.tx, input);
    await placeStorefrontOrder(f.tx, { ...input, quoteToken: quote.token });
    if (collected) {
      await transitionOnlineOrder(f.tx, "o1", "paid", "", "", "whish");
      await transitionOnlineOrder(f.tx, "o1", "paid", "", "", "whish");
      assert.equal(f.state.orders[0].payments.length, 1);
    }
    await transitionOnlineOrder(f.tx, "o1", "cancelled", "", "", "whish");
    await transitionOnlineOrder(f.tx, "o1", "cancelled", "", "", "whish");
    assert.equal(f.state.variant.stock, 5);
    assert.equal(f.state.movements.length, 2);
    assert.equal(f.state.journals.filter((j) => j.reference === "cancel:o1").length, 1);
    const balances = new Map();
    for (const j of f.state.journals) {
      assert.equal(j.lines.reduce((sum, line) => sum + line.debit - line.credit, 0), 0);
      for (const line of j.lines) balances.set(line.accountId, (balances.get(line.accountId) || 0) + line.debit - line.credit);
    }
    for (const balance of balances.values()) assert.equal(balance, 0);
  });
}

test("exchange retries bind the replacement sale to the committed return", async () => {
  const f = commerceFixture();
  f.state.customer = {
    id: "customer1",
    name: "Test Customer",
    points: 0,
    credit: 10000,
  };
  const original = await sell(f.tx, { ...orderInput, customerId: "customer1" });
  const input = {
    requestKey: "return-exchange",
    orderId: original.id,
    items: [{ lineId: original.items[0].id, quantity: 1, restock: true }],
    method: "credit",
    reason: "Exchange",
    replacement: {
      requestKey: "replacement-first",
      customerId: "customer1",
      items: [{ variantId: "v1", quantity: 1 }],
      payments: [{ method: "credit", amount: 2000 }],
    },
  };
  const previous = mockDb.client;
  mockDb.client = {
    $transaction: (work) => f.transaction(work),
  };
  try {
    const first = await runCommand("exchange", input);
    const before = [
      f.state.variant.stock,
      f.state.customer.credit,
      f.state.journals.length,
      f.state.movements.length,
    ];
    const retry = await runCommand("exchange", {
      ...input,
      replacement: { ...input.replacement, requestKey: "replacement-retry" },
    });
    assert.equal(retry.order.id, first.order.id);
    assert.equal(f.state.orders.length, 2);
    assert.equal(f.state.returns.length, 1);
    assert.deepEqual(
      [
        f.state.variant.stock,
        f.state.customer.credit,
        f.state.journals.length,
        f.state.movements.length,
      ],
      before,
    );
    await assert.rejects(
      () =>
        runCommand("exchange", {
          ...input,
          replacement: { ...input.replacement, note: "Different replacement" },
        }),
      /different order/,
    );
  } finally {
    if (previous) mockDb.client = previous;
    else mockDb.client = undefined;
  }
});
