import { test, expect, type Page } from "@playwright/test";
import type {} from "./admin-fixture";

const photo = {
  name: "fixture.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
    "base64",
  ),
};

async function mount(page: Page, fixtureCase: string) {
  const runtimeFailure = page.waitForEvent("pageerror", { timeout: 15000 })
    .then((error) => ({ error: error.message }))
    .catch(() => ({ error: "No rendered fixture appeared within 15 seconds." }));
  await page.goto(`/__admin-fixture?case=${fixtureCase}`);
  const mounted = await Promise.race([
    page.waitForFunction(() => Boolean(document.querySelector("#admin-fixture-root")?.childElementCount), null, { timeout: 15000 })
      .then(() => ({ ready: true })),
    runtimeFailure,
  ]);
  if ("error" in mounted) throw new Error(`Admin fixture failed to mount: ${mounted.error}`);
}
const commandCount = (page: Page) =>
  page.evaluate(() => window.__adminCommands.length);

test("stock refresh preserves unsaved counts and requires reviewing the latest inventory", async ({ page }) => {
  await mount(page, "stock");
  const count = page.getByRole("textbox", { name: "Blue 2–3 Years: units on hand" });
  await count.fill("7");
  await page.getByRole("button", { name: "Refresh stock after another sale" }).click();
  await expect(count).toHaveValue("7");
  await expect(page.getByRole("alert")).toContainText("Your counts are preserved");
  await expect(page.getByRole("button", { name: "Save stock", exact: true })).toBeDisabled();
  expect(await commandCount(page)).toBe(0);
  await page.getByRole("button", { name: "Load latest stock" }).click();
  await expect(count).toHaveValue("2");
  await count.fill("5");
  await page.getByRole("button", { name: "Save stock", exact: true }).click();
  await expect.poll(() => commandCount(page)).toBe(1);
  const command = await page.evaluate(() => window.__adminCommands[0]);
  expect(command.intent).toBe("stock-grid");
  expect(command.payload.counts).toEqual([{ variantId: "fixture-variant", onHand: 5, expectedStock: 2 }]);
});

test("multipart product saves guard immediate repeated submits and preserve the file", async ({
  page,
}) => {
  await mount(page, "product");
  await page
    .getByLabel("Product name", { exact: true })
    .fill("Guarded product");
  await page
    .getByLabel("Product URL slug", { exact: false })
    .fill("guarded-product");
  await page
    .getByRole("combobox", { name: "Category", exact: true })
    .selectOption("fixture-category");
  await page.locator('input[name="imageFile"]').setInputFiles(photo);
  await page.locator(".co-editor-layout").evaluate((element) => {
    const form = element as HTMLFormElement;
    form.requestSubmit();
    form.requestSubmit();
  });
  await expect(page.getByRole("status")).toContainText("Saved successfully");
  expect(await commandCount(page)).toBe(1);
  const command = await page.evaluate(() => window.__adminCommands[0]);
  expect(command.intent).toBe("product");
  expect(command.contentType).toContain("multipart/form-data");
  expect(command.fileName).toBe("fixture.webp");
  expect(command.payload.name).toBe("Guarded product");
  await page.getByRole("button", { name: "Save product", exact: true }).click();
  await expect.poll(() => commandCount(page)).toBe(2);
});

