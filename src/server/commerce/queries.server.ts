import { getRequestScope } from "../env.server";
import { Prisma } from "#prisma";
import { finalPrice } from "../../domain/pricing";
import { financials } from "../../domain/financials";
import { businessDate } from "../../domain/businessDate";
import { db } from "./db.server";
import { colorHex, type Category } from "../../data/products";
import { parseMenu } from "../../domain/menu";
import {
  sortSizes,
  type ColorImage,
  type ColorMode,
  type ProductColor,
} from "../../domain/productColors";
import { CommerceError, dateRange } from "./rules";
import { fullOrder, settings } from "./sales.server";
import { ambiguousVariantCodes } from "./variantCodes.server";

const PAGE_SIZE = 50;
type SnapshotOptions = {
  section?: string;
  id?: string;
  page?: number;
  query?: string;
  archived?: boolean;
  channel?: string;
  status?: string;
  lowStock?: boolean;
  // Print labels needs every product at once, not one page of the inventory.
  labels?: boolean;
};
function safeNumber(value: number | bigint | null) {
  const result = Number(value || 0);
  if (!Number.isSafeInteger(result))
    throw new CommerceError(
      "The report exceeds supported integer-cent totals.",
    );
  return result;
}
type AccountTotal = {
  code: string;
  name: string;
  type: string;
  debit: bigint;
  credit: bigint;
  balance: bigint;
};
export async function financialMetrics(
  from?: string,
  to?: string,
  includeLifetime = false,
) {
  const range = dateRange(from, to);
  const [rows, liability, lifetime] = await Promise.all([
    db.$queryRaw<AccountTotal[]>(Prisma.sql`
      SELECT a.code, a.name, a.type,
        COALESCE(SUM(l.debit_cents),0) AS debit,
        COALESCE(SUM(l.credit_cents),0) AS credit, 0 AS balance
      FROM accounts a LEFT JOIN (
        SELECT l.account_id,l.debit_cents,l.credit_cents FROM journal_lines l
        JOIN journals j ON j.id=l.journal_id
        WHERE j.date>=${range.gte.toISOString()} AND j.date<=${range.lte.toISOString()}
      ) l ON l.account_id=a.code
      GROUP BY a.code,a.name,a.type ORDER BY a.code`),
    db.liability.aggregate({ _sum: { amount: true, settled: true } }),
    includeLifetime
      ? db.$queryRaw<{ code: string; balance: bigint }[]>(
          Prisma.sql`SELECT account_id AS code,SUM(debit_cents-credit_cents) AS balance FROM journal_lines GROUP BY account_id`,
        )
      : Promise.resolve([]),
  ]);
  const balances = new Map(
    lifetime.map((r) => [r.code, safeNumber(r.balance)]),
  );
  const accounts = rows.map((r) => ({
    ...r,
    debit: safeNumber(r.debit),
    credit: safeNumber(r.credit),
    balance: balances.get(r.code) || 0,
  }));
  return {
    accounts,
    values: financials(
      accounts,
      safeNumber(liability._sum.amount) - safeNumber(liability._sum.settled),
    ),
    from: range.gte.toISOString().slice(0, 10),
    to: range.lte.toISOString().slice(0, 10),
  };
}

