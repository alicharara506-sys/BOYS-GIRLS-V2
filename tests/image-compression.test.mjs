import test from "node:test";
import assert from "node:assert/strict";
import { imageHeader, MAX_INPUT_PIXELS } from "../src/domain/image.ts";
const { TextEncoder } = globalThis;
export function png(width, height) {
  const bytes = new Uint8Array(33);
  bytes.set([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82]);
  const view = new DataView(bytes.buffer); view.setUint32(16, width); view.setUint32(20, height);
  return bytes;
}
export function webp(width = 1, height = 1) {
  const bytes = new Uint8Array(26), view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("RIFF")); view.setUint32(4,18,true);
  bytes.set(new TextEncoder().encode("WEBPVP8L"),8); view.setUint32(16,5,true);
  bytes[20] = 47; view.setUint32(21, (width-1) | ((height-1)<<14), true);
  return bytes;
}
test("bounded image header parser reads PNG, JPEG, lossless WebP and GIF dimensions", () => {
  assert.deepEqual(imageHeader(png(4000,3000)), {extension:"png",width:4000,height:3000});
  const jpg = new Uint8Array([255,216,255,192,0,8,8,0,100,0,200,1]);
  assert.deepEqual(imageHeader(jpg), {extension:"jpg",width:200,height:100});
  assert.deepEqual(imageHeader(webp(1600,1200)), {extension:"webp",width:1600,height:1200});
  const gif = new Uint8Array([71,73,70,56,57,97,20,0,10,0,0,0,0]);
  assert.deepEqual(imageHeader(gif), {extension:"gif",width:20,height:10});
});
test("image parser refuses unsupported, truncated, zero-size, and pixel-bomb input", () => {
  for (const bytes of [new Uint8Array(), png(0,1), webp().subarray(0,24), new TextEncoder().encode("<svg/>")])
    assert.throws(() => imageHeader(bytes), /couldn't be read/);
  assert.throws(() => imageHeader(png(20000,10000)), /120 megapixel/);
  assert.equal(imageHeader(png(12000,10000)).width * 10000, MAX_INPUT_PIXELS);
});
