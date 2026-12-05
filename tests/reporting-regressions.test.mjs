import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createRequire } from "node:module";
import { URL, URLSearchParams, fileURLToPath } from "node:url";
import ts from "typescript";
import { financials } from "../src/domain/financials.ts";
import { businessDate } from "../src/domain/businessDate.ts";
import { canAddToCart } from "../src/state/storeCore.ts";
import { matchesCategory } from "../src/data/products.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { finalPrice } from "../src/domain/pricing.ts";

const require = createRequire(import.meta.url);
function queriesFixture({
  products = [],
  posting = [],
  liability = 0,
  dbOverrides = {},
  modelRows = {},
  inventorySelection = { ids: [], total: 0n },
  onCatalogPage,
} = {}) {
  const calls = [];
  let revision = "r1";
  const accountTypes = {
    4000: "income",
    4010: "income",
    4020: "income",
    4090: "contra-income",
    5000: "expense",
    5190: "expense",
  };
  const db = new Proxy(
    {
      $queryRaw: async (query) => {
        const sql = query.strings.join("?");
        calls.push({ sql, values: query.values });
        if (sql.includes("WITH inventory_selection"))
          return [inventorySelection];
        if (sql.includes("FROM public.accounts")) {
          const [from, to] = query.values;
          const totals = new Map();
          for (const j of posting.filter((j) => j.date >= from && j.date <= to))
            for (const l of j.lines) {
              const row = totals.get(l.code) || {
                code: l.code,
                name: l.code,
                type: accountTypes[l.code] || "asset",
                debit: 0n,
                credit: 0n,
                balance: 0n,
              };
              row.debit += BigInt(l.debit || 0);
              row.credit += BigInt(l.credit || 0);
              totals.set(l.code, row);
            }
          return [...totals.values()];
        }
        if (sql.includes("AS pending"))
          return [
            {
              pending: 0n,
              fulfillment: 0n,
              lowStock: 0n,
              outOfStock: 0n,
              disabledColors: 0n,
            },
          ];
        return [];
      },
      liability: {
        aggregate: async () => ({ _sum: { amount: liability, settled: 0 } }),
      },
      ...dbOverrides,
    },
    {
      get(target, key) {
        if (key in target) return target[key];
        return {
          findMany: async (args) => {
            calls.push({ model: key, args });
            const rows = modelRows[key] || [];
            const selected = args.where?.id?.in
              ? rows.filter((row) => args.where.id.in.includes(row.id))
              : rows;
            return selected.slice(args.skip || 0, (args.skip || 0) + args.take);
          },
          count: async () => {
            calls.push({ model: key, method: "count" });
            return (modelRows[key] || []).length;
          },
          findUnique: async () => null,
          findFirst: async () => null,
          groupBy: async () => [],
        };
      },
    },
  );
  const supabase = () => ({
    from(table) {
      let start = 0,
        end = products.length - 1,
        cursor;
      const builder = {
        select() {
          return builder;
        },
        eq() {
          return builder;
        },
        order() {
          return builder;
        },
        gt(column, value) {
          assert.equal(column, "id");
          cursor = value;
          return builder;
        },
        async single() {
          calls.push({ revision: true });
          return { data: { updated_at: revision }, error: null };
        },
        async range(from, to) {
          start = from;
          end = to;
          calls.push({ products: true, start, end, cursor });
          const selected = products
            .filter((row) => !cursor || row.id > cursor)
            .sort((a, b) => a.id.localeCompare(b.id))
            .slice(start, end + 1);
          onCatalogPage?.(calls.filter((call) => call.products).length);
          return { data: selected, error: null };
        },
        then(resolve, reject) {
          calls.push({ products: true, table });
          return Promise.resolve({ data: products, error: null }).then(
            resolve,
            reject,
          );
        },
      };
      return builder;
    },
  });
  const code = ts.transpileModule(
    fs.readFileSync(
      new URL("../src/server/commerce/queries.server.ts", import.meta.url),
      "utf8",
    ),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    },
  ).outputText;
  const module = { exports: {} };
  const scope = { resources: new Map() };
  const mocks = {
    "../env.server": { getRequestScope: () => scope, getServerEnv: () => ({ SUPABASE_URL: "http://fixture.local" }) },
    "../supabase.server": { publicSupabase: supabase },
    "./db.server": { db },
    "./sales.server": { fullOrder: {}, settings: async () => ({}) },
  };
  vm.runInNewContext(
    code,
    {
      module,
      exports: module.exports,
      require: (name) =>
        mocks[name] ||
        require(
          name.startsWith(".")
            ? fileURLToPath(
                new URL(`../src/server/commerce/${name}.ts`, import.meta.url),
              )
            : name,
        ),
      Date,
      Map,
      Set,
      Object,
      Number,
      Promise,
    },
    { filename: "queries-fixture.cjs" },
  );
  return {
    queries: module.exports,
    calls,
    setRevision: (value) => {
      revision = value;
    },
  };
}
const journal = (date, lines) => ({ date: new Date(date), lines });
test("cash history pages exclude the independently loaded current session", async () => {
  const history = Array.from({ length: 60 }, (_, index) => ({
    id: `closed-${index}`,
    closedAt: new Date("2026-11-18T18:00:00Z"),
    opening: 1000,
    expected: 1000,
    counted: 1000,
    payments: [],
    cashEvents: [],
  }));
  const active = {
    id: "active-session",
    closedAt: null,
    opening: 2000,
    payments: [],
    cashEvents: [],
  };
  const drawerCalls = [];
  const fixture = queriesFixture({
    dbOverrides: {
      drawer: {
        findMany: async (args) => {
          drawerCalls.push({ method: "history", args });
          return history.slice(args.skip, args.skip + args.take);
        },
        findFirst: async (args) => {
          drawerCalls.push({ method: "active", args });
          return active;
        },
        count: async (args) => {
          drawerCalls.push({ method: "count", args });
          return history.length;
        },
      },
    },
  });
  const snapshot = await fixture.queries.commerceSnapshot(
    undefined,
    undefined,
    { section: "cash-drawer", page: 2 },
  );
  assert.equal(snapshot.activeDrawer.id, active.id);
  assert.equal(snapshot.pagination.total, 60);
  assert.equal(snapshot.drawers.length, 10);
  assert.equal(snapshot.drawers[0].id, "closed-50");
  const queriedHistory = drawerCalls.find(
    (call) => call.method === "history",
  ).args;
  assert.equal(queriedHistory.where.closedAt.not, null);
  assert.equal(queriedHistory.take, 50);
  assert.equal(queriedHistory.skip, 50);
  assert.equal(
    drawerCalls.find((call) => call.method === "active").args.where.closedAt,
    null,
  );
  assert.equal(
    drawerCalls.find((call) => call.method === "count").args.where.closedAt.not,
    null,
  );
});
const sale = [
  { code: "4000", credit: 2000 },
  { code: "5000", debit: 600 },
  { code: "1200", credit: 600 },
  { code: "1000", debit: 2000 },
];
const refund = (amount, restockedCost = 0) => [
  { code: "4090", debit: amount },
  { code: "1000", credit: amount },
  { code: "5000", credit: restockedCost },
  { code: "1200", debit: restockedCost },
];

