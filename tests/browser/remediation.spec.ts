import { test, expect, type Page } from "@playwright/test";

async function addProduct(page: Page) {
  await page.goto("/product/fleece-bear-overall");
  await page.locator(".size-options button:not([disabled])").first().click();
  await page.getByRole("button", { name: /Add to bag —/ }).click();
  await expect(page.getByRole("button", { name: "Shopping bag, 1 items" })).toBeVisible();
}
async function fillCheckout(page: Page, promo = "FIXTURE") {
  await page.getByLabel("Full name", { exact: true }).fill("Fixture Customer");
  await page.getByLabel("Lebanese mobile number").fill("+96171234567");
  await page.getByLabel("Governorate", { exact: true }).selectOption("Beirut");
  await page.getByLabel("City or area").fill("Beirut");
  await page.getByLabel("Street and building").fill("Fixture Street");
  await page.getByLabel("Promo code (optional)").fill(promo);
}

for (const width of [390, 768, 1280]) {
  test(`filtering and sorting keep every retained card visible at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/shop");
    await expect(page.locator(".shop-grid .product-card")).toHaveCount(35);
    const mobile = await page.getByRole("button", { name: /^Filters/ }).isVisible();
    if (mobile) await page.getByRole("button", { name: /^Filters/ }).click();
    const slider = page.locator(`#max-price-${mobile ? "mobile" : "desktop"}`);
    await slider.focus();
    await slider.press("End");
    await slider.press("ArrowLeft");
    if (mobile) await page.getByRole("button", { name: /^Show .*favorites/ }).click();
    await expect(page.locator(".shop-grid .product-card")).toHaveCount(34);
    await page.locator(".shop-grid .product-card").last().scrollIntoViewIfNeeded();
    const invisible = await page.locator(".shop-grid .product-card").evaluateAll((cards) => cards.filter((card) => Number(getComputedStyle(card).opacity) < 1 || getComputedStyle(card).visibility === "hidden").length);
    expect(invisible).toBe(0);
    await page.getByRole("button", { name: "Sort products" }).click();
    await page.getByRole("button", { name: "Newest first" }).click();
    await page.getByRole("button", { name: "Clear all", exact: true }).click();
    await expect(page.locator(".shop-grid .product-card")).toHaveCount(35);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
}

test("Maternity and Outlet have products and useful category pages", async ({ page, request }) => {
  for (const category of ["maternity", "outlet"]) {
    await page.goto(`/category/${category}`);
    expect(await page.locator(".shop-grid .product-card").count()).toBeGreaterThan(0);
  }
  const favicon = await request.get("/favicon.ico");
  expect(favicon.status()).toBe(200);
  await expect(page.locator('link[rel="icon"]').first()).toHaveAttribute("href", "/favicon.ico");
});

for (const adminPath of ["/admin/login", "/ADMIN/login", "/%61dmin/login"]) {
test(`admin navigation through ${adminPath} and refresh preserve bag and wishlist`, async ({ page }) => {
  await addProduct(page);
  await page.locator(".detail-wish .wish-button").click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("boys-girlz:v1") || "{}").wishlist?.length)).toBe(1);
  const saved = await page.evaluate(() => localStorage.getItem("boys-girlz:v1"));
  await page.goto(adminPath);
  await page.reload();
  expect(await page.evaluate(() => localStorage.getItem("boys-girlz:v1"))).toBe(saved);
  await page.goto("/shop");
  await expect(page.getByRole("button", { name: "Shopping bag, 1 items" })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("boys-girlz:v1"))).toBe(saved);
});
}

test("search exposes all results, preserves suggestion keyboard behavior and modal focus", async ({ page }) => {
  await page.goto("/shop");
  const opener = page.getByRole("button", { name: "Search products", exact: true });
  await opener.click();
  const search = page.getByRole("combobox", { name: "Search product name or category" });
  await expect(search).toBeFocused();
  await search.fill("romper");
  await search.press("ArrowDown");
  await expect(search).toHaveAttribute("aria-activedescendant", "search-result-1");
  await page.getByRole("link", { name: "View all matching results" }).click();
  await expect(page).toHaveURL(/\/shop\?q=romper/);
  await opener.click();
  const dialog = page.locator("dialog.search-palette");
  await expect(dialog).toBeVisible();
  const box = (await dialog.boundingBox())!;
  await page.mouse.click(box.x + 2, box.y + 2);
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(opener).toBeFocused();
  await opener.click();
  await expect(dialog).toBeVisible();
  await page.mouse.click(2, 2);
  await expect(dialog).not.toBeVisible();
});

