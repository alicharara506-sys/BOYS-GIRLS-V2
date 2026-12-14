import test from "node:test";
import assert from "node:assert/strict";
import { quantityLimit, restoreStore } from "../src/state/storeCore.ts";
import { saleQuantityLimit } from "../src/domain/saleAvailability.ts";

const dress = {
  id: "dress",
  sizes: ["0–3 Months", "3–6 Months"],
  colors: ["Pink"],
  stock: { "Pink::0–3 Months": 1, "Pink::3–6 Months": 3 },
};

test("the bag never holds more of a size than is in stock", () => {
  assert.equal(quantityLimit(dress, "0–3 Months", "Pink"), 1);
  assert.equal(quantityLimit(dress, "3–6 Months", "Pink"), 3);
  const saved = JSON.stringify({
    cart: [
      { productId: "dress", size: "0–3 Months", color: "Pink", quantity: 5 },
      { productId: "dress", size: "3–6 Months", color: "Pink", quantity: 10 },
    ],
  });
  assert.deepEqual(restoreStore(saved, [dress]).cart.map((i) => i.quantity), [1, 3]);
});

test("products without stock data keep the old cap of 10", () => {
  assert.equal(quantityLimit({ id: "x", sizes: [], colors: ["Blue"] }, "", "Blue"), 10);
});

test("POS and website sales stop at the stock on hand", () => {
  assert.equal(saleQuantityLimit(1, false), 1);
  assert.equal(saleQuantityLimit(0, false), 0);
  assert.equal(saleQuantityLimit(3, true), 3);
  assert.equal(saleQuantityLimit(40, true), 10);
  assert.equal(saleQuantityLimit(40, false), 40);
});