test("partial restocked refund corrects Sales, COGS and gross profit from journals", async () => {
  const { queries } = queriesFixture({
    posting: [
      journal("2026-11-04", sale),
      journal("2026-11-05", refund(1000, 300)),
    ],
  });
  assert.deepEqual(
    { ...(await queries.financialMetrics("2026-11-01", "2026-11-30")).values },
    {
      Sales: 1000,
      Expenses: 0,
      Liabilities: 0,
      COGS: 300,
      "Gross Profit": 700,
      "Net Profit": 700,
    },
  );
});
test("non-restocked returns reverse revenue and retain original COGS", async () => {
  const { queries } = queriesFixture({
    posting: [journal("2026-11-04", sale), journal("2026-11-05", refund(1000))],
  });
  const { values } = await queries.financialMetrics("2026-11-01", "2026-11-30");
  assert.equal(values.Sales, 1000);
  assert.equal(values.COGS, 600);
  assert.equal(values["Gross Profit"], 400);
});
test("later-period returns preserve original sales period and post dated reversals", async () => {
  const { queries } = queriesFixture({
    posting: [
      journal("2026-10-31T23:59:59Z", sale),
      journal("2026-11-01T00:00:00Z", refund(1000, 300)),
    ],
  });
  const october = (await queries.financialMetrics("2026-10-01", "2026-10-31"))
    .values;
  const november = (await queries.financialMetrics("2026-11-01", "2026-11-30"))
    .values;
  assert.equal(october.Sales, 2000);
  assert.equal(october.COGS, 600);
  assert.equal(november.Sales, -1000);
  assert.equal(november.COGS, -300);
  assert.equal(october["Gross Profit"] + november["Gross Profit"], 700);
});
test("full goods refund retains delivery revenue until an explicit delivery reversal", () => {
  const activity = [
    { code: "4010", type: "income", debit: 0, credit: 2000 },
    { code: "4020", type: "income", debit: 0, credit: 500 },
    { code: "4090", type: "contra-income", debit: 2000, credit: 0 },
    { code: "5000", type: "expense", debit: 600, credit: 600 },
  ];
  assert.equal(financials(activity, 0).Sales, 500);
  assert.equal(
    financials(
      [...activity, { code: "4020", type: "income", debit: 500, credit: 0 }],
      0,
    ).Sales,
    0,
  );
  assert.deepEqual(financials([], 0), {
    Sales: 0,
    Expenses: 0,
    Liabilities: 0,
    COGS: 0,
    "Gross Profit": 0,
    "Net Profit": 0,
  });
});
test("multiple partial returns accumulate exactly and preserve zero-value accounting", () => {
  const values = financials(
    [
      { code: "4000", type: "income", debit: 0, credit: 1001 },
      { code: "4090", type: "contra-income", debit: 1001, credit: 0 },
      { code: "5000", type: "expense", debit: 333, credit: 333 },
    ],
    123,
  );
  assert.equal(values.Sales, 0);
  assert.equal(values.COGS, 0);
  assert.equal(values.Liabilities, 123);
});
test("business input date follows Beirut midnight without altering UTC reporting", () => {
  assert.equal(businessDate(new Date("2026-11-18T22:30:00Z")), "2026-11-19");
  assert.equal(businessDate(new Date("2026-07-18T21:30:00Z")), "2026-07-19");
});
const product = (fields = {}) => ({
  id: fields.id || fields.slug || "fixture-product",
  slug: "maternity",
  name: "Maternity",
  description: "",
  online_price_cents: 2000,
  discount_value: 0,
  category: "Maternity",
  condition: "new",
  created_at: "2026-11-18T00:00:00Z",
  gender: "Unisex",
  product_variants: [
    { size: "S", color: "Purple", stock: 5, active: true },
    { size: "M", color: "Cream", stock: 2, active: true },
  ],
  ...fields,
});
test("actual Maternity and Outlet conditions survive public mapping with genuine created dates", async () => {
  const { queries } = queriesFixture({
    products: [
      product(),
      product({ slug: "outlet", category: "Bodysuits", condition: "like-new" }),
    ],
  });
  const catalog = await queries.storefrontCatalog();
  assert.equal(matchesCategory(catalog.products[0], "Maternity"), true);
  assert.equal(matchesCategory(catalog.products[1], "Outlet"), true);
  assert.equal(catalog.products[0].createdAt, "2026-11-18T00:00:00Z");
});
test("legacy colors map exact active stocked size intersections and disabled owner colors stay unavailable", async () => {
  const { queries } = queriesFixture({
    products: [
      product(),
      product({
        slug: "disabled",
        product_colors: [
          {
            name: "Purple",
            hex: "#800080",
            name_ar: "",
            images: [],
            available: false,
            position: 0,
          },
        ],
      }),
    ],
  });
  const { products } = await queries.storefrontCatalog();
  const legacy = products.find((product) => product.id === "maternity");
  const disabled = products.find((product) => product.id === "disabled");
  assert.ok(legacy);
  assert.ok(disabled);
  assert.equal(canAddToCart(legacy, "S", "Purple"), true);
  assert.equal(canAddToCart(legacy, "M", "Purple"), false);
  assert.equal(canAddToCart(disabled, "S", "Purple"), false);
});
test("catalog shares reads within one request and refreshes after explicit invalidation", async () => {
  const fixture = queriesFixture({ products: [product()] });
  await Promise.all([
    fixture.queries.storefrontCatalog(),
    fixture.queries.storefrontCatalog(),
  ]);
  await fixture.queries.storefrontCatalog();
  assert.equal(fixture.calls.filter((c) => c.products).length, 1);
  fixture.queries.clearCatalogCache();
  await fixture.queries.storefrontCatalog();
  assert.equal(fixture.calls.filter((c) => c.products).length, 2);
});
test("module history query is bounded and detail lookup survives pagination", async () => {
  const fixture = queriesFixture();
  await fixture.queries.commerceSnapshot("2026-11-01", "2026-11-30", {
    section: "orders",
    page: 3,
  });
  const order = fixture.calls.find((c) => c.model === "order");
  assert.equal(order.args.take, 50);
  assert.equal(order.args.skip, 100);
  assert.equal(
    fixture.calls.some((c) => c.model === "product" || c.model === "journal"),
    false,
  );
  fixture.calls.length = 0;
  await fixture.queries.commerceSnapshot("2026-11-01", "2026-11-30", {
    section: "orders",
    page: 3,
    id: "old-order",
  });
  const detail = fixture.calls.find((c) => c.model === "order");
  assert.equal(detail.args.skip, 0);
  assert.equal(detail.args.where.id, "old-order");
});

