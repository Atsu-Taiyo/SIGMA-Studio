import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LocalMcpEditProposalStore } from "../electron/local-sigma-doc-proposal-store";
import { LocalSigmaDocStore } from "../electron/local-sigma-doc-store";
import { makeRandomRewrite, writeWithEveryTool, writeWithFigureTools } from "../tests/helpers/random-rewrites";
import { createSigmaDocMcpServer } from "./sigma-doc-mcp-server-core";

describe("random rewrites of a formatted paragraph through the MCP tools", () => {
  let userDataDir: string;
  let client: Client;

  beforeEach(async () => {
    userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-random-rewrites-"));
    for (const key of ["SIGMA_STUDIO_DATA_DIR", "SIGMA_STUDIO_RUN_CONTEXT_FILE", "SIGMA_STUDIO_RENDER_BRIDGE_FILE"]) vi.stubEnv(key, undefined);
    vi.stubEnv("SIGMA_STUDIO_USER_DATA_DIR", userDataDir);
    vi.stubEnv("SIGMA_STUDIO_MCP_PROVIDER", "chatgpt");
    const server = createSigmaDocMcpServer({ renderVisualPreviewDeps: { env: process.env, fetchImpl: fetch, loadResvg: async () => null } });
    client = new Client({ name: "random-rewrites-test", version: "1" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  });

  afterEach(async () => {
    await client.close();
    vi.unstubAllEnvs();
    await fs.rm(userDataDir, { recursive: true, force: true });
  });

  it("keeps the references and the formatting of every word that stays, says what went with its text, or names what would go and changes nothing", async () => {
    const store = new LocalSigmaDocStore(userDataDir);
    const proposals = new LocalMcpEditProposalStore(userDataDir);
    const problems: string[] = [];
    for (let seed = 0; seed < 20; seed += 1) {
      const rewrite = makeRandomRewrite(seed);
      const overBody = writeWithEveryTool(rewrite);
      const overFigures = writeWithFigureTools(rewrite);
      const created = await store.createDocument({ title: `${seed}` });
      const { fileId } = created.file;
      const saved = await store.saveDocument(fileId, {
        ...created.document, content: overBody.map(({ holder }) => holder),
        pageLayout: { ...created.document.pageLayout!, overlay: { ...created.document.pageLayout?.overlay, overlaySnapshot: { version: 1, shapes: overFigures.map(({ holder }) => holder), assets: {} } } },
      }, { expectedRevision: created.file.revision });
      expect(saved).toMatchObject({ ok: true });
      const document = (await store.loadDocument(fileId))!;
      const expectedRevision = (await store.listFiles()).find((file) => file.fileId === fileId)!.revision;
      let current = document;
      for (const rewrite of [...overBody, ...overFigures]) {
        const result = await client.callTool({ name: rewrite.tool.name, arguments: { fileId, expectedRevision, ...rewrite.tool.args } });
        const answer = result.structuredContent as { ok: boolean; data?: { formattingNote?: string }; error?: { message: string } } | undefined ?? JSON.parse((result.content as { text: string }[])[0]!.text);
        const pending = (await proposals.listProposals({ status: "pending" })).find((proposal) => proposal.fileId === fileId);
        const next = pending ? (await proposals.loadProposal(pending.proposalId))!.nextDocument : document;
        problems.push(...rewrite.check({ ok: answer.ok, message: answer.error?.message ?? answer.data?.formattingNote ?? "" }, current, next).map((problem) => `${rewrite.name}: ${problem}`));
        current = next;
      }
    }
    expect(problems).toEqual([]);
  }, 60_000);
});
