import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { estimateBlockRects, normalizeOverlaySnapshot, type OverlayShape, type SigmaDocument } from "@/features/document";
import { resolveShapePosition } from "@/features/drawing";
import { forgetMeasuredBlockLayouts, type BlockMeasurement } from "@/lib/ai/measured-block-layout";
import { multiColumnMaterial } from "../tests/helpers/multi-column-material";
import { LocalSigmaDocStore } from "../electron/local-sigma-doc-store";
import { LocalMcpEditProposalStore } from "../electron/local-sigma-doc-proposal-store";
import { createSigmaDocMcpServer } from "./sigma-doc-mcp-server-core";

type Payload = Record<string, unknown> & { ok: boolean; data: { toolResult: { changedIds: string[] }; verification: { placement?: { source: string; warnings: string[] }; diagnostics?: Array<{ code: string }> } } };

describe("figure tools place figures by where the app draws the body", () => {
  let directory: string;
  let client: Client;
  let fileId: string;
  let document: SigmaDocument;
  /** What the app answers: every block 1 column and 1 page away from the estimate, so the two cannot be confused. */
  let measured: Map<string, BlockMeasurement>;
  let measureRequests: number;

  async function open(columns: 2 | 3, app: "running" | "failing" | "closed" = "running", shapes: OverlayShape[] = []) {
    const material = multiColumnMaterial({ paper: "B4-landscape", columns });
    document = { ...material, pageLayout: { ...material.pageLayout!, overlay: { overlaySnapshot: { version: 1, shapes, assets: {} } } } };
    measured = new Map([...estimateBlockRects(document).values()].map(({ id, left, top, width, height }) => (
      [id, { id, left: left + 431, top: top + 1007, width, height }]
    )));
    const store = new LocalSigmaDocStore(directory);
    await store.initializeWorkspace({ initialDocument: document });
    fileId = (await store.listFiles())[0]!.fileId;
    const bridgeFile = path.join(directory, "render-bridge.json");
    if (app !== "closed") {
      await fs.writeFile(bridgeFile, JSON.stringify({ version: 1, url: "http://127.0.0.1:9", token: "secret", pid: 1, createdAt: new Date().toISOString() }));
    }
    const server = createSigmaDocMcpServer({ renderVisualPreviewDeps: {
      env: { ...process.env, SIGMA_STUDIO_RENDER_BRIDGE_FILE: bridgeFile },
      loadResvg: async () => null,
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        if (!String(input).endsWith("/measure-block-rects")) {
          return new Response(JSON.stringify({ ok: false, error: "preview unavailable" }), { status: 502 });
        }
        measureRequests += 1;
        expect((init?.headers as Record<string, string>).authorization).toBe("Bearer secret");
        return app === "failing"
          ? new Response(JSON.stringify({ ok: false, error: "renderer crashed" }), { status: 502 })
          : new Response(JSON.stringify({ ok: true, blocks: [...measured.values()] }), { status: 200 });
      }) as typeof fetch,
    } });
    client = new Client({ name: "block-rects-test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(a), server.connect(b)]);
  }

  async function call(name: string, args: Record<string, unknown>): Promise<Payload> {
    const result = await client.callTool({ name, arguments: { fileId, ...args } });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return result.structuredContent as Payload;
  }

  async function proposedShape({ data }: Payload): Promise<OverlayShape> {
    const proposals = new LocalMcpEditProposalStore(directory);
    const [record] = await proposals.listProposals({ status: "pending" });
    const { nextDocument } = (await proposals.loadProposal(record!.proposalId))!;
    return normalizeOverlaySnapshot(nextDocument.pageLayout?.overlay?.overlaySnapshot).shapes.find((shape) => shape.id === data.toolResult.changedIds[0])!;
  }

  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-block-rects-mcp-"));
    measureRequests = 0;
    for (const key of ["SIGMA_STUDIO_DATA_DIR", "SIGMA_STUDIO_RENDER_BRIDGE_FILE", "SIGMA_STUDIO_RUN_CONTEXT_FILE"]) vi.stubEnv(key, undefined);
    vi.stubEnv("SIGMA_STUDIO_USER_DATA_DIR", directory);
  });

  afterEach(async () => {
    await client?.close();
    forgetMeasuredBlockLayouts();
    vi.unstubAllEnvs();
    await fs.rm(directory, { recursive: true, force: true });
  });

  it.each([
    { columns: 2, targetId: "p_4_a" },
    { columns: 2, targetId: "p_17_free" },
    { columns: 3, targetId: "p_4_a" },
    { columns: 3, targetId: "p_7_a" },
    { columns: 3, targetId: "p_12_free" },
    { columns: 3, targetId: "p_17_free" },
  ] as const)("insert_shape draws at the requested x and y ($columns columns, $targetId)", async ({ columns, targetId }) => {
    await open(columns);
    const block = measured.get(targetId)!;
    const requested = { x: Math.round(block.left) + 30, y: Math.round(block.top) + 25 };
    const result = await call("insert_shape", { targetId, kind: "rectangle", w: 40, h: 30, ...requested, expectedRevision: 1 });

    expect(result.data.verification.placement).toEqual({ source: "app-bridge", warnings: [] });
    const drawn = resolveShapePosition(await proposedShape(result), measured);
    expect(drawn.x).toBeCloseTo(requested.x);
    expect(drawn.y).toBeCloseTo(requested.y);
  });

  it("measures an unchanged body once, and lists the measured positions in the outline", async () => {
    await open(3);
    const outline = await call("get_document_outline", {});
    const text = JSON.stringify(outline);
    expect(text).toContain("\"estimated\":false");
    expect(text).not.toContain("\"estimated\":true");

    await call("insert_shape", { targetId: "p_7_a", kind: "rectangle", x: 1400, y: 1200, w: 40, h: 30, expectedRevision: 1 });
    expect(measureRequests).toBe(1);
  });

  it("moves a figure from where it is drawn, not from the x and y last cached in the document", async () => {
    await open(3, "running", [{
      id: "stray", type: "geo", x: 700, y: -1136, rotation: 0, anchor: { type: "block", blockId: "p_7_a", dx: 10, dy: -3282 },
      props: { w: 120, h: 80, geo: "rectangle", fill: "none", color: "#111827", labelColor: "#111827", dash: "solid", size: "m" },
    }]);
    const block = measured.get("p_7_a")!;
    const moved = await call("update_shape", { shapeId: "stray", x: block.left + 90, y: block.top + 70, expectedRevision: 1 });
    const drawn = resolveShapePosition(await proposedShape(moved), measured);
    expect(drawn.x).toBeCloseTo(block.left + 90);
    expect(drawn.y).toBeCloseTo(block.top + 70);
  });

  it("warns about a figure on another page than its anchor block", async () => {
    await open(3);
    const block = measured.get("p_17_free")!;
    const far = await call("insert_shape", { targetId: "p_17_free", kind: "rectangle", x: 100, y: 120, w: 40, h: 30, expectedRevision: 1 });
    expect(far.data.verification.diagnostics?.map(({ code }) => code)).toContain("shape_far_from_anchor");
    const near = await call("insert_shape", { targetId: "p_17_free", kind: "rectangle", x: block.left, y: block.top + 5, w: 40, h: 30, expectedRevision: 1 });
    expect((near.data.verification.diagnostics ?? []).map(({ code }) => code)).not.toContain("shape_far_from_anchor");
  });

  it.each(["failing", "closed"] as const)("places by the estimate and says so when the app is %s", async (app) => {
    await open(3, app);
    const result = await call("insert_shape", { targetId: "p_7_a", kind: "rectangle", x: 960, y: 200, w: 40, h: 30, expectedRevision: 1 });
    const { placement } = result.data.verification;
    expect(placement?.source).toBe("estimate");
    expect(placement?.warnings.join()).toContain("推定");
    const drawn = resolveShapePosition(await proposedShape(result), estimateBlockRects(document));
    expect(drawn).toMatchObject({ x: 960, y: 200 });
  });
});