test("order search accepts numeric and padded BG numbers in the database predicate", async () => {
  for (const query of ["42", "BG-000042", "bg 000042"]) {
    const fixture = queriesFixture();
    await fixture.queries.commerceSnapshot(undefined, undefined, {
      section: "orders",
      query,
    });
    const order = fixture.calls.find((c) => c.model === "order" && c.args);
    assert.equal(
      order.args.where.OR.some((term) => term.number === 42),
      true,
    );
  }
  const fixture = queriesFixture();
  await fixture.queries.commerceSnapshot(undefined, undefined, {
    section: "orders",
    query: "999999999999999999999",
  });
  assert.equal(
    fixture.calls
      .find((c) => c.model === "order" && c.args)
      .args.where.OR.some((term) => "number" in term),
    false,
  );
});

test("supplier and promotion history have counted, deterministic second pages", async () => {
  for (const [section, model] of [
    ["suppliers", "supplier"],
    ["promos", "promo"],
  ]) {
    const entries = Array.from({ length: 51 }, (_, i) => ({
      id: `id-${i}`,
      name: `Name ${i}`,
      code: `CODE${i}`,
    }));
    const fixture = queriesFixture({ modelRows: { [model]: entries } });
    const snapshot = await fixture.queries.commerceSnapshot(
      undefined,
      undefined,
      { section, page: 2 },
    );
    assert.equal(snapshot.pagination.total, 51);
    assert.equal(snapshot[section].length, 1);
    const read = fixture.calls.find((c) => c.model === model && c.args);
    assert.equal(read.args.take, 50);
    assert.equal(read.args.skip, 50);
    assert.ok(read.args.orderBy);
    assert.equal(
      fixture.calls.some(
        (c) => c.model === "giftCard" || c.model === "campaign",
      ),
      false,
    );
  }
});

