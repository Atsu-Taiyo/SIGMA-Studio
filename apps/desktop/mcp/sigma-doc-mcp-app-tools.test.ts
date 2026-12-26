import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createCanvas } from "@napi-rs/canvas";
import { PDFDocument, rgb } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type InlineNode, type SigmaDocument, inlineNodesToPlainText } from "@/features/document";
import { replayProposalDraftMerging } from "@/lib/ai/proposal-replay";
import { deleteBlocksFromDocument, findBlock, updateBlockInDocument } from "@/lib/document-tree";
import { computeDocumentBlockHashes } from "@/lib/sigma-doc-block-hash";
import { getDefaultPageLayout } from "@/lib/page-layout";
import { sampleDocument } from "@/lib/sample-document";
import { parseSigmaDocument, SigmaDocumentSchema } from "@/lib/sigma-doc-schema";
import { LocalAiEditRunContextStore } from "../electron/ai-edit-run-context";
import { LocalAiRenderBridgeStore } from "../electron/ai-render-bridge";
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

  async function connect(fetchImpl: typeof fetch = fetch): Promise<Client> {
    const server = createSigmaDocMcpServer({
      renderVisualPreviewDeps: { env: process.env, fetchImpl, loadResvg: async () => null },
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
    expect(app).toHaveLength(73);
    expect(app.find(tool => tool.name === "search_apparatus")?.annotations).toMatchObject({ readOnlyHint: true });
    expect(app.find(tool => tool.name === "insert_apparatus")?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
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

  // `=` は数式、それ以外は文字。書き込みの層は文字の中の `$…$` をもう一度数式として読むので、2つ目からで確かめる。
  it.each([
    ["two in a paragraph", String.raw`\$5 と \$3`, "$5 と $3"],
    ["three", String.raw`\$5 と \$3 と \$1`, "$5 と $3 と $1"],
    ["next to each other", String.raw`\$\$x\$\$`, "$$x$$"],
    ["around a formula", String.raw`\$5 と $x$ と \$3 と \$1`, "$5 と =x= と $3 と $1"],
    ["inside bold", String.raw`**\$5 と \$3** と \$1`, "$5 と $3 と $1"],
    ["in a heading", String.raw`## \$5 と \$3`, "$5 と $3"],
    ["after an unpaired one", String.raw`$5 と \$3`, "$5 と $3"],
    ["in formulas", String.raw`$\$5$ と $\$3$`, String.raw`=\$5= と =\$3=`],
    ["not at all", "$x$ と $$y$$", "=x= と =y="],
  ])("keeps escaped dollars in Markdown as written: %s", async (_name, markdown, expected) => {
    const client = await connect();
    const data = await call(client, "insert_content", { targetId: "END_OF_DOCUMENT", content: { format: "markdown", markdown } });
    const read = (document: SigmaDocument) => (findBlock(document, createdIds(data)[0]!) as { children: InlineNode[] }).children
      .map((node) => node.type === "mathInline" ? `=${node.tex}=` : inlineNodesToPlainText([node])).join("");
    const proposal = await pending();
    expect(read(proposal.nextDocument)).toBe(expected);
    // 承認も同じ層をもう一度通る。
    const approved = replayProposalDraftMerging((await store.loadDocument(fileId))!, proposal.draft, proposal.mergeBasis!);
    expect(read(approved.nextDocument)).toBe(expected);
  });

  it("keeps escaped dollars in list items and their nested items", async () => {
    const client = await connect();
    const data = await call(client, "insert_content", { targetId: "END_OF_DOCUMENT",
      content: { format: "markdown", markdown: String.raw`- \$5 と \$3
  - \$2 と \$1` } });
    const list = JSON.stringify(findBlock((await pending()).nextDocument, createdIds(data)[0]!));
    expect(list).not.toContain("mathInline");
    expect(list.match(/\$/g)).toHaveLength(4);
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

    it("stops a rewrite that would take off a reference, names it, and goes on when its writer says what is to be with it", async () => {
      const client = await connect();
      await addMaterials();
      await call(client, "edit_text", format("text", { kind: "document", id: "file_shared" }));
      const reference = link(`catalog_${NODE}`);
      const replaceText = (replacement: string) => ({ edit: { action: "patch", operations: [{ op: "replace_text", target: { type: "text", blockId: "p_1", text: "Before text" }, replacement }] } });
      const refused = await refuse(client, "edit_text", replaceText("Nothing"));
      for (const named of ["「text」", `catalog_${NODE}`, "runにreferenceを書く", "replace_textで変える範囲だけを指定する", "discardFormatting:true"]) expect(refused).toContain(named);
      for (const text of ["", "Before words"]) expect(await refuse(client, "edit_text", { edit: { action: "update", blockId: "p_1", text } })).toContain("決められません: 「te");
      // Text beside the reference can be rewritten without naming it.
      await call(client, "edit_text", { edit: { action: "update", blockId: "p_1", text: "Now text" } });
      expect(await childrenOf()).toEqual([styled("Now "), styled("text", reference)]);
      await call(client, "edit_text", { edit: { action: "update", blockId: "p_1", runs: ["See ", { type: "text", text: "this", ...reference }] } });
      expect(await childrenOf()).toEqual([styled("See "), styled("this", reference)]);
      // What is written alike and states nothing changes nothing.
      const plain = { type: "paragraph", id: "p_1", children: [{ type: "text", text: "See this" }] };
      const same = await refuse(client, "edit_text", { edit: { action: "replace_structure", blockId: "p_1", block: plain } });
      for (const named of ["この指定では変わるところがありません", "null"]) expect(same).toContain(named);
      await call(client, "edit_text", { edit: { action: "replace_structure", blockId: "p_1", block: { ...plain, align: "center" } } });
      expect(await childrenOf()).toEqual([styled("See "), styled("this", reference)]);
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

      it.each(["update", "replace_text", "replace_structure", "edit_problem"])("does not take a word for the one that went, with %s", async (tool) => {
        const SENTENCES = ["赤猫は速い。", "青猫は遅い。", "白猫は強い。"];
        const whole = SENTENCES.join("");
        const formatted = (extra: Record<string, unknown>) => [text("赤"), text("猫", extra), text(whole.slice(2))];
        const client = await connect();
        await addMaterials();
        await call(client, "edit_problem", { edit: { action: "create", targetId: "p_2", prompt: ["Solve."], solution: ["解"] } });
        const targetId = (await pending()).nextDocument.content.find((block) => block.type === "problem")!.id;
        const solve = (runs: unknown[], more: Record<string, unknown> = {}) => ({ edit: { action: "update", targetId, solution: [{ type: "paragraph", runs }], ...more } });
        const prepare = (extra: Record<string, unknown>) => tool === "edit_problem" ? call(client, "edit_problem", solve(formatted(extra), { discardFormatting: true })) : write(client, ...formatted(extra));
        const read = async () => tool !== "edit_problem" ? childrenOf()
          : (findBlock((await pending()).nextDocument, targetId) as unknown as { solution: { children: unknown[] }[] }).solution[0]!.children;
        const rewrite = (now: string): [Client, string, Record<string, unknown>] => tool === "edit_problem" ? [client, "edit_problem", solve([now])]
          : [client, "edit_text", tool === "update" ? update(now) : tool === "replace_structure" ? restate(text(now)) : {
            edit: { action: "patch", operations: [{ op: "replace_text", target: { type: "text", blockId: "p_1", text: whole }, replacement: now }] },
          }];
        const [red, blue, white] = SENTENCES;
        const bold = { marks: ["bold"], underlineStyle: "wavy" };
        for (const now of [`${white}${blue}${red}`, `${blue}${white}`, `${white}${blue}`, "図を描いてみよう。"]) {
          await prepare(shared);
          expect(await refuse(...rewrite(now)), now).toContain("決められません: 「猫」");
          expect(await read(), now).toEqual(formatted(shared));
          await prepare(bold);
          const { toolResult, formattingNote } = await call(...rewrite(now));
          expect(formattingNote, now).toBe("消えた書式: 太字・下線の種類の「猫」。");
          expect((toolResult as { message: string }).message, now).toContain(formattingNote);
          expect(await read(), now).toEqual([text(now)]);
        }
        // Another word in its place is for the writer to lead there, and looks as that did.
        await prepare({ ...bold, ...shared });
        await refuse(...rewrite(whole.replace("猫", "犬")));
        await prepare(bold);
        expect((await call(...rewrite(whole.replace("猫", "犬")))).formattingNote).toBeUndefined();
        expect(await read()).toEqual([text("赤"), text("犬", bold), text(whole.slice(2))]);
        // From the start it is the same, up to the end of its sentence.
        await prepare({ ...bold, ...shared });
        expect((await call(...rewrite(`${red}${blue}`))).formattingNote).toBeUndefined();
        expect(await read()).toEqual([text("赤"), text("猫", { ...bold, ...shared }), text("は速い。青猫は遅い。")]);
      });

      it("takes a field off only where it is stated to go", async () => {
        const client = await connect();
        await addMaterials();
        const word = { ...shared, marks: ["bold"], letterSpacingPx: 2 };
        const gone = { reference: null, marks: [], letterSpacingPx: null };
        await write(client, text("鉄則", word), text("を参照"));
        await call(client, "edit_text", update([text("鉄則", { ...gone, marks: undefined }), "を参照"]));
        expect(await childrenOf()).toEqual([text("鉄則", { marks: ["bold"] }), text("を参照")]);
        await write(client, text("鉄則", word), text("を参照"));
        await call(client, "edit_text", restate(text("鉄則", { marks: [] }), text("を参照")));
        expect(await childrenOf()).toEqual([text("鉄則", { ...shared, letterSpacingPx: 2 }), text("を参照")]);
        await call(client, "edit_problem", { edit: { action: "create", targetId: "p_2", prompt: ["Solve."], solution: [{ type: "paragraph", runs: [text("鉄則", word), "を参照"] }] } });
        const problem = (await pending()).nextDocument.content.find((block) => block.type === "problem")!;
        await call(client, "edit_problem", { edit: { action: "update", targetId: problem.id, solution: [{ type: "paragraph", runs: [text("鉄則", gone), "を参照する"] }] } });
        expect(findBlock((await pending()).nextDocument, problem.id)).toMatchObject({ solution: [{ children: [text("鉄則"), text("を参照する")] }] });

        // Of new text, all of it has to say so.
        await write(client, text("鉄則", shared), text("を参照"));
        const formula = { type: "math", tex: "x" };
        expect(await refuse(client, "edit_text", update([formula, text("を検討", { reference: null }), "する"]))).toContain("「鉄則」");
        await call(client, "edit_text", update([{ ...formula, reference: null }, text("を検討する", { reference: null })]));
        expect(inlineNodesToPlainText(await childrenOf() as InlineNode[])).toBe("$x$を検討する");
      });

      it("does not take a reference added to the same material for the one that goes", async () => {
        const client = await connect();
        await addMaterials();
        await write(client, text("鉄則", shared), text("を読み、"), text("公式", shared), text("を読む。ヒントも見る。"));
        expect(await refuse(client, "edit_text", update([text("ヒント", shared), "も見る。"]))).toContain("「鉄則」");
        // The text as it was, and the reference on another word of it: the one it had stays too.
        await write(client, text("鉄則", shared), text("とヒント"));
        await call(client, "edit_text", restate(text("鉄則と"), text("ヒント", shared)));
        expect(await childrenOf()).toEqual([text("鉄則", shared), text("と"), text("ヒント", shared)]);
        await call(client, "edit_text", update([text("鉄則と", { reference: null }), "ヒント"]));
        expect(await childrenOf()).toEqual([text("鉄則と"), text("ヒント", shared)]);
      });

      it("says that a reference is on another word, so that one that is added hides none that went", async () => {
        const client = await connect();
        await addMaterials();
        const before = [text("鉄則", shared), text("を読む。ヒントも見る。")];
        const [gone, moved] = [[text("ヒント", shared), text("も見る。")], [text("例題を解く。"), text("ヒント", shared), text("を見る。")]];
        await call(client, "edit_problem", { edit: { action: "create", targetId: "p_2", prompt: ["Solve."], solution: [{ type: "paragraph", runs: before }] } });
        const targetId = (await pending()).nextDocument.content.find((block) => block.type === "problem")!.id;
        const ways: [string, (runs: unknown[]) => Record<string, unknown>][] = [
          ["edit_text", update], ["edit_text", (runs) => restate(...runs)],
          ["edit_text", (runs) => ({ edit: { action: "patch", operations: [{ op: "replace_text", target: { type: "block", blockId: "p_1" }, replacement: runs }] } })],
          ["edit_problem", (runs) => ({ edit: { action: "update", targetId, solution: [{ type: "paragraph", runs }] } })],
        ];
        for (const [tool, rewrite] of ways) {
          await write(client, ...before);
          // Where it went and nothing is in its place, it is not there to stand for it.
          expect(await refuse(client, tool, rewrite(gone))).toContain("「鉄則」");
          const { toolResult, formattingNote } = await call(client, tool, rewrite(moved));
          expect(formattingNote).toBe("リンクを付け替えました: 「鉄則」→「ヒント」。");
          expect((toolResult as { message: string }).message).toContain(formattingNote);
        }
        expect(await childrenOf()).toEqual(before);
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
        expect(await refuse(client, "edit_text", replace("鉄則 ", ""))).toContain("「鉄則 」");
        expect(await childrenOf()).toMatchObject([sides[0], { tex: "x^2" }, sides[2]]);
        await call(client, "edit_text", replace("則", "則の"));
        expect(await childrenOf()).toMatchObject([text("鉄則の ", link(`catalog_${NODE}#r1`)), { tex: "x^2" }, sides[2]!]);
        await call(client, "edit_text", replace("鉄則の ", "", { discardFormatting: true }));
        expect(inlineNodesToPlainText(await childrenOf() as InlineNode[])).toBe("$x^2$ ヒント");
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
        expect(await refuse(client, "edit_text", replace(box(text("まとめ"))))).toContain("決められません: 「鉄則」");
        expect((await call(client, "edit_text", replace(box(text("鉄則のまとめ"))))).formattingNote).toBe("消えた書式: 字間・下線の種類の「要点」。");
        expect(findBlock((await pending()).nextDocument, blockId!)).toMatchObject({ title: [text("鉄則", shared), text("のまとめ")] });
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

    it("says which references and which formatting went with the blocks and the figures it deletes", async () => {
      const client = await connect();
      await addMaterials();
      await call(client, "edit_text", format("text", { kind: "document", id: "file_shared" }));
      const deleted = await call(client, "organize_blocks", { edit: { action: "delete", blockIds: ["p_1"] } });
      expect(deleted.formattingNote).toBe("消えた参照: 「text」。 消えた書式: 太字・文字サイズの「Before text」。");
      expect((deleted.toolResult as { message: string }).message).toContain(deleted.formattingNote);
      expect(findBlock((await pending()).nextDocument, "p_1")).toBeNull();
      const plain = await call(client, "insert_content", { targetId: "p_2", content: { format: "blocks", blocks: [{ type: "paragraph", text: "ただの文" }] } });
      expect((await call(client, "organize_blocks", { edit: { action: "delete", blockIds: createdIds(plain) } })).formattingNote).toBeUndefined();

      const [shapeId] = createdIds(await call(client, "insert_shape", { kind: "text", targetId: "p_2", markdown: "**大事**な点" }));
      // A character that other programs take for the end of a paragraph is text like any other.
      await call(client, "update_shape", { shapeId, text: "大事な点\u2029と例" });
      const shape = (await pending()).nextDocument.pageLayout!.overlay!.overlaySnapshot!.shapes.find(({ id }) => id === shapeId);
      expect(shape).toMatchObject({ props: { blocks: [{ children: [{ text: "大事", marks: ["bold"] }, { text: "な点\u2029と例" }] }] } });
      expect((await call(client, "delete_shapes", { shapeIds: [shapeId] })).formattingNote).toBe("消えた書式: 太字の「大事」。");
    });
  });

  it("tells of the formatting of a graph's label only when the label is another, though it makes them all anew", async () => {
    const client = await connect();
    const points = (label: string) => [{ id: "a", x: "1", y: "1", label }];
    await call(client, "insert_graph", { targetId: "p_1", curves: [{ id: "c", expr: "x^2" }], points: points("A") });
    const shapes = async () => (await pending()).nextDocument.pageLayout!.overlay!.overlaySnapshot!.shapes;
    const graph = (await shapes()).find(({ type }) => type === "graph2dShape")!;
    const findLabel = async () => {
      const all = await shapes();
      const current = all.find(({ id }) => id === graph.id);
      return all.find(({ id }) => current?.type === "graph2dShape" && id === current.props.pointLabelTextShapeIdsByPointId?.a)!;
    };
    const label = await findLabel();
    await call(client, "edit_text", { edit: { action: "patch", operations: [{ op: "format_inline", target: { type: "shape", shapeId: label.id }, style: { fontSizePt: 18 } }] } });
    expect((await call(client, "update_graph", { shapeId: graph.id, w: 300 })).formattingNote).toBeUndefined();
    const kept = await findLabel();
    expect(kept.id).not.toBe(label.id);
    expect(kept).toMatchObject({ props: { blocks: [{ children: [{ tex: "A", fontSize: 18 }] }] } });
    expect((await call(client, "update_graph", { shapeId: graph.id, points: points("B") })).formattingNote).toBe("消えた書式: 文字サイズの「$A$」。");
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

  it("render_page puts the attached page beside the current one and lists what differs", async () => {
    const source = await PDFDocument.create();
    source.addPage([364 / 25.4 * 72, 257 / 25.4 * 72]).drawRectangle({ x: 100, y: 300, width: 300, height: 200, borderWidth: 1, borderColor: rgb(0, 0, 0) });
    const runId = "run_compare";
    await new LocalAiEditRunContextStore(userDataDir, "claude", { runId }).write({
      version: 1, runId, provider: "claude", fileId, fileRevision: 1, createdAt: new Date().toISOString(), selectedId: null,
      references: [], mentionedDocuments: [],
      attachments: [{ id: "sheet", name: "sheet.pdf", mimeType: "application/pdf", dataUrl: `data:application/pdf;base64,${Buffer.from(await source.save()).toString("base64")}` }],
    });
    vi.stubEnv("SIGMA_STUDIO_MCP_PROVIDER", "claude");
    vi.stubEnv("SIGMA_STUDIO_RUN_CONTEXT_FILE", new LocalAiEditRunContextStore(userDataDir, "claude").getRunContextFilePath());
    const bridge = new LocalAiRenderBridgeStore(userDataDir);
    await bridge.write({ version: 1, url: "http://render.test", token: "t", pid: process.pid, createdAt: new Date().toISOString() });
    vi.stubEnv("SIGMA_STUDIO_RENDER_BRIDGE_FILE", bridge.getBridgeFilePath());
    // いまの紙面は、A4 縦の白紙。
    const blank = createCanvas(794, 1123);
    blank.getContext("2d").fillStyle = "#ffffff";
    blank.getContext("2d").fillRect(0, 0, 794, 1123);
    const client = await connect((async () => new Response(JSON.stringify({
      ok: true, pngBase64: blank.toBuffer("image/png").toString("base64"), width: 794, height: 1123,
      capture: { pageIndex: 0, cropRect: { x: 0, y: 0, w: 794, h: 1123 } }, anchorBlockFound: false, totalPages: 1, blockIds: ["p_1"], splitBlockIds: [],
    }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch);

    const result = await client.callTool({ name: "render_page", arguments: { fileId, runId, pageNumber: 1, compareWith: { attachmentId: "sheet" } } });
    expect(result.isError, JSON.stringify(result.structuredContent)).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ data: { comparison: {
      arrangement: "stacked",
      differences: { paper: { source: "B4 landscape", current: "A4 portrait" }, missingFrames: [{ style: "solid" }] },
    } }, message: expect.stringContaining("直すところ: 用紙が違う") });
    expect((result.content as Array<{ type: string }>).filter((part) => part.type === "image")).toHaveLength(1);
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