// Each admin module reads only its bounded working set. Financial totals and customer
// lifetime statistics stay in SQL and do not depend on which history page is visible.
export async function commerceSnapshot(
  from?: string,
  to?: string,
  options: SnapshotOptions = {},
) {
  const range = dateRange(from, to);
  const section = options.section || "";
  const page = Number.isSafeInteger(options.page)
    ? Math.min(100_000, Math.max(1, options.page!))
    : 1;
  const skip = (page - 1) * PAGE_SIZE;
  const query = (options.query || "").trim().slice(0, 150);
  const orderNumberText = query.match(/^(?:BG[-\s]*)?(\d+)$/i)?.[1];
  const orderNumber =
    orderNumberText === undefined ? null : Number(orderNumberText);
  const has = (...names: string[]) => names.includes(section);
  const productModule = has(
    "products",
    "inventory",
    "pos",
    "purchases",
    "returns",
    "",
  );
  const allLabels = section === "inventory" && Boolean(options.labels);
  const productSelector = has("pos", "purchases", "returns") || allLabels;
  const orderModule = has("orders", "returns", "reports", "");
  const inventoryPattern = `%${query}%`;
  const inventorySelection =
    section === "inventory" && !allLabels
      ? (
          await db.$queryRaw<{ ids: string; total: bigint }[]>(Prisma.sql`
    WITH inventory_selection AS (
      SELECT p.id,p.created_at FROM products p WHERE NOT p.archived AND EXISTS (
        SELECT 1 FROM product_variants v WHERE v.product_id=p.id AND v.active
        AND (${!options.lowStock} OR v.stock<=p.threshold)
        AND (${!query} OR p.name LIKE ${inventoryPattern} OR p.brand LIKE ${inventoryPattern}
          OR p.category LIKE ${inventoryPattern} OR v.sku LIKE ${inventoryPattern}
          OR v.barcode LIKE ${inventoryPattern} OR v.size LIKE ${inventoryPattern} OR v.color LIKE ${inventoryPattern})
      )
    ), inventory_page AS (
      SELECT id FROM inventory_selection ORDER BY created_at DESC,id LIMIT ${PAGE_SIZE} OFFSET ${skip}
    ) SELECT COALESCE(json_group_array(id),'[]') AS ids,
        (SELECT COUNT(*) FROM inventory_selection) AS total FROM inventory_page
  `)
        )[0]
      : null;
  const productWhere: Prisma.ProductWhereInput = {
    ...(inventorySelection ? { id: { in: JSON.parse(inventorySelection.ids) as string[] } } : {}),
    ...(!options.id
      ? { archived: section === "products" ? Boolean(options.archived) : false }
      : {}),
    ...(options.id && section === "products" ? { id: options.id } : {}),
    ...(query && productModule && !productSelector && section !== "inventory"
      ? {
          OR: ["name", "brand", "category"].map((key) => ({
            [key]: { contains: query },
          })),
        }
      : {}),
  };
  const orderWhere: Prisma.OrderWhereInput = {
    ...(["online", "pos"].includes(options.channel || "")
      ? { channel: options.channel }
      : {}),
    ...(options.status && options.status !== "all"
      ? { status: options.status }
      : {}),
    ...(section === "reports" ? { createdAt: range } : {}),
    ...(options.id && section === "orders" ? { id: options.id } : {}),
    ...(section === "returns"
      ? { status: { in: ["completed", "delivered"] } }
      : {}),
    ...(query && orderModule
      ? {
          OR: [
            ...["customerName", "phone"].map((key) => ({
              [key]: { contains: query },
            })),
            ...(orderNumber !== null &&
            Number.isSafeInteger(orderNumber) &&
            orderNumber <= 2147483647
              ? [{ number: orderNumber }]
              : []),
          ],
        }
      : {}),
  };
  const [
    products,
    conflictingCodes,
    customers,
    orders,
    suppliers,
    purchases,
    drawers,
    activeDrawer,
    parked,
    expenses,
    journals,
    promos,
    config,
    movements,
    shops,
    categories,
    liabilities,
    metrics,
    productCount,
    orderCount,
    journalCount,
    purchaseCount,
    liabilityCount,
    attentionRows,
    inventoryRows,
    salesRows,
    grouped,
    customerCount,
    menuRecord,
    categoryRows,
    supplierRows,
    categoryCounts,
    customerStats,
    supplierCount,
    promoCount,
    parkedCount,
    drawerCount,
  ] = await Promise.all([
    productModule
      ? db.product.findMany({
          where: productWhere,
          include: {
            variants: {
              where: { active: true },
              orderBy: [{ size: "asc" }, { color: "asc" }],
            },
            colorDetails: { orderBy: { position: "asc" } },
          },
          orderBy: [{ createdAt: "desc" }, { id: "asc" }],
          take: productSelector ? 5000 : PAGE_SIZE,
          skip: inventorySelection || options.id || productSelector ? 0 : skip,
        })
      : Promise.resolve([]),
    has("pos", "inventory") ? ambiguousVariantCodes(db) : Promise.resolve([]),
    has("pos", "customers")
      ? db.customer.findMany({
          include: {
            children: true,
            loyalty: { orderBy: { createdAt: "desc" }, take: 20 },
          },
          orderBy: [{ name: "asc" }, { id: "asc" }],
          take: section === "pos" ? 5000 : PAGE_SIZE,
          skip: section === "customers" ? skip : 0,
        })
      : Promise.resolve([]),
    orderModule
      ? db.order.findMany({
          where: orderWhere,
          include: fullOrder,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: section === "" ? 10 : PAGE_SIZE,
          skip: options.id || section === "" ? 0 : skip,
        })
      : Promise.resolve([]),
    has("suppliers", "purchases")
      ? db.supplier.findMany({
          orderBy: [{ name: "asc" }, { id: "asc" }],
          take: section === "purchases" ? 5000 : PAGE_SIZE,
          skip: section === "suppliers" ? skip : 0,
        })
      : Promise.resolve([]),
    has("purchases")
      ? db.purchase.findMany({
          include: {
            supplier: true,
            items: { include: { variant: { include: { product: true } } } },
            payments: true,
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: PAGE_SIZE,
          skip,
        })
      : Promise.resolve([]),
    has("cash-drawer")
      ? db.drawer.findMany({
          where: { closedAt: { not: null } },
          orderBy: [{ closedAt: "desc" }, { id: "desc" }],
          take: PAGE_SIZE,
          skip,
        })
      : Promise.resolve([]),
    has("accounting", "pos", "cash-drawer")
      ? db.drawer.findFirst({
          where: { closedAt: null },
          include: { payments: true, cashEvents: true },
          orderBy: [{ openedAt: "desc" }, { id: "desc" }],
        })
      : Promise.resolve(null),
    has("pos")
      ? db.parkedSale.findMany({
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: PAGE_SIZE,
          skip,
        })
      : Promise.resolve([]),
    has("accounting")
      ? db.expense.findMany({
          where: { date: range },
          orderBy: { date: "desc" },
          take: PAGE_SIZE,
        })
      : Promise.resolve([]),
    has("accounting")
      ? db.journal.findMany({
          where: { date: range },
          include: { lines: { include: { account: true } } },
          orderBy: [{ date: "desc" }, { id: "desc" }],
          take: PAGE_SIZE,
          skip,
        })
      : Promise.resolve([]),
    has("promos", "rewards", "discounts", "pos")
      ? db.promo.findMany({
          orderBy: { code: "asc" },
          take: section === "pos" ? 5000 : PAGE_SIZE,
          skip: section === "pos" ? 0 : skip,
        })
      : Promise.resolve([]),
    settings(),
    has("inventory")
      ? db.stockMovement.findMany({
          include: {
            variant: { include: { product: { select: { name: true } } } },
          },
          orderBy: { createdAt: "desc" },
          take: 15,
        })
      : Promise.resolve([]),
    db.shop.findMany({ take: 500 }),
    db.category.findMany({ take: 500 }),
    has("liabilities")
      ? db.liability.findMany({
          orderBy: { createdAt: "desc" },
          take: PAGE_SIZE,
          skip,
        })
      : Promise.resolve([]),
    has("", "reports", "accounting")
      ? financialMetrics(from, to, true)
      : Promise.resolve({
          accounts: [] as {
            code: string;
            name: string;
            type: string;
            debit: number;
            credit: number;
            balance: number;
          }[],
          values: financials([], 0),
          from: range.gte.toISOString().slice(0, 10),
          to: range.lte.toISOString().slice(0, 10),
        }),
    inventorySelection
      ? Promise.resolve(safeNumber(inventorySelection.total))
      : productModule
        ? db.product.count({ where: productWhere })
        : Promise.resolve(0),
    orderModule ? db.order.count({ where: orderWhere }) : Promise.resolve(0),
    has("accounting")
      ? db.journal.count({ where: { date: range } })
      : Promise.resolve(0),
    has("purchases") ? db.purchase.count() : Promise.resolve(0),
    has("liabilities") ? db.liability.count() : Promise.resolve(0),
    db.$queryRaw<
      {
        pending: bigint;
        fulfillment: bigint;
        lowStock: bigint;
        outOfStock: bigint;
        disabledColors: bigint;
      }[]
    >(Prisma.sql`SELECT
      (SELECT COUNT(*) FROM orders WHERE channel='online' AND status='pending') AS pending,
      (SELECT COUNT(*) FROM orders WHERE channel='online' AND status IN ('paid','packed')) AS fulfillment,
      (SELECT COUNT(*) FROM product_variants v JOIN products p ON p.id=v.product_id WHERE v.active AND NOT p.archived AND v.stock<=p.threshold) AS "lowStock",
      (SELECT COUNT(*) FROM products p WHERE NOT p.archived AND EXISTS(SELECT 1 FROM product_variants v WHERE v.product_id=p.id AND v.active) AND NOT EXISTS(SELECT 1 FROM product_variants v WHERE v.product_id=p.id AND v.active AND v.stock>0)) AS "outOfStock",
      (SELECT COUNT(*) FROM product_colors c JOIN products p ON p.id=c.product_id WHERE NOT p.archived AND NOT c.available) AS "disabledColors"`),
    has("", "reports")
      ? db.$queryRaw<
          { value: bigint; units: bigint; payable: bigint }[]
        >(Prisma.sql`SELECT
      (SELECT COALESCE(SUM(v.stock*v.average_cost_cents),0) FROM product_variants v JOIN products p ON p.id=v.product_id WHERE v.active AND NOT p.archived) AS value,
      (SELECT COALESCE(SUM(v.stock),0) FROM product_variants v JOIN products p ON p.id=v.product_id WHERE v.active AND NOT p.archived) AS units,
      (SELECT COALESCE(SUM(total_cents-paid_cents),0) FROM purchases WHERE status='received') AS payable`)
      : Promise.resolve([]),
    has("", "reports")
      ? db.$queryRaw<
          { date: string; channel: string; total: bigint; count: bigint }[]
        >(Prisma.sql`SELECT substr(o.created_at,1,10) AS date, o.channel,
      SUM(o.total_cents-COALESCE(r.amount,0)) AS total, COUNT(*) AS count
      FROM orders o LEFT JOIN (SELECT order_id,SUM(amount_cents) AS amount FROM returns GROUP BY order_id) r ON r.order_id=o.id
      WHERE o.status IN ('completed','delivered','returned') AND o.created_at>=${range.gte.toISOString()} AND o.created_at<=${range.lte.toISOString()}
      GROUP BY substr(o.created_at,1,10),o.channel ORDER BY date`)
      : Promise.resolve([]),
    has("reports")
      ? db.$queryRaw<
          { name: string; quantity: bigint; total: bigint; category: string }[]
        >(Prisma.sql`SELECT l.name,l.category,SUM(l.quantity-l.returned) AS quantity,
      SUM(l.net_cents-(l.net_cents*l.returned/l.quantity)) AS total
      FROM order_lines l JOIN orders o ON o.id=l.order_id
      WHERE o.status IN ('completed','delivered','returned') AND o.created_at>=${range.gte.toISOString()} AND o.created_at<=${range.lte.toISOString()}
      GROUP BY l.name,l.category ORDER BY total DESC LIMIT 50`)
      : Promise.resolve([]),
    db.customer.count(),
    db.setting.findUnique({ where: { key: "menu" } }),
    has("reports")
      ? db.$queryRaw<{ name: string; total: bigint }[]>(
          Prisma.sql`SELECT l.category AS name,SUM(l.net_cents-(l.net_cents*l.returned/l.quantity)) AS total FROM order_lines l JOIN orders o ON o.id=l.order_id WHERE o.status IN ('completed','delivered','returned') AND o.created_at>=${range.gte.toISOString()} AND o.created_at<=${range.lte.toISOString()} GROUP BY l.category ORDER BY l.category LIMIT 500`,
        )
      : Promise.resolve([]),
    has("suppliers")
      ? db.$queryRaw<{ id: string; balance: bigint }[]>(
          Prisma.sql`SELECT supplier_id AS id,SUM(total_cents-paid_cents) AS balance FROM purchases WHERE status='received' AND supplier_id IN (SELECT id FROM suppliers ORDER BY name,id LIMIT 50 OFFSET ${skip}) GROUP BY supplier_id`,
        )
      : Promise.resolve([]),
    has("menu")
      ? db.product.groupBy({
          by: ["categoryId"],
          where: { archived: false },
          _count: { id: true },
        })
      : Promise.resolve([]),
    has("customers")
      ? db.$queryRaw<
          {
            id: string;
            lifetimeValue: bigint;
            visits: bigint;
            lastVisit: Date | null;
          }[]
        >(
          Prisma.sql`SELECT c.id,COALESCE(SUM(o.total_cents-COALESCE(r.amount,0)),0) AS "lifetimeValue",COUNT(o.id) AS visits,MAX(o.created_at) AS "lastVisit" FROM (SELECT id FROM customers ORDER BY name,id LIMIT 50 OFFSET ${skip}) c LEFT JOIN orders o ON o.customer_id=c.id AND o.status<>'cancelled' LEFT JOIN (SELECT order_id,SUM(amount_cents) AS amount FROM returns GROUP BY order_id) r ON r.order_id=o.id GROUP BY c.id`,
        )
      : Promise.resolve([]),
    has("suppliers", "purchases") ? db.supplier.count() : Promise.resolve(0),
    has("promos", "rewards", "discounts", "pos")
      ? db.promo.count()
      : Promise.resolve(0),
    has("pos") ? db.parkedSale.count() : Promise.resolve(0),
    has("cash-drawer")
      ? db.drawer.count({ where: { closedAt: { not: null } } })
      : Promise.resolve(0),
  ]);
  if (productSelector && productCount > 5000)
    throw new CommerceError(
      "This transactional selector supports up to 5,000 products. Configure a paginated product lookup before expanding the catalog.",
    );
  if (
    (section === "pos" && (customerCount > 5000 || promoCount > 5000)) ||
    (section === "purchases" && supplierCount > 5000)
  )
    throw new CommerceError(
      "This transactional selector exceeds 5,000 records. Configure a paginated lookup before expanding it.",
    );
  const accountBalances = metrics.accounts;
  const series = new Map<
    string,
    { date: string; pos: number; online: number }
  >();
  for (const row of salesRows) {
    const day = series.get(row.date) || { date: row.date, pos: 0, online: 0 };
    day[row.channel === "pos" ? "pos" : "online"] += safeNumber(row.total);
    series.set(row.date, day);
  }
  const categoryTotals = new Map(
    categoryRows.map((r) => [r.name, safeNumber(r.total)]),
  );

  const lowStock = products
    .filter((p) => !p.archived)
    .flatMap((p) =>
      p.variants
        .filter((v) => v.stock <= p.threshold)
        .map((v) => ({
          ...v,
          productName: p.name,
          threshold: p.threshold,
          reorder: Math.max(0, p.threshold * 2 - v.stock),
        })),
    );
  const attention = Object.fromEntries(
    Object.entries(attentionRows[0] || {}).map(([key, value]) => [
      key,
      safeNumber(value),
    ]),
  ) as {
    pending: number;
    fulfillment: number;
    lowStock: number;
    outOfStock: number;
    disabledColors: number;
  };
  const today = businessDate();
  const data = {
    shops,
    categories,
    menu: parseMenu(
      menuRecord?.value,
      categories.map((c) => c.id),
    ),
    menuSaved: Boolean(menuRecord),
    liabilities,
    products,
    conflictingCodes,
    customers: customers.map((c) => {
      const stats = customerStats.find((s) => s.id === c.id);
      return {
        ...c,
        lifetimeValue: safeNumber(stats?.lifetimeValue || 0),
        visits: safeNumber(stats?.visits || 0),
        lastVisit: stats?.lastVisit || null,
      };
    }),
    orders,
    suppliers: suppliers.map((s) => ({
      ...s,
      outstanding: safeNumber(
        supplierRows.find((r) => r.id === s.id)?.balance || 0,
      ),
    })),
    purchases,
    drawers,
    activeDrawer,
    parked,
    expenses,
    journals,
    accounts: accountBalances,
    promos,
    settings: config,
    movements,
    lowStock,
    attention,
    categoryCounts: categoryCounts.map((r) => ({
      id: r.categoryId,
      count: r._count.id,
    })),
    metrics: metrics.values,
    pagination: {
      page,
      pageSize: PAGE_SIZE,
      total: has("products", "inventory")
        ? productCount
        : has("orders", "returns", "reports")
          ? orderCount
          : section === "accounting"
            ? journalCount
            : section === "cash-drawer"
              ? drawerCount
              : section === "purchases"
                ? purchaseCount
                : section === "liabilities"
                  ? liabilityCount
                  : section === "suppliers"
                    ? supplierCount
                    : has("promos", "rewards", "discounts")
                      ? promoCount
                      : section === "pos"
                        ? parkedCount
                        : section === "customers"
                          ? customerCount
                          : 0,
      query,
    },
    report: {
      from: metrics.from,
      to: metrics.to,
      income: metrics.values.Sales,
      cogs: metrics.values.COGS,
      expense: metrics.values.Expenses,
      profit: metrics.values["Net Profit"],
      sales: salesRows.reduce((s, r) => s + safeNumber(r.total), 0),
      count: salesRows.reduce((s, r) => s + safeNumber(r.count), 0),
      pos: salesRows
        .filter((r) => r.channel === "pos")
        .reduce((s, r) => s + safeNumber(r.total), 0),
      online: salesRows
        .filter((r) => r.channel !== "pos")
        .reduce((s, r) => s + safeNumber(r.total), 0),
      tax: 0,
      inventoryValue: safeNumber(inventoryRows[0]?.value || 0),
      cashFlow: accountBalances
        .filter((a) => ["1000", "1020"].includes(a.code))
        .reduce((s, a) => s + a.debit - a.credit, 0),
      series: [...series.values()],
      topProducts: grouped.map((r) => ({
        ...r,
        total: safeNumber(r.total),
        quantity: safeNumber(r.quantity),
      })),
      categories: [...categoryTotals].map(([name, total]) => ({ name, total })),
    },
    kpis: {
      today: salesRows
        .filter((r) => r.date === today)
        .reduce((s, r) => s + safeNumber(r.total), 0),
      todayCount: salesRows
        .filter((r) => r.date === today)
        .reduce((s, r) => s + safeNumber(r.count), 0),
      month: 0,
      lastMonth: 0,
      cash: accountBalances.find((a) => a.code === "1000")?.balance || 0,
      payable: safeNumber(inventoryRows[0]?.payable || 0),
      customers: customerCount,
      units: safeNumber(inventoryRows[0]?.units || 0),
    },
  };
  return serialize(data);
}
type Serialized<T> = T extends Date
  ? string
  : T extends (infer U)[]
    ? Serialized<U>[]
    : T extends object
      ? { [K in keyof T]: Serialized<T[K]> }
      : T;
// Convert only Date values at the loader boundary; avoid duplicating the complete payload as JSON.
function serialize<T>(value: T): Serialized<T> {
  if (value instanceof Date) return value.toISOString() as Serialized<T>;
  if (Array.isArray(value)) return value.map(serialize) as Serialized<T>;
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, serialize(item)]),
    ) as Serialized<T>;
  return value as Serialized<T>;
}
export type CommerceSnapshot = Awaited<ReturnType<typeof commerceSnapshot>>;
type StoredColor = {
  name: string;
  name_ar: string;
  hex: string;
  images: unknown;
  available: boolean;
  position: number;
};
function storedImages(value: unknown): ColorImage[] {
  return Array.isArray(value)
    ? value
        .filter(
          (image): image is ColorImage =>
            Boolean(image) && typeof image.url === "string",
        )
        .map(({ url }) => ({ url }))
    : [];
}
async function loadStorefrontCatalog() {
  // Published website products only; the supported catalog is bounded at 5,000 products.
  const products = await db.product.findMany({
    where: { visibility: "website_and_pos", archived: false, published: true },
    orderBy: { id: "asc" },
    take: 5001,
    include: {
      variants: { select: { id: true, size: true, color: true, stock: true, active: true } },
      colorDetails: { select: { name: true, nameAr: true, hex: true, images: true, available: true, position: true } },
    },
  });
  if (products.length > 5000)
    throw new CommerceError(
      "This catalog exceeds the supported 5,000 products.",
    );
  // Same row shape the mapping below has always used.
  const rows = products.map((p) => ({
    id: p.id,
    slug: p.slug,
    name: p.name,
    description: p.description,
    price_cents: p.price,
    online_price_cents: p.onlinePrice,
    discount_type: p.discountType,
    discount_value: p.discountValue,
    category: p.category,
    condition: p.condition,
    published: p.published,
    created_at: p.createdAt.toISOString(),
    gender: p.gender,
    brand: p.brand,
    image_url: p.imageUrl,
    image_index: p.imageIndex,
    featured: p.featured,
    visibility: p.visibility,
    archived: p.archived,
    product_variants: p.variants,
    name_ar: p.nameAr,
    description_ar: p.descriptionAr,
    color_mode: p.colorMode,
    product_colors: p.colorDetails.map((c) => ({
      name: c.name,
      name_ar: c.nameAr,
      hex: c.hex,
      images: c.images,
      available: c.available,
      position: c.position,
    })),
  }));
  // Cursor pages stay stable when other products are inserted/deleted between reads.
  // Retain the catalog's original newest/date ordering after assembling the bounded set.
  rows.sort(
    (a, b) =>
      Date.parse(b.created_at) - Date.parse(a.created_at) ||
      String(a.id).localeCompare(String(b.id)),
  );
  return {
    enabled: true,
    products: rows.map((p) => {
      const variants = (
        p.product_variants as {
          size: string;
          color: string;
          stock: number;
          active: boolean;
        }[]
      ).filter((v) => v.active);
      const variantColors = [...new Set(variants.map((v) => v.color))];
      const allSizes = sortSizes([...new Set(variants.map((v) => v.size))]);
      // Online orders need stock on the shelf, so a size with none left shows as unavailable.
      const inStock = variants.filter((v) => v.stock > 0);
      // A color's own sizes are its in-stock variants; listed only when it lacks some sizes.
      const sizesOf = (color: string) => {
        const own = new Set(
          inStock.filter((v) => v.color === color).map((v) => v.size),
        );
        return own.size < allSizes.length
          ? allSizes.filter((s) => own.has(s))
          : undefined;
      };
      const colorInStock = (color: string) =>
        inStock.some((v) => v.color === color);
      // Color details, in the shop's order, only for colors that still have sellable variants.
      const colorVariants: ProductColor[] = (
        (p.product_colors || []) as StoredColor[]
      )
        .filter((c) => variantColors.includes(c.name))
        .sort((a, b) => a.position - b.position)
        .map((c) => ({
          name: c.name,
          nameAr: c.name_ar,
          hex: c.hex,
          images: storedImages(c.images),
          available: c.available && colorInStock(c.name),
          sizes: sizesOf(c.name),
        }));
      const detailed = (p.product_colors || []).length > 0;
      // Even legacy products need a per-color stock intersection. Missing owner details
      // use their existing cover photo and swatch; no color/size combination is invented.
      for (const name of variantColors.filter(
        (name) => !colorVariants.some((c) => c.name === name),
      ))
        colorVariants.push({
          name,
          nameAr: "",
          hex: colorHex[name] || "#b7b7b7",
          images: p.image_url ? [{ url: p.image_url }] : [],
          available: !detailed && colorInStock(name),
          sizes: sizesOf(name),
        });
      const colors = detailed
        ? [
            ...colorVariants.map((c) => c.name),
            ...variantColors.filter(
              (c) => !colorVariants.some((v) => v.name === c),
            ),
          ]
        : variantColors;
      return {
        id: p.slug as string,
        name: p.name as string,
        description: p.description as string,
        price:
          finalPrice(p.online_price_cents, {
            discountType: p.discount_type,
            discountValue: p.discount_value,
          }) / 100,
        originalPrice: p.discount_type
          ? (p.online_price_cents as number) / 100
          : undefined,
        category: p.category as Category,
        gender: p.gender as "Boys" | "Girls" | "Unisex",
        condition: (p.condition === "like-new" ? "like-new" : "new") as
          "new" | "like-new",
        createdAt: p.created_at as string,
        productType: p.category as string,
        image: p.image_index as number,
        imageUrl:
          (detailed ? colorVariants[0]?.images[0]?.url : undefined) ||
          p.image_url ||
          null,
        // A product with color details is sellable while at least one color is available.
        available: colorVariants.some((c) => c.available),
        sizes: allSizes,
        colors,
        model: "set" as const,
        isNew: p.featured as boolean,
        brand: p.brand as string,
        nameAr: (p.name_ar as string | undefined) || undefined,
        descriptionAr: (p.description_ar as string | undefined) || undefined,
        colorMode: detailed
          ? (p.color_mode as ColorMode)
          : colorVariants.length === 1
            ? ("single" as const)
            : ("multiple" as const),
        colorVariants,
        // Capped at 10 so the public catalog never shows the shop's full stock counts.
        stock: Object.fromEntries(variants.map((v) => [`${v.color}::${v.size}`, Math.max(0, Math.min(10, v.stock))])),
      };
    }),
  };
}

