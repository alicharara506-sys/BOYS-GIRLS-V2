import { getServerEnv } from "./env.server";
import { imageHeader, MAX_STORED_BYTES, MAX_PHOTO_SIDE } from "../domain/image";
import { readFormBody } from "./request-body.server";

// The browser accepts camera originals up to 15 MB and sends prepared bytes below
// the bucket limit. Enforce the smaller limit again before buffering or storing.
const MAX_UPLOAD = MAX_STORED_BYTES;
export const mediaFilename =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:png|jpg|webp|gif)$/;

export async function readAdminForm(request: Request): Promise<FormData> {
  const limit =
    request.headers.get("content-type")?.startsWith("multipart/form-data")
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
  await images().put(filename, bytes, { httpMetadata: { contentType: `image/${extension}` } });
  // Served by the Worker from R2 (see workers/app.ts), on the shop's own domain.
  return { url: `/media/${filename}`, file: filename };
}

function images() {
  const bucket = getServerEnv().IMAGES;
  if (!bucket) throw new Error("The R2 photo bucket (IMAGES) is not configured.");
  return bucket;
}

export async function removeFailedUpload(path: string) {
  if (!mediaFilename.test(path)) return;
  await images().delete(path);
}

// Public photo delivery: only names this app generates, immutable once uploaded.
export async function serveMedia(pathname: string, bucket: R2Bucket | undefined) {
  const name = pathname.slice("/media/".length);
  if (!bucket || !mediaFilename.test(name)) return null;
  const object = await bucket.get(name);
  if (!object) return new Response("Not found", { status: 404 });
  return new Response(object.body, {
    headers: {
      "Content-Type": object.httpMetadata?.contentType || "application/octet-stream",
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      ETag: object.httpEtag,
    },
  });
}
