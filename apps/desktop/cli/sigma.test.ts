import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LocalSigmaDocStore } from "../electron/local-sigma-doc-store";
import { writeDesktopSettings } from "../electron/desktop-settings";
import { runSigma } from "./sigma";
import { readSkill } from "./skill";

let directory: string;
let profile: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "sigma-cli-"));
  profile = path.join(directory, "profile");
  for (const name of [
    "ELECTRON_RUN_AS_NODE", "SIGMA_STUDIO_USER_DATA_DIR", "SIGMA_STUDIO_DATA_DIR",
    "SIGMA_STUDIO_RUN_CONTEXT_FILE", "SIGMA_STUDIO_RENDER_BRIDGE_FILE",
    "SIGMA_STUDIO_MCP_PROVIDER", "SIGMA_STUDIO_EXTERNAL_AGENT", "SIGMA_STUDIO_UI_LOCALE",
  ]) vi.stubEnv(name, undefined);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

const sigma = (...args: string[]) => runSigma(["--profile", profile, ...args]);

it("uses one profile and preserves the MCP read and proposal contracts offline", async () => {
  expect(await runSigma(["status"])).toMatchObject({ output: { ok: false, error: { code: "PROFILE_REQUIRED" } } });
  expect(await sigma("status")).toMatchObject({ output: { ok: true, userDataDir: profile, pendingProposals: 0 } });
  const store = new LocalSigmaDocStore(profile);
  const workspace = await store.initializeWorkspace();
  const fileId = workspace.activeFileId;
  const file = (await store.listFiles()).find((entry) => entry.fileId === fileId)!;
  const before = await store.loadDocument(fileId);
  expect(await sigma("active")).toMatchObject({ output: { ok: true, fileId } });
  expect(await sigma("read", fileId)).toMatchObject({ exitCode: 0, output: { data: { file: { revision: file.revision } } } });

  const inputFile = path.join(directory, "edit.json");
  await writeFile(inputFile, JSON.stringify({
    fileId,
    expectedRevision: file.revision,
    targetId: "END_OF_DOCUMENT",
    content: { format: "markdown", markdown: "外部AIからの提案" },
  }));
  expect(await sigma("--agent", "Grok Bot", "call", "insert_content", "--input-file", inputFile))
    .toMatchObject({ exitCode: 0, output: { ok: true } });
  expect(await store.loadDocument(fileId)).toEqual(before);
  const pending = await sigma("proposals", "list", "--file", fileId);
  expect(pending?.output).toMatchObject({ ok: true, proposals: [{ fileId, provider: "external", sessionLabel: "Grok Bot" }] });
  const { proposals } = pending?.output as { proposals: { proposalId: string }[] };
  expect(await sigma("proposals", "wait", proposals[0].proposalId, "--timeout", "0"))
    .toMatchObject({ exitCode: 1, output: { ok: false, error: { code: "TIMEOUT" } } });
  expect(await sigma("status")).toMatchObject({ output: { pendingProposals: 1 } });

  const deleteArgs = JSON.stringify({ fileId, expectedRevision: file.revision });
  expect(await sigma("call", "delete_local_document", "--input", deleteArgs))
    .toMatchObject({ exitCode: 1, output: { ok: false, error: { message: expect.stringContaining("--yes") } } });
  await writeDesktopSettings(store.getDataDir(), { aiReadOnlyMode: true });
  expect(await sigma("call", "delete_local_document", "--input", deleteArgs, "--yes"))
    .toMatchObject({ exitCode: 1, output: { ok: false, error: { code: "PERMISSION_DENIED" } } });
  expect(await store.loadDocument(fileId)).toEqual(before);
});

it("keeps the documented skill commands executable against public tool schemas", async () => {
  const body = await readSkill();
  const examples = [...body.matchAll(/`node sigma\.cjs ([^`]+)`/g)];
  expect(examples.map((example) => example[1])).toContain("call get_local_app_status --input '{}'");
  const store = new LocalSigmaDocStore(profile);
  const { activeFileId } = await store.initializeWorkspace();
  for (const [, example] of examples) {
    const tokens = example.match(/"[^"]*"|'[^']*'|[^ ]+/g)!.map((token) => token.replace(/^['"]|['"]$/g, ""));
    const args = tokens.map((token) => token === "<fileId>" ? activeFileId : token);
    expect(await sigma(...args), example).toMatchObject({ output: { ok: true } });
  }
  expect(await sigma("tools", "read_local_document")).toMatchObject({
    output: { tool: { name: "read_local_document", inputSchema: { required: ["fileId"] } } },
  });
});

it("exports the skill without replacing an existing file", async () => {
  const destination = path.join(directory, "sigma");
  const file = path.join(destination, "SKILL.md");
  const body = await readSkill();
  expect(await runSigma(["skill", "print"])).toEqual({ output: body });
  expect(await runSigma(["skill", "export", destination])).toMatchObject({ output: { ok: true, file } });
  expect(await readFile(file, "utf8")).toBe(body);
  await expect(runSigma(["skill", "export", destination])).rejects.toMatchObject({ code: "EEXIST" });
});