type StorefrontCatalog = Awaited<ReturnType<typeof loadStorefrontCatalog>>;
let catalogCache: { revision: string; at: number; value: StorefrontCatalog } | null = null;
export function clearCatalogCache() {
  catalogCache = null;
  getRequestScope().resources.delete("catalog");
}
async function currentCatalog(): Promise<StorefrontCatalog> {
  // Triggers in d1/migrations bump this marker whenever products, variants or colors change.
  const [revision] = await db.$queryRaw<{ updated_at: string }[]>`SELECT updated_at FROM catalog_revision WHERE id = 1`;
  const key = revision ? String(revision.updated_at) : null;
  if (key && catalogCache?.revision === key && Date.now() - catalogCache.at < 60000) return catalogCache.value;
  const value = await loadStorefrontCatalog();
  // Completed public data is safe to reuse. Never retain an in-flight fetch or pool.
  if (key) catalogCache = { revision: key, at: Date.now(), value };
  return value;
}
// Share only within one request. Pending fetches cannot cross Worker invocations.
export async function storefrontCatalog(): Promise<StorefrontCatalog> {
  const resources = getRequestScope().resources;
  let pending = resources.get("catalog") as Promise<StorefrontCatalog> | undefined;
  if (!pending) {
    pending = currentCatalog();
    resources.set("catalog", pending);
  }
  return pending;
}