test("parked sales paginate independently of complete POS product and promotion selectors", async () => {
  const parked = Array.from({ length: 51 }, (_, i) => ({
    id: `park-${i}`,
    name: `Sale ${i}`,
    payload: {},
  }));
  const fixture = queriesFixture({ modelRows: { parkedSale: parked } });
  const snapshot = await fixture.queries.commerceSnapshot(
    undefined,
    undefined,
    { section: "pos", page: 2 },
  );
  assert.equal(snapshot.pagination.total, 51);
  assert.equal(snapshot.parked.length, 1);
  for (const model of ["product", "customer", "promo"]) {
    const selector = fixture.calls.find((c) => c.model === model && c.args);
    assert.equal(selector.args.take, 5000);
    assert.equal(selector.args.skip || 0, 0);
  }
});

test("return receipt searches preserve the complete bounded replacement selector", async () => {
  const fixture = queriesFixture();
  await fixture.queries.commerceSnapshot(undefined, undefined, {
    section: "returns",
    page: 2,
    query: "BG-000042",
  });
  const product = fixture.calls.find((c) => c.model === "product" && c.args);
  assert.equal(product.args.take, 5000);
  assert.equal(product.args.skip, 0);
  assert.equal(product.args.where.archived, false);
  assert.equal(product.args.where.OR, undefined);
  const order = fixture.calls.find((c) => c.model === "order" && c.args);
  assert.equal(order.args.take, 50);
  assert.equal(order.args.skip, 50);
  assert.deepEqual([...order.args.where.status.in], ["completed", "delivered"]);
  assert.ok(order.args.where.OR.some((term) => term.number === 42));
});

