export const MAX_PHOTO_SIDE = 1600;
export const MAX_INPUT_PIXELS = 120_000_000;
export const MAX_STORED_BYTES = 5 * 1024 * 1024 - 1;
export const MAX_SOURCE_BYTES = 15 * 1024 * 1024;
export type ImageHeader = { extension: "png" | "jpg" | "webp" | "gif"; width: number; height: number };
const ascii = (bytes: Uint8Array, start: number, count: number) => String.fromCharCode(...bytes.subarray(start, start + count));

// Bounded header parsing, with no native decoder, Buffer or filesystem dependency.
export function imageHeader(bytes: Uint8Array): ImageHeader {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const invalid = () => new Error("This image couldn't be read. Choose a valid JPG, PNG, WebP or GIF image.");
  let header: ImageHeader | undefined;
  if (bytes.length >= 24 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => bytes[i] === value) && ascii(bytes, 12, 4) === "IHDR" && view.getUint32(8) === 13) {
    header = { extension: "png", width: view.getUint32(16), height: view.getUint32(20) };
  } else if (bytes.length >= 13 && ["GIF87a", "GIF89a"].includes(ascii(bytes, 0, 6))) {
    header = { extension: "gif", width: view.getUint16(6, true), height: view.getUint16(8, true) };
  } else if (bytes.length >= 20 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    if (view.getUint32(4, true) + 8 !== bytes.length) throw invalid();
    const uint24 = (offset: number) => bytes[offset] + bytes[offset + 1] * 256 + bytes[offset + 2] * 65536;
    for (let offset = 12; offset + 8 <= bytes.length;) {
      const kind = ascii(bytes, offset, 4), length = view.getUint32(offset + 4, true), data = offset + 8;
      if (data + length > bytes.length) throw invalid();
      if (kind === "VP8X" && length === 10) header = { extension: "webp", width: uint24(data + 4) + 1, height: uint24(data + 7) + 1 };
      if (kind === "VP8 " && length >= 10 && bytes[data + 3] === 157 && bytes[data + 4] === 1 && bytes[data + 5] === 42)
        header ??= { extension: "webp", width: view.getUint16(data + 6, true) & 0x3fff, height: view.getUint16(data + 8, true) & 0x3fff };
      if (kind === "VP8L" && length >= 5 && bytes[data] === 47) {
        const bits = view.getUint32(data + 1, true);
        header ??= { extension: "webp", width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
      }
      offset = data + length + (length & 1);
    }
  } else if (bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) {
    let offset = 2;
    while (offset + 4 <= bytes.length) {
      if (bytes[offset++] !== 255) throw invalid();
      while (bytes[offset] === 255) offset++;
      const marker = bytes[offset++];
      if (marker === 217 || marker === 218) break;
      if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
      if (offset + 2 > bytes.length) throw invalid();
      const length = view.getUint16(offset);
      if (length < 2 || offset + length > bytes.length) throw invalid();
      if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker)) {
        if (length < 8) throw invalid();
        header = { extension: "jpg", width: view.getUint16(offset + 5), height: view.getUint16(offset + 3) };
        break;
      }
      offset += length;
    }
  }
  if (!header || !header.width || !header.height) throw invalid();
  if (header.width * header.height > MAX_INPUT_PIXELS) throw new Error("This photo exceeds the 120 megapixel limit. Resize it first.");
  return header;
}
