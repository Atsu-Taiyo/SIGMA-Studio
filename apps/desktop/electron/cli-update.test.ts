import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { parseCliVersion, readCliVersion, runCliUpdate, withBinDirOnPath } from "./cli-update";

const workDir = mkdtempSync(path.join(tmpdir(), "cli-update-test-"));

afterAll(() => {
  rmSync(workDir, { force: true, recursive: true });
});

let binCount = 0;

/**
 * 偽の CLI。`--version` は状態ファイルの版を出し、`update` は渡した本文を実行する。
 * 本物の CLI を更新するわけにはいかないので、`update` の振る舞いだけを差し替える。
 */
function writeFakeCli(updateBody: string, initialVersion = "1.0.0"): { bin: string; stateFile: string } {
  binCount += 1;
  const dir = path.join(workDir, `bin-${binCount}`);
  mkdirSync(dir);
  const stateFile = path.join(dir, "version.txt");
  writeFileSync(stateFile, initialVersion);
  const bin = path.join(dir, "fake-cli");
  writeFileSync(bin, `#!/bin/sh
STATE="${stateFile}"
case "$1" in
  --version) echo "fake-cli $(cat "$STATE")" ;;
  update)
${updateBody}
    ;;
  *) exit 64 ;;
esac
`);
  chmodSync(bin, 0o755);
  return { bin, stateFile };
}

const baseEnv: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: "/usr/bin:/bin", HOME: process.env.HOME };

describe("parseCliVersion", () => {
  it("reads the version each supported CLI prints", () => {
    expect(parseCliVersion("2.1.337 (Claude Code)\n")).toBe("2.1.337");
    expect(parseCliVersion("codex-cli 0.174.0\n")).toBe("0.174.0");
    expect(parseCliVersion("1.5.25\n")).toBe("1.5.25");
    expect(parseCliVersion("codex-cli 0.175.0-alpha.3")).toBe("0.175.0-alpha.3");
  });

  it("ignores terminal colour codes and returns null when there is no version", () => {
    expect(parseCliVersion("\u001b[1m2.1.338\u001b[0m (Claude Code)")).toBe("2.1.338");
    expect(parseCliVersion("command not found")).toBeNull();
  });
});

describe("withBinDirOnPath", () => {
  it("puts the CLI's own folder first so npm/node next to it are found", () => {
    const env = withBinDirOnPath({ NODE_ENV: "test", PATH: "/usr/bin:/opt/tools:/bin" }, "/opt/tools/codex", "darwin");
    expect(env.PATH).toBe("/opt/tools:/usr/bin:/bin");
  });

  it("leaves a bare command name alone", () => {
    const env: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: "/usr/bin" };
    expect(withBinDirOnPath(env, "codex", "darwin")).toBe(env);
  });

  it("uses the Windows Path key", () => {
    const env = withBinDirOnPath({ NODE_ENV: "test", Path: "C:\\Windows", PATH: "ignored" }, "C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd", "win32");
    expect(env.Path).toBe("C:\\Users\\me\\AppData\\Roaming\\npm;C:\\Windows");
    expect(env.PATH).toBeUndefined();
  });
});

describe.skipIf(process.platform === "win32")("runCliUpdate", () => {
  it("reports the versions before and after an update", async () => {
    const { bin, stateFile } = writeFakeCli(`    echo "Updating..."; echo "1.1.0" > "$STATE"`);

    const result = await runCliUpdate({ bin, env: baseEnv });

    expect(result).toMatchObject({ ok: true, previousVersion: "1.0.0", currentVersion: "1.1.0", updated: true, error: null });
    expect(readFileSync(stateFile, "utf8").trim()).toBe("1.1.0");
  });

  it("treats an update with no newer version as up to date", async () => {
    const { bin } = writeFakeCli(`    echo "already up to date"`);

    const result = await runCliUpdate({ bin, env: baseEnv });

    expect(result).toMatchObject({ ok: true, previousVersion: "1.0.0", currentVersion: "1.0.0", updated: false });
  });

  it("returns the CLI's output and exit code when the update fails", async () => {
    const { bin } = writeFakeCli(`    echo "npm ERR! EACCES" >&2; exit 3`);

    const result = await runCliUpdate({ bin, env: baseEnv });

    expect(result.ok).toBe(false);
    expect(result.updated).toBe(false);
    expect(result.error).toContain("3");
    expect(result.output).toContain("npm ERR! EACCES");
  });

  it("closes stdin so a confirmation prompt fails instead of hanging", async () => {
    const { bin } = writeFakeCli(`    printf "Continue? [y/N] "; read answer || exit 4; echo "$answer"`);

    const result = await runCliUpdate({ bin, env: baseEnv }, { timeoutMs: 5000 });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("4");
  });

  it("stops an update that does not finish in time", async () => {
    const { bin } = writeFakeCli(`    sleep 5`);

    const result = await runCliUpdate({ bin, env: baseEnv }, { timeoutMs: 200 });

    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
    expect(result.currentVersion).toBe("1.0.0");
  });

  it("finds helper commands that live next to the CLI even when PATH lacks that folder", async () => {
    const { bin } = writeFakeCli(`    fake-npm-helper && echo "2.0.0" > "$STATE"`);
    const helper = path.join(path.dirname(bin), "fake-npm-helper");
    writeFileSync(helper, "#!/bin/sh\nexit 0\n");
    chmodSync(helper, 0o755);

    const result = await runCliUpdate({ bin, env: baseEnv });

    expect(result).toMatchObject({ ok: true, previousVersion: "1.0.0", currentVersion: "2.0.0", updated: true });
  });

  it("reports a CLI that cannot be launched without throwing", async () => {
    const result = await runCliUpdate({ bin: path.join(workDir, "missing-cli"), env: baseEnv });

    expect(result.ok).toBe(false);
    expect(result.previousVersion).toBeNull();
    expect(result.error).toBeTruthy();
    await expect(readCliVersion({ bin: path.join(workDir, "missing-cli"), env: baseEnv })).resolves.toBeNull();
  });
});
