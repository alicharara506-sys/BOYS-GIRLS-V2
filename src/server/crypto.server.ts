const encoder = new TextEncoder();
export function randomHex(size = 32) {
  return hex(crypto.getRandomValues(new Uint8Array(size)));
}
function hex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
export async function sha256(value: string) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))));
}
export async function hmac256(secret: string, value: string) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value))));
}
// Compare fixed-size digests; attacker-controlled string lengths never change the loop length.
export async function equalTokens(received: string, expected: string) {
  const [left, right] = await Promise.all([sha256(received), sha256(expected)]);
  let difference = 0;
  for (let i = 0; i < 64; i++) difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return difference === 0;
}
