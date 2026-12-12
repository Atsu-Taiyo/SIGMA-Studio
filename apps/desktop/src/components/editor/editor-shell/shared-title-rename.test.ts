// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DocumentMetadata } from "@/lib/storage";
import * as storage from "@/lib/storage";
import type { DesktopAPI } from "@/types/desktop";

vi.mock("@/lib/storage", () => ({ listSavedDocuments: vi.fn() }));

const FILE_ID = "file_shared";
let titles: typeof import("./shared-title-rename");
let catalogTitle: string;
let canRename: boolean;
const renameDocument = vi.fn<(workspaceId: string, fileId: string, title: string) => Promise<{ state: string }>>();

/** Blur of the title field: the name is confirmed at once and sent after the material is saved. */
function confirm(title: string): Promise<void> {
  titles.confirmSharedTitle(FILE_ID, title);
  return titles.sendSharedTitle(FILE_ID);
}

const sentNames = () => renameDocument.mock.calls.map(([, , title]) => title);

beforeEach(async () => {
  vi.resetModules();
  titles = await import("./shared-title-rename");
  catalogTitle = "A";
  canRename = true;
  vi.mocked(storage.listSavedDocuments).mockImplementation(async () => [
    { fileId: FILE_ID, workspaceId: "workspace_shared", title: catalogTitle, sharing: { capabilities: { rename: canRename } } } as DocumentMetadata,
  ]);
  renameDocument.mockReset().mockImplementation(async (_workspaceId, _fileId, title) => {
    catalogTitle = title;
    return { state: "ready" };
  });
  window.desktopAPI = { storage: { renameDocument } } as unknown as DesktopAPI;
});

afterEach(() => {
  delete window.desktopAPI;
});

describe("names of shared materials in the catalog", () => {
  it("ends on A when the name goes back to A before the rename to B has answered", async () => {
    const answer = Promise.withResolvers<void>();
    renameDocument.mockImplementationOnce(async (_workspaceId, _fileId, title) => {
      await answer.promise;
      catalogTitle = title;
      return { state: "ready" };
    });
    const first = confirm("B");
    await vi.waitFor(() => expect(sentNames()).toEqual(["B"]));
    // The list still says A here, so comparing now would drop this rename.
    const second = confirm("A");
    await Promise.resolve();
    expect(sentNames()).toEqual(["B"]);

    answer.resolve();
    await Promise.all([first, second]);
    expect(sentNames()).toEqual(["B", "A"]);
    expect(catalogTitle).toBe("A");
    expect(titles.getSharedTitleFailure()).toBeNull();
  });

  it("sends only the last of the names confirmed during a rename", async () => {
    const answer = Promise.withResolvers<{ state: string }>();
    renameDocument.mockReturnValueOnce(answer.promise);
    const renames = [confirm("B")];
    await vi.waitFor(() => expect(sentNames()).toEqual(["B"]));
    renames.push(confirm("C"), confirm("D"));
    catalogTitle = "B";
    answer.resolve({ state: "ready" });
    await Promise.all(renames);
    expect(sentNames()).toEqual(["B", "D"]);
  });

  it("sends nothing when the catalog already has the confirmed name", async () => {
    await confirm("A");
    expect(renameDocument).not.toHaveBeenCalled();
  });

  it.each([
    ["the request fails", () => Promise.reject(new Error("HTTP_500"))],
    ["the catalog answers with an error", () => Promise.resolve({ state: "error" })],
  ])("reports the name and takes it on retry when %s", async (_condition, answer) => {
    renameDocument.mockImplementationOnce(answer);
    await confirm("B");
    expect(titles.getSharedTitleFailure()).toEqual({ fileId: FILE_ID, title: "B", retrying: false });
    expect(catalogTitle).toBe("A");

    const retry = titles.retrySharedTitle(FILE_ID);
    expect(titles.getSharedTitleFailure()).toMatchObject({ title: "B", retrying: true });
    await retry;
    expect(catalogTitle).toBe("B");
    expect(titles.getSharedTitleFailure()).toBeNull();
  });

  it("keeps the report when the retry fails too", async () => {
    renameDocument.mockRejectedValue(new Error("HTTP_500"));
    await confirm("B");
    await titles.retrySharedTitle(FILE_ID);
    expect(titles.getSharedTitleFailure()).toEqual({ fileId: FILE_ID, title: "B", retrying: false });
  });

  it("sends A again after a failed B, which the server may have taken without the list knowing", async () => {
    renameDocument.mockRejectedValueOnce(new Error("RESPONSE_LOST"));
    await confirm("B");
    const back = confirm("A");
    expect(titles.getSharedTitleFailure()).toBeNull();
    await back;
    expect(sentNames()).toEqual(["B", "A"]);
    expect(titles.getSharedTitleFailure()).toBeNull();
  });

  it("does not report a failure that a later name has replaced", async () => {
    const answer = Promise.withResolvers<{ state: string }>();
    renameDocument.mockReturnValueOnce(answer.promise);
    const first = confirm("B");
    await vi.waitFor(() => expect(sentNames()).toEqual(["B"]));
    const second = confirm("C");
    answer.reject(new Error("HTTP_500"));
    await first;
    expect(titles.getSharedTitleFailure()).toBeNull();
    await second;
    expect(catalogTitle).toBe("C");
  });

  it("drops a failed name when the material can no longer be renamed", async () => {
    renameDocument.mockRejectedValueOnce(new Error("HTTP_500"));
    await confirm("B");
    canRename = false;
    await titles.retrySharedTitle(FILE_ID);
    expect(sentNames()).toEqual(["B"]);
    expect(titles.getSharedTitleFailure()).toBeNull();
  });
});