test("accounting renders every entry on a bounded journal page", () => {
  const wrapper = ({ children }) => createElement("div", null, children);
  const code = ts.transpileModule(
    fs.readFileSync(
      new URL("../src/admin/commerce/Finance.tsx", import.meta.url),
      "utf8",
    ),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    require: (name) =>
      name === "./ui"
        ? {
            Panel: wrapper,
            CommandForm: wrapper,
            Field: () => null,
            Select: () => null,
            Download: () => null,
            Badge: wrapper,
            Empty: wrapper,
            date: (value) => value,
            usd: (value) => String(value),
          }
        : name === "./Overview"
          ? { SalesChart: () => null }
          : name === "../../domain/businessDate"
            ? { businessDate }
            : require(name),
  });
  for (const [offset, length] of [
    [0, 50],
    [50, 1],
  ]) {
    const entries = Array.from({ length }, (_, i) => ({
      id: `journal-${offset + i}`,
      memo: `ENTRY-${offset + i}-VISIBLE`,
      date: "2026-11-19",
      reference: `reference-${offset + i}`,
      lines: [],
    }));
    const html = renderToStaticMarkup(
      createElement(module.exports.Accounting, {
        data: {
          journals: entries,
          expenses: [],
          accounts: [],
          report: { from: "2026-11-01", to: "2026-11-30" },
        },
      }),
    );
    for (const entry of entries)
      assert.ok(html.includes(entry.memo), `${entry.memo} must be reachable`);
  }
});

test("returns UI quotes discounted replacement payments and permits zero-value stock returns", () => {
  const states = [];
  let index = 0;
  const commands = [];
  const code = ts.transpileModule(
    fs.readFileSync(
      new URL("../src/admin/commerce/Orders.tsx", import.meta.url),
      "utf8",
    ),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    crypto: { randomUUID: () => "request-key" },
    require: (name) =>
      name === "react"
        ? {
            ...require("react"),
            useEffect: () => {},
            useState(initial) {
              const slot = index++;
              if (!(slot in states))
                states[slot] =
                  typeof initial === "function" ? initial() : initial;
              return [
                states[slot],
                (value) => {
                  states[slot] =
                    typeof value === "function" ? value(states[slot]) : value;
                },
              ];
            },
          }
        : name === "./ui"
          ? {
              useAdminSearch: () => ({
                params: new URLSearchParams("q=42"),
                query: "42",
                setQuery: () => {},
                setParams: () => {},
              }),
              useCommand: () => ({
                busy: false,
                run: (intent, payload) => commands.push({ intent, payload }),
              }),
              usd: (value) => String(value),
              date: (value) => value,
            }
          : name === "../../domain/pricing"
            ? { finalPrice }
            : require(name),
  });
  const nodes = (node) =>
    !node || typeof node !== "object"
      ? []
      : Array.isArray(node)
        ? node.flatMap(nodes)
        : [node, ...nodes(node.props?.children)];
  for (const net of [2000, 0]) {
    states.length = 0;
    const data = {
      settings: { returnDays: 30 },
      orders: [
        {
          id: "original",
          number: 42,
          status: "completed",
          total: net,
          customerName: "Customer",
          phone: "",
          createdAt: "2026-11-19",
          customerId: "customer",
          customer: { credit: 0 },
          items: [
            { id: "line", name: "Original", quantity: 1, returned: 0, net },
          ],
        },
      ],
      products: [
        {
          id: "replacement",
          name: "Replacement",
          archived: false,
          price: 2000,
          discountType: "percentage",
          discountValue: 25,
          variants: [{ id: "variant", stock: 1, size: "M", color: "Purple" }],
        },
      ],
    };
    const render = () => {
      index = 0;
      return nodes(module.exports.Returns({ data }));
    };
    let tree = render();
    tree
      .find((node) => node.type === "select")
      .props.onChange({ target: { value: "original" } });
    tree = render();
    tree
      .find((node) => node.props?.["aria-label"] === "Return quantity Original")
      .props.onChange({ target: { value: "1" } });
    tree
      .find((node) => node.type === "input" && node.props.required)
      .props.onChange({ target: { value: "Wrong fit" } });
    if (net) {
      tree
        .find(
          (node) =>
            node.type === "select" &&
            nodes(node.props.children).some(
              (child) =>
                child.type === "option" && child.props.value === "variant",
            ),
        )
        .props.onChange({ target: { value: "variant" } });
    }
    tree = render();
    const submit = tree.find(
      (node) =>
        node.type === "button" &&
        ["Complete atomic exchange", "Confirm return"].includes(
          node.props.children,
        ),
    );
    assert.equal(submit.props.disabled, false);
    submit.props.onClick();
    const command = commands.at(-1);
    assert.equal(command.intent, net ? "exchange" : "return");
    assert.equal(command.payload.items[0].quantity, 1);
    if (net) {
      assert.equal(
        command.payload.replacement.payments.reduce(
          (sum, payment) => sum + payment.amount,
          0,
        ),
        1500,
      );
      assert.ok(
        tree.some(
          (node) => node.type === "strong" && node.props.children === "1500",
        ),
      );
    }
  }
});

