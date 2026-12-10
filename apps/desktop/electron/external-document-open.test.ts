import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import type { LinkedMaterial } from "@/lib/material-link-document";
import { documentPathsFromArgv, ExternalDocumentOpenQueue, forwardedLaunchRequests, launchRequestsFromArgv } from "./external-document-open";

const material = (title: string): LinkedMaterial => ({ document: createBlankDocument(title), recoveryIssues: [] });

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

describe("OS document arguments", () => {
  it("handles packaged Windows paths, spaces, Unicode, relative paths and duplicates", () => {
    expect(documentPathsFromArgv([
      "C:\\Sigma Studio.exe", "C:\\Downloads\\数学 1.sigma", "..\\旧.sigma.json", "C:\\Downloads\\数学 1.sigma",
      "--inspect=9222", "--config=settings.sigma", "settings.json", "https://example.com/file.txt",
    ], "C:\\Downloads\\folder", false, "win32")).toEqual([
      "C:\\Downloads\\数学 1.sigma", "C:\\Downloads\\旧.sigma.json",
    ]);
  });

  it.each(["linux", "darwin"] as const)("handles initial and second-instance %s argv without importing the dev entry", (platform) => {
    expect(documentPathsFromArgv([
      "/Electron", "/dev-entry.sigma", "./数学 2.SIGMA", "../旧.sigmadoc.json", "--", "ordinary.json",
    ], "/tmp/downloads", true, platform)).toEqual([
      "/tmp/downloads/数学 2.SIGMA", "/tmp/旧.sigmadoc.json",
    ]);
  });
});

describe("OS open queue", () => {
  it("buffers before readiness, reads without writing, deduplicates pending paths and retains until acknowledged", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-open-"));
    directories.push(directory);
    const first = path.join(directory, "数学 1.sigma");
    const second = path.join(directory, "旧.sigma.json");
    await fs.writeFile(first, '{"unchanged":true}');
    await fs.writeFile(second, "legacy");
    const notify = vi.fn();
    const queue = new ExternalDocumentOpenQueue(notify);
    queue.enqueue([first, first, second, path.join(directory, "settings.json"), "relative.sigma"]);
    expect(notify).toHaveBeenCalledOnce();
    const read = await queue.readNext();
    expect(read).toEqual({ id: 1, filePath: first, data: '{"unchanged":true}' });
    expect(await queue.readNext()).toEqual(read); // renderer remount can retry
    queue.acknowledge(999);
    expect(await queue.readNext()).toEqual(read);
    queue.acknowledge(1);
    expect(await queue.readNext()).toEqual({ id: 2, filePath: second, data: "legacy" });
    queue.acknowledge(2);
    expect(await queue.readNext()).toBeNull();
    expect(await fs.readFile(first, "utf8")).toBe('{"unchanged":true}');
    expect(await fs.readFile(second, "utf8")).toBe("legacy");
    queue.enqueue([first]); // an explicit later open is a new request
    expect((await queue.readNext())?.id).toBe(3);
  });

  it("reports missing paths and directories then allows the next file", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-open-"));
    directories.push(directory);
    const folder = path.join(directory, "folder.sigma");
    await fs.mkdir(folder);
    const queue = new ExternalDocumentOpenQueue(() => {});
    queue.enqueue([path.join(directory, "missing.sigma"), folder]);
    expect(await queue.readNext()).toMatchObject({ id: 1, error: expect.stringContaining("ENOENT") });
    queue.acknowledge(1);
    expect(await queue.readNext()).toMatchObject({ id: 2, error: "Not a regular file" });
    queue.acknowledge(2);
    expect(await queue.readNext()).toBeNull();
  });

  it("delivers downloaded materials in order with local files, never merges repeated ones and keeps their content in main", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-open-"));
    directories.push(directory);
    const local = path.join(directory, "a.sigma");
    await fs.writeFile(local, "local");
    const notify = vi.fn();
    const queue = new ExternalDocumentOpenQueue(notify);
    const source = { url: "https://sigma.chocoschools.com/a.sigma", host: "sigma.chocoschools.com" };
    queue.enqueueReceived({ filePath: "a.sigma", material: material("remote"), source });
    queue.enqueue([local]);
    queue.enqueueReceived({ filePath: "a.sigma", material: material("remote"), source });
    queue.enqueueReceived({ filePath: "b.sigma", error: "origin", source: { url: "https://example.com/b.sigma", host: "example.com" } });
    expect(notify).toHaveBeenCalledTimes(4);
    const read = [];
    for (let entry = await queue.readNext(); entry; entry = await queue.readNext()) { read.push(entry); queue.acknowledge(entry.id); }
    expect(read).toEqual([
      { id: 1, filePath: "a.sigma", ready: true, source },
      { id: 2, filePath: local, data: "local" },
      { id: 3, filePath: "a.sigma", ready: true, source },
      { id: 4, filePath: "b.sigma", error: "origin", source: { url: "https://example.com/b.sigma", host: "example.com" } },
    ]);
  });

  it("creates a received material once, only when asked, and lets a failed attempt be retried", async () => {
    const queue = new ExternalDocumentOpenQueue(() => {});
    const source = { url: "https://sigma.chocoschools.com/a.sigma", host: "sigma.chocoschools.com" };
    const linked = material("remote");
    queue.enqueueReceived({ filePath: "a.sigma", material: linked, source });
    queue.enqueueReceived({ filePath: "b.sigma", error: "origin", source });
    const create = vi.fn(async (value: LinkedMaterial) => ({ fileId: "file_created", title: value.document.metadata.title }));
    expect(create).not.toHaveBeenCalled();
    const [first, second] = await Promise.all([queue.createReceived(1, create), queue.createReceived(1, create)]);
    expect(first).toEqual({ fileId: "file_created", title: "remote" });
    expect(second).toBe(first);
    expect(await queue.createReceived(1, create)).toBe(first);
    expect(create).toHaveBeenCalledExactlyOnceWith(linked);
    // A refused link has nothing to create, and neither has an id that is not pending.
    await expect(queue.createReceived(2, create)).rejects.toThrow("MATERIAL_UNAVAILABLE");
    await expect(queue.createReceived(99, create)).rejects.toThrow("MATERIAL_UNAVAILABLE");
    queue.enqueueReceived({ filePath: "c.sigma", material: material("retry"), source });
    const failing = vi.fn().mockRejectedValueOnce(new Error("LOCAL_SAVE_FAILED")).mockResolvedValueOnce("saved");
    await expect(queue.createReceived(3, failing)).rejects.toThrow("LOCAL_SAVE_FAILED");
    expect(await queue.createReceived(3, failing)).toBe("saved");
    queue.acknowledge(1);
    await expect(queue.createReceived(1, create)).rejects.toThrow("MATERIAL_UNAVAILABLE");
  });
});

