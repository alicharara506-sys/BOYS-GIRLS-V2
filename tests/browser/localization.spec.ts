import { expect, test } from "@playwright/test";

test("Arabic switch persists, server renders RTL, and core shopping remains usable", async ({ page, request }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.getByRole("button", { name: "Switch to Arabic" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "ar");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.getByRole("heading", { level: 1, name: "ملابس صغيرة، لفرحة كبيرة." })).toBeVisible();
  await expect(page.locator(".bh-title")).toBeVisible();
  await expect(page.locator(".bh-title")).toContainText("ملابس صغيرة، لفرحة كبيرة.");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await page.getByRole("link", { name: "أولاد" }).first().click();
  await expect(page.getByText("الأولاد الصغار")).toBeVisible();
  await page.goto("/product/fleece-bear-overall?lang=ar");
  await page.locator(".size-options button:not([disabled])").first().click();
  await page.getByRole("button", { name: /أضف إلى السلة/ }).click();
  await page.goto("/checkout?lang=ar");
  await expect(page.getByRole("heading", { name: "إتمام الطلب" })).toBeVisible();
  await expect(page.getByLabel("المحافظة")).toBeVisible();
  await page.getByRole("button", { name: "التبديل إلى الإنجليزية" }).click();
  await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
  await expect(page.getByRole("heading", { name: "Checkout" })).toBeVisible();

  const response = await request.get("/category/boys?lang=ar");
  expect(response.status()).toBe(200);
  const html = await response.text();
  expect(html).toContain('<html lang="ar" dir="rtl"');
  expect(html).toContain("الأولاد الصغار");
});

test("Arabic mobile layout has no horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "Switch to Arabic" }).click();
  await page.getByRole("button", { name: "افتح القائمة" }).click();
  await expect(page.getByRole("navigation", { name: "قائمة الهاتف" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "قائمة الهاتف" }).getByRole("link", { name: "ملابس الأمومة" })).toBeVisible();
  await page.keyboard.press("Escape");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
