import test from "./test.mjs";
import assert from "node:assert/strict";
import { Buffer, File } from "node:buffer";
import { saveAdminImage, removeFailedUpload, serveMedia } from "../src/server/admin-media.server.ts";
import { getRequestScope } from "../src/server/env.server.ts";
import { MAX_STORED_BYTES } from "../src/domain/image.ts";
const webp = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");
// In-memory stand-in for the R2 binding, with only the calls the app makes.
function bucket() {
  const objects = new Map();
  const r2 = {
    objects,
    async put(key, bytes, options) { objects.set(key, { bytes: new Uint8Array(bytes), contentType: options.httpMetadata.contentType }); },
    async delete(key) { if (r2.failDelete) throw new Error("could not be removed"); objects.delete(key); },
    async get(key) {
      const o = objects.get(key);
      return o && { body: o.bytes, httpMetadata: { contentType: o.contentType }, httpEtag: '"fixture"' };
    },
  };
  getRequestScope().env.IMAGES = r2;
  return r2;
}
test("upload stores prepared WebP bytes in R2 with their actual content type and a random filename", async () => {
  const r2 = bucket();
  const result = await saveAdminImage(new File([webp], "phone.jpg", { type: "image/jpeg" }));
  assert.match(result.file, /^[a-f0-9-]{36}\.webp$/);
  assert.equal(result.url, `/media/${result.file}`);
  assert.deepEqual(r2.objects.get(result.file), { bytes: new Uint8Array(webp), contentType: "image/webp" });
});
test("upload rejects malformed, unprepared, and bucket-limit bytes before storage access", async () => {
  const r2 = bucket();
  await assert.rejects(saveAdminImage(new File(["not a photo"], "input.svg")), /valid JPG/);
  await assert.rejects(saveAdminImage(new File(["RIFFxxxxWEBPbad"], "bad.webp")), /couldn't be read/);
  await assert.rejects(saveAdminImage(new File([new Uint8Array(MAX_STORED_BYTES + 1)], "big.gif")), /5 MB/);
  assert.equal(r2.objects.size, 0);
});
test("GIF uploads preserve animation bytes unchanged", async () => {
  const r2 = bucket();
  const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
  const { file } = await saveAdminImage(new File([gif], "animation.gif"));
  assert.match(file, /\.gif$/);
  assert.deepEqual(r2.objects.get(file).bytes, new Uint8Array(gif));
});
test("storage deletion failures are exposed and foreign names are never deleted", async () => {
  const r2 = bucket();
  r2.objects.set("../secret", {});
  await removeFailedUpload("../secret");
  assert.ok(r2.objects.has("../secret"));
  r2.failDelete = true;
  await assert.rejects(removeFailedUpload("00000000-0000-4000-8000-000000000000.webp"), /could not be removed/);
});
test("media is served only for generated names, with immutable caching", async () => {
  const r2 = bucket();
  const { file } = await saveAdminImage(new File([webp], "a.webp"));
  const response = await serveMedia(`/media/${file}`, r2);
  assert.equal(response.headers.get("content-type"), "image/webp");
  assert.match(response.headers.get("cache-control"), /immutable/);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal((await serveMedia("/media/00000000-0000-4000-8000-000000000000.webp", r2)).status, 404);
  assert.equal(await serveMedia("/media/..%2Fsecret", r2), null);
});