test("inventory searches and low-stock checks select matching variants before page hydration", async () => {
  const match = {
    id: "old-product-on-page-2",
    name: "Older romper",
    archived: false,
    threshold: 5,
    variants: [
      {
        id: "variant",
        stock: 2,
        size: "M",
        color: "Purple",
        sku: "BG-OLDER",
        barcode: "12345",
      },
    ],
    colorDetails: [],
  };
  const fixture = queriesFixture({
    modelRows: { product: [match] },
    inventorySelection: { ids: [match.id], total: 51n },
  });
  const snapshot = await fixture.queries.commerceSnapshot(
    undefined,
    undefined,
    { section: "inventory", page: 2, query: "BG-OLDER", lowStock: true },
  );
  assert.equal(snapshot.pagination.total, 51);
  assert.equal(snapshot.products[0].id, match.id);
  const selection = fixture.calls.find((c) =>
    c.sql?.includes("WITH inventory_selection"),
  );
  assert.ok(selection.sql.includes("v.stock<=p.threshold"));
  assert.ok(selection.sql.includes("v.sku ILIKE"));
  assert.ok(selection.values.includes("%BG-OLDER%"));
  assert.ok(selection.values.includes(50));
  assert.ok(selection.sql.includes("LIMIT ? OFFSET ?"));
  const productRead = fixture.calls.find(
    (c) => c.model === "product" && c.args,
  );
  assert.equal(productRead.args.skip, 0);
  assert.equal(productRead.args.take, 50);
  assert.equal(productRead.args.where.id.in[0], match.id);
  assert.equal(
    fixture.calls.some((c) => c.model === "product" && c.method === "count"),
    false,
  );
});

test("empty inventory pages retain the full filtered count without unbounded product reads", async () => {
  const fixture = queriesFixture({
    inventorySelection: { ids: [], total: 51n },
  });
  const snapshot = await fixture.queries.commerceSnapshot(
    undefined,
    undefined,
    { section: "inventory", page: 3, query: "missing" },
  );
  assert.equal(snapshot.pagination.total, 51);
  assert.equal(snapshot.products.length, 0);
  assert.equal(
    fixture.calls.find((c) => c.model === "product" && c.args).args.where.id.in
      .length,
    0,
  );
});

