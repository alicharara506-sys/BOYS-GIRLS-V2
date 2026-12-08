import { z } from "zod";
import { db } from "./db.server";
import { cents, CommerceError, requiredText, text, saleSchema } from "./rules";
import { quoteOwnerSale, placeOwnerSale } from "./adapters.server";
import {
  atomic,
  createSale,
  returnItems,
  sell,
  settings,
  updateOnlineOrder,
} from "./sales.server";
import { cashEvent, journal, paymentAccount } from "./ledger.server";
import { checkVariantCodes } from "./variantCodes.server";
import { normalizeHex, validateColors } from "../../domain/productColors";
import {
  checkMenu,
  parseMenu,
  RESERVED_SLUGS,
  slugify,
} from "../../domain/menu";

const id = requiredText;
const variantCode = z.string().trim().regex(/^[A-Za-z0-9_-]{2,60}$/,
  "Use 2–60 letters, digits, hyphens or underscores for each identifier.");

export const stockGridInput = z.object({
  productId: id,
  counts: z
    .array(
      z.object({
        variantId: id,
        onHand: z.coerce.number().int().min(0).max(100000),
        expectedStock: z.coerce.number().int().min(-100000).max(100000),
      }),
    )
    .min(1)
    .max(600)
    .refine(
      (counts) =>
        new Set(counts.map((c) => c.variantId)).size === counts.length,
      "Choose each stock variant only once.",
    ),
  reason: z.enum(["opening stock", "correction"]),
});

