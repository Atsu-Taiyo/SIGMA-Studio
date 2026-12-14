import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type InlineNode, type SigmaDocument, inlineNodesToPlainText } from "@/features/document";
import { replayProposalDraftMerging } from "@/lib/ai/proposal-replay";
import { deleteBlocksFromDocument, findBlock, updateBlockInDocument } from "@/lib/document-tree";
import { computeDocumentBlockHashes } from "@/lib/sigma-doc-block-hash";
import { getDefaultPageLayout } from "@/lib/page-layout";
import { sampleDocument } from "@/lib/sample-document";
import { parseSigmaDocument, SigmaDocumentSchema } from "@/lib/sigma-doc-schema";
import { LocalAiEditRunContextStore } from "../electron/ai-edit-run-context";
import { LocalSigmaDocStore } from "../electron/local-sigma-doc-store";
import { LocalMcpEditProposalStore } from "../electron/local-sigma-doc-proposal-store";
import { BODY_IMPLEMENTATION_ROUTES } from "./sigma-doc-mcp-app-tools";
import { createSigmaDocMcpServer } from "./sigma-doc-mcp-server-core";

const initialDocument: SigmaDocument = {
  ...sampleDocument,
  metadata: { ...sampleDocument.metadata, styleUnits: { fontSize: "pt" } },
  pageLayout: getDefaultPageLayout(),
  content: [
    { type: "paragraph", id: "p_1", children: [{ type: "text", text: "Before text", marks: ["bold"], fontSize: 14 }] },
    { type: "paragraph", id: "p_2", children: [{ type: "text", text: "Neighbor" }] },
  ],
};

