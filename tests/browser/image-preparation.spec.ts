import { test, expect } from "@playwright/test";

for (const fallback of [false, true]) {
  test(`camera photos are oriented, resized and encoded without metadata (${fallback ? "canvas" : "OffscreenCanvas"})`, async ({ page }) => {
    await page.goto("/faq");
    const result = await page.evaluate(async (fallback) => {
      // Vite serves this module to the browser; conversion really uses the browser's decoder.
      const { prepareImage } = await import(/* @vite-ignore */ "/src/admin/prepare-image.ts");
      const canvas = document.createElement("canvas");
      canvas.width = 3000; canvas.height = 2000;
      canvas.getContext("2d")!.fillRect(0, 0, 3000, 2000);
      const source = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), "image/jpeg"));
      const jpeg = new Uint8Array(await source.arrayBuffer());
      const exif = new Uint8Array([255,225,0,34,69,120,105,102,0,0,73,73,42,0,8,0,0,0,1,0,18,1,3,0,1,0,0,0,6,0,0,0,0,0,0,0]);
      const input = new Uint8Array(jpeg.length + exif.length);
      input.set(jpeg.subarray(0,2)); input.set(exif,2); input.set(jpeg.subarray(2),2+exif.length);
      const saved = globalThis.OffscreenCanvas;
      if (fallback) Object.defineProperty(globalThis, "OffscreenCanvas", { value: undefined, configurable: true, writable: true });
      try {
        const output = await prepareImage(new File([input], "camera.jpg", { type: "image/jpeg" }));
        const bitmap = await createImageBitmap(output);
        const bytes = new Uint8Array(await output.arrayBuffer());
        const chunks: string[] = [], view = new DataView(bytes.buffer);
        for (let offset = 12; offset + 8 <= bytes.length;) {
          chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 4)));
          const length = view.getUint32(offset + 4, true); offset += 8 + length + (length & 1);
        }
        const result = { width: bitmap.width, height: bitmap.height, type: output.type, size: output.size, chunks };
        bitmap.close(); return result;
      } finally { Object.defineProperty(globalThis, "OffscreenCanvas", { value: saved, configurable: true, writable: true }); }
    }, fallback);
    expect(result.width).toBe(1067);
    expect(result.height).toBe(1600);
    expect(result.type).toBe("image/webp");
    expect(result.size).toBeLessThan(5 * 1024 * 1024);
    expect(result.chunks).not.toContain("EXIF");
    expect(result.chunks).not.toContain("XMP ");
  });
}

test("GIF bytes stay unchanged and oversized GIFs get a clear error", async ({ page }) => {
  await page.goto("/faq");
  const result = await page.evaluate(async () => {
    const { prepareImage } = await import(/* @vite-ignore */ "/src/admin/prepare-image.ts");
    const gif = Uint8Array.from(atob("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"), (c) => c.charCodeAt(0));
    const file = new File([gif], "animation.gif", { type: "image/gif" });
    const output = await prepareImage(file);
    let error = "";
    try { await prepareImage(new File([gif, new Uint8Array(5 * 1024 * 1024)], "large.gif", { type: "image/gif" })); }
    catch (caught) { error = (caught as Error).message; }
    return { unchanged: output === file, error };
  });
  expect(result.unchanged).toBe(true);
  expect(result.error).toContain("Animated GIFs");
});
