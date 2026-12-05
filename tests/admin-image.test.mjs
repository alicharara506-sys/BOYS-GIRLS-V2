import test from "./test.mjs";
import assert from "node:assert/strict";
import { Buffer, File } from "node:buffer";
import { saveAdminImage, removeFailedUpload } from "../src/server/admin-media.server.ts";
import { MAX_STORED_BYTES } from "../src/domain/image.ts";
const { Headers, Response } = globalThis;
const webp = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");
test("upload stores prepared WebP bytes with their actual content type and a random filename", async () => {
  const previous = globalThis.fetch;
  let stored;
  globalThis.fetch = async (url, init) => {
    assert.ok(String(url).startsWith("http://127.0.0.1:59999/storage/v1/object/product-images/"));
    stored = new Uint8Array(init.body);
    assert.equal(new Headers(init.headers).get("content-type"), "image/webp");
    return Response.json({ Key:"fixture" });
  };
  try {
    const result = await saveAdminImage(new File([webp], "phone.jpg", {type:"image/jpeg"}));
    assert.match(result.file, /^[a-f0-9-]{36}\.webp$/);
    assert.deepEqual(stored, new Uint8Array(webp));
  } finally { globalThis.fetch = previous; }
});
test("upload rejects malformed, unprepared, and bucket-limit bytes before storage access", async () => {
  await assert.rejects(saveAdminImage(new File(["not a photo"],"input.svg")), /valid JPG/);
  await assert.rejects(saveAdminImage(new File(["RIFFxxxxWEBPbad"],"bad.webp")), /couldn't be read/);
  await assert.rejects(saveAdminImage(new File([new Uint8Array(MAX_STORED_BYTES+1)],"big.gif")), /5 MB/);
});
test("GIF uploads preserve animation bytes unchanged", async () => {
  const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
  const previous = globalThis.fetch;
  globalThis.fetch = async (_url, init) => { assert.deepEqual(new Uint8Array(init.body),new Uint8Array(gif)); return Response.json({Key:"fixture"}); };
  try { assert.match((await saveAdminImage(new File([gif],"animation.gif"))).file, /\.gif$/); }
  finally { globalThis.fetch = previous; }
});
test("storage deletion failures are exposed", async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async () => Response.json({message:"fixture failure"},{status:403});
  try { await assert.rejects(removeFailedUpload("fixture.webp"), /could not be removed/); }
  finally { globalThis.fetch = previous; }
});