test("nested category dialog keeps the sale draft and traps/restores focus", async ({
  page,
}) => {
  await mount(page, "dialogs");
  const trigger = page.getByRole("button", { name: "Open quick sale" });
  await trigger.click();
  const parent = page.getByRole("dialog", { name: "Quick sale", exact: true });
  await parent.getByLabel("Sale draft").fill("Keep this draft");
  const category = parent.getByRole("combobox", {
    name: "Category",
    exact: true,
  });
  await category.focus();
  await category.selectOption("__new");
  const child = page.getByRole("dialog", { name: "Add category", exact: true });
  await expect(child).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await child.getByRole("button").last().focus();
  await page.keyboard.press("Tab");
  await expect(
    child.getByRole("button", { name: "Close dialog" }),
  ).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(child.getByRole("button").last()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(child).toHaveCount(0);
  await expect(parent.getByLabel("Sale draft")).toHaveValue("Keep this draft");
  await expect(category).toBeFocused();
  expect(await page.evaluate(() => document.body.style.overflow)).toBe(
    "hidden",
  );
  await page.keyboard.press("Escape");
  await expect(parent).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(await page.evaluate(() => document.body.style.overflow)).toBe("");
});

test("selects and checks adopt changed loader defaults", async ({ page }) => {
  await mount(page, "defaults");
  const status = page.getByRole("combobox", { name: "Order status" });
  await status.selectOption("confirmed");
  await page.getByRole("checkbox", { name: "Published" }).uncheck();
  await page.getByRole("checkbox", { name: "Published" }).check();
  await page.getByRole("button", { name: "Refresh loader defaults" }).click();
  await expect(status).toHaveValue("delivered");
  await expect(
    page.getByRole("checkbox", { name: "Published" }),
  ).not.toBeChecked();
});

test("expense creation retains rejected input and clears it after successful retry", async ({
  page,
}) => {
  await mount(page, "expense");
  await page.getByLabel("Amount $", { exact: true }).fill("12.50");
  await page.getByLabel("Description / reference").fill("Fixture rent");
  await page.evaluate(() => {
    window.__adminReply = { error: "Fixture rejected" };
  });
  await page.getByRole("button", { name: "Save expense & journal" }).click();
  await expect(page.getByRole("alert")).toContainText("Fixture rejected");
  await expect(page.getByLabel("Amount $", { exact: true })).toHaveValue(
    "12.50",
  );
  await page.evaluate(() => {
    window.__adminReply = { success: "Saved successfully." };
  });
  await page.getByRole("button", { name: "Save expense & journal" }).click();
  await expect(page.getByRole("status")).toContainText("Saved successfully");
  await expect(page.getByLabel("Amount $", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Description / reference")).toHaveValue("");
  expect(await commandCount(page)).toBe(2);
});

test("purchase creation clears invoice and controlled lines after success", async ({
  page,
}) => {
  await mount(page, "purchase");
  await page.getByRole("button", { name: "New purchase order" }).click();
  await page.getByLabel("Supplier invoice / reference").fill("Fixture invoice");
  await page
    .getByRole("combobox", { name: "Variant", exact: true })
    .selectOption("fixture-variant");
  await page.getByLabel("Qty", { exact: true }).fill("3");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status")).toContainText("Saved successfully");
  await expect(page.getByLabel("Supplier invoice / reference")).toHaveValue("");
  await expect(
    page.getByRole("combobox", { name: "Variant", exact: true }),
  ).toHaveValue("");
  await expect(page.getByLabel("Qty", { exact: true })).toHaveValue("1");
  await expect(page.getByLabel("Unit cost $", { exact: true })).toHaveValue(
    "0",
  );
});

test("cash drawer navigation exposes current session on later history pages", async ({
  page,
}) => {
  await mount(page, "drawer");
  await expect(
    page.getByRole("heading", { name: "Cash drawer." }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Cash drawer", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Current cash session", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".co-payment-total")).toContainText("$25.00");
  await expect(
    page.getByRole("button", { name: "Close session & save Z-report" }),
  ).toBeVisible();
  await expect(page.getByText("Prior session", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "History pagination" }),
  ).toContainText("Page 2 of 2");
});

test("photo removal failures stay visible and can be retried", async ({
  page,
}) => {
  let removals = 0;
  await page.route("**/admin/media", async (route) => {
    const removing = (route.request().postData() || "").includes(
      "\r\nremove\r\n",
    );
    if (removing) {
      removals++;
      await route.fulfill({
        status: removals === 1 ? 503 : 200,
        json:
          removals === 1
            ? { error: "Removal service unavailable" }
            : { removed: true },
      });
    } else
      await route.fulfill({
        json: {
          url: "/assets/catalog-previews/0.webp",
          file: "fixture-upload.webp",
        },
      });
  });
  await mount(page, "media");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.locator('.apm-drop input[type="file"]').setInputFiles(photo);
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  const image = page.getByRole("img", { name: "Blue photo 1", exact: true });
  await expect(image).toBeVisible();
  await page
    .getByRole("button", { name: "Remove photo 1", exact: true })
    .click();
  await expect(page.getByRole("alert").first()).toContainText("photo was kept");
  await expect(image).toBeVisible();
  await page
    .getByRole("button", { name: "Retry removing photo 1", exact: true })
    .click();
  await expect(image).toHaveCount(0);
  expect(removals).toBe(2);
  const availability = page.getByRole("group", {
    name: "Online availability",
    exact: true,
  });
  await availability
    .getByRole("button", { name: "Out of stock", exact: true })
    .focus();
  await page.keyboard.press("Space");
  await expect(
    availability.getByRole("button", { name: "Out of stock", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    availability.getByRole("button", { name: "Available", exact: true }),
  ).toHaveAttribute("aria-pressed", "false");
});

test("Cancel waits for an in-flight upload and its cleanup before closing", async ({
  page,
}) => {
  let releaseUpload!: () => void;
  let releaseRemoval!: () => void;
  let removalStarted!: () => void;
  const uploadGate = new Promise<void>((resolve) => {
    releaseUpload = resolve;
  });
  const removalGate = new Promise<void>((resolve) => {
    releaseRemoval = resolve;
  });
  const removalSeen = new Promise<void>((resolve) => {
    removalStarted = resolve;
  });
  await page.route("**/admin/media", async (route) => {
    if ((route.request().postData() || "").includes("\r\nremove\r\n")) {
      removalStarted();
      await removalGate;
      await route.fulfill({ json: { removed: true } });
    } else {
      await uploadGate;
      await route.fulfill({
        json: {
          url: "/assets/catalog-previews/0.webp",
          file: "late-fixture-upload.webp",
        },
      });
    }
  });
  page.on("dialog", (dialog) => dialog.accept());
  await mount(page, "media");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.locator('.apm-drop input[type="file"]').setInputFiles(photo);
  await expect(page.getByRole("progressbar")).toHaveCount(1);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(
    page.getByText("Waiting for uploads and removing photos…", { exact: true }),
  ).toBeVisible();
  releaseUpload();
  await removalSeen;
  await expect(page.getByRole("dialog")).toBeVisible();
  releaseRemoval();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("Editor closed", { exact: true })).toBeVisible();
});