describe("MCP body tools", () => {
  let userDataDir: string;
  let store: LocalSigmaDocStore;
  let proposals: LocalMcpEditProposalStore;
  let fileId: string;
  const clients: Client[] = [];

  beforeEach(async () => {
    userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-app-mcp-"));
    for (const key of ["SIGMA_STUDIO_DATA_DIR", "SIGMA_STUDIO_RUN_CONTEXT_FILE", "SIGMA_STUDIO_RENDER_BRIDGE_FILE"]) {
      vi.stubEnv(key, undefined);
    }
    vi.stubEnv("SIGMA_STUDIO_USER_DATA_DIR", userDataDir);
    vi.stubEnv("SIGMA_STUDIO_MCP_PROVIDER", "chatgpt");
    store = new LocalSigmaDocStore(userDataDir);
    await store.initializeWorkspace({ initialDocument: structuredClone(initialDocument) });
    fileId = (await store.listFiles())[0]!.fileId;
    proposals = new LocalMcpEditProposalStore(userDataDir);
    const contextStore = new LocalAiEditRunContextStore(userDataDir, "chatgpt");
    vi.stubEnv("SIGMA_STUDIO_RUN_CONTEXT_FILE", contextStore.getRunContextFilePath());
    for (const runId of ["run_a", "run_b"]) {
      await new LocalAiEditRunContextStore(userDataDir, "chatgpt", { runId }).write({
        version: 1, runId, provider: "chatgpt", fileId, fileRevision: 1,
        createdAt: new Date().toISOString(), selectedId: "p_1", references: [],
        attachments: [], mentionedDocuments: [], roomId: `room_${runId}`, turnId: `turn_${runId}`,
      });
    }
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) await client.close();
    vi.unstubAllEnvs();
    await fs.rm(userDataDir, { recursive: true, force: true });
  });

  async function connect(): Promise<Client> {
    const server = createSigmaDocMcpServer({
      renderVisualPreviewDeps: { env: process.env, fetchImpl: fetch, loadResvg: async () => null },
    });
    const client = new Client({ name: "body-tools-test", version: "1" });
    clients.push(client);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    return client;
  }

  const context = (runId = "run_a") => ({ fileId, runId, expectedRevision: 1 });

  async function call(client: Client, name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: { ...context(), ...args } });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ ok: true });
    return (result.structuredContent as { data: Record<string, unknown> }).data;
  }

  // What a call created, by the ids its result reports: the app names new blocks.
  function createdIds(data: Record<string, unknown>): string[] {
    return (data.toolResult as { changedIds: string[] }).changedIds;
  }

  async function pending(runId = "run_a") {
    const records = await proposals.listProposals({ status: "pending" });
    const record = records.find((proposal) => proposal.runId === runId);
    expect(record).toBeDefined();
    const proposal = await proposals.loadProposal(record!.proposalId);
    expect(proposal).toMatchObject({ runId, roomId: `room_${runId}`, status: "pending" });
    expect(SigmaDocumentSchema.safeParse(proposal!.nextDocument).success).toBe(true);
    return proposal!;
  }

  it("publishes the four body tools in place of their implementations", async () => {
    const appClient = await connect();
    const app = (await appClient.listTools()).tools;
    // This suite runs as a chatgpt provider, which also lists the Codex-only generated-image tools.
    expect(app).toHaveLength(67);
    for (const [name, route] of Object.entries(BODY_IMPLEMENTATION_ROUTES)) {
      expect(app.some((tool) => tool.name === name)).toBe(false);
      expect(app.some((tool) => tool.name === route.name)).toBe(true);
    }
    const editSchema = app.find((tool) => tool.name === "edit_text")!.inputSchema;
    expect(editSchema.required).toEqual(expect.arrayContaining(["fileId", "expectedRevision", "edit"]));
    const edit = editSchema.properties!.edit as { oneOf: Array<{ required: string[] }> };
    expect(edit.oneOf).toHaveLength(3);
    expect(edit.oneOf[0]!.required).toEqual(expect.arrayContaining(["action", "operations"]));
    expect(app.find((tool) => tool.name === "organize_blocks")!.annotations).toMatchObject({ destructiveHint: true, readOnlyHint: false });
    for (const tool of app) expect(tool.outputSchema).toBeUndefined();
    // The implementations are not callable through the MCP transport.
    expect((await appClient.callTool({ name: "delete_blocks", arguments: { ...context(), blockIds: ["p_1"] } })).isError).toBe(true);
    expect(await proposals.listProposals({ status: "pending" })).toHaveLength(0);
  });

  it("converts Markdown into canonical math/lists and accumulates native blocks without writing the saved document", async () => {
    const client = await connect();
    const savedBefore = await store.loadDocument(fileId);
    const result = await call(client, "insert_content", {
      targetId: "END_OF_DOCUMENT",
      sourceReferences: [{ type: "web", url: "https://example.invalid/reference", title: "Reference" }],
      content: { format: "markdown", markdown: "## Heading\n\nConsider $x^2$ and \\$5.\n\n- First\n  - Nested" },
    });
    expect(result).toMatchObject({ proposalCreated: true, verification: { validation: { ok: true } } });
    const boxed = await call(client, "insert_content", {
      targetId: "END_OF_DOCUMENT",
      content: { format: "blocks", blocks: [{ type: "boxBlock", styleId: "doublebox", title: "Method",
        subtitle: "Area", frame: { decorations: [{ type: "titleSplit" }] }, blocks: ["Box content"] }] },
    });
    const [boxId] = createdIds(boxed);
    const proposal = await pending();
    expect(proposal.sourceReferences).toContainEqual({ type: "web", url: "https://example.invalid/reference", title: "Reference" });
    expect(await proposals.listProposals({ status: "pending" })).toHaveLength(1);
    expect(proposal.nextDocument.content.some((block) => block.type === "heading")).toBe(true);
    const body = proposal.nextDocument.content.find((block) => block.type === "paragraph" && block.id !== "p_1" && block.id !== "p_2");
    expect(body).toMatchObject({ children: expect.arrayContaining([expect.objectContaining({ type: "mathInline", tex: "x^2", display: "inline" })]) });
    expect(body?.type === "paragraph" ? inlineNodesToPlainText(body.children) : "").toContain("$5");
    expect(proposal.nextDocument.content.some((block) => block.type === "list")).toBe(true);
    expect(findBlock(proposal.nextDocument, boxId!)).toMatchObject({ type: "boxBlock", styleId: "doublebox",
      title: [{ text: "Method" }], subtitle: [{ text: "Area" }] });
    expect(await store.loadDocument(fileId)).toEqual(savedBefore);
  });

  it("routes patch, formatting, paragraph update and structural replacement into the same proposal", async () => {
    const client = await connect();
    await call(client, "edit_text", { edit: { action: "patch", operations: [{
      op: "replace_text", target: { type: "text", blockId: "p_1", text: "Before" }, replacement: "After",
    }] } });
    expect(findBlock((await pending()).nextDocument, "p_1")).toMatchObject({
      children: [{ type: "text", text: "After text", marks: ["bold"], fontSize: 14 }],
    });
    await call(client, "edit_text", { edit: { action: "patch", operations: [{
      op: "format_inline", target: { type: "block", blockId: "p_1" }, style: { fontSizePt: 18 },
    }] } });
    await call(client, "edit_text", { edit: { action: "update", blockId: "p_1", pagination: { break: true } } });
    const current = findBlock((await pending()).nextDocument, "p_1")!;
    await call(client, "edit_text", { edit: { action: "replace_structure", blockId: "p_1", block: { ...current, align: "center" } } });
    const proposal = await pending();
    expect(findBlock(proposal.nextDocument, "p_1")).toMatchObject({ align: "center", pagination: { break: true }, children: [{ text: "After text", fontSize: 18, marks: ["bold"] }] });
    expect(findBlock(proposal.nextDocument, "p_2")).toEqual(initialDocument.content[1]);
    expect(await proposals.listProposals({ status: "pending" })).toHaveLength(1);
  });

  describe("references to other materials", () => {
    const NODE = "99999999-9999-4999-8999-999999999999";
    const styled = (text: string, extra: Record<string, unknown> = {}) => ({ type: "text", text, marks: ["bold"], fontSize: 14, ...extra });
    const link = (id: string) => ({ reference: { kind: "document", id } });
    const format = (text: string, reference: unknown, occurrence = 1) => ({ edit: { action: "patch", operations: [{ op: "format_inline", target: { type: "text", blockId: "p_1", text, occurrence }, style: { reference } }] } });
    const childrenOf = async (id = "p_1") => (findBlock((await pending()).nextDocument, id) as { children: unknown[] }).children;
    async function refuse(client: Client, name: string, args: Record<string, unknown>): Promise<string> {
      const before = await proposals.listProposals({ status: "pending" });
      const result = await client.callTool({ name, arguments: { ...context(), ...args } });
      expect((result.structuredContent as { ok: boolean } | undefined)?.ok, JSON.stringify(result)).not.toBe(true);
      const after = await proposals.listProposals({ status: "pending" });
      expect(after.map(({ updatedAt }) => updatedAt)).toEqual(before.map(({ updatedAt }) => updatedAt));
      return JSON.stringify(result);
    }
    /** Another material of this device, and one the shared catalog knows by `NODE`. */
    async function addMaterials() {
      const other = await store.createDocument({ document: { ...structuredClone(initialDocument), docId: "doc_other" }, title: "鉄則" } as never);
      const listFiles = LocalSigmaDocStore.prototype.listFiles;
      vi.spyOn(LocalSigmaDocStore.prototype, "listFiles").mockImplementation(async function (this: LocalSigmaDocStore) {
        const files = await listFiles.call(this);
        return [...files, { ...files[0]!, fileId: "file_shared", title: "共有の鉄則", nodeId: NODE }];
      });
      return (other as { file: { fileId: string } }).file.fileId;
    }
    afterEach(() => { vi.restoreAllMocks(); });

    it("puts one on part of a paragraph, and takes it off, with the text and its other formatting as they were", async () => {
      const client = await connect();
      const other = await addMaterials();
      await call(client, "edit_text", format("text", { kind: "document", id: other }));
      expect(await childrenOf()).toEqual([styled("Before "), styled("text", link(other))]);
      await call(client, "edit_text", format("ext", { kind: "document", id: "file_shared" }));
      // A shared material is named by the number that is the same on every device.
      expect(await childrenOf()).toEqual([styled("Before "), styled("t", link(other)), styled("ext", link(`catalog_${NODE}`))]);
      await call(client, "edit_text", { edit: { action: "patch", operations: [{ op: "replace_text", target: { type: "text", blockId: "p_1", text: "Before" }, replacement: "After" }] } });
      await call(client, "edit_text", format("t", null, 2));
      expect(await childrenOf()).toEqual([styled("After t"), styled("ext", link(`catalog_${NODE}`))]);
      await call(client, "edit_text", { edit: { action: "patch", operations: [{ op: "format_inline", target: { type: "block", blockId: "p_1" }, style: { reference: null } }] } });
      expect(await childrenOf()).toEqual([styled("After text")]);
      expect((await pending()).nextDocument.content[1]).toEqual(initialDocument.content[1]);
    });

    it("refuses a material that is not there, and a number given in another form", async () => {
      const client = await connect();
      await addMaterials();
      for (const id of ["file_gone", "catalog_88888888-8888-4888-8888-888888888888"]) {
        expect(await refuse(client, "edit_text", format("text", { kind: "document", id }))).toContain("参照先の教材が見つかりません");
      }
      expect(await refuse(client, "edit_text", format("text", { kind: "material", id: "material_gone" }))).toContain("参照先の素材が見つかりません");
      await refuse(client, "edit_text", format("text", "file_shared"));
      await refuse(client, "insert_content", { targetId: "p_1", content: { format: "blocks", blocks: [{ type: "paragraph", runs: [{ type: "text", text: "鉄則", ...link("file_gone") }] }] } });
    });

    it("writes them in new text and in a problem", async () => {
      const client = await connect();
      await addMaterials();
      const runs = ["これは", { type: "text", text: "鉄則1", ...link("file_shared") }, "を使う"];
      const expected = [{ type: "text", text: "これは" }, { type: "text", text: "鉄則1", ...link(`catalog_${NODE}`) }, { type: "text", text: "を使う" }];
      const [paragraph] = createdIds(await call(client, "insert_content", { targetId: "p_1", content: { format: "blocks", blocks: [{ type: "paragraph", runs }] } }));
      expect(await childrenOf(paragraph)).toEqual(expected);
      await call(client, "edit_problem", { edit: { action: "create", targetId: "p_1", prompt: ["Solve."], solution: [{ type: "paragraph", runs }] } });
      const problem = (await pending()).nextDocument.content.find((block) => block.type === "problem");
      expect(problem).toMatchObject({ solution: [{ children: expected }] });
    });

    it("does not say that an edit was made when nothing changes, and counts the operations that change nothing", async () => {
      const client = await connect();
      await addMaterials();
      expect(await refuse(client, "edit_text", format("text", null))).toContain("この指定では変わるところがありません");
      expect(await proposals.listProposals({ status: "pending" })).toHaveLength(0);
      const data = await call(client, "edit_text", { edit: { action: "patch", operations: [
        ...format("text", { kind: "document", id: "file_shared" }).edit.operations,
        ...format("Before", null).edit.operations,
      ] } });
      expect(data.toolResult).toMatchObject({ message: expect.stringContaining("1件の変更を作りました。1件は、今の教材がすでに指定どおりのため変わりません。") });
    });

    it("stops a rewrite that would take off a reference or formatting, names them, and goes on when it is told to", async () => {
      const client = await connect();
      await addMaterials();
      await call(client, "edit_text", format("text", { kind: "document", id: "file_shared" }));
      const read = async () => findBlock((await pending()).nextDocument, "p_1")!;
      const replace = { type: "text", blockId: "p_1", text: "text" };
      expect(await refuse(client, "edit_text", { edit: { action: "patch", operations: [{ op: "replace_text", target: { ...replace, text: "Before text" }, replacement: "All of it" }] } })).toContain("次の文字の参照を決められません");
      expect(await refuse(client, "edit_text", { edit: { action: "update", blockId: "p_1", text: "" } })).toContain("「text」");
      const plain = { type: "paragraph", id: "p_1", children: [{ type: "text", text: "Before text" }] };
      const refused = await refuse(client, "edit_text", { edit: { action: "replace_structure", blockId: "p_1", block: plain } });
      for (const named of ["「Before 」 (fontSize, marks bold)", "「text」 (fontSize, marks bold, reference)", "discardFormatting:true"]) expect(refused).toContain(named);
      // Text around the reference, and the reference's own, can be rewritten without naming it.
      await call(client, "edit_text", { edit: { action: "update", blockId: "p_1", text: "Now text" } });
      expect(await childrenOf()).toEqual([styled("Now "), styled("text", link(`catalog_${NODE}`))]);
      await call(client, "edit_text", { edit: { action: "replace_structure", blockId: "p_1", block: { ...await read(), align: "center" } } });
      await call(client, "edit_text", { edit: { action: "replace_structure", blockId: "p_1", block: plain, discardFormatting: true } });
      expect(await childrenOf()).toEqual(plain.children);
    });

    describe("rewriting a formatted paragraph", () => {
      const text = (value: string, extra: Record<string, unknown> = {}) => ({ type: "text", text: value, ...extra });
      const shared = link(`catalog_${NODE}`);
      const write = async (client: Client, ...children: unknown[]) => {
        await call(client, "edit_text", { edit: { action: "replace_structure", blockId: "p_1", block: { type: "paragraph", id: "p_1", children }, discardFormatting: true } });
      };
      const update = (value: string | unknown[]) => ({ edit: { action: "update", blockId: "p_1", ...(typeof value === "string" ? { text: value } : { runs: value }) } });
      const restate = (...children: unknown[]) => ({ edit: { action: "replace_structure", blockId: "p_1", block: { type: "paragraph", id: "p_1", children } } });

      it("tells a repeated word by the text around it, and stops where that does not tell where a reference is", async () => {
        const client = await connect();
        await addMaterials();
        const cat = text("猫", { ...shared, letterSpacingPx: 2 });
        await write(client, cat, text("は速い。猫は白い。"));
        expect(await refuse(client, "edit_text", update("猫は白い。"))).toContain("次の文字の参照を決められません: 「猫」 (reference)");
        await call(client, "edit_text", update([text("猫", { reference: null, letterSpacingPx: null }), "は白い。"]));
        expect(await childrenOf()).toEqual([text("猫は白い。")]);
        await write(client, cat, text("は速い。猫は白い。"));
        await call(client, "edit_text", update("猫は速い。"));
        expect(await childrenOf()).toEqual([cat, text("は速い。")]);
        await write(client, text("猫", { letterSpacingPx: 2 }), text("と犬と猫"));
        await call(client, "edit_text", update("猫"));
        expect(await childrenOf()).toEqual([text("猫", { letterSpacingPx: 2 })]);
      });

      describe("takes formatting away with its text", () => {
        const SENTENCE = ["最初に", "最重要", "の公式を覚える。次に例題を解く。"] as const;
        const whole = SENTENCE.join("");
        const formatted = (extra: Record<string, unknown>) => SENTENCE.map((part) => text(part, part === "最重要" ? extra : {}));
        const bold = { marks: ["bold"] };
        async function open(tool: string) {
          const client = await connect();
          await addMaterials();
          if (tool !== "edit_problem") {
            const prepare = (extra: Record<string, unknown>) => write(client, ...formatted(extra));
            const rewrite = (now: string): [Client, string, Record<string, unknown>] => [client, "edit_text", tool === "update" ? update(now) : tool === "replace_structure" ? restate(text(now)) : {
              edit: { action: "patch", operations: [{ op: "replace_text", target: { type: "text", blockId: "p_1", text: whole }, replacement: now }] },
            }];
            return { prepare, rewrite, read: childrenOf };
          }
          await call(client, "edit_problem", { edit: { action: "create", targetId: "p_2", prompt: ["Solve."], solution: ["解"] } });
          const targetId = (await pending()).nextDocument.content.find((block) => block.type === "problem")!.id;
          const solution = (runs: unknown[], more: Record<string, unknown> = {}) => ({ edit: { action: "update", targetId, solution: [{ type: "paragraph", runs }], ...more } });
          return {
            prepare: (extra: Record<string, unknown>) => call(client, "edit_problem", solution(formatted(extra), { discardFormatting: true })),
            rewrite: (now: string): [Client, string, Record<string, unknown>] => [client, "edit_problem", solution([now])],
            read: async () => (findBlock((await pending()).nextDocument, targetId) as unknown as { solution: { children: unknown[] }[] }).solution[0]!.children,
          };
        }

        it.each(["update", "replace_text", "replace_structure", "edit_problem"])("and says so, with %s, but stops for a reference", async (tool) => {
          const { prepare, rewrite, read } = await open(tool);
          const rewrites = {
            "the sentence goes": "次に例題を解く。",
            "the sentence is made shorter": "最初に公式を覚える。次に例題を解く。",
            "the word is another": "最初に基本の公式を覚える。次に例題を解く。",
            "the paragraph is written anew": "問題文をよく読み、図を描いてみよう。",
          };
          for (const [name, now] of Object.entries(rewrites)) {
            await prepare({ ...bold, underlineStyle: "wavy" });
            const { toolResult, formattingNote } = await call(...rewrite(now));
            // Over the text alone, a word in the place of another one has what that had.
            const isInPlace = name === "the word is another" && (tool === "update" || tool === "replace_text");
            const take = (extra: Record<string, unknown>) => isInPlace ? [text("最初に"), text("基本", extra), text(SENTENCE[2])] : [text(now)];
            expect(await read(), name).toEqual(take({ ...bold, underlineStyle: "wavy" }));
            expect(formattingNote, name).toBe(isInPlace ? undefined : "消えた書式: 太字・下線の種類の「最重要」。");
            if (!isInPlace) expect((toolResult as { message: string }).message).toContain(formattingNote);

            await prepare({ ...bold, ...shared });
            if (isInPlace) await call(...rewrite(now));
            else expect(await refuse(...rewrite(now)), name).toMatch(/「最重要」 \(reference\)|次の文字の参照を決められません/);
            expect(await read(), name).toEqual(isInPlace ? take({ ...bold, ...shared }) : formatted({ ...bold, ...shared }));
          }
        });

        const shorter = "最初に最重要の公式を覚える。";
        const refused = "外れます: 「最重要」 (marks bold)";

        it("but stops where the text of a solution stays", async () => {
          const { prepare, rewrite } = await open("edit_problem");
          await prepare(bold);
          for (const now of [shorter, whole]) expect(await refuse(...rewrite(now))).toContain(refused);
        });

        it("but stops where a paragraph is written anew with the text it had", async () => {
          const { prepare, rewrite } = await open("replace_structure");
          await prepare(bold);
          expect(await refuse(...rewrite(whole))).toContain(refused);
          expect((await call(...rewrite(shorter))).formattingNote).toBe("消えた書式: 太字の「最重要」。");
        });

        it("and has nothing to say where the word stays with it", async () => {
          const { prepare, rewrite, read } = await open("update");
          await prepare(bold);
          expect((await call(...rewrite(shorter))).formattingNote).toBeUndefined();
          expect(await read()).toEqual([text("最初に"), text("最重要", bold), text("の公式を覚える。")]);
        });
      });

      it("takes a field off only where it is stated to go", async () => {
        const client = await connect();
        await addMaterials();
        await write(client, text("鉄則", shared), text("を参照"));
        const formula = { type: "math", tex: "x" };
        expect(await refuse(client, "edit_text", update([formula, text("を検討", { reference: null }), "する"]))).toContain("外れます: 「鉄則」");
        await call(client, "edit_text", update([{ ...formula, reference: null }, text("を検討", { reference: null }), text("する", { reference: null })]));
        expect(inlineNodesToPlainText(await childrenOf() as InlineNode[])).toBe("$x$を検討する");
        await write(client, text("波線", { underlineStyle: "wavy" }), text("点線", { underlineStyle: "dotted" }));
        await call(client, "edit_text", update([text("二重", { underlineStyle: "wavy" }), text("下線", { underlineStyle: "dotted" })]));
        expect(await childrenOf()).toEqual([text("二重", { underlineStyle: "wavy" }), text("下線", { underlineStyle: "dotted" })]);
      });

      it("keeps, or names, the formatting of a word in the middle when both ends are written anew", async () => {
        const client = await connect();
        const word = text("最重要", { underlineStyle: "wavy", letterSpacingPx: 2 });
        await write(client, text("前へ"), word, text("で終わり"));
        const named = "外れます: 「最重要」 (letterSpacingPx, underlineStyle)";
        expect(await refuse(client, "edit_text", restate(text("前へ最重要で終わり")))).toContain(named);
        await call(client, "edit_text", restate(text("まず"), word, text("を復習")));
        await call(client, "edit_text", update("では最重要だけ"));
        expect(await childrenOf()).toEqual([text("では"), word, text("だけ")]);

        const solution = [{ type: "paragraph", runs: ["前へ", word, "で終わり"] }];
        await call(client, "edit_problem", { edit: { action: "create", targetId: "p_2", prompt: ["Solve."], solution } });
        const targetId = (await pending()).nextDocument.content.find((block) => block.type === "problem")!.id;
        const rewrite = (value: unknown) => ({ edit: { action: "update", targetId, solution: value } });
        expect(await refuse(client, "edit_problem", rewrite(["まず最重要を復習"]))).toContain(named);
        await call(client, "edit_problem", rewrite([{ type: "paragraph", runs: ["まず", word, "を復習"] }]));
      });

      it("does not take a reference added to the same material for the one that goes", async () => {
        const client = await connect();
        await addMaterials();
        const before = [text("鉄則", shared), text("を読む。ヒントも見る。")];
        await write(client, ...before);
        const lost = "外れます: 「鉄則」 (reference)";
        expect(await refuse(client, "edit_text", update([text("ヒント", shared), "も見る。"]))).toContain(lost);
        expect(await refuse(client, "edit_text", restate(text("ヒント", shared), text("も見る。")))).toContain(lost);
        await call(client, "edit_text", { edit: { action: "update", blockId: "p_1", runs: [text("ヒント", shared), "も見る。"], discardFormatting: true } });
        expect(await childrenOf()).toEqual([text("ヒント", shared), text("も見る。")]);

        // The text as it was, and the reference on another word of it.
        await write(client, text("鉄則", shared), text("とヒント"));
        const moved = [text("鉄則と"), text("ヒント", shared)];
        expect(await refuse(client, "edit_text", restate(...moved))).toContain(lost);
        const solution = [{ type: "paragraph", runs: [text("鉄則", shared), "とヒント"] }];
        await call(client, "edit_problem", { edit: { action: "create", targetId: "p_2", prompt: ["Solve."], solution } });
        const targetId = (await pending()).nextDocument.content.find((block) => block.type === "problem")!.id;
        const rewrite = (more: Record<string, unknown> = {}) => ({ edit: { action: "update", targetId, solution: [{ type: "paragraph", runs: moved }], ...more } });
        expect(await refuse(client, "edit_problem", rewrite())).toContain(lost);
        await call(client, "edit_problem", rewrite({ discardFormatting: true }));
        expect(findBlock((await pending()).nextDocument, targetId)).toMatchObject({ solution: [{ children: moved }] });
      });

      it("takes the references on the two sides of a formula for two", async () => {
        const client = await connect();
        await addMaterials();
        const formula = { type: "mathInline", id: "m_1", tex: "x^2", display: "inline" };
        const sides = [text("鉄則 ", link(`catalog_${NODE}#r1`)), formula, text(" ヒント", link(`catalog_${NODE}#r2`))];
        await write(client, ...sides);
        const replace = (word: string, replacement: string, more: Record<string, unknown> = {}) => (
          { edit: { action: "patch", operations: [{ op: "replace_text", target: { type: "text", blockId: "p_1", text: word }, replacement, ...more }] } }
        );
        expect(await refuse(client, "edit_text", replace("鉄則", ""))).toContain("「鉄則");
        expect(await childrenOf()).toMatchObject([sides[0], { tex: "x^2" }, sides[2]]);
        await call(client, "edit_text", replace("鉄則", "公式"));
        expect(await childrenOf()).toMatchObject([text("公式 ", link(`catalog_${NODE}#r1`)), { tex: "x^2" }, sides[2]!]);
        await call(client, "edit_text", replace("公式", "", { discardFormatting: true }));
        expect(inlineNodesToPlainText(await childrenOf() as InlineNode[])).toBe(" $x^2$ ヒント");
      });

      it("finds what the title of a box loses", async () => {
        const client = await connect();
        await addMaterials();
        const [blockId] = createdIds(await call(client, "insert_content", { targetId: "p_1", content: { format: "blocks", blocks: [{ type: "boxBlock", styleId: "doublebox", title: "空", blocks: ["中身"] }] } }));
        const { nextDocument } = await pending();
        const box = (...title: unknown[]) => ({ ...findBlock(nextDocument, blockId!), title });
        const formatted = [text("鉄則", shared), text("と"), text("要点", { underlineStyle: "wavy", letterSpacingPx: 2 })];
        const replace = (block: unknown, more: Record<string, unknown> = {}) => ({ edit: { action: "replace_structure", blockId, block, ...more } });
        await call(client, "edit_text", replace(box(...formatted), { discardFormatting: true }));
        const refused = await refuse(client, "edit_text", replace(box(text("鉄則と要点"))));
        for (const named of ["「鉄則」 (reference)", "「要点」 (letterSpacingPx, underlineStyle)"]) expect(refused).toContain(named);
        await call(client, "edit_text", replace(box(text("この"), ...formatted)));
        await call(client, "edit_text", replace(box(text("鉄則と要点")), { discardFormatting: true }));
        expect(findBlock((await pending()).nextDocument, blockId!)).toMatchObject({ title: [text("鉄則と要点")] });
      });

      it("refuses a range inside a formula and a reference on one, and says why", async () => {
        const client = await connect();
        await addMaterials();
        const formula = { type: "mathInline", id: "m_1", tex: "x^2", display: "inline" };
        await write(client, text("A"), formula, text("B"));
        const insert = (at: number) => ({ edit: { action: "patch", operations: [{ op: "replace_text", target: { type: "range", blockId: "p_1", from: at, to: at, quote: "" }, replacement: "は" }] } });
        for (const at of [2, 3, 5]) {
          const refused = await refuse(client, "edit_text", insert(at));
          expect(refused).toContain("数式の途中は指定できません");
          expect(refused).not.toContain("変更を作りました");
        }
        await call(client, "edit_text", insert(6));
        expect(await childrenOf()).toMatchObject([text("A"), { tex: "x^2" }, text("はB")]);
        for (const run of [{ type: "math", tex: "x^2", ...link("file_shared") }, text("$x^2$の式", link("file_shared"))]) {
          const blocks = [{ type: "paragraph", runs: ["式", run] }];
          expect(await refuse(client, "insert_content", { targetId: "p_1", content: { format: "blocks", blocks } })).toContain("数式には参照を付けられません: 「$x^2$」");
          expect(await refuse(client, "edit_problem", { edit: { action: "create", targetId: "p_1", prompt: blocks } })).toContain("数式には参照を付けられません");
          expect(await refuse(client, "edit_text", update(["A", run]))).toContain("数式には参照を付けられません");
        }
        expect(await refuse(client, "edit_text", restate(text("A"), { ...formula, ...shared }, text("はB")))).toContain("数式には参照を付けられません");
      });
    });

    it("stops a rewrite of a problem's solution that would take off the references in it", async () => {
      const client = await connect();
      await addMaterials();
      const solution = [{ type: "paragraph", runs: [{ type: "text", text: "鉄則1", ...link("file_shared") }, "を使う。"] }];
      await call(client, "edit_problem", { edit: { action: "create", targetId: "p_1", prompt: ["Solve."], solution } });
      const targetId = (await pending()).nextDocument.content.find((block) => block.type === "problem")!.id;
      const rewrite = (value: unknown, more: Record<string, unknown> = {}) => ({ edit: { action: "update", targetId, solution: value, ...more } });
      expect(await refuse(client, "edit_problem", rewrite(["鉄則1を使って解く。"]))).toContain("外れます: 「鉄則1」 (reference)");
      await call(client, "edit_problem", rewrite([...solution, "答えは3。"]));
      await call(client, "edit_problem", rewrite(["鉄則1を使って解く。"], { discardFormatting: true }));
      expect(findBlock((await pending()).nextDocument, targetId)).toMatchObject({ solution: [{ children: [{ type: "text", text: "鉄則1を使って解く。" }] }] });
    });
  });

  it("reserves a figure slot and resizes it without replacing its anchor or text", async () => {
    const client = await connect();
    const created = await call(client, "edit_problem", { edit: { action: "create", targetId: "p_1", prompt: ["Solve."],
      solution: [{ type: "paragraph", text: "Figure 1", spaceAfterPx: 200 }] } });
    const problem = (await pending()).nextDocument.content.find(block => createdIds(created).includes(block.id));
    if (problem?.type !== "problem") throw new Error("Expected a problem");
    const slot = problem.solution[0];
    expect(slot).toMatchObject({ spaceAfterPx: 200 });
    await call(client, "edit_text", { edit: { action: "update", blockId: slot.id, spaceAfterPx: 250 } });
    expect(findBlock((await pending()).nextDocument, slot.id)).toMatchObject({ spaceAfterPx: 250, children: [{ text: "Figure 1" }] });
  });

  it("creates and partially updates problems, then moves and deletes body blocks", async () => {
    const client = await connect();
    const created = await call(client, "edit_problem", { edit: { action: "create", targetId: "p_1", frame: { enabled: true }, prompt: ["Solve."], solution: ["Keep this solution."] } });
    const problemId = (await pending()).nextDocument.content.find((block) => block.type === "problem" && createdIds(created).includes(block.id))!.id;
    await call(client, "edit_problem", { edit: { action: "update", targetId: problemId, prompt: ["Solve again."] } });
    const beforeMove = findBlock((await pending()).nextDocument, problemId);
    expect(beforeMove).toMatchObject({ frame: { enabled: true } });
    expect(JSON.stringify(beforeMove)).toContain("Keep this solution.");
    expect(JSON.stringify(beforeMove)).toContain("Solve again.");
    await call(client, "organize_blocks", { edit: { action: "move", blockIds: ["p_2"], targetId: "p_1", position: "before" } });
    await call(client, "organize_blocks", { edit: { action: "delete", blockIds: ["p_1"] } });
    expect((await pending()).nextDocument.content.map((block) => block.id)).toEqual(["p_2", problemId]);
    expect(await proposals.listProposals({ status: "pending" })).toHaveLength(1);
  });

  it("preserves per-run attribution and dryRun semantics", async () => {
    const client = await connect();
    await call(client, "edit_text", { writeMode: "dryRun", edit: { action: "update", blockId: "p_1", text: "Dry run" } });
    expect(await proposals.listProposals({ status: "pending" })).toHaveLength(0);
    await call(client, "edit_text", { edit: { action: "update", blockId: "p_1", text: "Agent A" } });
    await call(client, "edit_text", { runId: "run_b", edit: { action: "update", blockId: "p_2", text: "Agent B" } });
    expect(findBlock((await pending("run_a")).nextDocument, "p_2")).toEqual(initialDocument.content[1]);
    expect(findBlock((await pending("run_b")).nextDocument, "p_1")).toEqual(initialDocument.content[0]);
    expect(await proposals.listProposals({ status: "pending" })).toHaveLength(2);
  });

  it("rejects stale targets and malformed action payloads without saving a proposal", async () => {
    const client = await connect();
    for (const [name, args] of [
      ["edit_text", { edit: { action: "patch", operations: [] } }],
      ["edit_problem", { edit: { action: "create", targetId: "p_1" } }],
      ["organize_blocks", { edit: { action: "move", blockIds: ["p_1"] } }],
      ["organize_blocks", { edit: { action: "delete", blockIds: ["p_1"], targetId: "p_2" } }],
      ["insert_content", { content: { format: "markdown", markdown: " ", blocks: ["Invalid mixed input"] } }],
    ] as const) {
      expect((await client.callTool({ name, arguments: { ...context(), ...args } })).isError).toBe(true);
    }
    const failed = await client.callTool({ name: "edit_text", arguments: {
      ...context(), expectedRevision: 999,
      edit: { action: "update", blockId: "p_1", text: "Stale" },
    } });
    expect(failed.isError).toBe(true);
    expect(failed.structuredContent).toMatchObject({ ok: false, error: { code: "REVISION_MISMATCH", retryable: true } });
    expect(await proposals.listProposals({ status: "pending" })).toHaveLength(0);
  });

  it("keeps a human edit saved between two turns of the same room, also after a revision-only auto-rebase", async () => {
    const client = await connect();
    await call(client, "edit_text", { edit: { action: "patch", operations: [
      { op: "replace_text", target: { type: "text", blockId: "p_1", text: "Before" }, replacement: "After" },
    ] } });
    // The human edits another paragraph and saves; the post-save hook only advances the room's
    // proposal revision because the change does not touch what the proposal overwrites.
    const saved = await store.loadDocument(fileId);
    const previousHashes = computeDocumentBlockHashes(parseSigmaDocument(saved));
    const humanDocument = parseSigmaDocument(updateBlockInDocument(saved!, "p_2", (block) => ({
      ...block,
      children: [{ type: "text", text: "Neighbor edited by human" }],
    } as typeof block)));
    const humanSave = await store.saveDocument(fileId, humanDocument, { expectedRevision: 1 });
    expect(humanSave).toMatchObject({ ok: true, revision: 2 });
    const hookStore = new LocalMcpEditProposalStore(userDataDir, { readDocumentBlockHashes: async () => previousHashes });
    expect((await hookStore.autoRebaseProposalsForFile(fileId, humanDocument, 2)).rebased).toHaveLength(1);

    await call(client, "edit_text", { expectedRevision: 2, edit: { action: "patch", operations: [
      { op: "replace_text", target: { type: "text", blockId: "p_2", text: "Neighbor" }, replacement: "Neighbour" },
    ] } });

    const proposal = await pending();
    const latest = parseSigmaDocument(await store.loadDocument(fileId));
    const replayed = replayProposalDraftMerging(latest, proposal.draft, proposal.mergeBasis!).nextDocument;
    expect(inlineNodesToPlainText((findBlock(replayed, "p_1") as { children: InlineNode[] }).children)).toBe("After text");
    expect(inlineNodesToPlainText((findBlock(replayed, "p_2") as { children: InlineNode[] }).children)).toBe("Neighbour edited by human");
  });

  it("continues a room whose insertion anchor the human deleted, re-anchoring the insertion", async () => {
    const client = await connect();
    await call(client, "insert_content", { targetId: "p_2", content: { format: "blocks", blocks: ["AI paragraph"] } });
    const saved = parseSigmaDocument(await store.loadDocument(fileId));
    const humanSave = await store.saveDocument(fileId, parseSigmaDocument(deleteBlocksFromDocument(saved, ["p_2"])), { expectedRevision: 1 });
    expect(humanSave).toMatchObject({ ok: true, revision: 2 });

    await call(client, "edit_text", { expectedRevision: 2, edit: { action: "patch", operations: [
      { op: "replace_text", target: { type: "text", blockId: "p_1", text: "Before" }, replacement: "After" },
    ] } });

    const proposal = await pending();
    const latest = parseSigmaDocument(await store.loadDocument(fileId));
    const replayed = replayProposalDraftMerging(latest, proposal.draft, proposal.mergeBasis!).nextDocument;
    expect(replayed.content.map((block) => (block.type === "paragraph" ? inlineNodesToPlainText(block.children) : block.type)))
      .toEqual(["After text", "AI paragraph"]);
  });

  it("does not double a human edit a later turn of the room saw and rewrote", async () => {
    const client = await connect();
    await call(client, "edit_text", { edit: { action: "patch", operations: [
      { op: "replace_text", target: { type: "text", blockId: "p_1", text: "Before" }, replacement: "After" },
    ] } });
    const saved = parseSigmaDocument(await store.loadDocument(fileId));
    const humanDocument = parseSigmaDocument(updateBlockInDocument(saved, "p_1", (block) => ({
      ...block,
      children: (block as { children: InlineNode[] }).children.map((node) => (
        node.type === "text" ? { ...node, text: "Before text big" } : node
      )),
    } as typeof block)));
    expect(await store.saveDocument(fileId, humanDocument, { expectedRevision: 1 })).toMatchObject({ ok: true, revision: 2 });

    // The second turn sees "After text big" and rewrites the human's word.
    await call(client, "edit_text", { expectedRevision: 2, edit: { action: "patch", operations: [
      { op: "replace_text", target: { type: "text", blockId: "p_1", text: "big" }, replacement: "huge" },
    ] } });

    const proposal = await pending();
    const latest = parseSigmaDocument(await store.loadDocument(fileId));
    const replayed = replayProposalDraftMerging(latest, proposal.draft, proposal.mergeBasis!);
    expect(inlineNodesToPlainText((findBlock(replayed.nextDocument, "p_1") as { children: InlineNode[] }).children)).toBe("After text huge");
    expect(replayed.report.overlaps).toEqual([]);
  });

  it("previews the room's proposal with the same merging replay as the approval", async () => {
    const client = await connect();
    await call(client, "insert_content", { targetId: "p_2", content: { format: "blocks", blocks: ["AI paragraph"] } });
    const saved = parseSigmaDocument(await store.loadDocument(fileId));
    await store.saveDocument(fileId, parseSigmaDocument(deleteBlocksFromDocument(saved, ["p_2"])), { expectedRevision: 1 });

    for (const [name, args] of [
      ["render_block_context", { blockId: "p_1" }],
      ["render_page", { blockId: "p_1" }],
    ] as const) {
      const result = await client.callTool({ name, arguments: { fileId, runId: "run_a", currentProposal: true, ...args } });
      // Without a render bridge the preview itself degrades; replaying the proposal must not fail.
      expect(JSON.stringify(result.structuredContent), name).not.toContain("NOT_FOUND");
    }
  });

  it("does not publish a partially successful patch batch", async () => {
    const client = await connect();
    const savedBefore = await store.loadDocument(fileId);
    const result = await client.callTool({ name: "edit_text", arguments: {
      ...context(),
      edit: { action: "patch", operations: [
        { op: "replace_text", target: { type: "text", blockId: "p_1", text: "Before" }, replacement: "After" },
        { op: "replace_text", target: { type: "text", blockId: "p_2", text: "Does not exist" }, replacement: "Never applied" },
      ] },
    } });
    expect(result.isError).toBe(true);
    expect(await proposals.listProposals({ status: "pending" })).toHaveLength(0);
    expect(await store.loadDocument(fileId)).toEqual(savedBefore);
  });
});
