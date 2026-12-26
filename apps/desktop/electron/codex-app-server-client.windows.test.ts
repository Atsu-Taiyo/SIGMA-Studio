import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Windows で起きる起動の失敗を、spawn を差し替えて再現する。開発機は macOS なので、
 * `.cmd` を shell 無しで渡したときの同期の EINVAL (CVE-2024-27980 の修正以降の Node) や、
 * 古い Codex の `--version` は実物では作れない。ここで「メインプロセスへ例外を漏らさず、
 * 画面へ理由を返す」ことを固定する。
 */

const spawnMock = vi.hoisted(() => ({
  handler: null as null | ((bin: string, args: readonly string[]) => unknown),
  killed: [] as unknown[],
}));

vi.mock("./cli-spawn", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./cli-spawn")>();
  return {
    ...actual,
    spawnCliProcess: (bin: string, args: readonly string[]) => {
      if (!spawnMock.handler) throw new Error("spawn handler not set");
      return spawnMock.handler(bin, args);
    },
    killCliProcessTree: (child: unknown) => {
      spawnMock.killed.push(child);
    },
  };
});

const { CodexAppServerClient, MINIMUM_CODEX_CLI_VERSION, isCliVersionOlder } = await import("./codex-app-server-client");

type FakeChild = EventEmitter & {
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  pid: number;
  exitCode: number | null;
  signalCode: null;
  kill: () => boolean;
};

function fakeChild(): FakeChild {
  return Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    pid: 1234,
    exitCode: null,
    signalCode: null,
    kill: () => true,
  });
}

/** `codex --version` の子プロセス。版を出して 0 で終わる。 */
function versionChild(output: string): FakeChild {
  const child = fakeChild();
  setTimeout(() => {
    child.stdout.end(`${output}\n`);
    child.stderr.end();
    child.emit("close", 0);
  }, 0);
  return child;
}

/** initialize と account/read にだけ応える app-server。 */
function appServerChild(): FakeChild {
  const child = fakeChild();
  let buffer = "";
  child.stdin.on("data", (data: Buffer) => {
    buffer += data.toString();
    let index: number;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const message = JSON.parse(buffer.slice(0, index)) as { id?: number; method: string };
      buffer = buffer.slice(index + 1);
      if (message.id === undefined) continue;
      const result = message.method === "account/read"
        ? { account: { type: "chatgpt", email: "teacher@example.com" } }
        : {};
      child.stdout.write(`${JSON.stringify({ id: message.id, result })}\n`);
    }
  });
  return child;
}

const tempDirs: string[] = [];

function createClient() {
  const dir = mkdtempSync(path.join(tmpdir(), "codex-windows-"));
  tempDirs.push(dir);
  return new CodexAppServerClient({
    codexHome: path.join(dir, "codex-home"),
    codexWorkspace: path.join(dir, "codex-workspace"),
    codexBin: path.join(dir, "codex.cmd"),
    configToml: "",
    uiLocale: "ja",
  });
}

beforeEach(() => {
  spawnMock.handler = null;
  spawnMock.killed = [];
});

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("Codex CLI on Windows (spawn modelled)", () => {
  it("reports a launcher that throws synchronously (spawn EINVAL) as unavailable instead of throwing", async () => {
    spawnMock.handler = () => {
      throw Object.assign(new Error("spawn EINVAL"), { code: "EINVAL" });
    };
    const client = createClient();

    const status = await client.getStatus();

    expect(status.available).toBe(false);
    expect(status.error).toContain("Codex CLI");
    expect(status.outdatedVersion ?? null).toBeNull();
  });

  it("refuses a Codex CLI older than the minimum and names the version to update to", async () => {
    spawnMock.handler = (_bin, args) => {
      if (args.includes("--version")) return versionChild("codex-cli 0.120.0");
      throw new Error("app-server must not be started for an outdated CLI");
    };
    const client = createClient();

    const status = await client.getStatus();

    expect(status.available).toBe(false);
    expect(status.outdatedVersion).toBe("0.120.0");
    expect(status.error).toContain("0.120.0");
    expect(status.error).toContain(MINIMUM_CODEX_CLI_VERSION);
    // 古い CLI もアプリの中から更新できる。
    const target = await client.getCliUpdateTarget();
    expect(target?.bin).toMatch(/codex\.cmd$/u);
    // 編集を始めても app-server を起動せず、同じ理由で止まる。
    await expect(client.startThread("gpt-test")).rejects.toThrow(MINIMUM_CODEX_CLI_VERSION);
  });

  it("shows an app-server launch failure on screen instead of crashing", async () => {
    spawnMock.handler = (_bin, args) => {
      if (args.includes("--version")) return versionChild(`codex-cli ${MINIMUM_CODEX_CLI_VERSION}`);
      throw Object.assign(new Error("spawn EINVAL"), { code: "EINVAL" });
    };
    const client = createClient();

    const status = await client.getStatus();

    expect(status.available).toBe(true);
    expect(status.running).toBe(false);
    expect(status.error).toContain("spawn EINVAL");
  });

  it("survives a second error event and kills the whole process tree on dispose", async () => {
    const server = appServerChild();
    spawnMock.handler = (_bin, args) => (args.includes("--version") ? versionChild("codex-cli 0.177.4") : server);
    const client = createClient();

    const status = await client.getStatus();
    expect(status.loggedIn).toBe(true);

    // 2 度目の error が未処理だと EventEmitter が投げ、メインプロセスの未処理例外になる。
    expect(() => {
      server.emit("error", new Error("kill EPERM"));
      server.emit("error", new Error("kill EPERM again"));
      server.stdout.emit("error", new Error("EPIPE"));
    }).not.toThrow();

    const second = appServerChild();
    spawnMock.handler = (_bin, args) => (args.includes("--version") ? versionChild("codex-cli 0.177.4") : second);
    await client.getStatus();
    client.dispose();
    expect(spawnMock.killed).toContain(second);
  });

  it("does not let a malformed line or a throwing consumer escape the stdout reader", async () => {
    const server = appServerChild();
    spawnMock.handler = (_bin, args) => (args.includes("--version") ? versionChild("codex-cli 0.177.4") : server);
    const client = createClient();
    client.on("statusChanged", () => {
      throw new Error("listener bug");
    });

    // statusChanged は initialize の後と account/updated の通知で呼ばれる。どちらも投げても落ちない。
    await expect(client.getStatus()).resolves.toMatchObject({ available: true });
    server.stdout.write(`${JSON.stringify({ method: "account/updated", params: {} })}\n`);
    server.stdout.write("not json\r\n");
    await new Promise((resolve) => setTimeout(resolve, 10));
    client.dispose();
  });
});

describe("isCliVersionOlder", () => {
  it("compares major.minor.patch numerically", () => {
    expect(isCliVersionOlder("0.99.0", "0.135.0")).toBe(true);
    expect(isCliVersionOlder("0.135.0", "0.135.0")).toBe(false);
    expect(isCliVersionOlder("0.177.4", "0.135.0")).toBe(false);
    expect(isCliVersionOlder("1.0.0", "0.135.0")).toBe(false);
    expect(isCliVersionOlder("0.135.0-alpha.1", "0.135.0")).toBe(false);
  });
});
