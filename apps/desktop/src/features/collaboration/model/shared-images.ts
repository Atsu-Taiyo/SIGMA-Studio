import type { SigmaDocument } from "@/features/document";
import { isObject } from "./value";

const REFERENCE = "sigma-doc-storage://";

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
