import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentClient, AgentIdentity } from "./agent-client";
import { createShared } from "./create-shared";
import { describeFailure } from "./server-failure";
import { SharedLibrary } from "./shared-library";
import {
  describeStorageWriteFailure,
  guardStorageWrite,
  probeStorageWrite,
  storageProbePath,
  StorageWriteError,
} from "./storage";

const injected = vi.hoisted(() => ({
  openError: undefined as NodeJS.ErrnoException | undefined,
  writeError: undefined as NodeJS.ErrnoException | undefined,
  renameError: undefined as NodeJS.ErrnoException | undefined,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const realOpen = actual.promises.open as unknown as (
    file: string,
    flags: string | number,
    mode?: number,
  ) => Promise<import("node:fs/promises").FileHandle>;
  const realRename = actual.promises.rename as unknown as (oldPath: string, newPath: string) => Promise<void>;
  return {
    ...actual,
    promises: {
      ...actual.promises,
      open: async (file: string, flags: string | number, mode?: number) => {
        if (injected.openError) throw injected.openError;
        const handle = await realOpen(file, flags, mode);
        if (!injected.writeError) return handle;
        const writeError = injected.writeError;
        return new Proxy(handle, {
          get(target, property, receiver) {
            if (property === "writeFile") return async () => { throw writeError; };
            const value = Reflect.get(target, property, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      },
      rename: async (oldPath: string, newPath: string) => {
        if (injected.renameError) throw injected.renameError;
        await realRename(oldPath, newPath);
      },
    },
  };
});

let root: string;
let profile: string;

beforeEach(async () => {
  injected.openError = undefined;
  injected.writeError = undefined;
  injected.renameError = undefined;
  root = await mkdtemp(path.join(os.tmpdir(), "sigma-storage-write-"));
  profile = path.join(root, "profile");
  await mkdir(profile, { recursive: true, mode: 0o700 });
});

afterEach(async () => {
  injected.openError = undefined;
  injected.writeError = undefined;
  injected.renameError = undefined;
  await rm(root, { recursive: true, force: true });
});

const errno = (code: string, message: string) =>
  Object.assign(new Error(message), { code }) as unknown as NodeJS.ErrnoException;

async function entries(directory: string): Promise<string[]> {
  return (await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  })).sort();
}

describe("storage write probe", () => {
  it.each([
    ["open", "ENOSPC"],
    ["write", "EDQUOT"],
    ["rename", "ENOSPC"],
  ] as const)("maps %s %s to a fixed STORAGE_FULL error without leaking content", async (stage, code) => {
    const secret = `/private/secret-token-${stage}/document-content`;
    injected.openError = stage === "open" ? errno(code, `${code}: no space left on device, open '${secret}'`) : undefined;
    injected.writeError = stage === "write" ? errno(code, `${code}: write '${secret}'`) : undefined;
    injected.renameError = stage === "rename" ? errno(code, `${code}: rename '${secret}'`) : undefined;

    const directory = path.join(profile, "creation");
    await mkdir(directory, { recursive: true });
    const recorded = path.join(directory, "recorded.json");
    await writeFile(recorded, "{\"keep\":true}");

    let caught: unknown;
    try {
      await probeStorageWrite(directory, "11111111-1111-4111-8111-111111111111");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(StorageWriteError);
    const failure = describeFailure(caught);
    expect(failure).toEqual({
      code: "STORAGE_FULL",
      message: "保存先の空き容量が不足しているため、書き込みを完了できませんでした。",
      retryable: true,
      nextAction: "不要なキャッシュを整理するか、ディスクの空き容量を確保してから再実行してください。",
      details: { errno: code, phase: "local-prepare", remoteOutcome: "not-attempted" },
    });
    expect(JSON.stringify(failure)).not.toContain(secret);
    expect(JSON.stringify(failure)).not.toContain("no space left");
    expect(await readFile(recorded, "utf8")).toBe("{\"keep\":true}");
    expect(await entries(directory)).not.toContain("11111111-1111-4111-8111-111111111111.probe");
    for (const name of await entries(directory)) {
      expect(name === "recorded.json" || name.endsWith(".tmp")).toBe(true);
    }
  });

  it("fails closed on a non-capacity temp open failure without using the raw error", async () => {
    const secret = "/private/secret-document";
    injected.openError = errno("EACCES", `EACCES: permission denied, open '${secret}'`);
    const directory = path.join(profile, "creation");
    let caught: unknown;
    try {
      await probeStorageWrite(directory, "op-1");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(StorageWriteError);
    expect(caught).toMatchObject({ code: "STORAGE_WRITE_UNAVAILABLE", retryable: false });
    const failure = describeFailure(caught);
    expect(failure).toMatchObject({
      code: "STORAGE_WRITE_UNAVAILABLE",
      details: { phase: "local-prepare", remoteOutcome: "not-attempted" },
    });
    expect(JSON.stringify(failure)).not.toContain(secret);
    expect(JSON.stringify(failure)).not.toContain("permission denied");
  });

  it("writes one durable per-operation probe, overwrites it on retry, and never touches recorded files", async () => {
    const directory = path.join(profile, "creation");
    const operationId = "22222222-2222-4222-8222-222222222222";
    await mkdir(directory, { recursive: true });
    const recorded = path.join(directory, `${operationId}.json`);
    await writeFile(recorded, "{\"recorded\":true}");

    await probeStorageWrite(directory, operationId);
    await probeStorageWrite(directory, operationId);

    const probe = storageProbePath(directory, operationId);
    expect(await readFile(probe, "utf8")).toBe("sigma-storage-probe\n");
    expect(await readFile(recorded, "utf8")).toBe("{\"recorded\":true}");
    expect((await entries(directory)).filter((name) => name.endsWith(".json"))).toEqual([`${operationId}.json`]);
    expect((await entries(directory)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect(storageProbePath(directory, "../../escape").startsWith(directory + path.sep)).toBe(true);
  });

  it("guardStorageWrite maps ENOSPC but keeps other errors unchanged", async () => {
    const original = new Error("existing local error");
    await expect(guardStorageWrite(
      { phase: "local-write", remoteOutcome: "not-attempted" },
      async () => { throw original; },
    )).rejects.toBe(original);
    await expect(guardStorageWrite(
      { phase: "local-write", remoteOutcome: "not-attempted" },
      async () => { throw errno("ENOSPC", "ENOSPC: write '/private/secret'"); },
    )).rejects.toMatchObject({
      code: "STORAGE_FULL",
      details: { errno: "ENOSPC", phase: "local-write", remoteOutcome: "not-attempted" },
    });
  });
});

describe("CLI/MCP storage failure mapping", () => {
  it("maps raw ENOSPC and typed EDQUOT to fixed guidance with recorded remote outcome", () => {
    const raw = describeFailure(errno("ENOSPC", "ENOSPC: write '/secret/document.sigma'"));
    expect(raw).toEqual({
      code: "STORAGE_FULL",
      message: "保存先の空き容量が不足し、書き込みの結果を確認できませんでした。",
      retryable: false,
      nextAction: "ディスクの空き容量を確保し、共有側の状態を確認してから再実行してください。",
      details: { errno: "ENOSPC", phase: "unknown", remoteOutcome: "unknown" },
    });
    const quota = describeStorageWriteFailure(errno("EDQUOT", "EDQUOT: disk quota exceeded"), {
      phase: "local-record-after-remote",
      remoteOutcome: "applied",
    });
    expect(quota).toBeDefined();
    const mapped = describeFailure(new StorageWriteError(quota!));
    expect(mapped).toMatchObject({
      code: "STORAGE_FULL",
      retryable: false,
      details: { errno: "EDQUOT", phase: "local-record-after-remote", remoteOutcome: "applied" },
    });
    expect(mapped.message).toContain("共有側への保存は完了しました");
    expect(JSON.stringify(mapped)).not.toContain("secret");
  });
});

describe("write-side integration", () => {
  const identity = { access: "write", canCreate: true, nodeIds: null } as unknown as AgentIdentity;
  const nodeId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const fileId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

  function fakeCreateClient(handler: (body: unknown) => unknown) {
    const calls: Array<{ route: string; body: unknown }> = [];
    const client = {
      whoami: async () => identity,
      json: async (route: string, _limit: number, body: unknown) => {
        calls.push({ route, body });
        if (route === "/documents") return handler(body);
        throw new Error(`unexpected route ${route}`);
      },
      uploadAsset: async () => {},
    } as unknown as AgentClient;
    return { client, calls };
  }

  it("blocks creation on probe failure and resumes the recorded intent without duplicate", async () => {
    const operationId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const input = { title: "教材", parentId: null, operationId };
    const creationDir = path.join(profile, "creation");
    const probe = storageProbePath(creationDir, operationId);
    await mkdir(probe, { recursive: true }); // rename onto a directory fails for real

    const blocked = fakeCreateClient(() => ({ nodeId, sharedDocumentId: fileId, state: "active" }));
    await expect(createShared(blocked.client, identity, profile, "document", input))
      .rejects.toMatchObject({ code: "STORAGE_WRITE_UNAVAILABLE" });
    expect(blocked.calls).toEqual([]);

    const intentFile = path.join(creationDir, `${operationId}.json`);
    const recorded = JSON.parse(await readFile(intentFile, "utf8")) as { operationId: string; request: string };
    expect(recorded.operationId).toBe(operationId);

    await rm(probe, { recursive: true, force: true });
    const dropped = fakeCreateClient(() => { throw new Error("network dropped after probe"); });
    await expect(createShared(dropped.client, identity, profile, "document", input))
      .rejects.toMatchObject({ code: "CREATION_UNCONFIRMED" });

    const resumed = fakeCreateClient(() => ({ nodeId, sharedDocumentId: fileId, state: "active" }));
    const result = await createShared(resumed.client, identity, profile, "document", input);
    expect(result).toMatchObject({ sharedDocumentId: fileId, state: "active", operationId: recorded.operationId });
    expect(dropped.calls).toHaveLength(1);
    expect(resumed.calls).toHaveLength(1);
    expect(dropped.calls[0]?.body).toMatchObject({ operationId: recorded.operationId });
    expect(resumed.calls[0]?.body).toMatchObject({ operationId: recorded.operationId });
    expect((await entries(creationDir)).filter((name) => name.endsWith(".json"))).toEqual([`${operationId}.json`]);
    expect(await readFile(probe, "utf8")).toBe("sigma-storage-probe\n");
  });

  it("blocks a shared approval before any upload or submit when the probe cannot complete", async () => {
    const operationId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const clientCalls: string[] = [];
    const client = {
      whoami: async () => { clientCalls.push("whoami"); return identity; },
      json: async () => { clientCalls.push("json"); return {}; },
      request: async () => { clientCalls.push("request"); throw new Error("unexpected"); },
      uploadAsset: async () => { clientCalls.push("uploadAsset"); },
    } as unknown as AgentClient;
    const library = new SharedLibrary(profile, client);
    const probe = storageProbePath(path.join(profile, "collaboration-v1"), operationId);
    await mkdir(probe, { recursive: true });

    await expect(library.sessions("file-id", 1).approve("file-id", { operationId } as never))
      .rejects.toMatchObject({ code: "STORAGE_WRITE_UNAVAILABLE" });
    expect(clientCalls).toEqual([]);
  });
});