export async function saveStockCounts(
  tx: Parameters<typeof returnItems>[0],
  raw: unknown,
) {
  const input = stockGridInput.parse(raw);
  const variants = await tx.variant.findMany({
    where: { productId: input.productId },
  });
  const byId = new Map(variants.map((variant) => [variant.id, variant]));
  // Check the complete batch before writing a single adjustment.
  for (const count of input.counts) {
    const variant = byId.get(count.variantId);
    if (!variant)
      throw new CommerceError(
        "A size or color doesn't belong to this product.",
      );
    if (variant.stock !== count.expectedStock)
      throw new CommerceError(
        "Stock changed since this count was opened. Review the latest stock before saving.",
        409,
      );
  }
  let changed = 0;
  for (const { variantId, onHand } of input.counts) {
    const difference = onHand - byId.get(variantId)!.stock;
    if (!difference) continue;
    const note =
      input.reason === "opening stock"
        ? "Opening stock (stock grid)"
        : "Stock count (stock grid)";
    await adjustStock(tx, variantId, difference, input.reason, note);
    changed++;
  }
  return { id: input.productId, changed };
}
const productInput = z.object({
  id: text.optional(),
  name: requiredText.max(150),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  description: text,
  category: requiredText,
  condition: z.enum(["new", "like-new"]).optional(),
  shopId: requiredText,
  categoryId: requiredText,
  visibility: z.enum(["website_and_pos", "pos_only"]),
  discountType: z.enum(["percentage", "amount"]).nullable().optional(),
  discountValue: cents.default(0),
  gender: z.enum(["Boys", "Girls", "Unisex"]),
  brand: requiredText,
  season: requiredText,
  imageUrl: z
    .string()
    .max(1000)
    .refine(
      (v) =>
        !v ||
        /^\/assets\/[a-zA-Z0-9_./-]+$/.test(v) ||
        /^\/media\/[a-f0-9-]+\.(png|jpg|gif|webp)$/.test(v) ||
        /^https:\/\//.test(v),
      "Use an HTTPS image or a local upload.",
    ),
  imageIndex: z.coerce.number().int().min(0).max(11).default(0),
  price: cents,
  onlinePrice: cents,
  cost: cents,
  threshold: z.coerce.number().int().min(0).max(10000),
  published: z.boolean().optional(),
  featured: z.boolean(),

  sizes: z.array(requiredText.max(40)).min(1).max(30),
  colors: z.array(requiredText.max(40)).min(1).max(20),
  // Optional: older forms (the full product editor) don't send these and leave them unchanged.
  nameAr: text.max(150).optional(),
  descriptionAr: text.optional(),
  colorMode: z.enum(["single", "multiple"]).optional(),
  // Per-color swatch, photos and availability from the Add Product modal. When sent, these
  // define the product's colors and replace `colors`.
  colorDetails: z
    .array(
      z.object({
        name: requiredText.max(40),
        nameAr: text.max(40).default(""),
        hex: z.string().transform(normalizeHex),
        images: z
          .array(
            z.object({
              url: z.string().max(1000),
              file: z.string().max(80).optional(),
            }),
          )
          .max(12),
        available: z.boolean(),
        // The sizes this color comes in; empty or missing means every size of the product.
        sizes: z.array(requiredText.max(40)).max(30).optional(),
      }),
    )
    .max(20)
    .optional(),
});
export async function saveCommerceProduct(raw: unknown) {
  const input = productInput.parse(raw);
  return atomic(async (tx) => {
    const prior = input.id
      ? await tx.product.findUnique({
          where: { id: input.id },
          include: { variants: true },
        })
      : null;
    if (input.id && !prior) throw new CommerceError("Product not found.");
    if (prior && input.slug !== prior.slug)
      throw new CommerceError("The product URL cannot change after creation.");
    const { id: productId, sizes, colorDetails, ...rest } = input;
    const { colors: listedColors, ...data } = rest;
    if (colorDetails) {
      const issues = validateColors(
        input.colorMode || "multiple",
        colorDetails,
        sizes,
      );
      if (issues.length) throw new CommerceError(issues[0].message);
      // The first color's cover is also the product's main photo, for screens that show one.
      data.imageUrl = colorDetails[0].images[0]?.url || data.imageUrl;
    }
    const colors = colorDetails
      ? colorDetails.map((c) => c.name.trim())
      : listedColors;
    if (input.discountType === "percentage" && input.discountValue > 100)
      throw new CommerceError("Percentage must be between 0 and 100.");
    if (
      !(await tx.category.findFirst({
        where: { id: input.categoryId, shopId: input.shopId },
      }))
    )
      throw new CommerceError("Choose a category belonging to this shop.");
    data.published = input.visibility === "website_and_pos";
    if (
      new Set(sizes).size !== sizes.length ||
      new Set(colors).size !== colors.length
    )
      throw new CommerceError("Sizes and colors cannot contain duplicates.");
    // Which sizes each color comes in. The modal sends them per color. Forms that don't (the
    // full editor) keep a color's existing size set if it had fewer than all sizes, so saving
    // there never silently adds sizes a color doesn't come in; other colors get every size.
    const priorSizes = [
      ...new Set(
        prior?.variants.filter((v) => v.active).map((v) => v.size) || [],
      ),
    ];
    const sizesFor = (color: string) => {
      const own = colorDetails?.find((c) => c.name.trim() === color)?.sizes;
      if (own?.length) return sizes.filter((s) => own.includes(s));
      const had =
        prior?.variants
          .filter((v) => v.active && v.color === color)
          .map((v) => v.size) || [];
      const restricted =
        had.length > 0 && priorSizes.some((s) => !had.includes(s));
      return restricted ? sizes.filter((s) => had.includes(s)) : sizes;
    };
    const plan = colors.map((color) => ({ color, sizes: sizesFor(color) }));
    const empty = plan.find((p) => !p.sizes.length);
    if (empty)
      throw new CommerceError(
        `${empty.color} has no sizes left. Give it at least one size.`,
      );
    const combos = new Set(
      plan.flatMap((p) => p.sizes.map((s) => `${s}\u0000${p.color}`)),
    );
    const removed =
      prior?.variants.filter(
        (v) => v.active && !combos.has(`${v.size}\u0000${v.color}`),
      ) || [];
    if (removed.some((v) => v.stock !== 0))
      throw new CommerceError(
        "Zero the stock before removing a size or color.",
      );
    if (
      removed.length &&
      (await tx.orderLine.count({
        where: {
          variantId: { in: removed.map((v) => v.id) },
          order: { status: { in: ["pending", "paid", "packed", "shipped"] } },
        },
      }))
    )
      throw new CommerceError("An open order uses a variant you are removing.");
    const product = productId
      ? await tx.product.update({ where: { id: productId }, data })
      : await tx.product.create({ data });
    await tx.variant.updateMany({
      where: { productId: product.id },
      data: { active: false },
    });
    const existingIds: string[] = [];
    const additions: {
      productId: string;
      size: string;
      color: string;
      sku: string;
      barcode: string;
      averageCost: number;
    }[] = [];
    for (const { color, sizes: colorSizes } of plan)
      for (const size of colorSizes) {
        const old = prior?.variants.find(
          (v) => v.size === size && v.color === color,
        );
        if (old) existingIds.push(old.id);
        else {
          const code = `BG${crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`;
          additions.push({
            productId: product.id,
            size,
            color,
            sku: code,
            barcode: code,
            averageCost: input.cost,
          });
        }
      }
    if (existingIds.length)
      await tx.variant.updateMany({
        where: { id: { in: existingIds } },
        data: { active: true },
      });
    // Sizes and colors that have no stock and no cost yet take the product's cost, so stock added
    // later is valued and its sales carry a cost. Variants with stock keep their weighted average.
    if (input.cost > 0)
      await tx.variant.updateMany({
        where: { productId: product.id, stock: 0, averageCost: 0 },
        data: { averageCost: input.cost },
      });
    if (additions.length) {
      await checkVariantCodes(tx, additions.map((variant) => variant.barcode));
      await tx.variant.createMany({ data: additions });
    }
    // Color details follow the product's colors: rows for removed colors go, and the modal's
    // details (swatch, photos, availability, order) are written when it sends them.
    await tx.productColor.deleteMany({
      where: { productId: product.id, name: { notIn: colors } },
    });
    if (colorDetails)
      for (const [position, color] of colorDetails.entries()) {
        const fields = {
          nameAr: color.nameAr.trim(),
          hex: color.hex,
          images: color.images.map(({ url, file }) =>
            file ? { url, file } : { url },
          ),
          available: color.available,
          position,
        };
        await tx.productColor.upsert({
          where: {
            productId_name: { productId: product.id, name: color.name.trim() },
          },
          create: { productId: product.id, name: color.name.trim(), ...fields },
          update: fields,
        });
      }
    return product;
  });
}

