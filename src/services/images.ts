import type { BlogImage, ParsedAttachment, WorkerEnv } from "../types.ts";
import {
  createImage,
  deleteImageRecord,
  generateUniqueImageFilename,
  getImageByFilename,
} from "../db/queries.ts";
import { escapeHtml, logError, logInfo } from "../lib/utils.ts";

export const SUPPORTED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/svg+xml",
]);

export const MAX_IMAGE_SIZE = 10 * 1024 * 1024; // 10 MB

export function isSupportedImageType(mimeType: string): boolean {
  const base = mimeType.split(";")[0].trim().toLowerCase();
  return SUPPORTED_IMAGE_TYPES.has(base);
}

export function validateImageFile(file: { size: number; type: string }): { valid: boolean; error?: string } {
  if (file.size <= 0) {
    return { valid: false, error: "File is empty." };
  }
  if (file.size > MAX_IMAGE_SIZE) {
    return { valid: false, error: `File size too large. Maximum size is ${MAX_IMAGE_SIZE / (1024 * 1024)}MB.` };
  }
  if (!isSupportedImageType(file.type)) {
    return { valid: false, error: `Unsupported image type: ${file.type}.` };
  }
  return { valid: true };
}

export function getImageUrl(filename: string, baseUrl = ""): string {
  return `${baseUrl}/images/${encodeURIComponent(filename)}`;
}

export async function storeImageBytes(
  env: WorkerEnv,
  bytes: Uint8Array,
  originalFilename: string,
  mimeType: string,
  uploadedByEmail: string,
  options: { altText?: string; postSlug?: string } = {},
): Promise<BlogImage> {
  const normalizedMime = mimeType.split(";")[0].trim().toLowerCase() === "image/jpg"
    ? "image/jpeg"
    : mimeType.split(";")[0].trim().toLowerCase();

  const validation = validateImageFile({ size: bytes.byteLength, type: normalizedMime });
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  const filename = await generateUniqueImageFilename(env.DB, originalFilename);
  const blobKey = `images/${filename}`;

  await env.IMAGES_BUCKET.put(blobKey, bytes, {
    httpMetadata: {
      contentType: normalizedMime,
      cacheControl: "public, max-age=31536000, immutable",
    },
    customMetadata: {
      originalFilename,
      uploadedBy: uploadedByEmail,
    },
  });

  return createImage(env.DB, {
    filename,
    original_filename: originalFilename,
    mime_type: normalizedMime,
    file_size: bytes.byteLength,
    alt_text: options.altText ?? null,
    post_slug: options.postSlug ?? null,
    uploaded_by_email: uploadedByEmail,
    blob_key: blobKey,
  });
}

export async function storeImageFromFile(
  env: WorkerEnv,
  file: File,
  uploadedByEmail: string,
  options: { altText?: string; postSlug?: string } = {},
): Promise<BlogImage> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return storeImageBytes(env, bytes, file.name || "upload.jpg", file.type || "application/octet-stream", uploadedByEmail, options);
}

/**
 * Stream an image directly from R2 with immutable Cache-Control, ETag, and 304 support.
 */
