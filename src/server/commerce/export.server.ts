import { Prisma } from "#prisma";
import { adminHeaders } from "../admin-auth.server";
import { campaignAudience } from "./operations.server";
import { commerceSnapshot } from "./queries.server";
import { db } from "./db.server";
import { dateRange } from "./rules";
const dollar = (n: number) => (n / 100).toFixed(2);
function cell(value: unknown) {
  const text = String(value ?? "");
  const safe = /^[\s]*[=+@-]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}
async function* rows(kind: string, url: URL): AsyncGenerator<unknown[]> {
  const from = url.searchParams.get("from") || undefined,
    to = url.searchParams.get("to") || undefined;
  const range = dateRange(from, to);
  let cursor: string | undefined;
  const page = () => ({
    take: 500,
    orderBy: { id: "asc" as const },
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });
  if (kind === "products" || kind === "inventory") {
    yield kind === "products"
      ? [
          "Product",
          "Slug",
          "Category",
          "Gender",
          "Condition",
          "In-store USD",
          "Online USD",
          "Cost USD",
          "Published",
          "Sample",
        ]
      : [
          "Product",
          "Size",
          "Color",
          "SKU",
          "Barcode",
          "Available units",
          "Avg cost USD",
          "Value USD",
          "Threshold",
          "Reorder suggestion",
        ];
    for (;;) {
      const batch = await db.product.findMany({
        ...page(),
        include: { variants: { where: { active: true } } },
      });
      if (!batch.length) break;
      for (const p of batch)
        if (kind === "products")
          yield [
            p.name,
            p.slug,
            p.category,
            p.gender,
            p.condition,
            dollar(p.price),
            dollar(p.onlinePrice),
            dollar(p.cost),
            p.published,
            p.demo,
          ];
        else
          for (const v of p.variants)
            yield [
              p.name,
              v.size,
              v.color,
              v.sku,
              v.barcode,
              v.stock,
              dollar(v.averageCost),
              dollar(v.stock * v.averageCost),
              p.threshold,
              Math.max(0, p.threshold * 2 - v.stock),
            ];
      cursor = batch.at(-1)!.id;
      if (batch.length < 500) break;
    }
  } else if (kind === "orders") {
    yield [
      "Order",
      "Date",
      "Channel",
      "Customer",
      "Status",
      "Total USD",
      "Returned USD",
      "Sample",
    ];
    for (;;) {
      const batch = await db.order.findMany({
        ...page(),
        where: { createdAt: range },
        include: { returns: { select: { amount: true } } },
      });
      if (!batch.length) break;
      for (const o of batch)
        yield [
          `BG-${o.number}`,
          o.createdAt.toISOString(),
          o.channel,
          o.customerName,
          o.status,
          dollar(o.total),
          dollar(o.returns.reduce((s, r) => s + r.amount, 0)),
          o.demo,
        ];
      cursor = batch.at(-1)!.id;
      if (batch.length < 500) break;
    }
  } else if (kind === "journal") {
    yield ["Date", "Reference", "Memo", "Account", "Debit USD", "Credit USD"];
    for (;;) {
      const batch = await db.journal.findMany({
        ...page(),
        where: { date: range },
        include: { lines: { include: { account: true } } },
      });
      if (!batch.length) break;
      for (const j of batch)
        for (const l of j.lines)
          yield [
            j.date.toISOString(),
            j.reference,
            j.memo,
            `${l.accountId} ${l.account.name}`,
            dollar(l.debit),
            dollar(l.credit),
          ];
      cursor = batch.at(-1)!.id;
      if (batch.length < 500) break;
    }
  } else if (kind === "customers") {
    yield [
      "Name",
      "Phone",
      "Email",
      "Address",
      "Tags",
      "Lifetime spend USD",
      "Points",
      "Credit USD",
    ];
    for (;;) {
      const batch = await db.customer.findMany({ ...page() });
      if (!batch.length) break;
      const totals = await db.$queryRaw<{ id: string; value: bigint }[]>(
        Prisma.sql`SELECT o.customer_id AS id,SUM(o.total_cents::bigint-COALESCE(r.amount,0))::bigint AS value FROM public.orders o LEFT JOIN (SELECT order_id,SUM(amount_cents)::bigint AS amount FROM public.returns GROUP BY order_id) r ON r.order_id=o.id WHERE o.status<>'cancelled' AND o.customer_id IN (${Prisma.join(batch.map((c) => c.id))}) GROUP BY o.customer_id`,
      );
      const spend = new Map(totals.map((t) => [t.id, Number(t.value)]));
      for (const c of batch)
        yield [
          c.name,
          c.phone,
          c.email,
          c.address,
          c.tags.join("; "),
          dollar(spend.get(c.id) || 0),
          c.points,
          dollar(c.credit),
        ];
      cursor = batch.at(-1)!.id;
      if (batch.length < 500) break;
    }
  } else if (kind === "campaign") {
    yield ["Name", "Phone", "Email", "Tags"];
    for (const c of await campaignAudience(
      url.searchParams.get("segment") || "all",
    ))
      yield [c.name, c.phone, c.email, c.tags.join("; ")];
  } else {
    const data = await commerceSnapshot(from, to, { section: "reports" }),
      r = data.report;
    yield ["Report", "From", "Through", "Metric", "USD / Count"];
    for (const [label, value] of [
      ["Net income", r.income],
      ["COGS", r.cogs],
      ["Operating expenses", r.expense],
      ["Profit", r.profit],
    ] as const)
      yield ["P&L", r.from, r.to, label, dollar(value)];
    yield ["Channels", r.from, r.to, "POS", dollar(r.pos)];
    yield ["Channels", r.from, r.to, "Online", dollar(r.online)];
    yield ["Tax", r.from, r.to, "Tax collected", dollar(r.tax)];
    yield [
      "Cash flow",
      r.from,
      r.to,
      "Cash / Whish net movement",
      dollar(r.cashFlow),
    ];
    yield [
      "Valuation",
      "Current",
      "Current",
      "Inventory",
      dollar(r.inventoryValue),
    ];
    for (const p of r.topProducts)
      yield ["Top 50 product sales", r.from, r.to, p.name, dollar(p.total)];
    for (const c of r.categories)
      yield ["Category sales", r.from, r.to, c.name, dollar(c.total)];
    for (const s of r.series)
      yield [
        "Daily sales",
        s.date,
        s.date,
        "Combined",
        dollar(s.pos + s.online),
      ];
  }
}
export async function commerceExport(url: URL) {
  const kind = url.searchParams.get("kind") || "reports";
  if (
    ![
      "products",
      "inventory",
      "orders",
      "journal",
      "customers",
      "campaign",
      "reports",
    ].includes(kind)
  )
    return new Response("Export not found", {
      status: 404,
      headers: adminHeaders,
    });
  dateRange(
    url.searchParams.get("from") || undefined,
    url.searchParams.get("to") || undefined,
  );
  const iterator = rows(kind, url);
  const encoder = new TextEncoder();
  let first = true;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const row = await iterator.next();
        if (row.done) {
          controller.close();
          return;
        }
        controller.enqueue(
          encoder.encode(
            (first ? "\uFEFF" : "") + row.value.map(cell).join(",") + "\r\n",
          ),
        );
        first = false;
      } catch (error) {
        controller.error(error);
        await iterator.return(undefined);
      }
    },
    async cancel() {
      await iterator.return(undefined);
    },
  });
  return new Response(stream, {
    headers: {
      ...adminHeaders,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="boys-girlz-${kind}.csv"`,
    },
  });
}
