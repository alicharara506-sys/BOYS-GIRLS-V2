import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import {
  Camera,
  Check,
  ChevronRight,
  Clock3,
  Wallet,
  Minus,
  Plus,
  Search,
  ShoppingBag,
  Trash2,
} from "lucide-react";
import type { CommerceSnapshot } from "../../server/commerce/queries.server";
import { Badge, Empty, Feedback, HistoryPagination, Modal, usd, useCommand } from "./ui";
import { finalPrice } from "../../domain/pricing";
import { offersVariant, saleQuantityLimit } from "../../domain/saleAvailability";
import { normalizeVariantCode } from "../../domain/variantCodes";
import { deliveryFeeCents } from "../../domain/delivery";
import type { OwnerSaleQuote } from "../../server/commerce/adapters.server";
import { InlineSelect } from "./InlineSelect";
import { CameraScanner, type ScanResult } from "./CameraScanner";
type CartLine = {
  isQuickSale?: boolean;
  name?: string;
  price?: number;
  cost?: number | null;
  category?: string;
  variantId: string;
  quantity: number;
  discount: number;
};
type Product = CommerceSnapshot["products"][number];
type PosVariant = Product["variants"][number] & { product: Product };
type Pay = { method: string; amount: number; reference: string };
export default function POS({ data }: { data: CommerceSnapshot }) {
  const [params] = useSearchParams();
  const online = params.get("channel") === "online";
  const [quick, setQuick] = useState(false);
  const [quickShop, setQuickShop] = useState(data.shops[0]?.id || "");
  const [quickCategory, setQuickCategory] = useState("");
  const [query, setQuery] = useState("");
  const [scanError, setScanError] = useState("");
  const [category, setCategory] = useState("All");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [selected, setSelected] = useState<Product | null>(null);
  const [customerId, setCustomer] = useState("");
  const [discount, setDiscount] = useState(0);
  const [discountType, setDiscountType] = useState("fixed");
  const [points, setPoints] = useState(0);
  const [promo, setPromo] = useState("");
  const [checkout, setCheckout] = useState(false);
  const [parked, setParked] = useState(false);
  const [payments, setPayments] = useState<Pay[]>([]);
  const [cashTendered, setCash] = useState(0);
  const [note, setNote] = useState("");
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [lastSale, setLastSale] = useState<{
    id: string;
    number: number;
  } | null>(null);
  const cmd = useCommand();
  const park = useCommand();
  const resume = useCommand();
  const quoteCommand = useCommand();
  const [reviewed, setReviewed] = useState<{ quote: OwnerSaleQuote; input: string } | null>(null);
  const [onlineReview, setOnlineReview] = useState(false);
  const quoteRequest = useRef({ input: "", prepaid: false });
  const quoteSeen = useRef<unknown>(null);
  const changedQuoteSeen = useRef<unknown>(null);
  const placementInput = useRef("");
  const seen = useRef<unknown>(null);
  const parkedSeen = useRef<unknown>(null);
  const { byId, byCode } = useMemo(() => {
    const byId = new Map<string, PosVariant>();
    const byCode = new Map<string, PosVariant | null>();
    for (const p of data.products) {
      const product = {
        ...p,
        price: finalPrice(p.price, p),
        onlinePrice: finalPrice(p.onlinePrice, p),
      };
      for (const v of p.variants) {
        if (!v.active || p.archived) continue;
        const variant = { ...v, product };
        byId.set(v.id, variant);
        byCode.set(normalizeVariantCode(v.sku), variant);
        byCode.set(normalizeVariantCode(v.barcode), variant);
      }
    }
    for (const code of data.conflictingCodes) byCode.set(code, null);
    return { byId, byCode };
  }, [data.products, data.conflictingCodes]);
  const customer = data.customers.find((c) => c.id === customerId);
  const lines = cart
    .map((l) => ({
      ...l,
      variant:
        byId.get(l.variantId) ||
        (l.isQuickSale
          ? {
              id: l.variantId,
              stock: Infinity,
              size: "Unlisted item",
              color: "",
              product: {
                name: l.name || "",
                price: l.price || 0,
                onlinePrice: l.price || 0,
              },
            }
          : undefined)!,
    }))
    .filter((l) => l.variant);
  const subtotal = lines.reduce(
    (s, l) =>
      s +
      l.quantity *
        (online ? l.variant.product.onlinePrice : l.variant.product.price),
    0,
  );
  const lineDiscount = lines.reduce((s, l) => s + l.discount, 0);
  const afterLines = subtotal - lineDiscount;
  const promotion = data.promos.find(
    (p) => p.code === promo.toUpperCase() && p.active,
  );
  const promoValue = promotion
    ? promotion.kind === "percent"
      ? Math.round((afterLines * promotion.amount) / 100)
      : promotion.amount
    : 0;
  const totalDiscount =
    lineDiscount +
    (discountType === "percent"
      ? Math.round((afterLines * discount) / 100)
      : discount) +
    points * data.settings.pointValue +
    promoValue;
  const net = Math.max(0, subtotal - totalDiscount);
  const estimatedShipping = online && lines.length ? deliveryFeeCents(net, data.settings) : 0;
  const estimatedTotal = net + estimatedShipping;
  const paid = payments.reduce((s, p) => s + p.amount, 0);
  const cashPayment = payments
    .filter((p) => p.method === "cash")
    .reduce((s, p) => s + p.amount, 0);
  useEffect(() => {
    if (cmd.data?.result?.number && cmd.data !== seen.current) {
      seen.current = cmd.data;
      setLastSale(cmd.data.result as { id: string; number: number });
      setCart([]);
      setCheckout(false);
      setOnlineReview(false);
      setReviewed(null);
      setDiscount(0);
      setPoints(0);
      setPromo("");
      setPayments([]);
      setCash(0);
      setKey(crypto.randomUUID());
    }
  }, [cmd.data]);
  useEffect(() => {
    if (park.data?.result?.id && park.data !== parkedSeen.current) {
      parkedSeen.current = park.data;
      setCart([]);
      setDiscount(0);
      setPoints(0);
      setPromo("");
      setKey(crypto.randomUUID());
    }
  }, [park.data]);
  const quantityLimit = (variantId: string, quickSale?: boolean) => {
    const variant = byId.get(variantId);
    if (!variant) return quickSale && !online ? saleQuantityLimit(0, false) : 0;
    return offersVariant(variant.product, variant.color, online)
      ? saleQuantityLimit(variant.stock, online)
      : 0;
  };
  const add = (variantId: string): ScanResult => {
    const line = cart.find((item) => item.variantId === variantId);
    const variant = byId.get(variantId);
    const limit = quantityLimit(variantId, line?.isQuickSale);
    if (!limit) {
      if (online && variant && offersVariant(variant.product, variant.color, true))
        return { ok: false, label: "This variant is out of stock online." };
      return { ok: false, label: "This variant is unavailable for this sale." };
    }
    if ((line?.quantity ?? 0) >= limit)
      return { ok: false, label: `The sale already contains the maximum of ${limit} units for this item.` };
    setCart((old) => {
      const exists = old.find((l) => l.variantId === variantId);
      return exists
        ? old.map((l) =>
            l.variantId === variantId ? { ...l, quantity: Math.min(limit, l.quantity + 1) } : l,
          )
        : [...old, { variantId, quantity: 1, discount: 0 }];
    });
    const label = variant ? `${variant.product.name} · ${variant.size} · ${variant.color}` : line?.name || "Unlisted item";
    return { ok: true, label };
  };
  const [scanning, setScanning] = useState(false);
  const scanned = (code: string): ScanResult => {
    const variant = byCode.get(normalizeVariantCode(code));
    if (variant === null) return { ok: false, label: `Multiple variants use ${code}. Choose the size and color manually.` };
    if (!variant) return { ok: false, label: `No item with code ${code}` };
    return add(variant.id);
  };
  const catalog = data.products.filter((p) =>
    !p.archived && (!online || p.variants.some((v) => v.active && offersVariant(p, v.color, true))));
  const visible = catalog.filter(
    (p) =>
      (category === "All" || p.category === category) &&
      (!query ||
        `${p.name} ${p.brand} ${p.variants.map((v) => `${v.sku} ${v.barcode}`).join(" ")}`
          .toLowerCase()
          .includes(query.toLowerCase())),
  );
  const sale = () => ({
    requestKey: key,
    channel: online ? "online" : "pos",
    customerId: customerId || undefined,
    items: cart.map((l) =>
      l.isQuickSale
        ? {
            name: l.name,
            price: l.price,
            cost: l.cost,
            category: l.category,
            quantity: l.quantity,
            discount: l.discount,
          }
        : {
            variantId: l.variantId,
            quantity: l.quantity,
            discount: l.discount,
          },
    ),
    discount,
    discountType,
    pointsUsed: points,
    promoCode: promo,
    payments: online && !checkout ? [] : payments,
    cashTendered,
    note: online ? `${note || "Cash on delivery"}` : note,
    address: customer?.address || "",
    phone: customer?.phone || "",
  });
  const selectionKey = JSON.stringify({ ...sale(), payments: [], cashTendered: 0, note: "" });
  const quote = reviewed?.input === selectionKey ? reviewed.quote : null;
  const total = quote?.totalCents ?? estimatedTotal;
  const shipping = quote?.shippingCents ?? estimatedShipping;
  const begin = (amount = total) => {
    setPayments([{ method: "cash", amount, reference: "" }]);
    setCash(amount);
    setCheckout(true);
  };
  const requestQuote = (prepaid: boolean) => {
    if (quoteCommand.busy || cmd.busy) return;
    if (quoteCommand.run("sale-quote", sale()))
      quoteRequest.current = { input: selectionKey, prepaid };
  };
  const complete = () => {
    if (online && !quote) return;
    placementInput.current = selectionKey;
    cmd.run("sale", { ...sale(), ...(online && quote ? { quoteToken: quote.token } : {}) });
  };
  useEffect(() => {
    const reply = quoteCommand.data?.result?.quote;
    if (quoteCommand.busy || !reply || quoteSeen.current === quoteCommand.data) return;
    quoteSeen.current = quoteCommand.data;
    if (quoteRequest.current.input !== selectionKey) return;
    setReviewed({ quote: reply, input: selectionKey });
    if (quoteRequest.current.prepaid) begin(reply.totalCents);
    else setOnlineReview(true);
  }, [quoteCommand.data, quoteCommand.busy, selectionKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!cmd.data?.quote || changedQuoteSeen.current === cmd.data) return;
    changedQuoteSeen.current = cmd.data;
    if (placementInput.current !== selectionKey) return;
    setReviewed({ quote: cmd.data.quote, input: selectionKey });
    setCheckout(false);
    setOnlineReview(true);
  }, [cmd.data, selectionKey]);
  return (
    <>
      <div className="co-page-head">
        <div>
          <p className="co-eyebrow">
            {online ? "DEMO STOREFRONT" : "READY FOR LITTLE ADVENTURES"}
          </p>
          <h1>
            {online ? "New online order" : "Point of sale"}
            <span>.</span>
          </h1>
          <p>
            {online
              ? "Creates an unpaid demo online order using the same stock as the shop."
              : "Find a favorite, pick a size, and send them off smiling."}
          </p>
        </div>
        <div className="co-actions">
          <Link className="co-button" to="/admin/inventory">
            <Badge tone="amber">{data.lowStock.length}</Badge> Low stock
          </Link>
          <button className="co-button" onClick={() => setParked(true)}>
            <Clock3 size={17} />
            Parked ({data.parked.length})
          </button>
        </div>
      </div>
      {lastSale && (
        <div className="co-alert success">
          <Check size={18} />
          Saved BG-{String(lastSale.number).padStart(6, "0")}
          <Link to={`/admin/orders/${lastSale.id}`}>
            Open receipt <ChevronRight size={15} />
          </Link>
        </div>
      )}
      {!online && (
        <button className="co-button primary" onClick={() => setQuick(true)}>
          ＋ Quick Sale / Unlisted Item
        </button>
      )}
      <div className="co-pos-layout">
        <section className="co-pos-catalog">
          <div className="co-search">
            <Search size={18} />
            <input
              aria-label="Search products or scan barcode"
              placeholder="Search a product or scan a barcode…"
              value={query}
              onChange={(e) => { setQuery(e.target.value); setScanError(""); }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && query.trim()) {
                  e.preventDefault();
                  const result = scanned(query);
                  setScanError(result.ok ? "" : result.label);
                  if (result.ok) setQuery("");
                  else e.currentTarget.select();
                }
              }}
            />
            <button
              type="button"
              className="co-scan-button"
              onClick={() => { setScanError(""); setScanning(true); }}
              aria-label="Scan a label with the camera"
              title="Scan with camera"
            >
              <Camera size={20} />
              <span>Scan</span>
            </button>
          </div>
          {scanError && <p className="co-alert error" role="alert">{scanError}</p>}
          {scanning && (
            <CameraScanner
              onCode={scanned}
              onClose={() => setScanning(false)}
            />
          )}
          <div className="co-tabs">
            {[
              "All",
              ...new Set(catalog.map((p) => p.category)),
            ].map((c) => (
              <button
                key={c}
                className={category === c ? "active" : ""}
                onClick={() => setCategory(c)}
              >
                {c}
              </button>
            ))}
          </div>
          <div className="co-pos-grid">
            {visible.map((p) => (
              <button
                className="co-pos-product"
                key={p.id}
                onClick={() => setSelected(p)}
              >
                <span className="co-pos-photo">
                  <img
                    src={
                      p.imageUrl ||
                      `/assets/catalog-previews/${p.imageIndex}.webp`
                    }
                    alt=""
                    loading="lazy"
                  />
                  {p.featured && <span>Favorite</span>}
                </span>
                <span className="co-pos-product-info">
                  <small>
                    {p.gender === "Girls" ? "Girlz" : p.gender} · {p.category}
                  </small>
                  <strong>{p.name}</strong>
                  <span>
                    <b>
                      {usd(finalPrice(online ? p.onlinePrice : p.price, p))}
                    </b>
                    <i>+ Add</i>
                  </span>
                </span>
              </button>
            ))}
          </div>
          {!visible.length && (
            <Empty>No matching products. Try another name or barcode.</Empty>
          )}
        </section>
        <aside className="co-pos-cart">
          <div className="co-panel-head">
            <h2>
              <ShoppingBag size={20} /> Current sale
            </h2>
            <span>{cart.reduce((s, l) => s + l.quantity, 0)} items</span>
          </div>
          <div className="co-cart-lines">
            {lines.map((l) => (
              <div key={l.variantId} className="co-cart-line">
                <div>
                  <strong>{l.variant.product.name}</strong>
                  <small>
                    {l.variant.size} · {l.variant.color}
                  </small>
                  <label>
                    Line discount ${" "}
                    <input
                      aria-label={`Discount for ${l.variant.product.name}`}
                      type="number"
                      min="0"
                      step="0.01"
                      value={l.discount / 100}
                      onChange={(e) =>
                        setCart(
                          cart.map((item) =>
                            item.variantId === l.variantId
                              ? {
                                  ...item,
                                  discount: Math.round(
                                    Number(e.target.value) * 100,
                                  ),
                                }
                              : item,
                          ),
                        )
                      }
                    />
                  </label>
                </div>
                <strong>
                  {usd(
                    l.quantity *
                      (online
                        ? l.variant.product.onlinePrice
                        : l.variant.product.price) -
                      l.discount,
                  )}
                </strong>
                <div className="co-quantity">
                  <button
                    aria-label="Decrease quantity"
                    onClick={() =>
                      setCart(
                        cart.map((i) =>
                          i.variantId === l.variantId
                            ? { ...i, quantity: Math.max(1, i.quantity - 1) }
                            : i,
                        ),
                      )
                    }
                  >
                    <Minus size={14} />
                  </button>
                  <span>{l.quantity}</span>
                  <button
                    aria-label="Increase quantity"
                    disabled={l.quantity >= quantityLimit(l.variantId, l.isQuickSale)}
                    onClick={() => add(l.variantId)}
                  >
                    <Plus size={14} />
                  </button>
                </div>
                <button
                  className="co-icon"
                  aria-label={`Remove ${l.variant.product.name}`}
                  onClick={() =>
                    setCart(cart.filter((i) => i.variantId !== l.variantId))
                  }
                >
                  <Trash2 size={15} />
                </button>
              </div>
            ))}
            {!lines.length && (
              <Empty>
                <ShoppingBag size={31} />
                <strong>A little empty, for now.</strong>Tap a product to start
                your sale.
              </Empty>
            )}
          </div>
          <div className="co-cart-bottom">
            <div className="co-discount">
              <label>
                Sale discount
                <select
                  aria-label="Discount type"
                  value={discountType}
                  onChange={(e) => {
                    setDiscountType(e.target.value);
                    setDiscount(0);
                  }}
                >
                  <option value="fixed">$ Fixed</option>
                  <option value="percent">% Percent</option>
                </select>
              </label>
              <input
                aria-label="Sale discount"
                type="number"
                min="0"
                step={discountType === "percent" ? "1" : "0.01"}
                value={discountType === "percent" ? discount : discount / 100}
                onChange={(e) =>
                  setDiscount(
                    discountType === "percent"
                      ? Number(e.target.value)
                      : Math.round(Number(e.target.value) * 100),
                  )
                }
              />
            </div>
            <div className="co-two">
              <label className="co-field">
                <span>Promo code</span>
                <input
                  value={promo}
                  onChange={(e) => setPromo(e.target.value)}
                  placeholder="Optional"
                />
              </label>
            </div>
            <dl className="co-totals">
              <div>
                <dt>Subtotal</dt>
                <dd>{usd(quote?.subtotalCents ?? subtotal)}</dd>
              </div>
              <div>
                <dt>Discounts</dt>
                <dd>−{usd(quote?.discountCents ?? totalDiscount)}</dd>
              </div>
              <div>
                <dt>Tax</dt>
                <dd>{usd(0)}</dd>
              </div>
              {online && (
                <div>
                  <dt>Delivery</dt>
                  <dd>{usd(shipping)}</dd>
                </div>
              )}
              <div className="total">
                <dt>{online && !quote ? "Estimated total" : "Total"}</dt>
                <dd>{usd(total)}</dd>
              </div>
            </dl>
            <button
              className="co-button primary co-pay-button"
              disabled={!cart.length || cmd.busy || quoteCommand.busy}
              onClick={online ? () => requestQuote(false) : () => begin()}
            >
              {online ? "Review online order" : `Charge ${usd(total)}`}
              <ChevronRight size={18} />
            </button>
            {online && (
              <button
                className="co-button co-pay-button"
                disabled={!cart.length || cmd.busy || quoteCommand.busy}
                onClick={() => requestQuote(true)}
              >
                Record prepaid order
              </button>
            )}
            <Feedback data={cmd.data} />
            <Feedback data={quoteCommand.data} />
            <div className="co-pos-secondary">
              <button
                disabled={!cart.length || park.busy}
                onClick={() => {
                  park.run("park", {
                    name:
                      customer?.name ||
                      `Sale ${new Date().toLocaleTimeString()}`,
                    payload: {
                      cart,
                      customerId,
                      discount,
                      discountType,
                      points,
                      promo,
                    },
                  });
                }}
              >
                Hold sale
              </button>
              <button
                onClick={() => {
                  setCart([]);
                  setKey(crypto.randomUUID());
                }}
              >
                Clear cart
              </button>
            </div>
            <Feedback data={park.data} />
            <Feedback data={resume.data} />
          </div>
        </aside>
      </div>
      {quick && (
        <Modal
          title="Quick Sale / Unlisted Item"
          onClose={() => setQuick(false)}
        >
          <form
            className="co-form"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              setCart([
                ...cart,
                {
                  variantId: crypto.randomUUID(),
                  isQuickSale: true,
                  name: String(f.get("name")),
                  price: Math.round(Number(f.get("price")) * 100),
                  cost: f.get("cost")
                    ? Math.round(Number(f.get("cost")) * 100)
                    : null,
                  category:
                    data.categories.find((c) => c.id === quickCategory)?.name ||
                    "Unlisted",
                  quantity: Number(f.get("quantity")),
                  discount: 0,
                },
              ]);
              setQuick(false);
            }}
          >
            <label className="co-field">
              <span>Item name</span>
              <input name="name" required maxLength={150} />
            </label>
            <div className="co-two">
              <label className="co-field">
                <span>Sale price $</span>
                <input
                  name="price"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                />
              </label>
              <label className="co-field">
                <span>Quantity</span>
                <input
                  name="quantity"
                  type="number"
                  min="1"
                  step="1"
                  defaultValue="1"
                  required
                />
              </label>
            </div>
            <label className="co-field">
              <span>Cost price $ (optional)</span>
              <input name="cost" type="number" min="0" step="0.01" />
            </label>
            <InlineSelect
              kind="shop"
              required={false}
              value={quickShop}
              onChange={setQuickShop}
              options={data.shops}
            />
            <InlineSelect
              kind="category"
              required={false}
              value={quickCategory}
              onChange={setQuickCategory}
              options={data.categories.filter((c) => c.shopId === quickShop)}
              shopId={quickShop}
            />
            <button className="co-button primary">
              Add unlisted item to sale
            </button>
          </form>
        </Modal>
      )}
      {selected && (
        <Modal title={selected.name} onClose={() => setSelected(null)}>
          <p>Choose an age size and color.</p>
          <div className="co-variant-options">
            {selected.variants.filter((v) => v.active && offersVariant(selected, v.color, online)).map((v) => (
              <button
                key={v.id}
                className="co-variant-option"
                disabled={(cart.find((l) => l.variantId === v.id)?.quantity ?? 0) >= quantityLimit(v.id)}
                onClick={() => {
                  add(v.id);
                  setSelected(null);
                }}
              >
                <strong>{v.size}</strong>
                <span>{v.color}</span>
                <small>
                  {v.stock <= 0
                    ? online ? "Out of stock" : "Out of stock — selling allowed"
                    : `${v.stock} in stock`}
                </small>
              </button>
            ))}
          </div>
        </Modal>
      )}
      {onlineReview && quote && (
        <Modal title="Review online order" onClose={() => setOnlineReview(false)}>
          <Feedback data={cmd.data} />
          <p>Prices, discounts and delivery are confirmed by the shop. Availability is checked again when you save.</p>
          {quote.items.map((item) => <p key={item.variantId}>
            {item.name} × {item.quantity} · {usd(item.netCents)}
          </p>)}
          <dl className="co-totals">
            <div><dt>Subtotal</dt><dd>{usd(quote.subtotalCents)}</dd></div>
            <div><dt>Discounts</dt><dd>−{usd(quote.discountCents)}</dd></div>
            <div><dt>Delivery</dt><dd>{usd(quote.shippingCents)}</dd></div>
            <div className="total"><dt>Total</dt><dd>{usd(quote.totalCents)}</dd></div>
          </dl>
          <button className="co-button primary" disabled={cmd.busy} onClick={() => {
            if (quoteRequest.current.prepaid) { setOnlineReview(false); begin(quote.totalCents); }
            else complete();
          }}>{quoteRequest.current.prepaid ? "Review payment for this total" : "Create online order"}</button>
        </Modal>
      )}
      {checkout && (
        <Modal
          title="Finish this little sale"
          onClose={() => setCheckout(false)}
        >
          <div className="co-payment-total">
            {usd(total)}
          </div>
          <Feedback data={cmd.data} />
          {payments.map((p, i) => (
            <div className="co-payment-row" key={i}>
              <label className="co-field">
                <span>Method</span>
                <select
                  value={p.method}
                  onChange={(e) =>
                    setPayments(
                      payments.map((v, j) =>
                        j === i ? { ...v, method: e.target.value } : v,
                      ),
                    )
                  }
                >
                  {["cash", "whish"].map((m) => (
                    <option key={m} value={m}>
                      {m === "whish" ? "Whish" : "Cash"}
                    </option>
                  ))}
                </select>
              </label>
              <label className="co-field">
                <span>Amount $</span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={p.amount / 100}
                  onChange={(e) =>
                    setPayments(
                      payments.map((v, j) =>
                        j === i
                          ? {
                              ...v,
                              amount: Math.round(Number(e.target.value) * 100),
                            }
                          : v,
                      ),
                    )
                  }
                />
              </label>
              <button
                className="co-icon"
                aria-label="Remove payment"
                onClick={() => setPayments(payments.filter((_, j) => j !== i))}
              >
                <Trash2 size={17} />
              </button>
              {p.method === "whish" && (
                <label className="co-field co-wide">
                  <span>Payment reference</span>
                  <input
                    value={p.reference}
                    onChange={(e) =>
                      setPayments(
                        payments.map((v, j) =>
                          j === i ? { ...v, reference: e.target.value } : v,
                        ),
                      )
                    }
                  />
                </label>
              )}
            </div>
          ))}
          <button
            className="co-button"
            onClick={() =>
              setPayments([
                ...payments,
                {
                  method: "whish",
                  amount: Math.max(0, total - paid),
                  reference: "",
                },
              ])
            }
          >
            <Plus size={16} />
            Split payment
          </button>
          {cashPayment > 0 && (
            <label className="co-field">
              <span>Cash received $</span>
              <input
                type="number"
                min="0"
                step="0.01"
                value={cashTendered / 100}
                onChange={(e) =>
                  setCash(Math.round(Number(e.target.value) * 100))
                }
              />
            </label>
          )}
          <dl className="co-totals">
            <div>
              <dt>Remaining</dt>
              <dd>{usd(total - paid)}</dd>
            </div>
            <div>
              <dt>Change to give</dt>
              <dd>{usd(Math.max(0, cashTendered - cashPayment))}</dd>
            </div>
          </dl>
          <label className="co-field">
            <span>Receipt note</span>
            <input value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <button
            className="co-button primary co-pay-button"
            disabled={
              cmd.busy ||
              (online && !quote) ||
              paid !== total ||
              (cashPayment > 0 && cashTendered < cashPayment)
            }
            onClick={complete}
          >
            <Wallet size={18} />
            {cmd.busy ? "Saving sale…" : "Complete sale"}
          </button>
        </Modal>
      )}
      {parked && (
        <Modal title="Parked sales" onClose={() => setParked(false)}>
          {data.parked.map((p) => (
            <div className="co-parked-row" key={p.id}>
              <strong>{p.name}</strong>
              <button
                className="co-button"
                onClick={() => {
                  const s = p.payload as {
                    cart: CartLine[];
                    customerId: string;
                    discount: number;
                    discountType: string;
                    points: number;
                    promo: string;
                  };
                  setCart(s.cart);
                  setCustomer(s.customerId);
                  setDiscount(s.discount);
                  setDiscountType(s.discountType);
                  setPoints(s.points);
                  setPromo(s.promo);
                  setKey(crypto.randomUUID());
                  resume.run("remove-parked", { id: p.id });
                  setParked(false);
                }}
              >
                Resume
              </button>
              <button
                className="co-icon"
                aria-label="Delete parked sale"
                onClick={() => resume.run("remove-parked", { id: p.id })}
              >
                <Trash2 size={16} />
              </button>
            </div>
          ))}
          {!data.parked.length && <Empty>No parked sales.</Empty>}
          <HistoryPagination
            pagination={data.pagination}
            label="Parked sales pagination"
          />
        </Modal>
      )}
    </>
  );
}