test("public catalog pages beyond the PostgREST response limit without silent truncation", async () => {
  const products = Array.from({ length: 1001 }, (_, i) =>
    product({ id: String(i).padStart(4, "0"), slug: `product-${i}` }),
  );
  const fixture = queriesFixture({ products });
  const catalog = await fixture.queries.storefrontCatalog();
  assert.equal(catalog.products.length, 1001);
  assert.deepEqual(
    fixture.calls.filter((c) => c.products).map((c) => [c.start, c.end, c.cursor]),
    [
      [0, 499, undefined],
      [0, 499, "0499"],
      [0, 499, "0999"],
    ],
  );
});
test("catalog pages retain each original product once when earlier rows change between reads", async () => {
  for (const change of ["insert", "delete"]) {
    const products = Array.from({ length: 1001 }, (_, i) =>
      product({ id: String(i + 1).padStart(4, "0"), slug: `product-${i}` }),
    );
    const fixture = queriesFixture({
      products,
      onCatalogPage(page) {
        if (page !== 1) return;
        if (change === "insert")
          products.unshift(product({ id: "0000", slug: "later-insert" }));
        else products.shift();
      },
    });
    const catalog = await fixture.queries.storefrontCatalog();
    assert.equal(catalog.products.length, 1001);
    assert.equal(new Set(catalog.products.map((row) => row.id)).size, 1001);
    assert.ok(catalog.products.some((row) => row.id === "product-1000"));
    fixture.queries.clearCatalogCache();
    const refreshed = await fixture.queries.storefrontCatalog();
    assert.equal(refreshed.products.length, change === "insert" ? 1002 : 1000);
    assert.equal(refreshed.products.some((row) => row.id === "later-insert"), change === "insert");
    assert.equal(refreshed.products.some((row) => row.id === "product-0"), change !== "delete");
  }
});
test("a partly detailed product cannot invent availability for an owner-unlisted color", async () => {
  const fixture = queriesFixture({
    products: [
      product({
        product_colors: [
          {
            name: "Cream",
            hex: "#eeeeee",
            images: [],
            available: true,
            position: 0,
          },
        ],
      }),
    ],
  });
  const catalog = await fixture.queries.storefrontCatalog();
  assert.equal(canAddToCart(catalog.products[0], "S", "Purple"), false);
});

test("inactive owner color details still prevent invented legacy availability", async () => {
  for (const variants of [
    [{ size: "S", color: "Purple", stock: 5, active: true }],
    [],
  ]) {
    const fixture = queriesFixture({
      products: [
        product({
          product_variants: variants,
          product_colors: [
            {
              name: "Cream",
              hex: "#eeeeee",
              images: [],
              available: true,
              position: 0,
            },
          ],
        }),
      ],
    });
    const catalog = await fixture.queries.storefrontCatalog();
    assert.equal(catalog.products[0].available, false);
    assert.equal(canAddToCart(catalog.products[0], "S", "Purple"), false);
  }
});

test("special catalog collections retain their own category instead of entering children's gender collections", async () => {
  const fixture = queriesFixture({
    products: [
      product(),
      product({ slug: "toy", category: "Toys" }),
      product({ slug: "accessory", category: "Accessories" }),
    ],
  });
  const catalog = await fixture.queries.storefrontCatalog();
  for (const product of catalog.products)
    assert.equal(matchesCategory(product, "Unisex"), false);
  assert.equal(matchesCategory(catalog.products.find((product) => product.id === "maternity"), "Maternity"), true);
});

test("real SQL aggregates parse as PostgreSQL and scoped queries retain date predicates", async () => {
  const { parse } = await import("pgsql-parser");
  const fixture = queriesFixture();
  for (const section of [
    "",
    "reports",
    "customers",
    "suppliers",
    "inventory",
    "accounting",
  ])
    await fixture.queries.commerceSnapshot("2026-11-01", "2026-11-30", {
      section,
    });
  const statements = fixture.calls.filter((call) => call.sql);
  assert.ok(statements.length > 10);
  for (const { sql } of statements) {
    let parameter = 0;
    const parsed = await parse(sql.replace(/\?/g, () => `$${++parameter}`));
    assert.ok(parsed.stmts.length > 0);
  }
  const reports = fixture.calls.filter(
    (call) => call.model === "order" && call.args?.where?.createdAt,
  );
  assert.ok(
    reports.some(
      (call) =>
        call.args.take === 50 &&
        call.args.where.createdAt.gte.toISOString().startsWith("2026-11-01"),
    ),
  );
});