const customerInput = z.object({
  id: text.optional(),
  name: requiredText.max(150),
  phone: z
    .string()
    .trim()
    .max(30)
    .transform((v) => v.replace(/[\s().-]/g, ""))
    .pipe(z.string().regex(/^\+?\d{6,15}$/, "Use a valid phone number.")),
  email: z.union([z.email(), z.literal("")]),
  address: text,
  tags: z.array(text).max(20),
  consentWhatsapp: z.boolean().default(false),
  children: z
    .array(
      z.object({
        name: requiredText,
        birthdate: z.iso.date(),
        gender: z.enum(["Boys", "Girls", "Unisex"]),
        size: requiredText,
      }),
    )
    .max(20),
});
export async function saveCustomer(raw: unknown) {
  const input = customerInput.parse(raw);
  return atomic(async (tx) => {
    const { id: customerId, children, ...data } = input;
    if (children.some((c) => new Date(c.birthdate) > new Date()))
      throw new CommerceError("A child's birthdate cannot be in the future.");
    const customer = customerId
      ? await tx.customer.update({ where: { id: customerId }, data })
      : await tx.customer.create({ data });
    await tx.child.deleteMany({ where: { customerId: customer.id } });
    await tx.child.createMany({
      data: children.map((c) => ({
        ...c,
        birthdate: new Date(c.birthdate),
        customerId: customer.id,
      })),
    });
    return customer;
  });
}

