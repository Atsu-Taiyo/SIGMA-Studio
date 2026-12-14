import type { DocumentReference } from "@/features/document";
import { readDocumentReference, referenceTargetId, sharedDocumentNodeId, sharedDocumentReference } from "@/lib/document-reference";
import type { LocalDocumentMetadata, LocalSigmaDocStore } from "../electron/local-sigma-doc-store";
import { loadDocumentForFile } from "./sigma-doc-mcp-store";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const sharedNodeId = (file: LocalDocumentMetadata) => file.sharing?.target.catalogNodeId ?? file.nodeId;
const targetKey = ({ kind, id }: DocumentReference) => `${kind}:${referenceTargetId(id)}`;

/** Every `reference` in `value`, replaced by what `change` makes of it. */
function mapReferences(value: unknown, change: (reference: DocumentReference) => DocumentReference): unknown {
  if (Array.isArray(value)) return value.map((child) => mapReferences(child, change));
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => {
    if (key !== "reference" || child === null || child === undefined) return [key, mapReferences(child, change)];
    const reference = readDocumentReference(child);
    if (!reference) throw new Error('reference は {kind:"document", id:"…"} の形で指定してください。外すときは null です。');
    return [key, change(reference)];
  }));
}

function listTargets(value: unknown): Map<string, DocumentReference> {
  const targets = new Map<string, DocumentReference>();
  mapReferences(value, (reference) => {
    targets.set(targetKey(reference), reference);
    return reference;
  });
  return targets;
}

/**
 * The arguments of a body tool with the references in them naming what opens them. A shared material is named by its
 * number in the catalog (`catalog_…`), the one that is the same on every device; the tools name a material by its
 * `fileId` everywhere else, so one written here is looked up. A number that names nothing would only show when a
 * reader clicks the text, so it is refused. What the material already refers to stays as it is: it may come from
 * another member's device.
 */
export async function resolveReferenceTargets(
  store: LocalSigmaDocStore,
  args: Record<string, unknown>,
  listMaterials: () => Promise<readonly { id: string }[]>,
): Promise<Record<string, unknown>> {
  const written = listTargets(args);
  if (written.size === 0) return args;
  const held = listTargets((await loadDocumentForFile(store, String(args.fileId))).document);
  const files = await store.listFiles();
  const resolved = new Map<string, DocumentReference>();
  for (const [key, reference] of written) {
    if (held.has(key)) continue;
    const id = referenceTargetId(reference.id);
    if (reference.kind === "material") {
      if ((await listMaterials()).some((material) => material.id === id)) continue;
      throw new Error(`参照先の素材が見つかりません: ${id}。list_materials の id を指定してください。教材は変えていません。`);
    }
    const nodeId = sharedDocumentNodeId(reference);
    const number = nodeId ?? id;
    const file = files.find((item) => item.fileId === number || sharedNodeId(item) === number);
    const target = file && sharedNodeId(file);
    if (target) resolved.set(key, sharedDocumentReference(target));
    // Where no shared material is listed (a `.sigma` file, signed out), a well-formed number cannot be looked up.
    else if (!file && (nodeId === undefined || files.some(sharedNodeId))) {
      throw new Error(`参照先の教材が見つかりません: ${id}。list_local_documents にある教材の fileId か、共有教材なら catalog_<nodeId> を指定してください。教材は変えていません。`);
    }
  }
  return mapReferences(args, (reference) => {
    const target = resolved.get(targetKey(reference));
    return target && target.id !== referenceTargetId(reference.id) ? target : reference;
  }) as Record<string, unknown>;
}
