import { imageHeader, MAX_PHOTO_SIDE, MAX_SOURCE_BYTES, MAX_STORED_BYTES } from "../domain/image";

export async function prepareImage(file: File): Promise<File> {
  if (file.size > MAX_SOURCE_BYTES) throw new Error("Images must be 15 MB or smaller.");
  const header = imageHeader(new Uint8Array(await file.arrayBuffer()));
  if (header.extension === "gif") {
    if (file.size > MAX_STORED_BYTES) throw new Error("Animated GIFs must be smaller than 5 MB. Choose a smaller GIF.");
    return file;
  }
  // Explicitly apply the camera's EXIF orientation before calculating the output dimensions.
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const scale = Math.min(1, MAX_PHOTO_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale));
    let blob: Blob | null;
    if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("This browser could not prepare the photo.");
      context.drawImage(bitmap, 0, 0, width, height);
      blob = await canvas.convertToBlob({ type: "image/webp", quality: 0.82 });
    } else {
      const canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("This browser could not prepare the photo.");
      context.drawImage(bitmap, 0, 0, width, height);
      blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.82));
    }
    if (!blob || blob.type !== "image/webp") throw new Error("This browser cannot prepare WebP photos. Try a current browser.");
    if (blob.size > MAX_STORED_BYTES) throw new Error("This image is still too large after compressing. Try a smaller photo.");
    // A fresh canvas encoding contains pixels only, with no source EXIF, GPS or XMP.
    return new File([blob], file.name.replace(/\.[^.]*$/, "") + ".webp", { type: "image/webp" });
  } finally { bitmap.close(); }
}