describe("links among launch arguments", () => {
  const publicLink = `sigma-studio://open?url=${encodeURIComponent("https://sigma.chocoschools.com/math/a/a.sigma")}`;
  const shareLink = "sigma-studio://share/abc";

  it.each([
    ["win32", ["C:\\Program Files\\Sigma Studio\\Sigma Studio.exe", publicLink], "C:\\Users\\me", false],
    ["linux", ["/opt/Sigma Studio/sigma-studio", publicLink], "/home/me", false],
    ["linux", ["/Electron", "/app", publicLink], "/home/me", true],
  ] as const)("never reads a public material link as a local file (%s)", (platform, argv, cwd, defaultApp) => {
    // The link ends in `.sigma`: it used to resolve to `<cwd>/sigma-studio:/open?url=…` and be read as a file.
    expect(documentPathsFromArgv(argv, cwd, defaultApp, platform)).toEqual([]);
    expect(launchRequestsFromArgv(argv, cwd, defaultApp, platform)).toEqual({ documentPaths: [], appLinks: [publicLink] });
  });

  it("separates links from files, keeps Windows drive paths and leaves other URIs out of the file queue", () => {
    expect(launchRequestsFromArgv([
      "C:\\Sigma Studio.exe", "--allow-file-access-from-files", publicLink, "D:\\教材\\数学.sigma", shareLink,
      "SIGMA-STUDIO:open?url=x.sigma", "file:///C:/Users/me/a.sigma", "https://example.com/a.sigma",
    ], "C:\\Users\\me", false, "win32")).toEqual({
      documentPaths: ["D:\\教材\\数学.sigma"],
      appLinks: [publicLink, shareLink, "SIGMA-STUDIO:open?url=x.sigma"],
    });
  });

  it.each(["darwin", "linux"] as const)("keeps a relative name with a colon as a file, at startup and from a second launch (%s)", (platform) => {
    // macOS and Linux allow `:` in a file name. Only this app's links and clear URIs (`scheme://`) are not files.
    const argv = ["/opt/Sigma Studio/sigma-studio", "Unit: review.sigma", "第2章: 微分 と 積分.sigma", "mailto: notes.sigma", publicLink];
    const expected = {
      documentPaths: ["/home/me/Unit: review.sigma", "/home/me/第2章: 微分 と 積分.sigma", "/home/me/mailto: notes.sigma"],
      appLinks: [publicLink],
    };
    expect(launchRequestsFromArgv(argv, "/home/me", false, platform)).toEqual(expected);
    // second-instance, with the secondary's own split and with argv only.
    expect(forwardedLaunchRequests(argv, "/home/me", expected, false, platform)).toEqual(expected);
    expect(forwardedLaunchRequests(argv, "/home/me", undefined, false, platform)).toEqual(expected);
  });

  it.skipIf(process.platform === "win32")("reads a file whose relative name has a colon", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-colon-name-"));
    directories.push(directory);
    await fs.writeFile(path.join(directory, "Unit: review.sigma"), "{}");
    const queue = new ExternalDocumentOpenQueue(vi.fn());
    queue.enqueue(launchRequestsFromArgv(["/opt/sigma-studio", "Unit: review.sigma"], directory, false).documentPaths);
    expect(await queue.readNext()).toMatchObject({ filePath: path.join(directory, "Unit: review.sigma"), data: "{}" });
  });

  it("puts nothing in the file queue when a link arrives at startup or from a second launch", async () => {
    const notify = vi.fn();
    const queue = new ExternalDocumentOpenQueue(notify);
    const argv = ["/opt/Sigma Studio/sigma-studio", publicLink];
    // Startup, and what a second launch sends with its lock request.
    const startup = launchRequestsFromArgv(argv, "/home/me", false, "linux");
    queue.enqueue(startup.documentPaths);
    // second-instance with the secondary's own split, and with argv only (no additional data).
    for (const additionalData of [startup, undefined, { appLinks: "not a list" }]) {
      const forwarded = forwardedLaunchRequests(argv, "/home/me", additionalData, false, "linux");
      expect(forwarded.appLinks).toEqual([publicLink]);
      queue.enqueue(forwarded.documentPaths);
    }
    // Paths forwarded by a secondary are still checked: a URI is not a file.
    queue.enqueue(forwardedLaunchRequests(argv, "/home/me", { documentPaths: [publicLink], appLinks: [] }, false, "linux").documentPaths);
    expect(notify).not.toHaveBeenCalled();
    expect(await queue.readNext()).toBeNull();
  });
});
