import { z } from "zod";
import type { CatalogNode } from "@/features/collaboration/model/catalog";
import { MAX_DOCUMENT_BYTES } from "@/features/collaboration/model/protocol";
import { repairIdsForSharing } from "@/features/collaboration/model/shareable-ids";
import { collectIds } from "@/features/collaboration/model/shared-document";
import { contentHash, stableValue, type ObjectValue } from "@/features/collaboration/model/value";
import type { SigmaBlock, SigmaDocument } from "@/features/document";
import { AiEditSessionDraftSchema, createAiEditSessionDocumentDraft } from "@/lib/ai/sigma-doc-edit-schema";
import { searchSigmaDocLibrary, type LibrarySearchDocumentInput } from "@/lib/ai/sigma-doc-library-search";
import { createBlankDocument } from "@/lib/blank-document";
import { createId } from "@/lib/id";
import { getDocumentIssues, parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { contentBlocks, ContentInputShape, type ProblemInput } from "./material-content";
import { countPageFigures, materialBlockText, materialOutline } from "./material-text";
import {
  approveDrafts, describeServerFailure, initializeMaterial, loadCatalog, readSnapshot, reserveMaterial,
  SigmaToolError, whoami, type Catalog, type SigmaCollaboration,
} from "./server";
import { refusalMessage, summaries, type AppLocale, type RefusalCode } from "./messages";
import { CollaborationHttpError } from "@/features/collaboration/client/transport";

/**
 * The tools of the Sigma Studio app for ChatGPT (first version). They read and add to the materials
 * the person shares through their Sigma Studio account, and nothing else: there is no tool that
 * deletes, moves or rewrites existing text. Every result leaves out the internal user, grant, node
 * and block IDs, and every formula is TeX.
 *
 * The module runs on Cloudflare Workers (no Node APIs, no state between calls): the Internal Worker
 * vendors it with the rest of `apps/desktop/src` and makes one MCP server per request.
 */

/** What the host (the Internal Worker, `apps/chatgpt-mcp`) gives the tools. Agreed with Internal on 2026-12-17. */
export interface SigmaChatGptContext {
  /** A request to the collaboration Worker's agent API. The host adds the authorization; the tools never see a secret. */
  collaboration: SigmaCollaboration;
  /**
   * The link that opens a material in Sigma Studio, from its catalog node ID (what the app's share link
   * `sigma-studio://share/document/<id>` names). The host serves it as an https page that opens the app:
   * a press in ChatGPT carries no sign-in, so the page cannot look up a material by its other IDs.
   */
  openUrl(catalogNodeId: string): string;
  /** The language of the person's ChatGPT session, for what the tools say. */
  locale: AppLocale;
  /** The day an identical create request counts as a retry of. Tests pass a fixed clock. */
  now?: () => Date;
}

/** OpenAI requires all three hints on every tool (Plugin guidelines). The values are those of the submission plan. */
export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  openWorldHint: boolean;
}

export interface ToolResult {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface ChatGptAppTool<Input extends z.ZodRawShape = z.ZodRawShape, Output extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  inputSchema: Input;
  outputSchema: Output;
  annotations: ToolAnnotations;
  run(input: z.infer<z.ZodObject<Input>>): Promise<{ summary: string; result: z.infer<z.ZodObject<Output>> }>;
}

const READ: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const ADD: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

const SEARCH_SCAN_LIMIT = 30;
const SNAPSHOT_CONCURRENCY = 4;
const MAX_OUTLINE = 100;

const materialId = z.string().trim().min(1).max(180).describe("A materialId from list_materials or search_materials.");
const folderPath = z.string().describe("Where the material is, as folder names joined by \" / \".");
const updatedAt = z.string().describe("When the material last changed (ISO 8601).");
const openUrl = z.string().describe("A link that opens the material in Sigma Studio.");
const MaterialSummary = z.object({ materialId: z.string(), title: z.string(), folderPath, updatedAt, canEdit: z.boolean() });

const titleInput = z.string().trim().min(1).refine((value) => Array.from(value).length <= 240, "Use at most 240 characters.")
  .describe("The material's title.");

function refuse(code: RefusalCode, detail?: string): never {
  throw new SigmaToolError(code, detail);
}

const unknownDate = new Date(0).toISOString();
const updated = (node: CatalogNode) => node.updatedAt ?? node.createdAt ?? unknownDate;

