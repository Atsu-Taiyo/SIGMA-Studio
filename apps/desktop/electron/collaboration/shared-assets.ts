import { createHash } from "node:crypto";
import { MAX_ASSET_BYTES } from "@/features/collaboration/model/protocol";
import { isObject } from "@/features/collaboration/model/value";

interface SharedImage {
  type: string;
  bytes: Uint8Array<ArrayBuffer>;
}

export function parseSharedImage(source: string): SharedImage {
  if (source.startsWith("data:image/svg+xml,") || source.startsWith("data:image/svg+xml;charset=utf-8,")) {
    const bytes = new TextEncoder().encode(decodeURIComponent(source.slice(source.indexOf(",") + 1)));
    if (!bytes.length || bytes.length > MAX_ASSET_BYTES) throw new Error("INVALID_ASSET");
    return { type: "image/svg+xml", bytes };
  }
  const match = /^data:(image\/(?:png|jpeg|webp|gif|svg\+xml));base64,([A-Za-z0-9+/=\r\n]+)$/.exec(source);
  if (!match || source.length > MAX_ASSET_BYTES * 1.4) throw new Error("INVALID_ASSET");
  const bytes = new Uint8Array(Buffer.from(match[2], "base64"));
  if (!bytes.length || bytes.length > MAX_ASSET_BYTES) throw new Error("INVALID_ASSET");
  return { type: match[1], bytes };
}

/**
 * How a material refers to a shared image: `sigma-doc-storage://<id>`, the only form the sharing server
 * accepts (the document schema also allows older forms). An image shared with the material
 * (`prepareSharedAssets`) or put back by a repair is named by its content (`contentAssetId`); one added
 * in a shared session gets a random UUID (`renderer/session.ts`). The app and the CLI find and read
 * images through these, so both take every id the app writes.
 */
export const STORAGE_SOURCE = /^sigma-doc-storage:\/\/([A-Za-z0-9_-]{1,180})$/;

/** The `sigma-doc-storage://` image ids a document refers to. */
export function storageAssetIds(document: unknown): string[] {
  const ids = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      const match = STORAGE_SOURCE.exec(value);
      if (match) ids.add(match[1]);
      return;
    }
    if (Array.isArray(value)) {
      for (const child of value) visit(child);
      return;
    }
    if (isObject(value)) for (const child of Object.values(value)) visit(child);
  };
  visit(document);
  return [...ids];
}

const CONTENT_ASSET_ID = /^[0-9a-f]{64}$/;

/** The id of an image named by its content: the SHA-256 of its bytes. */
export function contentAssetId(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Whether `bytes` the server returned for `assetId` are that image. An id named by content must be
 * their SHA-256. Any other id (a UUID from a shared session) names no content to check against, so
 * the server's response stands, as it does in the app.
 */
export function isSharedAssetContent(assetId: string, bytes: Uint8Array): boolean {
  return !CONTENT_ASSET_ID.test(assetId) || contentAssetId(bytes) === assetId;
}

/**
 * A shared image as the sharing server returns it. Its type is the response's Content-Type (the one
 * the image was uploaded with), never a guess from its bytes. The app and the CLI read shared images
 * through this one function, so a missing or unknown type is refused the same way (`INVALID_ASSET`).
 */
export function sharedImageSource(contentType: string | null, bytes: Uint8Array): string {
  const source = `data:${contentType};base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64")}`;
  parseSharedImage(source);
  return source;
}

/** Drafts and initial documents use the same content-addressed asset protocol. */
export async function prepareSharedAssets<T>(
  input: T,
  upload: (assetId: string, image: SharedImage, source: string) => Promise<void>,
): Promise<T> {
  const result = structuredClone(input);
  const visit = async (value: unknown): Promise<void> => {
    if (Array.isArray(value)) {
      for (const child of value) await visit(child);
      return;
    }
    if (!isObject(value)) return;
    if (value.type === "image" && typeof value.id === "string" && isObject(value.props) && typeof value.props.src === "string") {
      const source = value.props.src;
      if (source.startsWith("sigma-doc-storage://")) return;
      if (!source.startsWith("data:")) throw new Error("ASSET_SOURCE_UNAVAILABLE");
      const image = parseSharedImage(source);
      const assetId = contentAssetId(image.bytes);
      await upload(assetId, image, source);
      value.props.src = `sigma-doc-storage://${assetId}`;
    }
    for (const child of Object.values(value)) await visit(child);
  };
  await visit(result);
  return result;
}