export async function serveImageFromR2(
  env: WorkerEnv,
  filename: string,
  request: Request,
): Promise<Response> {
  const cleanName = filename.trim();
  if (!cleanName || cleanName.includes("..") || cleanName.includes("/")) {
    return new Response("Invalid image filename", { status: 400 });
  }

  const record = await getImageByFilename(env.DB, cleanName);
  const blobKey = record?.blob_key ?? `images/${cleanName}`;
  const object = await env.IMAGES_BUCKET.get(blobKey);

  if (!object) {
    return new Response("Image not found", { status: 404 });
  }

  const etag = object.httpEtag || `"${cleanName}"`;
  const ifNoneMatch = request.headers.get("if-none-match");
  if (ifNoneMatch && (ifNoneMatch === etag || ifNoneMatch === `W/${etag}` || ifNoneMatch.replace(/^W\//, "") === etag)) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  }

  const contentType = record?.mime_type || object.httpMetadata?.contentType || "application/octet-stream";
  const headers = new Headers({
    "Content-Type": contentType,
    "Cache-Control": "public, max-age=31536000, immutable",
    ETag: etag,
    "X-Content-Type-Options": "nosniff",
  });

  if (typeof object.size === "number") {
    headers.set("Content-Length", String(object.size));
  }
  if (contentType === "image/svg+xml") {
    headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
  }

  return new Response(object.body, { status: 200, headers });
}

export async function deleteImageCompletely(env: WorkerEnv, filename: string): Promise<boolean> {
  const record = await getImageByFilename(env.DB, filename);
  if (!record) return false;
  await env.IMAGES_BUCKET.delete(record.blob_key);
  return deleteImageRecord(env.DB, filename);
}

export interface ProcessedEmailImage {
  image: BlogImage;
  contentId?: string;
}

/**
 * Ingest all supported image attachments from a parsed MIME email into R2 + D1.
 */
export async function processEmailAttachments(
  env: WorkerEnv,
  attachments: ParsedAttachment[],
  uploadedByEmail: string,
  postSlug?: string,
): Promise<ProcessedEmailImage[]> {
  const processed: ProcessedEmailImage[] = [];

  for (const att of attachments) {
    if (!isSupportedImageType(att.contentType)) continue;
    try {
      const image = await storeImageBytes(env, att.content, att.filename, att.contentType, uploadedByEmail, {
        postSlug,
      });
      processed.push({ image, contentId: att.contentId });
      logInfo("email_image_stored", {
        originalFilename: att.filename,
        filename: image.filename,
        size: image.file_size,
        hasCid: Boolean(att.contentId),
      });
    } catch (error) {
      logError("email_image_store_failed", error, { originalFilename: att.filename });
    }
  }

  return processed;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Rewrite inline cid: and filename image references in email HTML/text to `/images/<filename>`,
 * and append any unreferenced image attachments cleanly as accessible <figure> elements.
 */
export function replaceImageReferencesInContent(
  content: string,
  processedImages: ProcessedEmailImage[],
): string {
  if (processedImages.length === 0) return content;

  let updated = content;
  const referenced = new Set<string>();

  // 1. Exact Content-ID matches first (cid:foo@bar)
  for (const { image, contentId } of processedImages) {
    if (!contentId) continue;
    const url = getImageUrl(image.filename);
    const cidRegex = new RegExp(`cid:${escapeRegex(contentId)}`, "gi");
    if (cidRegex.test(updated)) {
      updated = updated.replace(cidRegex, url);
      referenced.add(image.filename);
    }
  }

  // 2. Filename-based inline/cid/placeholder matches
  for (const { image } of processedImages) {
    const url = getImageUrl(image.filename);
    const orig = image.original_filename;
    const esc = escapeRegex(orig);

    const cidNameRegex = new RegExp(`cid:${esc}`, "gi");
    if (cidNameRegex.test(updated)) {
      updated = updated.replace(cidNameRegex, url);
      referenced.add(image.filename);
    }

    const srcNameRegex = new RegExp(`src=["'][^"']*${esc}["']`, "gi");
    if (srcNameRegex.test(updated)) {
      updated = updated.replace(srcNameRegex, `src="${url}"`);
      referenced.add(image.filename);
    }

    const placeholderRegex = new RegExp(`\\[(?:image:\\s*|Inline image\\s*)?${esc}\\]`, "gi");
    if (placeholderRegex.test(updated)) {
      const alt = escapeHtml(image.alt_text || orig);
      updated = updated.replace(placeholderRegex, `<img src="${url}" alt="${alt}" loading="lazy" decoding="async">`);
      referenced.add(image.filename);
    }
  }

  // 3. Fallback for any remaining unmatched cid: references (assign sequentially to unreferenced images)
  const unreferencedQueue = processedImages.filter((p) => !referenced.has(p.image.filename));
  let queueIdx = 0;
  updated = updated.replace(/src=(["'])cid:([^"']+)\1/gi, (full, quote: string) => {
    const next = unreferencedQueue[queueIdx] ?? processedImages[0];
    if (!next) return full;
    queueIdx++;
    referenced.add(next.image.filename);
    return `src=${quote}${getImageUrl(next.image.filename)}${quote}`;
  });

  // 4. Append remaining unreferenced attachments cleanly
  const remaining = processedImages.filter((p) => !referenced.has(p.image.filename));
  if (remaining.length > 0) {
    const figures = remaining
      .map(({ image }) => {
        const url = getImageUrl(image.filename);
        const label = escapeHtml(image.alt_text || image.original_filename);
        return `<figure class="post-attachment"><img src="${url}" alt="${label}" loading="lazy" decoding="async"><figcaption>${label}</figcaption></figure>`;
      })
      .join("\n");
    updated += `\n<div class="email-attachments">\n${figures}\n</div>`;
  }

  return updated;
}
