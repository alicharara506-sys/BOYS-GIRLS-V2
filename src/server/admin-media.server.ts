import { storageSupabase } from "./supabase.server";
import { imageHeader, MAX_STORED_BYTES, MAX_PHOTO_SIDE } from "../domain/image";
import { readFormBody } from "./request-body.server";
import { routePathname } from "../domain/routePathname.mjs";

// The browser accepts camera originals up to 15 MB and sends prepared bytes below
// the bucket limit. Enforce the smaller limit again before buffering or storing.
const MAX_UPLOAD = MAX_STORED_BYTES;
export const mediaFilename =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:png|jpg|webp|gif)$/;

export async function readAdminForm(request: Request): Promise<FormData> {
  const path = routePathname(new URL(request.url).pathname)
    .replace(/\/+$/, "")
    .toLowerCase();
  const limit =
    path === "/admin/login"
      ? 16 * 1024
      : request.headers.get("content-type")?.startsWith("multipart/form-data")
        ? MAX_UPLOAD + 1024 * 1024
        : 1024 * 1024;
  return readFormBody(request, limit);
}

export async function saveAdminImage(
  file: FormDataEntryValue | null,
): Promise<{ url: string; file: string } | null> {
  if (!file || typeof file === "string" || file.size === 0) return null;
  if (file.size > MAX_UPLOAD)
    throw new Error("Uploaded images must be smaller than 5 MB. Animated GIFs are uploaded unchanged.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { extension, width, height } = imageHeader(bytes);
  if (extension !== "webp" && extension !== "gif")
    throw new Error("Prepare this photo in the admin editor before uploading it.");
  if (extension !== "gif" && Math.max(width, height) > MAX_PHOTO_SIDE)
    throw new Error("Prepare this photo in the admin editor first (maximum 1600 px).");
  if (extension === "webp") {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let offset = 12; offset + 8 <= bytes.length;) {
      const kind = String.fromCharCode(...bytes.subarray(offset, offset + 4));
      if (["EXIF", "XMP ", "ANIM", "ANMF"].includes(kind))
        throw new Error("Prepare this photo in the admin editor to remove hidden metadata.");
      const length = view.getUint32(offset + 4, true);
      offset += 8 + length + (length & 1);
    }
  }
  const filename = `${crypto.randomUUID()}.${extension}`;
  const bucket = storageSupabase().storage.from("product-images");
  const { error } = await bucket.upload(filename, bytes, {
    contentType: `image/${extension}`,
    upsert: false,
  });
  if (error) throw new Error("Image upload failed.");
  return { url: bucket.getPublicUrl(filename).data.publicUrl, file: filename };
}

export async function removeFailedUpload(path: string) {
  const { error } = await storageSupabase()
    .storage.from("product-images")
    .remove([path]);
  if (error)
    throw new Error("The photo could not be removed. Please try again.");
}
