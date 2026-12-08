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
      const assetId = createHash("sha256").update(image.bytes).digest("hex");
      await upload(assetId, image, source);
      value.props.src = `sigma-doc-storage://${assetId}`;
    }
    for (const child of Object.values(value)) await visit(child);
  };
  await visit(result);
  return result;
}
