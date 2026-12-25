import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const INSTALL_SCRIPT = path.resolve(__dirname, "install-sigma.sh");

interface MockReleaseAsset {
  name: string;
  state?: string;
  digest?: string;
  browser_download_url: string;
}

interface MockRelease {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  published_at: string;
  assets: MockReleaseAsset[];
}

function sha256Of(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

let server: http.Server;
let baseUrl = "";
let releases: MockRelease[] = [];
let downloads = new Map<string, Buffer>();
let customHandler: ((req: http.IncomingMessage, res: http.ServerResponse, reqUrl: URL) => boolean) | null = null;
let tmpDir = "";

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (customHandler?.(req, res, reqUrl)) {
      return;
    }
    if (reqUrl.pathname === "/api/releases") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(releases));
      return;
    }
    const tagMatch = /^\/api\/releases\/tags\/(.+)$/u.exec(reqUrl.pathname);
    if (tagMatch) {
      const requestedTag = decodeURIComponent(tagMatch[1]!);
      const found = releases.find((item) => item.tag_name === requestedTag);
      if (!found) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "Not Found" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(found));
      return;
    }
    if (reqUrl.pathname.startsWith("/download/")) {
      const payload = downloads.get(reqUrl.pathname);
      if (!payload) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.end(payload);
      return;
    }
    res.writeHead(404);
    res.end("Not Found");
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Failed to bind mock HTTP server");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), "sigma-install-test-"));
  releases = [];
  downloads = new Map();
  customHandler = null;
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

async function runInstaller(
  args: string[],
  options?: { cwd?: string; env?: Record<string, string | undefined>; useMockServer?: boolean },
): Promise<{ code: number; stdout: string; stderr: string }> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(options?.useMockServer === false
      ? { SIGMA_INSTALL_TEST_API_BASE: undefined, SIGMA_INSTALL_TEST_DOWNLOAD_PREFIX: undefined }
      : {
          SIGMA_INSTALL_TEST_API_BASE: `${baseUrl}/api`,
          SIGMA_INSTALL_TEST_DOWNLOAD_PREFIX: `${baseUrl}/download/`,
        }),
    ...(options?.env ?? {}),
  };
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete env[key];
  }
  try {
    const result = await execFileAsync("sh", [INSTALL_SCRIPT, ...args], {
      cwd: options?.cwd ?? tmpDir,
      env,
      encoding: "utf8",
    });
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const failed = error as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof failed.code === "number" ? failed.code : 1,
      stdout: failed.stdout ?? "",
      stderr: failed.stderr ?? "",
    };
  }
}

function addMockRelease(input: {
  tag: string;
  body: string;
  draft?: boolean;
  prerelease?: boolean;
  publishedAt?: string;
  digestOverride?: string;
  downloadUrlOverride?: string;
  assetState?: string;
  assetName?: string;
}): { body: Buffer; sha256: string; downloadUrl: string } {
  const buf = Buffer.from(input.body, "utf8");
  const sha = sha256Of(buf);
  const dlPath = `/download/${input.tag}/sigma.cjs`;
  downloads.set(dlPath, buf);
  const downloadUrl = input.downloadUrlOverride ?? `${baseUrl}${dlPath}`;
  releases.push({
    tag_name: input.tag,
    draft: input.draft ?? false,
    prerelease: input.prerelease ?? false,
    published_at: input.publishedAt ?? "2026-12-25T10:00:00Z",
    assets: [
      {
        name: input.assetName ?? "sigma.cjs",
        state: input.assetState ?? "uploaded",
        ...(input.digestOverride === undefined ? { digest: `sha256:${sha}` } : input.digestOverride ? { digest: input.digestOverride } : {}),
        browser_download_url: downloadUrl,
      },
    ],
  });
  return { body: buf, sha256: sha, downloadUrl };
}

