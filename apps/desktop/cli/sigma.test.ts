import { mkdtemp, mkdir, readFile, readlink, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LocalSigmaDocStore } from "../electron/local-sigma-doc-store";
import { writeDesktopSettings } from "../electron/desktop-settings";
import { runSigma } from "./sigma";
import { skillFile } from "./skill-install";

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
  expect(await sigma("status")).toMatchObject({ output: { ok: true, userDataDir: profile, appRunning: false, pendingProposals: 0 } });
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
  const body = await readFile(skillFile(), "utf8");
  const examples = [...body.matchAll(/`(sigma [^`]+|"\/Applications\/Sigma Studio\.app\/Contents\/Resources\/bin\/sigma" [^`]+)`/g)];
  expect(examples.map((example) => example[1])).toContain("sigma call get_local_app_status --input '{}'");
  const store = new LocalSigmaDocStore(profile);
  const { activeFileId } = await store.initializeWorkspace();
  for (const [, example] of examples) {
    const tokens = example.match(/"[^"]*"|'[^']*'|[^ ]+/g)!.map((token) => token.replace(/^['"]|['"]$/g, ""));
    const args = tokens.slice(1).map((token) => token === "<fileId>" ? activeFileId : token);
    if (args.includes("<proposalId>")) {
      expect(await sigma("proposals", "wait", "missing", "--timeout", "0"))
        .toMatchObject({ output: { ok: false, error: { code: "NOT_FOUND" } } });
      continue;
    }
    expect(await sigma(...args), example).toMatchObject({ output: { ok: true } });
  }
  expect(await sigma("tools", "read_local_document")).toMatchObject({
    output: { tool: { name: "read_local_document", inputSchema: { required: ["fileId"] } } },
  });
});

it("installs into a temporary home with a dry-run and refuses conflicting links", async () => {
  const home = path.join(directory, "home");
  const canonical = path.join(home, ".agents", "skills", "sigma", "SKILL.md");
  vi.stubEnv("HOME", home);
  vi.stubEnv("SIGMA_STUDIO_CLI_LAUNCHER", path.join(directory, "Sigma Studio.app", "Contents", "Resources", "bin", "sigma"));
  expect(await sigma("install", "--dry-run")).toMatchObject({ output: { ok: true, dryRun: true, skill: canonical } });
  await expect(readFile(canonical)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await sigma("install")).toMatchObject({ output: { ok: true, skill: canonical } });
  expect(await readFile(canonical, "utf8")).toBe(await readFile(skillFile(), "utf8"));
  expect(await readlink(path.join(home, ".claude", "skills", "sigma"))).toBe("../../.agents/skills/sigma");
  expect(await readlink(path.join(home, ".grok", "skills", "sigma"))).toBe("../../.agents/skills/sigma");
  expect(await sigma("install")).toMatchObject({ output: { ok: true } });

  const otherHome = path.join(directory, "other");
  vi.stubEnv("HOME", otherHome);
  const existing = path.join(otherHome, ".local", "bin", "sigma");
  await mkdir(path.dirname(existing), { recursive: true });
  await writeFile(existing, "existing");
  await expect(sigma("install")).rejects.toThrow(existing);
  expect(await readFile(existing, "utf8")).toBe("existing");
  await expect(readFile(path.join(otherHome, ".agents", "skills", "sigma", "SKILL.md"))).rejects.toMatchObject({ code: "ENOENT" });
});