test("mobile filter labels use unique IDs and native button selection semantics", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/shop");
  await page.getByRole("button", { name: /^Filters/ }).click();
  const duplicates = await page.locator("[id]").evaluateAll((elements) => {
    const ids = elements.map((element) => element.id);
    return ids.filter((id, index) => ids.indexOf(id) !== index);
  });
  expect(duplicates).toEqual([]);
  const initialSizeToggle = page.locator(".filter-sheet").getByRole("button", { name: "Size", exact: true });
  if (await initialSizeToggle.getAttribute("aria-expanded") === "false") await initialSizeToggle.click();
  const sizes = page.locator(".filter-sheet").getByRole("group", { name: "Filter by size" });
  await sizes.getByRole("button", { name: "3–6 Months", exact: true }).click();
  await expect(sizes.getByRole("button", { name: "3–6 Months", exact: true })).toHaveAttribute("aria-pressed", "true");
  const sizeToggle = page.locator(".filter-sheet").getByRole("button", { name: "Size", exact: true });
  await sizeToggle.click();
  await expect(sizeToggle).toHaveAttribute("aria-expanded", "false");
  await expect(sizes).toHaveCount(0);
  await sizeToggle.click();
  await expect(sizes.getByRole("button", { name: "3–6 Months", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("sort selection and Escape return keyboard focus to the trigger", async ({ page }) => {
  await page.goto("/shop");
  const trigger = page.getByRole("button", { name: "Sort products", exact: true });
  await trigger.focus();
  await trigger.press("Enter");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Featured", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await trigger.press("Enter");
  await page.getByRole("button", { name: "Newest first", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/sort=newest/);
  await expect(trigger).toBeFocused();
});

test("reduced motion responds to live preference changes without hiding products", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/shop");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.locator(".shop-grid .product-card").first().hover();
  await expect(page.locator(".pc-tilt").first()).toHaveCSS("transform", "none");
  const duration = await page.locator(".bh-letter").first().evaluate((element) => parseFloat(getComputedStyle(element).animationDuration));
  expect(duration).toBeLessThanOrEqual(0.001);
  await page.locator(".shop-grid .product-card").last().scrollIntoViewIfNeeded();
  await expect(page.locator(".shop-grid .product-card").last()).toHaveCSS("opacity", "1");
  await page.locator(".shop-grid .wish-button").first().click();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/wishlist");
  await expect(page.locator(".wishlist-grid .product-card")).toHaveCount(1);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator(".wishlist-grid .product-card")).toHaveCSS("opacity", "1");
});

test("checkout reviews the authoritative $103 quote and reconfirms an updated quote", async ({ page }) => {
  await addProduct(page);
  await page.goto("/cart");
  await expect(page.locator(".order-summary > .summary-total")).toContainText("Estimated total");
  await expect(page.locator(".order-summary")).toContainText("Review the confirmed total including delivery before ordering.");
  await expect(page.locator(".order-summary")).not.toContainText("can only lower");
  await page.goto("/checkout");
  await fillCheckout(page, "FIXTURE-CHANGE");
  await page.getByRole("button", { name: "Review order", exact: true }).click();
  await expect(page.getByRole("button", { name: "Place Cash on Delivery order", exact: true })).toBeVisible();
  await expect(page.locator(".summary-strong")).toContainText("$103.00");
  await page.getByRole("button", { name: "Place Cash on Delivery order", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Please review the updated quote");
  await expect(page.locator(".summary-strong")).toContainText("$104.00");
  await expect(page.getByRole("heading", { name: "Your order has been received." })).toHaveCount(0);
  await page.getByRole("button", { name: "Place Cash on Delivery order", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Your order has been received." })).toBeVisible();
  await expect(page.locator(".checkout-done-total")).toContainText("$104.00");
});

test("Arabic checkout translates Whish selection, confirmation, success and errors", async ({ page }) => {
  await addProduct(page);
  await page.goto("/cart?lang=ar");
  await expect(page.locator(".order-summary > .summary-total")).toContainText("المجموع التقديري");
  await expect(page.locator(".order-summary")).toContainText("راجع المجموع المؤكّد شاملاً التوصيل قبل تقديم الطلب.");
  await page.goto("/checkout");
  await fillCheckout(page, "");
  await page.getByRole("button", { name: "Switch to Arabic" }).click();
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.locator(".checkout-items strong")).toHaveText("أوفرول الدب الناعم");
  await page.getByRole("button", { name: "مراجعة الطلب", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("الطلبات غير مفعّلة حالياً");
  await page.getByLabel("رمز الخصم (اختياري)").fill("FIXTURE");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByLabel("طريقة الدفع", { exact: true }).selectOption("whish");
  await expect(page.getByLabel("طريقة الدفع", { exact: true })).toContainText("ويش — بانتظار التحقّق");
  await page.getByRole("button", { name: "مراجعة الطلب", exact: true }).click();
  await expect(page.locator(".summary-strong")).toContainText("المجموع للتحويل عبر ويش");
  await expect(page.locator(".checkout-items strong")).toHaveText("أوفرول الدب الناعم");
  await page.getByRole("button", { name: "تأكيد طلب ويش", exact: true }).click();
  await expect(page.locator(".checkout-done")).toContainText("بانتظار التحقّق من دفعة ويش");
  await expect(page.locator(".checkout-done")).not.toContainText("awaiting Whish");
});

test("refresh recovers a committed Whish order after a lost response and an empty bag", async ({ page }) => {
  await addProduct(page);
  await page.goto("/checkout");
  await fillCheckout(page);
  await page.getByLabel("Payment method", { exact: true }).selectOption("whish");
  await page.getByRole("button", { name: "Review order", exact: true }).click();
  await expect(page.getByRole("button", { name: "Place Whish order", exact: true })).toBeVisible();
  const pending = await page.evaluate(() => ({
    requestKey: sessionStorage.getItem("boys-girlz:checkout-request"),
    recoveryProof: sessionStorage.getItem("boys-girlz:checkout-proof"),
  }));
  expect(pending.requestKey).toMatch(/^[0-9a-f-]{36}$/);
  expect(pending.recoveryProof).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.stringify(pending)).not.toContain("Fixture Customer");
  expect(JSON.stringify(pending)).not.toContain("96171234567");
  let resolveLost!: () => void;
  const responseLost = new Promise<void>((resolve) => { resolveLost = resolve; });
  let placements = 0;
  await page.route("**/checkout*", async (route) => {
    const request = route.request();
    if (request.method() === "POST" && request.postDataJSON()?.intent === "place-order") {
      placements++;
      await route.fetch(); // The isolated fixture commits; the browser never receives its response.
      await route.abort("failed");
      resolveLost();
    } else await route.continue();
  });
  await page.getByRole("button", { name: "Place Whish order", exact: true }).click();
  await responseLost;
  await page.evaluate(() => localStorage.setItem("boys-girlz:v1", JSON.stringify({ cart: [], wishlist: [] })));
  await page.reload();
  await expect(page.getByRole("heading", { name: "Your order has been received." })).toBeVisible();
  await expect(page.locator(".checkout-done")).toContainText("awaiting Whish payment verification");
  await expect(page.locator(".checkout-done-total")).toContainText("$103.00");
  expect(placements).toBe(1);
  expect(await page.evaluate(() => sessionStorage.getItem("boys-girlz:checkout-request"))).toBeNull();
  expect(await page.evaluate(() => sessionStorage.getItem("boys-girlz:checkout-proof"))).toBeNull();
});

test("an uncommitted recovery clears its proof and keeps the original request UUID", async ({ page }) => {
  await page.goto("/shop");
  const requestKey = await page.evaluate(() => {
    const key = crypto.randomUUID();
    sessionStorage.setItem("boys-girlz:checkout-request", key);
    sessionStorage.setItem("boys-girlz:checkout-proof", "0".repeat(64));
    return key;
  });
  await page.goto("/checkout");
  await expect(page.getByRole("heading", { name: "Your bag is empty." })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("boys-girlz:checkout-request"))).toBe(requestKey);
  expect(await page.evaluate(() => sessionStorage.getItem("boys-girlz:checkout-proof"))).toBeNull();
  await expect(page.getByRole("heading", { name: "Your order has been received." })).toHaveCount(0);
});