describe("install-sigma.sh", () => {
  it("selects highest semver across v* and cli-v* releases, skipping draft/prerelease/invalid/untrusted assets", async () => {
    addMockRelease({ tag: "v0.2026.1267", body: "// app release 1267\n", publishedAt: "2026-12-24T00:00:00Z" });
    const newestCli = addMockRelease({ tag: "cli-v0.2026.1300", body: "// cli standalone 1300\n", publishedAt: "2026-12-25T00:00:00Z" });
    // Newer version numbers that MUST be ignored:
    addMockRelease({ tag: "cli-v0.2026.1400", body: "// draft\n", draft: true });
    addMockRelease({ tag: "v0.2026.1401", body: "// prerelease\n", prerelease: true });
    addMockRelease({ tag: "cli-v0.2026.1402", body: "// missing digest\n", digestOverride: "" });
    addMockRelease({ tag: "cli-v0.2026.1403", body: "// not uploaded\n", assetState: "starter" });
    addMockRelease({ tag: "cli-v0.2026.1404", body: "// untrusted url\n", downloadUrlOverride: "https://evil.example/sigma.cjs" });
    addMockRelease({ tag: "experimental-2026", body: "// non-semver tag\n" });

    const dest = path.join(tmpDir, "bin", "sigma.cjs");
    const result = await runInstaller(["--skip-chromium", "--latest", dest]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toContain("cli-v0.2026.1300");
    expect(await readFile(dest)).toEqual(newestCli.body);
  });

  it("breaks same-version ties by newest published_at and defaults destination to ./sigma.cjs", async () => {
    addMockRelease({ tag: "v0.2026.1300", body: "// older 1300\n", publishedAt: "2026-12-25T08:00:00Z" });
    const newerTie = addMockRelease({ tag: "cli-v0.2026.1300", body: "// newer 1300\n", publishedAt: "2026-12-25T12:00:00Z" });

    const workDir = path.join(tmpDir, "default-dest");
    await mkdir(workDir, { recursive: true });
    const result = await runInstaller(["--skip-chromium", "--latest"], { cwd: workDir });
    expect(result.code, result.stderr).toBe(0);
    expect(await readFile(path.join(workDir, "sigma.cjs"))).toEqual(newerTie.body);
  });

  it("supports piped stdin execution (`sh -s -- --latest ./sigma.cjs`)", async () => {
    const release = addMockRelease({ tag: "v0.2026.1267", body: "// piped install\n" });
    const scriptBody = await readFile(INSTALL_SCRIPT, "utf8");
    const dest = path.join(tmpDir, "piped-sigma.cjs");

    const { code, stderr } = await new Promise<{ code: number; stderr: string }>((resolve) => {
      const child = execFile(
        "sh",
        ["-s", "--", "--skip-chromium", "--latest", dest],
        {
          cwd: tmpDir,
          env: {
            ...process.env,
            SIGMA_INSTALL_TEST_API_BASE: `${baseUrl}/api`,
            SIGMA_INSTALL_TEST_DOWNLOAD_PREFIX: `${baseUrl}/download/`,
          },
        },
        (error, _stdout, errOut) => {
          resolve({ code: error ? Number((error as { code?: number }).code ?? 1) : 0, stderr: errOut });
        },
      );
      child.stdin?.end(scriptBody);
    });

    expect(code, stderr).toBe(0);
    expect(await readFile(dest)).toEqual(release.body);
  });

  it("installs a specific release with --tag and rejects invalid or unavailable tags", async () => {
    const target = addMockRelease({ tag: "cli-v0.2026.941", body: "// tag 941\n" });
    addMockRelease({ tag: "v0.2026.1267", body: "// tag 1267\n" });
    addMockRelease({ tag: "v0.2026.1268", body: "// draft 1268\n", draft: true });

    const dest = path.join(tmpDir, "pinned.cjs");
    const ok = await runInstaller(["--skip-chromium", "--tag", "cli-v0.2026.941", dest]);
    expect(ok.code, ok.stderr).toBe(0);
    expect(await readFile(dest)).toEqual(target.body);

    const badTag = await runInstaller(["--skip-chromium", "--tag", "../evil", dest]);
    expect(badTag.code).toBe(2);

    const draftTag = await runInstaller(["--skip-chromium", "--tag=v0.2026.1268", dest]);
    expect(draftTag.code).toBe(1);

    const missingTag = await runInstaller(["--skip-chromium", "--tag", "v0.2026.9999", dest]);
    expect(missingTag.code).toBe(1);
  });

  it("protects existing sigma.cjs on SHA-256 mismatch and leaves no temporary files behind", async () => {
    const existingContent = "// existing verified sigma.cjs\n";
    const dest = path.join(tmpDir, "sigma.cjs");
    await writeFile(dest, existingContent, "utf8");

    addMockRelease({
      tag: "cli-v0.2026.1301",
      body: "// tampered payload\n",
      digestOverride: `sha256:${"a".repeat(64)}`,
    });

    const result = await runInstaller(["--skip-chromium", "--latest", dest]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("checksum does not match");
    expect(await readFile(dest, "utf8")).toBe(existingContent);
    expect(await readdir(tmpDir)).toEqual(["sigma.cjs"]);
  });

  it("refuses to overwrite a symlink or directory at destination", async () => {
    addMockRelease({ tag: "v0.2026.1267", body: "// release 1267\n" });

    const realTarget = path.join(tmpDir, "target.cjs");
    await writeFile(realTarget, "// do not overwrite\n", "utf8");
    const linkDest = path.join(tmpDir, "link-sigma.cjs");
    await symlink(realTarget, linkDest);

    const symRes = await runInstaller(["--skip-chromium", "--latest", linkDest]);
    expect(symRes.code).toBe(1);
    expect(await readFile(realTarget, "utf8")).toBe("// do not overwrite\n");

    const dirDest = path.join(tmpDir, "dir-sigma.cjs");
    await mkdir(dirDest);
    const dirRes = await runInstaller(["--skip-chromium", "--latest", dirDest]);
    expect(dirRes.code).toBe(1);
  });

  it("keeps legacy 3-argument mode backwards compatible and validates flags strictly", async () => {
    const legacy = addMockRelease({ tag: "v0.2026.1267", body: "// legacy 3-arg\n" });
    const dest = path.join(tmpDir, "legacy.cjs");

    const ok = await runInstaller(["--skip-chromium", legacy.downloadUrl, legacy.sha256, dest]);
    expect(ok.code, ok.stderr).toBe(0);
    expect(await readFile(dest)).toEqual(legacy.body);

    // Reject non-HTTPS URL in production mode (without loopback test env vars)
    const nonHttps = await runInstaller(["--skip-chromium", "http://example.com/sigma.cjs", legacy.sha256, dest], {
      useMockServer: false,
    });
    expect(nonHttps.code).toBe(2);

    // Reject conflicting or malformed options
    expect((await runInstaller(["--skip-chromium", "--latest", "--tag", "v0.2026.1267"])).code).toBe(2);
    expect((await runInstaller(["--skip-chromium", "--with-deps", "--without-deps", "--latest"])).code).toBe(2);
    expect((await runInstaller(["--skip-chromium", "--latest", dest, "extra-arg"])).code).toBe(2);
    expect((await runInstaller(["--skip-chromium", "--unknown-flag"])).code).toBe(2);

    // Reject non-loopback test override env var
    const badOverride = await runInstaller(["--skip-chromium", "--latest", dest], {
      env: { SIGMA_INSTALL_TEST_API_BASE: "https://evil.example/api" },
    });
    expect(badOverride.code).toBe(2);
  });

  it("paginates GitHub Releases via per_page=100 and Link rel=next to find highest cli-v* on later pages", async () => {
    const page1Release = addMockRelease({ tag: "v0.2026.1267", body: "// page 1 release\n", publishedAt: "2026-12-24T00:00:00Z" });
    const page2Newest = addMockRelease({ tag: "cli-v0.2026.1350", body: "// page 2 newest cli\n", publishedAt: "2026-12-25T00:00:00Z" });
    const page1Item = releases[0]!;
    const page2Item = releases[1]!;
    const requestedUrls: string[] = [];

    customHandler = (_req, res, reqUrl) => {
      if (reqUrl.pathname !== "/api/releases") return false;
      requestedUrls.push(`${reqUrl.pathname}${reqUrl.search}`);
      const page = reqUrl.searchParams.get("page") ?? "1";
      if (page === "1") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          Link: `<${baseUrl}/api/releases?per_page=100&page=2>; rel="next", <${baseUrl}/api/releases?per_page=100&page=2>; rel="last"`,
        });
        res.end(JSON.stringify([page1Item]));
        return true;
      }
      if (page === "2") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          Link: `<${baseUrl}/api/releases?per_page=100&page=1>; rel="prev", <${baseUrl}/api/releases?per_page=100&page=1>; rel="first"`,
        });
        res.end(JSON.stringify([page2Item]));
        return true;
      }
      return false;
    };

    const dest = path.join(tmpDir, "paginated.cjs");
    const result = await runInstaller(["--skip-chromium", "--latest", dest]);
    expect(result.code, result.stderr).toBe(0);
    expect(requestedUrls).toEqual(["/api/releases?per_page=100", "/api/releases?per_page=100&page=2"]);
    expect(result.stderr).toContain("cli-v0.2026.1350");
    expect(await readFile(dest)).toEqual(page2Newest.body);
    expect(await readFile(dest)).not.toEqual(page1Release.body);
  });

  it("rejects untrusted Link rel=next hosts, pagination loops, and exceeding max 50 pages", async () => {
    const dest = path.join(tmpDir, "bad-pagination.cjs");

    // Disallowed Link rel="next" host
    customHandler = (_req, res, reqUrl) => {
      if (reqUrl.pathname !== "/api/releases") return false;
      res.writeHead(200, {
        "Content-Type": "application/json",
        Link: `<https://evil.example/api/releases?page=2>; rel="next"`,
      });
      res.end(JSON.stringify([]));
      return true;
    };
    const badHost = await runInstaller(["--skip-chromium", "--latest", dest]);
    expect(badHost.code).toBe(1);
    expect(badHost.stderr).toContain("disallowed host");

    // Pagination loop detection
    customHandler = (_req, res, reqUrl) => {
      if (reqUrl.pathname !== "/api/releases") return false;
      res.writeHead(200, {
        "Content-Type": "application/json",
        Link: `<${baseUrl}/api/releases?per_page=100>; rel="next"`,
      });
      res.end(JSON.stringify([]));
      return true;
    };
    const loopRes = await runInstaller(["--skip-chromium", "--latest", dest]);
    expect(loopRes.code).toBe(1);
    expect(loopRes.stderr).toContain("pagination loop");

    // Safety cap: > 50 pages fails explicitly
    let pagesServed = 0;
    customHandler = (_req, res, reqUrl) => {
      if (reqUrl.pathname !== "/api/releases") return false;
      const page = Number(reqUrl.searchParams.get("page") ?? "1");
      pagesServed += 1;
      res.writeHead(200, {
        "Content-Type": "application/json",
        Link: `<${baseUrl}/api/releases?per_page=100&page=${page + 1}>; rel="next"`,
      });
      res.end(JSON.stringify([]));
      return true;
    };
    const tooManyPages = await runInstaller(["--skip-chromium", "--latest", dest]);
    expect(tooManyPages.code).toBe(1);
    expect(tooManyPages.stderr).toContain("exceeded the maximum of 50 pages");
    expect(pagesServed).toBe(50);
  });

  it("rejects --tag when API response tag_name does not exactly match requested tag", async () => {
    addMockRelease({ tag: "v0.2026.1268", body: "// unexpected tag payload\n" });
    const mismatchedRelease = releases[0]!;

    customHandler = (_req, res, reqUrl) => {
      if (reqUrl.pathname !== "/api/releases/tags/v0.2026.1267") return false;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(mismatchedRelease));
      return true;
    };

    const dest = path.join(tmpDir, "mismatch-tag.cjs");
    const result = await runInstaller(["--skip-chromium", "--tag", "v0.2026.1267", dest]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("does not match requested tag v0.2026.1267");
    expect(await readdir(tmpDir)).toEqual([]);
  });

  it("cleans up the first temporary file when the second mktemp call fails", async () => {
    addMockRelease({ tag: "v0.2026.1267", body: "// release 1267\n" });
    const destDir = path.join(tmpDir, "mktemp-fail-dir");
    await mkdir(destDir, { recursive: true });
    const dest = path.join(destDir, "sigma.cjs");
    await writeFile(dest, "// pre-existing sigma.cjs\n", "utf8");

    const fakeBinDir = path.join(tmpDir, "fake-bin");
    await mkdir(fakeBinDir, { recursive: true });
    const realMktempResult = spawnSync("which", ["mktemp"], { encoding: "utf8" });
    const realMktemp = realMktempResult.stdout.trim() || "/usr/bin/mktemp";
    const fakeMktemp = path.join(fakeBinDir, "mktemp");
    await writeFile(
      fakeMktemp,
      [
        "#!/bin/sh",
        "case \"$*\" in",
        "  *.sigma-setup.*)",
        "    echo 'simulated second mktemp failure' >&2",
        "    exit 1",
        "    ;;",
        "esac",
        `exec "${realMktemp}" "$@"`,
        "",
      ].join("\n"),
      "utf8",
    );
    await chmod(fakeMktemp, 0o755);

    const result = await runInstaller(["--skip-chromium", "--latest", dest], {
      env: { PATH: `${fakeBinDir}:${process.env.PATH ?? ""}` },
    });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("simulated second mktemp failure");
    expect(await readFile(dest, "utf8")).toBe("// pre-existing sigma.cjs\n");
    expect(await readdir(destDir)).toEqual(["sigma.cjs"]);
  });

  it("validates redirect host on API and asset download (allowing <=5 same-origin hops, rejecting disallowed hosts and >5 hops)", async () => {
    const release = addMockRelease({ tag: "v0.2026.1267", body: "// redirected payload\n" });
    const dest = path.join(tmpDir, "redirected.cjs");

    // 1. Disallowed API redirect host is rejected
    customHandler = (_req, res, reqUrl) => {
      if (reqUrl.pathname === "/api/releases") {
        res.writeHead(302, { Location: "https://evil.example/api/releases" });
        res.end();
        return true;
      }
      return false;
    };
    const badApiRedirect = await runInstaller(["--skip-chromium", "--latest", dest]);
    expect(badApiRedirect.code).toBe(1);
    expect(badApiRedirect.stderr).toContain("disallowed host");

    // 2. Disallowed asset download redirect host is rejected and leaves no temp files
    customHandler = (_req, res, reqUrl) => {
      if (reqUrl.pathname === "/download/v0.2026.1267/sigma.cjs") {
        res.writeHead(302, { Location: "https://evil.example/sigma.cjs" });
        res.end();
        return true;
      }
      return false;
    };
    const badAssetRedirect = await runInstaller(["--skip-chromium", "--latest", dest]);
    expect(badAssetRedirect.code).toBe(1);
    expect(badAssetRedirect.stderr).toContain("disallowed host");
    expect(await readdir(tmpDir)).toEqual([]);

    // 3. Valid same-origin asset redirect (2 hops) succeeds
    customHandler = (_req, res, reqUrl) => {
      if (reqUrl.pathname === "/download/v0.2026.1267/sigma.cjs") {
        res.writeHead(302, { Location: "/download/hop1/sigma.cjs" });
        res.end();
        return true;
      }
      if (reqUrl.pathname === "/download/hop1/sigma.cjs") {
        res.writeHead(302, { Location: `${baseUrl}/download/hop2/sigma.cjs` });
        res.end();
        return true;
      }
      if (reqUrl.pathname === "/download/hop2/sigma.cjs") {
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        res.end(release.body);
        return true;
      }
      return false;
    };
    const okRedirect = await runInstaller(["--skip-chromium", "--latest", dest]);
    expect(okRedirect.code, okRedirect.stderr).toBe(0);
    expect(await readFile(dest)).toEqual(release.body);

    // 4. Exceeding 5 redirect hops is rejected
    customHandler = (_req, res, reqUrl) => {
      if (reqUrl.pathname === "/download/v0.2026.1267/sigma.cjs") {
        res.writeHead(302, { Location: "/download/loop/1" });
        res.end();
        return true;
      }
      const match = /^\/download\/loop\/(\d+)$/u.exec(reqUrl.pathname);
      if (match) {
        const n = Number(match[1]);
        res.writeHead(302, { Location: `/download/loop/${n + 1}` });
        res.end();
        return true;
      }
      return false;
    };
    const tooManyHops = await runInstaller(["--skip-chromium", "--latest", path.join(tmpDir, "too-many-hops.cjs")]);
    expect(tooManyHops.code).toBe(1);
    expect(tooManyHops.stderr).toContain("maximum redirect limit (5)");

    // 5. Production mode (no SIGMA_INSTALL_TEST_* env vars) rejects cross-origin & HTTP downgrade redirects on HTTPS downloads
    const certPath = path.join(tmpDir, "cert.pem");
    const keyPath = path.join(tmpDir, "key.pem");
    const openssl = spawnSync(
      "openssl",
      [
        "req", "-x509", "-newkey", "rsa:2048", "-nodes",
        "-keyout", keyPath, "-out", certPath, "-days", "1",
        "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
      ],
      { encoding: "utf8" },
    );
    if (openssl.status === 0) {
      const [keyPem, certPem] = await Promise.all([readFile(keyPath), readFile(certPath)]);
      const httpsServer = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
        if (req.url === "/redirect-evil") {
          res.writeHead(302, { Location: "https://evil.example/sigma.cjs" });
          res.end();
          return;
        }
        if (req.url === "/redirect-http") {
          res.writeHead(302, { Location: `http://127.0.0.1:${httpsPort}/sigma.cjs` });
          res.end();
          return;
        }
        res.writeHead(404).end();
      });
      await new Promise<void>((resolve) => httpsServer.listen(0, "127.0.0.1", () => resolve()));
      const addr = httpsServer.address();
      const httpsPort = addr && typeof addr !== "string" ? addr.port : 0;
      try {
        const prodEvil = await runInstaller(
          ["--skip-chromium", `https://127.0.0.1:${httpsPort}/redirect-evil`, release.sha256, path.join(tmpDir, "prod-evil.cjs")],
          { useMockServer: false, env: { CURL_CA_BUNDLE: certPath } },
        );
        expect(prodEvil.code).toBe(1);
        expect(prodEvil.stderr).toContain("disallowed origin");

        const prodDowngrade = await runInstaller(
          ["--skip-chromium", `https://127.0.0.1:${httpsPort}/redirect-http`, release.sha256, path.join(tmpDir, "prod-http.cjs")],
          { useMockServer: false, env: { CURL_CA_BUNDLE: certPath } },
        );
        expect(prodDowngrade.code).toBe(1);
        expect(prodDowngrade.stderr).toContain("disallowed origin");
      } finally {
        await new Promise<void>((resolve, reject) => httpsServer.close((err) => (err ? reject(err) : resolve())));
      }
    }
  });

  it("is executable and passes POSIX sh syntax check", async () => {
    const info = await stat(INSTALL_SCRIPT);
    expect(info.mode & 0o111).not.toBe(0);
    const result = await execFileAsync("sh", ["-n", INSTALL_SCRIPT], { encoding: "utf8" });
    expect(result.stderr).toBe("");
  });
});
