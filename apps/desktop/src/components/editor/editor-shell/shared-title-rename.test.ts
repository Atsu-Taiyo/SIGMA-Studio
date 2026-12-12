// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SharedTitleResult } from "@/lib/runtime/shared-catalog";
import type { DesktopAPI } from "@/types/desktop";

// What is sent, and when, is main's: `electron/collaboration/shared-titles.test.ts` runs this store with it.
const FILE_ID = "file_shared";
let titles: typeof import("./shared-title-rename");
const answerTitle = vi.fn<(fileId: string, title: string) => Promise<SharedTitleResult>>();
const answerRetry = vi.fn<(fileId: string) => Promise<SharedTitleResult>>();

beforeEach(async () => {
  vi.resetModules();
  titles = await import("./shared-title-rename");
  answerTitle.mockReset().mockResolvedValue({ state: "shared" });
  answerRetry.mockReset().mockResolvedValue({ state: "shared" });
  window.desktopAPI = { sharedCatalog: { shareTitle: answerTitle, retryTitle: answerRetry } } as unknown as DesktopAPI;
});

afterEach(() => {
  delete window.desktopAPI;
});

describe("names of shared materials the server did not take", () => {
  it("reports nothing when the server has the name", async () => {
    await titles.shareTitle(FILE_ID, "B");
    expect(answerTitle).toHaveBeenCalledExactlyOnceWith(FILE_ID, "B");
    expect(titles.getSharedTitleFailure()).toBeNull();
  });

  it("reports the name the material has and clears it once a retry gets it there", async () => {
    answerTitle.mockResolvedValueOnce({ state: "failed", title: "B-2" });
    await titles.shareTitle(FILE_ID, "B");
    expect(titles.getSharedTitleFailure()).toEqual({ fileId: FILE_ID, title: "B-2", retrying: false });

    answerRetry.mockRejectedValueOnce(new Error("IPC_FAILED"));
    const failing = titles.retrySharedTitle(FILE_ID);
    expect(titles.getSharedTitleFailure()).toMatchObject({ title: "B-2", retrying: true });
    await failing;
    expect(titles.getSharedTitleFailure()).toEqual({ fileId: FILE_ID, title: "B-2", retrying: false });

    await titles.retrySharedTitle(FILE_ID);
    expect(answerRetry).toHaveBeenCalledWith(FILE_ID);
    expect(titles.getSharedTitleFailure()).toBeNull();
  });

  it("reports the confirmed name when main gives no answer", async () => {
    answerTitle.mockRejectedValueOnce(new Error("IPC_FAILED"));
    await titles.shareTitle(FILE_ID, "B");
    expect(titles.getSharedTitleFailure()).toEqual({ fileId: FILE_ID, title: "B", retrying: false });
  });

  it("keeps a failure until the server has a later name, which may never reach the material", async () => {
    answerTitle.mockResolvedValueOnce({ state: "failed", title: "B" });
    await titles.shareTitle(FILE_ID, "B");
    const answer = Promise.withResolvers<SharedTitleResult>();
    answerTitle.mockReturnValueOnce(answer.promise);
    const later = titles.shareTitle(FILE_ID, "C");
    expect(titles.getSharedTitleFailure()).toMatchObject({ title: "B", retrying: false });
    answer.resolve({ state: "shared" });
    await later;
    expect(titles.getSharedTitleFailure()).toBeNull();
  });

  it("takes nothing from the answer to a name that a later one replaced", async () => {
    answerTitle.mockResolvedValueOnce({ state: "failed", title: "B" }).mockResolvedValueOnce({ state: "replaced" });
    await titles.shareTitle(FILE_ID, "B");
    await titles.shareTitle(FILE_ID, "C");
    expect(titles.getSharedTitleFailure()).toMatchObject({ title: "B" });
  });

  it("keeps the failures of several materials apart", async () => {
    answerTitle.mockImplementation(async (_fileId, title) => ({ state: "failed", title }));
    await titles.shareTitle(FILE_ID, "B");
    await titles.shareTitle("file_other", "C");
    expect(titles.getSharedTitleFailure()).toMatchObject({ fileId: "file_other", title: "C" });
    await titles.retrySharedTitle("file_other");
    expect(titles.getSharedTitleFailure()).toMatchObject({ fileId: FILE_ID, title: "B" });
  });
});
