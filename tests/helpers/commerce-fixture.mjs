/* global structuredClone */
// Isolated transaction fixture: actual commerce services run against this, never a live client.
export function commerceFixture({ price = 2000, stock = 5, cost = 300, colorAvailable = true } = {}) {
  let state = {
    product: { id: "p1", shopId: "shop1", slug: "romper", name: "Romper", category: "Boys", published: true,
      visibility: "website_and_pos", archived: false, price, onlinePrice: price, cost, discountValue: 0,
      colorDetails: [{ name: "Sage", available: colorAvailable }] },
    variant: { id: "v1", productId: "p1", size: "3-6M", color: "Sage", sku: "SKU1", active: true, stock, averageCost: cost },
    config: { shipping: 500, freeShipping: 9900, freeShippingEnabled: true, returnDays: 30 },
    promo: null, customer: null, orders: [], returns: [], journals: [], movements: [], calls: { customerWrites: 0, catalogReads: 0 },
  };
  const copy = (value) => structuredClone(value);
  const change = (record, data) => {
    for (const [key, value] of Object.entries(data)) {
      if (value && typeof value === "object" && "increment" in value) record[key] = (record[key] || 0) + value.increment;
      else if (value && typeof value === "object" && "decrement" in value) record[key] = (record[key] || 0) - value.decrement;
      else record[key] = value;
    }
    return copy(record);
  };
  const orderBy = (where) => state.orders.find((o) => where.id ? o.id === where.id : o.requestKey === where.requestKey);
  const tx = {
    setting: { findUnique: async () => ({ value: copy(state.config) }) },
    variant: {
      findMany: async ({ where }) => {
        state.calls.catalogReads++;
        return (!where.id || where.id.in.includes(state.variant.id)) && (!where.active || state.variant.active)
          ? [{ ...copy(state.variant), product: copy(state.product) }] : [];
      },
      findFirst: async ({ where }) => {
        state.calls.catalogReads++;
        return state.product.slug === where.product.slug && state.variant.size === where.size && state.variant.color === where.color ? copy(state.variant) : null;
      },
      findUnique: async () => copy(state.variant),
      findUniqueOrThrow: async () => copy(state.variant),
      update: async ({ data }) => change(state.variant, data),
      updateMany: async ({ where, data }) => {
        if (where.id !== state.variant.id || (where.stock && state.variant.stock < where.stock.gte)) return { count: 0 };
        change(state.variant, data); return { count: 1 };
      },
    },
    promo: {
      findUnique: async ({ where }) => state.promo?.code === where.code ? copy(state.promo) : null,
      update: async ({ data }) => change(state.promo, data),
    },
    customer: {
      upsert: async ({ create }) => { state.calls.customerWrites++; state.customer ||= { ...create, id: "customer1", points: 0, credit: 0 }; return copy(state.customer); },
      findUnique: async () => copy(state.customer),
      update: async ({ data }) => change(state.customer, data),
    },
    order: {
      findUnique: async ({ where }) => copy(orderBy(where) || null),
      findFirst: async () => copy(state.orders.at(-1) || null),
      create: async ({ data }) => {
        const order = { ...copy(data), id: `o${state.orders.length + 1}`, number: state.orders.length + 1, createdAt: new Date(),
          items: data.items.create.map((line, index) => ({ ...copy(line), id: `line${state.orders.length + 1}-${index}`, returned: 0 })),
          payments: copy(data.payments.create), returns: [] };
        state.orders.push(order); return copy(order);
      },
      update: async ({ where, data }) => change(orderBy(where), data),
    },
    orderLine: { update: async ({ where, data }) => change(state.orders.flatMap((o) => o.items).find((line) => line.id === where.id), data) },
    payment: { create: async ({ data }) => { const payment = copy(data); orderBy({ id: data.orderId }).payments.push(payment); return payment; } },
    return: {
      findUnique: async ({ where }) => copy(state.returns.find((r) => r.requestKey === where.requestKey) || null),
      create: async ({ data }) => {
        const record = { ...copy(data), id: `return${state.returns.length + 1}`, createdAt: new Date(), lines: copy(data.lines.create) };
        state.returns.push(record); orderBy({ id: data.orderId }).returns.push(record); return copy(record);
      },
    },
    journal: { create: async ({ data }) => { const record = { ...copy(data), lines: copy(data.lines.create) }; state.journals.push(record); return record; } },
    stockMovement: { create: async ({ data }) => { const record = { ...copy(data), id: `move${state.movements.length + 1}` }; state.movements.push(record); return record; } },
    drawer: { findFirst: async () => null },
    loyaltyEntry: { create: async () => ({}) },
  };
  return {
    tx, get state() { return state; },
    async transaction(work) { const before = copy(state); try { return await work(tx); } catch (error) { state = before; throw error; } },
  };
}
export function checkoutInput(overrides = {}) {
  return { requestKey: "8dfbb302-5cc1-41d0-9506-dfd0bdc499fa", fullName: "Test Customer", mobile: "+96181000001", email: "",
    governorate: "Beirut", cityArea: "Test Area", streetBuilding: "Test Street", landmark: "", deliveryNotes: "", promoCode: "",
    paymentMethod: "cash_on_delivery", items: [{ productSlug: "romper", size: "3-6M", color: "Sage", quantity: 1 }], ...overrides };
}
