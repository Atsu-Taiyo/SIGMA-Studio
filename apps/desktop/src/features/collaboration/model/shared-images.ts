import type { SigmaDocument } from "@/features/document";
import { sha256 } from "@/features/document/model/sha256";
import { fromBase64, MAX_ASSET_BYTES } from "./protocol";
import { isObject } from "./value";

const REFERENCE = "sigma-doc-storage://";

export interface SharedImage {
  type: string;
  bytes: Uint8Array<ArrayBuffer>;
}

export function parseSharedImage(source: string): SharedImage {
  const read = (type: string, decode: () => Uint8Array): SharedImage => {
    let bytes: Uint8Array;
    try { bytes = decode(); } catch { throw new Error("INVALID_ASSET"); }
    if (!bytes.length || bytes.length > MAX_ASSET_BYTES) throw new Error("INVALID_ASSET");
    return { type, bytes: bytes as Uint8Array<ArrayBuffer> };
  };
  if (/^data:image\/svg\+xml(?:;charset=utf-8)?,/.test(source))
    return read("image/svg+xml", () => new TextEncoder().encode(decodeURIComponent(source.slice(source.indexOf(",") + 1))));
  const match = /^data:(image\/(?:png|jpeg|webp|gif|svg\+xml));base64,([A-Za-z0-9+/=\r\n]+)$/.exec(source);
  if (!match || source.length > MAX_ASSET_BYTES * 1.4) throw new Error("INVALID_ASSET");
  return read(match[1], () => fromBase64(match[2].replace(/[\r\n]+/g, ""), MAX_ASSET_BYTES));
}

/** The name of an image which a share began with: the SHA-256 of its bytes. */
export const contentAssetId = (bytes: Uint8Array): string => Array.from(sha256(bytes), byte => byte.toString(16).padStart(2, "0")).join("");

/**
 * What is shared names its images and does not hold them. Drafts and initial documents use the same content-addressed names. `name`
 * can be a faster way to the same one.
 */
export async function prepareSharedAssets<T>(
  input: T, upload: (assetId: string, image: SharedImage, source: string) => Promise<void>, name: (bytes: Uint8Array) => string = contentAssetId,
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
      if (source.startsWith(REFERENCE)) return;
      if (!source.startsWith("data:")) throw new Error("ASSET_SOURCE_UNAVAILABLE");
      const image = parseSharedImage(source);
      const assetId = name(image.bytes);
      await upload(assetId, image, source);
      value.props.src = REFERENCE + assetId;
    }
    for (const child of Object.values(value)) await visit(child);
  };
  await visit(result);
  return result;
}

/**
 * A shared material with its images inside. Their references name images of that material only: a document of its own could not read
 * them. An image that cannot be had keeps its reference.
 */
export async function withAssets(document: SigmaDocument, load: (id: string) => string | Promise<string>): Promise<SigmaDocument> {
  const known = new Map<string, Promise<string | undefined>>();
  const source = (id: string) => {
    if (!known.has(id)) known.set(id, Promise.resolve().then(() => load(id)).catch(() => undefined));
    return known.get(id)!;
  };
  const visit = async (value: unknown): Promise<unknown> => {
    if (Array.isArray(value)) return Promise.all(value.map(visit));
    if (!isObject(value)) return value;
    return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, child]) => [key,
      key === "src" && typeof child === "string" && child.startsWith(REFERENCE)
        ? await source(child.slice(REFERENCE.length).replace(/\?.*$/, "")) ?? child : await visit(child)] as const)));
  };
  return await visit(document) as SigmaDocument;
}