// Changes one variant's stock by a signed amount, with a stock movement and the matching
// inventory journal entry (opening stock against equity, other changes against shrinkage).
async function adjustStock(
  tx: Parameters<Parameters<typeof atomic>[0]>[0],
  variantId: string,
  quantity: number,
  reason: "damage" | "theft" | "correction" | "opening stock",
  note: string,
) {
  const variant = await tx.variant.findUnique({ where: { id: variantId } });
  if (!variant) throw new CommerceError("Variant not found.");
  await tx.variant.update({
    where: { id: variant.id },
    data: { stock: { increment: quantity } },
  });
  const movement = await tx.stockMovement.create({
    data: { variantId: variant.id, quantity, reason, reference: note },
  });
  const value = Math.abs(quantity) * variant.averageCost;
  await journal(tx, `adjust:${movement.id}`, note, [
    {
      accountId: "1200",
      debit: quantity > 0 ? value : 0,
      credit: quantity < 0 ? value : 0,
    },
    {
      accountId: reason === "opening stock" ? "3000" : "5010",
      debit: quantity < 0 ? value : 0,
      credit: quantity > 0 ? value : 0,
    },
  ]);
  return movement;
}
export async function runCommand(intent: string, raw: unknown) {
  if (intent === "sale-quote")
    return { quote: await atomic((tx) => quoteOwnerSale(tx, saleSchema.parse(raw))) };
  if (intent === "sale") {
    const input = saleSchema.parse(raw);
    if (input.channel === "online") {
      const { quoteToken } = z.object({ quoteToken: z.string().max(128).optional() }).parse(raw);
      return atomic((tx) => placeOwnerSale(tx, input, quoteToken));
    }
    return createSale(input);
  }
  if (intent === "product") return saveCommerceProduct(raw);
  if (intent === "customer") return saveCustomer(raw);
  if (intent === "variant-identifiers") {
    const input = z.object({ id, sku: variantCode, barcode: variantCode }).parse(raw);
    return atomic(async (tx) => {
      await checkVariantCodes(tx, [input.sku, input.barcode], input.id);
      return tx.variant.update({
        where: { id: input.id },
        data: { sku: input.sku, barcode: input.barcode },
      });
    });
  }
  if (intent === "archive") {
    const input = z.object({ id, archived: z.boolean() }).parse(raw);
    return db.product.update({
      where: { id: input.id },
      data: { archived: input.archived, published: false },
    });
  }
  if (intent === "adjust-stock") {
    const input = z
      .object({
        variantId: id,
        quantity: z.coerce
          .number()
          .int()
          .min(-100000)
          .max(100000)
          .refine((v) => v !== 0),
        reason: z.enum(["damage", "theft", "correction", "opening stock"]),
        note: requiredText,
      })
      .parse(raw);
    return atomic((tx) =>
      adjustStock(
        tx,
        input.variantId,
        input.quantity,
        input.reason,
        input.note,
      ),
    );
  }
  // The quick stock grid: the counts for many sizes × colors of one product, saved together.
  // Each count is the new total on hand; only the differences are recorded, each as its own
  // stock movement and journal entry, exactly as single adjustments are.
  if (intent === "stock-grid") {
    const input = stockGridInput.parse(raw);
    return atomic((tx) => saveStockCounts(tx, input));
  }
  if (intent === "park") {
    const input = z
      .object({
        name: requiredText,
        payload: z.record(z.string(), z.unknown()),
      })
      .parse(raw);
    return db.parkedSale.create({
      data: {
        name: input.name,
        payload: JSON.parse(JSON.stringify(input.payload)),
      },
    });
  }
  if (intent === "remove-parked") {
    const input = z.object({ id }).parse(raw);
    return db.parkedSale.delete({ where: { id: input.id } });
  }
  if (intent === "order-status") {
    const input = z
      .object({
        id,
        status: z.enum([
          "pending",
          "paid",
          "packed",
          "shipped",
          "delivered",
          "cancelled",
        ]),
        tracking: text,
        carrier: text,
        method: z.enum(["cash", "whish"]),
      })
      .parse(raw);
    return updateOnlineOrder(
      input.id,
      input.status,
      input.tracking,
      input.carrier,
      input.method,
    );
  }
  if (intent === "return" || intent === "exchange") {
    const input = z
      .object({
        requestKey: z.string().min(8).max(150).optional(),
        orderId: id,
        items: z
          .array(
            z.object({
              lineId: id,
              quantity: z.coerce.number().int().min(1),
              restock: z.boolean(),
            }),
          )
          .min(1),
        method: z.enum(["cash", "whish", "credit"]),
        reason: requiredText,
        replacement: z.unknown().optional(),
      })
      .parse(raw);
    return atomic(async (tx) => {
      const result = await returnItems(tx, input);
      if (intent === "exchange") {
        if (input.method !== "credit" || !input.replacement)
          throw new CommerceError(
            "An exchange returns items to store credit, then uses it for the replacement sale.",
          );
        return {
          returned: result,
          order: await sell(tx, {
            ...(input.replacement as Parameters<typeof sell>[1]),
            requestKey: `exchange:${result.id}`,
          }),
        };
      }
      return result;
    });
  }
  if (intent === "open-drawer") {
    const input = z.object({ opening: cents }).parse(raw);
    return atomic(async (tx) => {
      if (await tx.drawer.findFirst({ where: { closedAt: null } }))
        throw new CommerceError("A cash session is already open.");
      // Opening float is a drawer allocation of existing cash, not new revenue or equity.
      return tx.drawer.create({ data: { opening: input.opening } });
    });
  }
  if (intent === "close-drawer") {
    const input = z.object({ id, counted: cents, note: text }).parse(raw);
    return atomic(async (tx) => {
      const drawer = await tx.drawer.findUnique({
        where: { id: input.id },
        include: { payments: true, cashEvents: true },
      });
      if (!drawer || drawer.closedAt)
        throw new CommerceError("This cash session is already closed.");
      const expected =
        drawer.opening +
        drawer.payments.reduce((s, p) => s + p.amount, 0) +
        drawer.cashEvents.reduce((s, p) => s + p.amount, 0);
      const variance = input.counted - expected;
      await journal(tx, `drawer:${drawer.id}`, "Cash drawer variance", [
        {
          accountId: "1000",
          debit: Math.max(variance, 0),
          credit: Math.max(-variance, 0),
        },
        {
          accountId: "5200",
          debit: Math.max(-variance, 0),
          credit: Math.max(variance, 0),
        },
      ]);
      return tx.drawer.update({
        where: { id: drawer.id },
        data: {
          closedAt: new Date(),
          counted: input.counted,
          expected,
          variance,
          note: input.note,
        },
      });
    });
  }
  if (intent === "supplier") {
    const input = z
      .object({
        id: text.optional(),
        name: requiredText,
        phone: text,
        email: z.union([z.email(), z.literal("")]),
        address: text,
      })
      .parse(raw);
    const { id: supplierId, ...data } = input;
    return supplierId
      ? db.supplier.update({ where: { id: supplierId }, data })
      : db.supplier.create({ data });
  }
  if (intent === "purchase") {
    const input = z
      .object({
        supplierId: id,
        invoiceNumber: requiredText,
        dueDate: z.iso.date(),
        items: z
          .array(
            z.object({
              variantId: id,
              quantity: z.coerce.number().int().min(1).max(100000),
              cost: cents,
            }),
          )
          .min(1)
          .max(200),
      })
      .parse(raw);
    if (
      new Set(input.items.map((i) => i.variantId)).size !== input.items.length
    )
      throw new CommerceError("Combine duplicate purchase lines.");
    // SQLite numbers only primary keys; take the next number under the shop lock.
    return atomic(async (tx) => {
      const latest = await tx.purchase.findFirst({ orderBy: { number: "desc" }, select: { number: true } });
      return tx.purchase.create({
      data: {
        number: (latest?.number ?? 0) + 1,
        supplierId: input.supplierId,
        invoiceNumber: input.invoiceNumber,
        dueDate: new Date(input.dueDate),
        total: input.items.reduce((s, i) => s + i.cost * i.quantity, 0),
        items: { create: input.items },
      },
      });
    });
  }
  if (intent === "receive-purchase") {
    const input = z.object({ id }).parse(raw);
    return atomic(async (tx) => {
      const purchase = await tx.purchase.findUnique({
        where: { id: input.id },
        include: { items: { include: { variant: true } } },
      });
      if (!purchase || purchase.status !== "ordered")
        throw new CommerceError("This purchase is not awaiting receipt.");
      for (const item of purchase.items) {
        const averageCost =
          item.variant.stock <= 0
            ? item.cost
            : Math.round(
                (item.variant.stock * item.variant.averageCost +
                  item.quantity * item.cost) /
                  (item.variant.stock + item.quantity),
              );
        await tx.variant.update({
          where: { id: item.variantId },
          data: { stock: { increment: item.quantity }, averageCost },
        });
        await tx.stockMovement.create({
          data: {
            variantId: item.variantId,
            quantity: item.quantity,
            reason: "Purchase received",
            reference: purchase.id,
          },
        });
      }
      await journal(
        tx,
        `purchase:${purchase.id}`,
        `Supplier invoice ${purchase.invoiceNumber}`,
        [
          { accountId: "1200", debit: purchase.total },
          { accountId: "2000", credit: purchase.total },
        ],
      );
      return tx.purchase.update({
        where: { id: purchase.id },
        data: { status: "received", receivedAt: new Date() },
      });
    });
  }
  if (intent === "pay-supplier") {
    const input = z
      .object({
        id,
        amount: cents.refine((v) => v > 0),
        method: z.enum(["cash", "whish"]),
        reference: text,
      })
      .parse(raw);
    return atomic(async (tx) => {
      const purchase = await tx.purchase.findUnique({
        where: { id: input.id },
      });
      if (
        !purchase ||
        purchase.status !== "received" ||
        input.amount > purchase.total - purchase.paid
      )
        throw new CommerceError(
          "Payment exceeds the received invoice balance.",
        );
      if (input.method === "cash")
        await cashEvent(
          tx,
          -input.amount,
          `Supplier invoice ${purchase.invoiceNumber}`,
        );
      const payment = await tx.supplierPayment.create({
        data: {
          purchaseId: purchase.id,
          amount: input.amount,
          method: input.method,
          reference: input.reference,
        },
      });
      await journal(
        tx,
        `supplier-payment:${payment.id}`,
        `Pay ${purchase.invoiceNumber}`,
        [
          { accountId: "2000", debit: input.amount },
          { accountId: paymentAccount(input.method), credit: input.amount },
        ],
      );
      return tx.purchase.update({
        where: { id: purchase.id },
        data: { paid: { increment: input.amount } },
      });
    });
  }
  if (intent === "expense") {
    const input = z
      .object({
        category: z.enum([
          "Rent",
          "Salaries",
          "Utilities",
          "Marketing",
          "Supplies",
          "Other",
        ]),
        amount: cents.refine((v) => v > 0),
        method: z.enum(["cash", "whish"]),
        note: requiredText,
        date: z.iso.date(),
      })
      .parse(raw);
    return atomic(async (tx) => {
      const expense = await tx.expense.create({
        data: { ...input, date: new Date(input.date) },
      });
      if (input.method === "cash")
        await cashEvent(tx, -input.amount, input.note);
      const code = {
        Rent: "5100",
        Salaries: "5110",
        Utilities: "5120",
        Marketing: "5130",
        Supplies: "5140",
        Other: "5190",
      }[input.category];
      await journal(
        tx,
        `expense:${expense.id}`,
        input.note,
        [
          { accountId: code, debit: input.amount },
          { accountId: paymentAccount(input.method), credit: input.amount },
        ],
        new Date(input.date),
      );
      return expense;
    });
  }
  if (intent === "gift") {
    const input = z
      .object({
        amount: cents.refine((v) => v > 0),
        method: z.enum(["cash", "whish"]),
      })
      .parse(raw);
    return atomic(async (tx) => {
      const gift = await tx.giftCard.create({
        data: {
          code: `BG-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
          issued: input.amount,
          balance: input.amount,
        },
      });
      if (input.method === "cash")
        await cashEvent(tx, input.amount, `Gift card ${gift.code}`, true);
      await journal(tx, `gift:${gift.id}`, `Issue ${gift.code}`, [
        { accountId: paymentAccount(input.method), debit: input.amount },
        { accountId: "2210", credit: input.amount },
      ]);
      return gift;
    });
  }
  if (intent === "credit") {
    const input = z
      .object({
        customerId: id,
        amount: cents.refine((v) => v > 0),
        reason: requiredText,
      })
      .parse(raw);
    return atomic(async (tx) => {
      const entry = await tx.loyaltyEntry.create({
        data: {
          customerId: input.customerId,
          credit: input.amount,
          points: 0,
          reason: input.reason,
        },
      });
      await tx.customer.update({
        where: { id: input.customerId },
        data: { credit: { increment: input.amount } },
      });
      await journal(tx, `credit:${entry.id}`, input.reason, [
        { accountId: "5130", debit: input.amount },
        { accountId: "2200", credit: input.amount },
      ]);
      return entry;
    });
  }
  if (intent === "promo") {
    const input = z
      .object({
        code: z
          .string()
          .trim()
          .toUpperCase()
          .regex(/^[A-Z0-9_-]{2,30}$/),
        kind: z.enum(["fixed", "percent"]),
        amount: cents,
        minimum: cents,
        active: z.boolean(),
        expiresAt: z.union([z.iso.date(), z.literal("")]),
        limit: cents,
      })
      .parse(raw);
    if (input.kind === "percent" && input.amount > 100)
      throw new CommerceError("Percentage must be 0–100.");
    const data = {
      ...input,
      expiresAt: input.expiresAt
        ? new Date(`${input.expiresAt}T23:59:59Z`)
        : null,
    };
    return db.promo.upsert({
      where: { code: input.code },
      update: data,
      create: data,
    });
  }
  if (intent === "settings") {
    const input = z
      .object({
        shipping: cents,
        freeShipping: cents,
        freeShippingEnabled: z.boolean().default(true),
        pointsPerDollar: z.coerce.number().int().min(0).max(100),
        pointValue: z.coerce.number().int().min(0).max(100),
        returnDays: z.coerce.number().int().min(0).max(365),
        shopName: requiredText,
        shopPhone: text,
        shopAddress: text,
        receiptFooter: text,
        demo: z.boolean(),
      })
      .parse(raw);
    const config = await settings();
    return db.setting.upsert({
      where: { key: "shop" },
      update: { value: { ...config, ...input } },
      create: { key: "shop", value: { ...config, ...input } },
    });
  }
  if (intent === "create-shop") {
    const input = z.object({ name: requiredText }).parse(raw);
    return db.shop.create({ data: input });
  }
  if (intent === "create-category") {
    const input = z.object({ name: requiredText, shopId: id }).parse(raw);
    const slug = slugify(input.name) || `category-${crypto.randomUUID().slice(0, 8)}`;
    if (
      RESERVED_SLUGS.has(slug) ||
      (await db.category.findFirst({ where: { slug } }))
    )
      throw new CommerceError(
        "A category with this name already exists. Choose another name.",
      );
    return db.category.create({ data: { ...input, slug } });
  }
  // Adds a product category, or renames and describes one (Menu & categories). Each category gets its
  // own page on the website at /category/<address>. Renaming updates the products filed under it.
  if (intent === "category-save") {
    const input = z
      .object({
        id: z.string().optional(),
        name: z.string().trim().min(1, "Give the category a name.").max(40),
        nameAr: z.string().trim().max(60).default(""),
        slug: z.string().trim().max(60).default(""),
        intro: z.string().trim().max(600).default(""),
        introAr: z.string().trim().max(600).default(""),
        addToMenu: z.boolean().default(false),
      })
      .parse(raw);
    const slug = slugify(input.slug || input.name);
    if (!slug)
      throw new CommerceError(
        "Type a web address for this category using English letters or numbers, for example baby-shoes.",
      );
    const existing = input.id
      ? await db.category.findUnique({ where: { id: input.id } })
      : null;
    if (input.id && !existing)
      throw new CommerceError(
        "This category no longer exists. Reload the page.",
      );
    if (RESERVED_SLUGS.has(slug) && existing?.slug !== slug)
      throw new CommerceError(
        `The address /category/${slug} belongs to a built-in section. Choose another.`,
      );
    const clash = await db.category.findFirst({
      where: {
        OR: [{ slug }, { name: input.name }],
        ...(existing ? { NOT: { id: existing.id } } : {}),
      },
    });
    if (clash)
      throw new CommerceError(
        clash.slug === slug
          ? `Another category already uses /category/${slug}.`
          : `A category called ${clash.name} already exists.`,
      );
    const data = {
      name: input.name,
      nameAr: input.nameAr,
      slug,
      intro: input.intro,
      introAr: input.introAr,
    };
    if (existing) {
      const [saved] = await db.$transaction([
        db.category.update({ where: { id: existing.id }, data }),
        db.product.updateMany({
          where: { categoryId: existing.id },
          data: { category: input.name },
        }),
      ]);
      return saved;
    }
    const shop = await db.shop.findFirst({ orderBy: { createdAt: "asc" } });
    if (!shop) throw new CommerceError("Create the shop first.");
    const created = await db.category.create({
      data: { ...data, shopId: shop.id },
    });
    // "Show it in the Shop menu": add it to the end of the saved menu (or of the default one).
    if (input.addToMenu) {
      const saved = await db.setting.findUnique({ where: { key: "menu" } });
      const categoryIds = (
        await db.category.findMany({ select: { id: true } })
      ).map((c) => c.id);
      const menu = parseMenu(saved?.value, categoryIds);
      const value = JSON.parse(
        JSON.stringify({
          ...menu,
          shop: [
            ...menu.shop,
            {
              kind: "category",
              target: created.id,
              label: "",
              labelAr: "",
              icon: "",
              color: "",
              visible: true,
            },
          ],
        }),
      );
      await db.setting.upsert({
        where: { key: "menu" },
        update: { value },
        create: { key: "menu", value },
      });
    }
    return created;
  }
  // Deletes an empty category and takes it out of the website menu.
  if (intent === "category-delete") {
    const input = z.object({ id }).parse(raw);
    const used = await db.product.count({ where: { categoryId: input.id } });
    if (used)
      throw new CommerceError(
        `${used} product${used === 1 ? " is" : "s are"} still in this category. Move ${used === 1 ? "it" : "them"} to another category first (Products → Edit).`,
      );
    await db.category.delete({ where: { id: input.id } });
    const saved = await db.setting.findUnique({ where: { key: "menu" } });
    const menu = saved?.value as
      | {
          shop?: { kind: string; target: string }[];
          top?: { kind: string; target: string }[];
        }
      | undefined;
    if (menu) {
      const keep = (list: { kind: string; target: string }[] = []) =>
        list.filter(
          (entry) => !(entry.kind === "category" && entry.target === input.id),
        );
      await db.setting.update({
        where: { key: "menu" },
        data: {
          value: { ...menu, shop: keep(menu.shop), top: keep(menu.top) },
        },
      });
    }
    return { id: input.id };
  }
  // Saves the website menu (Menu & categories). Sending { reset: true } goes back to the default menu.
  if (intent === "menu-save") {
    if (
      raw &&
      typeof raw === "object" &&
      (raw as { reset?: unknown }).reset === true
    ) {
      await db.setting.deleteMany({ where: { key: "menu" } });
      return { reset: true };
    }
    const categoryIds = (
      await db.category.findMany({ select: { id: true } })
    ).map((c) => c.id);
    const checked = checkMenu(raw, categoryIds);
    if (!checked.menu) {
      const issue = checked.issues[0];
      throw new CommerceError(
        `${issue.list === "shop" ? "Shop menu" : "Top links"}, item ${issue.index + 1}: ${issue.message}`,
      );
    }
    const value = JSON.parse(JSON.stringify(checked.menu));
    return db.setting.upsert({
      where: { key: "menu" },
      update: { value },
      create: { key: "menu", value },
    });
  }
  if (intent === "liability") {
    const input = z
      .object({
        id: text.optional(),
        creditor: requiredText,
        amount: cents,
        settled: cents,
        note: text,
      })
      .parse(raw);
    if (input.settled > input.amount)
      throw new CommerceError("Settled amount exceeds the liability.");
    const { id: recordId, ...data } = input;
    return recordId
      ? db.liability.update({ where: { id: recordId }, data })
      : db.liability.create({ data });
  }
  throw new CommerceError("Unknown action.");
}

export async function campaignAudience(segment: string) {
  const customers = await db.customer.findMany({
    include: { children: true, orders: { select: { createdAt: true } } },
  });
  const now = new Date();
  return customers.filter((c) => {
    if (segment === "all") return true;
    if (segment === "birthdays")
      return c.children.some(
        (k) => k.birthdate.getUTCMonth() === now.getUTCMonth(),
      );
    if (segment === "size-up")
      return (
        c.children.length > 0 &&
        (!c.orders.length ||
          +now - Math.max(...c.orders.map((o) => +o.createdAt)) > 90 * 86400000)
      );
    if (segment === "back-to-school")
      return c.children.some(
        (k) =>
          (+now - +k.birthdate) / 31557600000 >= 4 &&
          (+now - +k.birthdate) / 31557600000 <= 14,
      );
    return (c.tags as string[]).includes(segment);
  });
}