function pathOf(catalog: Catalog, node: CatalogNode, root: string): string {
  const names: string[] = [];
  const seen = new Set([node.id]);
  let parentId = node.parentId;
  while (parentId && !seen.has(parentId)) {
    const parent = catalog.nodes.get(parentId);
    if (!parent) break;
    names.unshift(parent.name);
    seen.add(parent.id);
    parentId = parent.parentId;
  }
  return names.length ? names.join(" / ") : root;
}

function summary(catalog: Catalog, node: CatalogNode, root: string) {
  return {
    materialId: node.sharedDocumentId!, title: node.name, folderPath: pathOf(catalog, node, root),
    updatedAt: updated(node), canEdit: node.capabilities.editDocument,
  };
}

function byRecent(catalog: Catalog): CatalogNode[] {
  return [...catalog.materials.values()].sort((a, b) => Date.parse(updated(b)) - Date.parse(updated(a)));
}

async function mapLimited<T, R>(items: T[], limit: number, map: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await map(items[index]);
    }
  }));
  return results;
}

/** Which top-level block (1-based) holds each ID, so a search hit is told by its place. */
function blockNumbers(document: SigmaDocument): Map<string, number> {
  const numbers = new Map<string, number>();
  document.content.forEach((block, index) => {
    for (const id of collectIds(block as unknown as ObjectValue).keys()) numbers.set(id, index + 1);
  });
  return numbers;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A UUID (version 8 layout) named by `text`, so the same request is the same server operation. */
async function uuidFrom(text: string): Promise<string> {
  const hex = (await sha256Hex(text)).slice(0, 32).split("");
  hex[12] = "8";
  hex[16] = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const value = hex.join("");
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

function contentCount(input: { content?: string; problems?: ProblemInput[] }): number {
  return (input.content?.trim() ? 1 : 0) + (input.problems?.length ?? 0);
}

/** The folder a new material goes in, by its names, or the top of the person's shared materials. */
function placeOf(catalog: Catalog, folder: CatalogNode | undefined, root: string): string {
  if (!folder) return root;
  const parent = pathOf(catalog, folder, root);
  return parent === root ? folder.name : `${parent} / ${folder.name}`;
}

export function createChatGptAppTools(context: SigmaChatGptContext): ChatGptAppTool[] {
  const server = context.collaboration;
  const link = (node: { id: string }) => context.openUrl(node.id);
  const now = context.now ?? (() => new Date());
  const t = summaries(context.locale);
  const root = t.sharedWithMe;

  const listMaterials: ChatGptAppTool = {
    name: "list_materials",
    title: "List materials",
    description: "Lists the Sigma Studio materials and folders this account can see, newest first. Only materials saved to the account (shared materials) are listed; materials kept only on a computer are not. Use folderId to list one folder.",
    inputSchema: {
      folderId: z.string().trim().min(1).max(180).optional().describe("A folderId from an earlier list_materials result."),
      limit: z.number().int().min(1).max(100).optional().describe("How many materials to return (default 50)."),
    },
    outputSchema: {
      materials: z.array(MaterialSummary),
      folders: z.array(z.object({ folderId: z.string(), path: z.string(), materialCount: z.number().int() })),
      total: z.number().int().describe("Materials in the listed place."),
      truncated: z.boolean(),
    },
    annotations: READ,
    async run(input) {
      const { folderId, limit = 50 } = input as { folderId?: string; limit?: number };
      const catalog = await loadCatalog(server);
      if (folderId) {
        const folder = catalog.nodes.get(folderId);
        if (!folder || folder.kind === "document") refuse("NOT_FOUND");
      }
      const inPlace = byRecent(catalog).filter((node) => !folderId || node.parentId === folderId);
      const folders = [...catalog.nodes.values()]
        .filter((node) => node.kind !== "document" && (!folderId || node.parentId === folderId))
        .map((node) => ({
          folderId: node.id,
          path: placeOf(catalog, node, root),
          materialCount: [...catalog.materials.values()].filter((material) => material.parentId === node.id).length,
        }));
      const materials = inPlace.slice(0, limit).map((node) => summary(catalog, node, root));
      return {
        summary: t.listed(inPlace.length, Math.min(limit, inPlace.length)),
        result: { materials, folders, total: inPlace.length, truncated: inPlace.length > limit },
      };
    },
  };

  const searchMaterials: ChatGptAppTool = {
    name: "search_materials",
    title: "Search materials",
    description: `Searches this account's Sigma Studio materials by words in the title, body text, formulas (TeX) and problems. Titles of every material are searched; body text is searched in the ${SEARCH_SCAN_LIMIT} most recently changed materials. Use scope "problems" to find only problems. Results show where each match is (block number) so read_material can open that part.`,
    inputSchema: {
      query: z.string().trim().min(1).max(200).describe("Words to look for. Several words must all appear."),
      scope: z.enum(["all", "problems"]).optional().describe("\"problems\" searches only inside problems."),
      limit: z.number().int().min(1).max(20).optional().describe("How many materials to return (default 8)."),
    },
    outputSchema: {
      results: z.array(MaterialSummary.extend({
        matches: z.array(z.object({ block: z.number().int().nullable(), excerpt: z.string() })),
      })),
      totalMatching: z.number().int(),
      bodySearched: z.number().int().describe("Materials whose body text was searched."),
      total: z.number().int().describe("Materials this account can see."),
      unreadable: z.number().int().describe("Materials that could not be read and were searched by title only."),
    },
    annotations: READ,
    async run(input) {
      const { query, scope = "all", limit = 8 } = input as { query: string; scope?: "all" | "problems"; limit?: number };
      const catalog = await loadCatalog(server);
      const recent = byRecent(catalog);
      const scanned = recent.slice(0, SEARCH_SCAN_LIMIT);
      let unreadable = 0;
      const documents = (await mapLimited(scanned, SNAPSHOT_CONCURRENCY, async (node) => {
        try {
          return { node, document: (await readSnapshot(server, node.sharedDocumentId!)).document };
        } catch (error) {
          if (error instanceof CollaborationHttpError && (error.status === 401 || error.status === 429)) throw error;
          unreadable += 1;
          return null;
        }
      })).filter((item) => item !== null);
      const inputs: LibrarySearchDocumentInput[] = documents.map(({ node, document }) => ({
        fileId: node.sharedDocumentId!, title: node.name, updatedAt: updated(node), document,
      }));
      const found = searchSigmaDocLibrary(inputs, query, { scope, limit: 20 });
      const numbers = new Map<string, Map<string, number>>(documents.map(({ node, document }) => [node.sharedDocumentId!, blockNumbers(document)]));
      const terms = query.toLocaleLowerCase().split(/\s+/u).filter(Boolean);
      const hits = found.documents.map((hit) => ({
        ...summary(catalog, catalog.materials.get(hit.fileId)!, root),
        matches: hit.matches.map((match) => ({ block: numbers.get(hit.fileId)?.get(match.blockId) ?? null, excerpt: match.excerpt })),
      }));
      // Materials whose body was not read are still found by title (problems have no title).
      const read = new Set(documents.map(({ node }) => node.sharedDocumentId!));
      const titleHits = scope === "all" ? recent.filter((node) => !read.has(node.sharedDocumentId!)
        && terms.every((term) => node.name.toLocaleLowerCase().includes(term))) : [];
      const results = [...hits, ...titleHits.map((node) => ({ ...summary(catalog, node, root), matches: [] }))];
      return {
        summary: t.found(results.length),
        result: {
          results: results.slice(0, limit),
          totalMatching: found.totalMatchingDocuments + titleHits.length,
          bodySearched: documents.length,
          total: recent.length,
          unreadable,
        },
      };
    },
  };

  const readMaterial: ChatGptAppTool = {
    name: "read_material",
    title: "Read a material",
    description: "Reads one Sigma Studio material: its outline (headings and problems) and the text of a range of blocks as Markdown, with every formula in TeX. Blocks are numbered from 1 in body order; read a long material in parts with fromBlock. Figures drawn on the page are counted but not described.",
    inputSchema: {
      materialId,
      fromBlock: z.number().int().min(1).optional().describe("The first block to read (default 1)."),
      maxBlocks: z.number().int().min(1).max(200).optional().describe("How many blocks to read (default 60)."),
    },
    outputSchema: {
      title: z.string(),
      folderPath,
      updatedAt,
      canEdit: z.boolean(),
      blockCount: z.number().int(),
      pageFigures: z.number().int().describe("Shapes, graphs and tables drawn on the page, which are not shown as text."),
      outline: z.array(z.object({ block: z.number().int(), kind: z.string(), text: z.string() })),
      blocks: z.array(z.object({ block: z.number().int(), kind: z.string(), text: z.string() })),
      nextBlock: z.number().int().nullable().describe("Where to continue reading, or null at the end."),
      openUrl,
    },
    annotations: READ,
    async run(input) {
      const { materialId: id, fromBlock = 1, maxBlocks = 60 } = input as { materialId: string; fromBlock?: number; maxBlocks?: number };
      const catalog = await loadCatalog(server);
      const node = catalog.materials.get(id) ?? refuse("NOT_FOUND");
      const { document } = await readSnapshot(server, id);
      const content = document.content;
      if (fromBlock > Math.max(content.length, 1)) refuse("BLOCK_OUT_OF_RANGE", `blockCount: ${content.length}`);
      const end = Math.min(content.length, fromBlock - 1 + maxBlocks);
      const blocks = content.slice(fromBlock - 1, end).map((block, offset) => materialBlockText(block, fromBlock - 1 + offset));
      return {
        summary: t.read(document.metadata.title || node.name, fromBlock, end, content.length),
        result: {
          title: document.metadata.title || node.name,
          folderPath: pathOf(catalog, node, root),
          updatedAt: updated(node),
          canEdit: node.capabilities.editDocument,
          blockCount: content.length,
          pageFigures: countPageFigures(document),
          outline: materialOutline(document, MAX_OUTLINE),
          blocks,
          nextBlock: end < content.length ? end + 1 : null,
          openUrl: link(node),
        },
      };
    },
  };

  const createMaterial: ChatGptAppTool = {
    name: "create_material",
    title: "Create a material",
    description: "Creates a new Sigma Studio material in this account from Markdown text (with TeX formulas) and problems, and returns a link that opens it in Sigma Studio for layout and printing. It never changes an existing material. Calling it again with the same title and content on the same day returns the same material instead of a copy.",
    inputSchema: {
      title: titleInput,
      folderId: z.string().trim().min(1).max(180).optional()
        .describe("A folderId from list_materials to create the material in. Required when this connection may only use certain folders."),
      ...ContentInputShape,
    },
    outputSchema: {
      materialId: z.string(), title: z.string(), folderPath, blockCount: z.number().int(), openUrl,
    },
    annotations: ADD,
    async run(input) {
      const { title, folderId, content, problems } = input as { title: string; folderId?: string; content?: string; problems?: ProblemInput[] };
      const identity = await whoami(server);
      if (identity.access !== "write" || identity.canCreate !== true) {
        refuse("CREATION_FORBIDDEN");
      }
      const catalog = await loadCatalog(server);
      let parent: CatalogNode | undefined;
      if (folderId) {
        parent = catalog.nodes.get(folderId);
        if (!parent || parent.kind === "document") refuse("NOT_FOUND");
        if (!parent.capabilities.createChildren) refuse("FOLDER_FORBIDDEN");
      } else if (identity.nodeIds !== null) {
        refuse("FOLDER_REQUIRED");
      }

      const blocks = contentBlocks({ content, problems });
      const blank = createBlankDocument(title);
      const draft: SigmaDocument = blocks.length ? { ...blank, content: withBodyAfterProblem(blocks) } : blank;
      let document: SigmaDocument;
      try {
        document = parseSigmaDocument(draft);
      } catch {
        refuse("INVALID_CONTENT");
      }
      const issues = getDocumentIssues(document);
      if (issues.length) refuse("INVALID_CONTENT", issues.slice(0, 5).join("\n"));
      const shared = repairIdsForSharing(document as unknown as ObjectValue).document;
      if (new TextEncoder().encode(JSON.stringify(shared)).byteLength > MAX_DOCUMENT_BYTES) {
        refuse("DOCUMENT_LIMIT");
      }

      const parentId = parent?.id ?? null;
      const day = now().toISOString().slice(0, 10);
      let operationId = await uuidFrom(stableValue({ title, parentId, content: content ?? "", problems: problems ?? [], day }));
      for (let attempt = 0; ; attempt++) {
        try {
          const receipt = await reserveMaterial(server, { operationId, title, parentId });
          if (receipt.state === "initializing") {
            await initializeMaterial(server, receipt.sharedDocumentId, { operationId, document: shared });
          }
          return {
            summary: t.created(title, link({ id: receipt.nodeId })),
            result: {
              materialId: receipt.sharedDocumentId,
              title,
              folderPath: placeOf(catalog, parent, root),
              blockCount: blocks.length,
              openUrl: link({ id: receipt.nodeId }),
            },
          };
        } catch (error) {
          // Only the server knows no material could have been made with that ID; then it may be tried once more.
          if (attempt || !(error instanceof CollaborationHttpError && error.status === 410 && error.message === "CREATION_EXPIRED")) throw error;
          operationId = crypto.randomUUID();
        }
      }
    },
  };

  const addToMaterial: ChatGptAppTool = {
    name: "add_to_material",
    title: "Add to a material",
    description: "Adds Markdown text (with TeX formulas) and problems at the end of an existing Sigma Studio material. Existing content is never changed or removed. Sigma Studio keeps the version from before the first AI change, which can be restored from the version history in Sigma Studio.",
    inputSchema: { materialId, ...ContentInputShape },
    outputSchema: { title: z.string(), addedBlocks: z.number().int(), openUrl },
    annotations: ADD,
    async run(input) {
      const { materialId: id, content, problems } = input as { materialId: string; content?: string; problems?: ProblemInput[] };
      if (!contentCount({ content, problems })) refuse("NOTHING_TO_ADD");
      const identity = await whoami(server);
      if (identity.access !== "write") refuse("READ_ONLY");
      const catalog = await loadCatalog(server);
      const node = catalog.materials.get(id) ?? refuse("NOT_FOUND");
      if (!node.capabilities.editDocument) refuse("EDITOR_REQUIRED");
      const snapshot = await readSnapshot(server, id);
      if (snapshot.role === "viewer") refuse("EDITOR_REQUIRED");
      const blocks = contentBlocks({ content, problems });
      if (!blocks.length) refuse("NOTHING_TO_ADD");
      const anchor = snapshot.document.content.at(-1);
      const stored = anchor && collectIds(snapshot.raw).get(anchor.id);
      if (!anchor || !stored) refuse("NO_BODY");

      const draft = AiEditSessionDraftSchema.parse({
        summary: "Added from ChatGPT",
        plan: [`Add ${blocks.length} block(s) at the end`],
        operations: blocks.map((block, index) => ({
          operation: "insertAfter",
          summary: "Added from ChatGPT",
          targetId: index ? blocks[index - 1].id : anchor.id,
          insertedBlock: block,
        })),
      });
      // The server replays the same draft (`createAiEditSessionDocumentDraft`); refusing here explains why.
      try {
        createAiEditSessionDocumentDraft(snapshot.document, null, draft);
      } catch {
        refuse("INVALID_CONTENT");
      }
      await approveDrafts(server, id, {
        operationId: crypto.randomUUID(),
        epoch: snapshot.epoch,
        preconditions: [{ id: anchor.id, hash: await contentHash(stored) }],
        drafts: [draft],
      });
      const title = snapshot.document.metadata.title || node.name;
      return {
        summary: t.added(title, blocks.length, link(node)),
        result: { title, addedBlocks: blocks.length, openUrl: link(node) },
      };
    },
  };

  const getProfile: ChatGptAppTool = {
    name: "get_profile",
    title: "Show the connected account",
    description: "Shows which Sigma Studio account is connected and what this connection may do (read, create, add), with the number of materials it can see. Contains no email address.",
    inputSchema: {},
    outputSchema: {
      displayName: z.string().nullable(),
      canRead: z.boolean(),
      canCreate: z.boolean(),
      canAdd: z.boolean(),
      folders: z.enum(["all", "selected"]).describe("Whether this connection may use every folder or only selected ones."),
      materialCount: z.number().int(),
    },
    annotations: READ,
    async run() {
      const identity = await whoami(server);
      const catalog = await loadCatalog(server);
      const result = {
        displayName: identity.displayName ?? null,
        canRead: true,
        canCreate: identity.access === "write" && identity.canCreate === true,
        canAdd: identity.access === "write",
        folders: identity.nodeIds === null ? "all" as const : "selected" as const,
        materialCount: catalog.materials.size,
      };
      return {
        summary: t.profile(result.displayName, result.materialCount),
        result,
      };
    },
  };

  return [listMaterials, searchMaterials, readMaterial, createMaterial, addToMaterial, getProfile];
}

/** A problem at the very end leaves no place to type after it in the editor, as the app's own insertion avoids. */
function withBodyAfterProblem(blocks: SigmaBlock[]): SigmaBlock[] {
  return blocks.at(-1)?.type === "problem"
    ? [...blocks, { type: "paragraph", id: createId("p"), children: [{ type: "text", text: "" }] }]
    : blocks;
}

/** Runs one tool and shapes the MCP result; a refusal is a tool error the model can read and explain. */
export async function callChatGptAppTool(tool: ChatGptAppTool, input: unknown, locale: AppLocale): Promise<ToolResult> {
  const fail = (code: RefusalCode, detail?: string): ToolResult => ({
    isError: true,
    content: [{ type: "text", text: `${refusalMessage(code, locale)}${detail ? ` (${detail})` : ""} [${code}]` }],
  });
  const parsed = z.object(tool.inputSchema).strict().safeParse(input ?? {});
  if (!parsed.success) {
    return fail("INVALID_INPUT", parsed.error.issues.slice(0, 5).map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "));
  }
  try {
    const { summary, result } = await tool.run(parsed.data);
    return { content: [{ type: "text", text: summary }], structuredContent: result };
  } catch (error) {
    const failure = describeServerFailure(error);
    return fail(failure.code, failure.detail);
  }
}
