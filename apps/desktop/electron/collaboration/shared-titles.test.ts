import { afterEach, describe, expect, it, vi } from "vitest";
import { openMaterial, OWNER, type Answer, type Material } from "../../tests/helpers/shared-title-material";

vi.mock("electron", () => ({ safeStorage: {}, shell: {} }));

// A shared material keeps its name in its body (the journal) and in the server's catalog, which names it in the
// library. These run the real document session, main-process sessions, catalog and cache against a sharing server.
const cleanups: (() => Promise<void>)[] = [];
const open = (options?: Parameters<typeof openMaterial>[1]) => openMaterial(cleanups, options);
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
const names = (material: Material) => material.server.renames.map(({ name }) => name);
const failed = (nodeId: string, title: string) => ({ nodeId, title, state: "failed", retrying: false });

/** B is in the body and did not reach the catalog. */
async function refusedRename(options?: Parameters<typeof open>[0]) {
  const material = await open(options);
  material.server.answers = ["refused"];
  material.rename("B");
  await material.settled();
  expect([material.body(), material.listed(), names(material)]).toEqual(["B", "A", ["B"]]);
  expect(material.unshared()).toEqual(failed(material.nodeId, "B"));
  return material;
}

describe("a title the shared catalog does not have", () => {
  it.each(["reopenWindow", "restartApp"] as const)("is still shown and can be sent after %s", async (reopen) => {
    const material = await refusedRename();
    await material[reopen]();
    expect(material.unshared()).toEqual(failed(material.nodeId, "B"));
    expect(names(material)).toEqual(["B"]);
    await material.retry();
    await material.settled();
    expect([material.body(), material.listed(), material.unshared()]).toEqual(["B", "B", null]);
  });

  it("stays, and says why, while the account may not rename the material", async () => {
    const material = await refusedRename();
    material.server.allowRename(material.nodeId, false);
    await material.retry();
    await material.settled();
    expect(names(material)).toEqual(["B"]);
    expect(material.unshared()).toEqual({ ...failed(material.nodeId, "B"), state: "denied" });

    material.server.allowRename(material.nodeId, true);
    await material.refresh();
    expect(material.unshared()).toEqual(failed(material.nodeId, "B"));
    await material.retry();
    await material.settled();
    expect([material.listed(), material.unshared()]).toEqual(["B", null]);
  });

  it("goes with its share, and nothing of it reaches the material shared anew", async () => {
    const material = await refusedRename();
    const earlier = material.nodeId;
    await material.shareAnew("C");
    material.server.renameListed(material.nodeId, "D");
    await material.refresh();
    expect(material.unshared()).toBeNull();
    // A window may still hold the earlier one.
    await material.retry(earlier);
    await material.settled();
    expect(names(material)).toEqual(["B"]);
    expect([material.body(), material.listed(), material.unshared()]).toEqual(["C", "D", null]);
  });

  it("is kept while the material is out of reach, and shown when it is back", async () => {
    const material = await refusedRename();
    const node = material.server.remove(material.nodeId);
    await material.refresh();
    expect(material.unshared()).toBeNull();
    material.server.add({ ...node, revision: ++material.server.revision });
    await material.refresh();
    expect(material.unshared()).toEqual(failed(node.id, "B"));
    expect(names(material)).toEqual(["B"]);
  });

  it("belongs to the account that has the material", async () => {
    const material = await refusedRename();
    await material.setActor(null);
    expect(material.unshared()).toBeNull();
    await material.setActor("another");
    await material.retry(material.nodeId);
    expect([material.unshared(), names(material)]).toEqual([null, ["B"]]);
    await material.setActor(OWNER);
    expect(material.unshared()).toEqual(failed(material.nodeId, "B"));
  });

  it("is sent as the body has it now, not as it failed", async () => {
    const material = await open();
    material.server.answers = ["lost"];
    material.rename("B");
    await material.settled();
    // The server has B, but this device still lists A.
    material.rename("A");
    await material.settled();
    expect([material.unshared()?.title, material.listed()]).toEqual(["A", "B"]);
    material.server.unreadable = false;
    await material.retry();
    await material.settled();
    expect(names(material)).toEqual(["B", "A"]);
    expect([material.body(), material.listed(), material.unshared()]).toEqual(["A", "A", null]);
  });

  it("needs no retry when the server had the title after all", async () => {
    const material = await open();
    material.server.answers = ["lost"];
    material.rename("B");
    await material.settled();
    expect(material.unshared()).toEqual(failed(material.nodeId, "B"));
    material.server.unreadable = false;
    await material.refresh();
    expect([material.unshared(), names(material)]).toEqual([null, ["B"]]);
  });

  it.each([false, true])("survives an app that ended before the answer (started again without a connection: %s)", async (offline) => {
    const material = await open();
    material.server.hold = new Promise(() => {});
    const sent = new Promise<void>((resolve) => { material.server.onRename = resolve; });
    material.rename("B");
    await sent;
    expect(material.unshared()).toBeNull();
    material.server.offline = offline;
    await material.restartApp();
    expect(material.unshared()).toEqual(failed(material.nodeId, "B"));
    expect(names(material)).toEqual(["B"]);
  });
});

describe("what changes the title of a shared material", () => {
  it("brings the catalog along with undo and redo", async () => {
    const material = await open();
    material.rename("B");
    await material.settled();
    material.editor.restore("undo");
    await material.settled();
    expect([material.body(), material.listed(), material.unshared()]).toEqual(["A", "A", null]);
    material.editor.restore("redo");
    await material.settled();
    expect([material.body(), material.listed(), material.unshared()]).toEqual(["B", "B", null]);
    expect(names(material)).toEqual(["B", "A", "B"]);
  });

  it("can be undone when the server names the body after the catalog too", async () => {
    const material = await open({ linked: true });
    const held = Promise.withResolvers<void>();
    material.server.holdEdits = held.promise;
    material.rename("B");
    await vi.waitFor(() => expect(material.app.sessions.request).toHaveBeenCalledWith(expect.stringMatching(/updates$/), expect.anything()));
    // Asked for now, the name would be written into the server's body next to this device's own edit.
    await new Promise((resolve) => setTimeout(resolve, 50));
    held.resolve();
    await material.settled();
    expect([material.body(), material.listed(), names(material)]).toEqual(["B", "B", []]);
    await material.refresh();
    material.editor.restore("undo");
    await material.settled();
    expect([material.body(), material.listed(), material.unshared()]).toEqual(["A", "A", null]);
  });

  it("shows an undo the server did not take", async () => {
    const material = await open();
    material.rename("B");
    await material.settled();
    material.server.answers = ["refused"];
    material.editor.restore("undo");
    await material.settled();
    expect([material.body(), material.listed(), material.unshared()]).toEqual(["A", "B", failed(material.nodeId, "A")]);
  });

  it("lists an undone title as it is, though another material took it, so that redo still works", async () => {
    const material = await open();
    material.rename("B");
    await material.settled();
    material.addSibling("A");
    material.editor.restore("undo");
    await material.settled();
    expect([material.body(), material.listed()]).toEqual(["A", "A"]);
    material.editor.restore("redo");
    await material.settled();
    expect([material.body(), material.listed()]).toEqual(["B", "B"]);
  });

  it("brings the catalog back to a material that has no title of its own", async () => {
    const material = await open();
    const { fileId, editor } = material;
    material.rename("無題の教材");
    await material.settled();
    material.step();
    material.rename("B");
    await material.settled();
    editor.restore("undo");
    await material.settled();
    expect([material.body(), material.listed()]).toEqual(["無題の教材", "無題の教材"]);
    material.type("");
    await material.settled();
    // Listed as a private material without a title is: by its first line, or as untitled.
    expect([material.body(), material.listed()]).toEqual(["", (await material.app.sessions.title(fileId)).name]);
    expect(material.unshared()).toBeNull();
  });

  it("follows a restored version", async () => {
    const material = await open();
    material.rename("B");
    await material.settled();
    await material.app.sessions.restore(material.fileId, "00000000-0000-4000-8000-000000000001");
    await material.reopenWindow();
    await material.settled();
    expect([material.body(), material.listed(), material.unshared()]).toEqual(["A", "A", null]);
  });

  it("follows the server's version taken over this device's", async () => {
    const material = await open();
    material.server.refusesEdits = true;
    material.rename("B");
    await material.settled();
    expect([material.body(), material.listed()]).toEqual(["B", "B"]);
    material.server.refusesEdits = false;
    await material.app.sessions.keepCopyAndFollowServer(material.fileId, "手元の版");
    await material.reopenWindow();
    await material.settled();
    expect([material.body(), material.listed(), material.unshared()]).toEqual(["A", "A", null]);
  });

  it("reaches a material that is still being shared", async () => {
    const material = await open();
    const held = Promise.withResolvers<void>();
    material.server.holdShare = held.promise;
    await material.shareAnew("C", async () => {
      material.rename("D");
      await material.settled();
      expect([names(material), material.unshared()]).toEqual([[], null]);
      held.resolve();
    });
    await material.settled();
    expect([material.body(), material.listed(), material.unshared()]).toEqual(["D", "D", null]);
  });

  it("leaves the catalog alone when the body could not take the title", async () => {
    const material = await open();
    material.setWrite("never");
    material.rename("B");
    await expect(material.save()).rejects.toThrow("EACCES");
    await material.settled();
    expect([material.body(), material.listed(), names(material), material.unshared()]).toEqual(["A", "A", [], null]);
  });

  it("takes the title once an edit that did not reach main does", async () => {
    const material = await open();
    material.setWrite("late");
    material.rename("B");
    await material.settled();
    expect([material.body(), names(material), material.unshared()]).toEqual(["A", [], null]);
    material.setWrite("saved");
    await material.save();
    await material.settled();
    expect([material.body(), material.listed(), material.unshared()]).toEqual(["B", "B", null]);
  });
});

describe("a name given in the library", () => {
  it("stays when the material is opened, edited or its title field is only visited", async () => {
    const material = await open();
    material.server.renameListed(material.nodeId, "D");
    await material.refresh();
    material.enter()();
    material.rename("A");
    const before = material.editor.project();
    material.editor.change(before, { ...before, updatedAt: "2026-12-12T00:00:00.000Z" });
    await material.settled();
    await material.reopenWindow();
    await material.restartApp();
    await material.settled();
    expect([material.body(), material.listed(), names(material), material.unshared()]).toEqual(["A", "D", [], null]);
  });

  it("stays when the user types a title and puts the old one back", async () => {
    const material = await open();
    const leave = material.enter();
    material.type("AB");
    await material.save();
    material.server.renameListed(material.nodeId, "D");
    await material.refresh();
    material.type("A");
    leave();
    await material.settled();
    expect([material.body(), material.listed(), names(material), material.unshared()]).toEqual(["A", "D", [], null]);
  });

  it("is not overwritten by a failed title unless the user retries", async () => {
    const material = await refusedRename();
    material.server.renameListed(material.nodeId, "D");
    await material.refresh();
    await material.restartApp();
    expect([material.body(), material.listed(), names(material)]).toEqual(["B", "D", ["B"]]);
    expect(material.unshared()).toEqual(failed(material.nodeId, "B"));
    await material.retry();
    await material.settled();
    expect([material.listed(), material.unshared()]).toEqual(["B", null]);
  });
});

describe("a title being typed", () => {
  it("is sent once, when the field is left", async () => {
    const material = await open();
    const leave = material.enter();
    for (const title of ["B", "B の", "B の続き"]) { material.type(title); await material.settled(); }
    expect([material.body(), names(material), material.unshared()]).toEqual(["B の続き", [], null]);
    leave();
    await material.settled();
    expect([names(material), material.listed()]).toEqual([["B の続き"], "B の続き"]);
  });

  it("is sent when its window closes", async () => {
    const material = await open();
    material.enter();
    material.type("B");
    await material.settled();
    await material.reopenWindow();
    await material.settled();
    expect([material.body(), material.listed(), material.unshared()]).toEqual(["B", "B", null]);
  });

  it("waits for the last of two windows", async () => {
    const material = await open();
    const { catalog } = material.app;
    catalog.titleEditing(99, material.fileId, "other", true);
    material.rename("B");
    await material.settled();
    expect(names(material)).toEqual([]);
    catalog.titleEditing(99, material.fileId, "other", false);
    await material.settled();
    expect([names(material), material.listed()]).toEqual([["B"], "B"]);
  });

  it("does not go out half typed behind an earlier one", async () => {
    const material = await open();
    const answer = Promise.withResolvers<void>();
    const sent = new Promise<void>((resolve) => { material.server.onRename = resolve; });
    material.server.hold = answer.promise;
    material.rename("B");
    await sent;
    const leave = material.enter();
    material.type("C の続");
    await material.save();
    answer.resolve();
    await material.settled();
    expect([names(material), material.unshared()]).toEqual([["B"], null]);
    material.type("C の続き");
    leave();
    await material.settled();
    expect(names(material)).toEqual(["B", "C の続き"]);
    expect([material.body(), material.listed()]).toEqual(["C の続き", "C の続き"]);
  });

  it("is sent once for several given while one is on its way", async () => {
    const material = await open();
    const answer = Promise.withResolvers<void>();
    const sent = new Promise<void>((resolve) => { material.server.onRename = resolve; });
    material.server.hold = answer.promise;
    material.server.answers = ["taken", "refused"];
    material.rename("B");
    await sent;
    material.rename("C");
    material.rename("D");
    await material.save();
    answer.resolve();
    await material.settled();
    expect([names(material), material.server.mostAtOnce]).toEqual([["B", "D"], 1]);
    expect(material.unshared()).toEqual(failed(material.nodeId, "D"));
  });
});

describe("the name a title gets", () => {
  it("is free, and the same in the body and the catalog, when another material took it first", async () => {
    const material = await open();
    material.addSibling("B");
    material.rename("B");
    await material.settled();
    expect(names(material)).toEqual(["B-2"]);
    expect([material.body(), material.listed(), material.editor.project().metadata.title]).toEqual(["B-2", "B-2", "B-2"]);
  });

  it("is found in the catalog as it is then, not as a reading under way has it", async () => {
    const material = await open();
    const held = Promise.withResolvers<void>();
    material.server.holdReading = held.promise;
    const { request } = material.app.sessions;
    vi.mocked(request).mockClear();
    const reading = material.app.catalog.refresh();
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith("/catalog/delta", expect.anything()));
    material.addSibling("B");
    material.rename("B");
    await material.save();
    // Long enough for the title to be on its way behind the reading.
    await new Promise((resolve) => setTimeout(resolve, 50));
    material.server.holdReading = undefined;
    held.resolve();
    await reading;
    await material.settled();
    expect([material.body(), material.listed()]).toEqual(["B-2", "B-2"]);
  });

  it("is asked for once when the server does not take the number", async () => {
    const material = await open();
    material.addSibling("B");
    material.server.answers = ["refused"];
    material.rename("B");
    await material.settled();
    expect([names(material), material.body(), material.listed()]).toEqual([["B-2"], "B-2", "A"]);
    expect(material.unshared()).toEqual(failed(material.nodeId, "B-2"));
  });

  it("may be as long as a title gets, and numbered on top", async () => {
    const material = await open();
    const long = "長".repeat(160);
    material.addSibling(long);
    material.rename(long);
    await material.settled();
    expect([material.body(), material.listed(), material.unshared()]).toEqual([`${long}-2`, `${long}-2`, null]);
  });

  it("is numbered by what the library shows next to a material shared on its own", async () => {
    const material = await open({ alone: true });
    // Shared on its own too, but listed in another place.
    const elsewhere = material.addSibling("B");
    material.server.change(elsewhere.id, { ownerId: "someone" });
    material.rename("B");
    await material.settled();
    expect([material.body(), material.listed()]).toEqual(["B", "B"]);
    // A private material in the same place.
    material.rename("ローカルの教材");
    await material.settled();
    expect([material.body(), material.listed()]).toEqual(["ローカルの教材-2", "ローカルの教材-2"]);
  });
});

/**
 * What can happen to a shared material, in every order of two after each way its rename can come out. After each step:
 * the catalog has the title of the body, or the window says it does not, unless the library gave the last name. Nothing
 * is sent without the user, and nothing to another node. At the end a retry gets the title there.
 */
const STEPS: Record<string, (material: Material) => Promise<{ owes?: boolean; sends?: boolean } | void>> = {
  "another title": async (material) => { material.step(); material.rename(`${material.body()}x`); return { owes: true, sends: true }; },
  "a refused title": async (material) => { material.server.answers = ["refused"]; material.step(); material.rename(`${material.body()}y`); return { owes: true, sends: true }; },
  "a title without an answer": async (material) => { material.server.answers = ["lost"]; material.step(); material.rename(`${material.body()}z`); return { owes: true, sends: true }; },
  "undo": async (material) => { const before = material.body(); material.editor.restore("undo"); await material.save().catch(() => {}); return { owes: before !== material.body() || undefined, sends: true }; },
  "redo": async (material) => { const before = material.body(); material.editor.restore("redo"); await material.save().catch(() => {}); return { owes: before !== material.body() || undefined, sends: true }; },
  "the window reopened": (material) => material.reopenWindow(),
  "the app restarted": (material) => material.restartApp(),
  "renaming not allowed": async (material) => material.server.allowRename(material.nodeId, false),
  "renaming allowed": async (material) => material.server.allowRename(material.nodeId, true),
  "shared anew": async (material) => { material.server.unreadable = false; await material.shareAnew(`共有${material.server.revision}`); return { owes: false }; },
  "renamed in the library": async (material) => material.server.renameListed(material.nodeId, `一覧${material.server.revision}`),
  "the catalog read": async (material) => { material.server.unreadable = false; await material.refresh(); },
  "retried": async (material) => { material.server.unreadable = false; await material.retry(); return { sends: true }; },
};

/** Gives the material a title with this outcome, takes the steps, and checks the promises after each. */
async function walk(material: Material, answer: Answer, steps: readonly string[]): Promise<void> {
  const { server } = material;
  server.answers = [answer];
  material.step();
  material.rename(`教材${server.revision}`);
  await material.settled();
  let owes = material.unshared() !== null;
  // Linked, the body has named the node already.
  if (!server.linked) expect(owes).toBe(answer !== "taken");
  for (const [index, name] of steps.entries()) {
    const trail = steps.slice(0, index + 1).join(" → ");
    const sentBefore = server.renames.length;
    const listedBefore = material.listed();
    const result = await STEPS[name](material) ?? {};
    await material.settled();
    owes = result.owes ?? owes;
    const sent = server.renames.slice(sentBefore);
    if (!result.sends) expect(sent, trail).toEqual([]);
    expect(sent.filter(({ nodeId }) => nodeId !== material.nodeId), trail).toEqual([]);
    expect(sent.length, trail).toBeLessThanOrEqual(1);
    expect(server.mostAtOnce, trail).toBeLessThanOrEqual(1);
    if (material.body() === material.listed()) {
      // Seen by this device only once it reads the catalog.
      if (!server.unreadable) { await material.refresh(); expect(material.unshared(), trail).toBeNull(); owes = false; }
    } else if (owes) expect(material.unshared(), trail).toMatchObject({ nodeId: material.nodeId, title: material.body() });
    else expect([material.unshared(), material.listed()], trail).toEqual([null, name === "renamed in the library" ? expect.any(String) : listedBefore]);
  }
  server.unreadable = false;
  server.answers = [];
  const trail = steps.join(" → ");
  server.allowRename(material.nodeId, true);
  await material.refresh();
  if (owes) {
    await material.retry();
    await material.settled();
    expect(material.listed(), trail).toBe(material.body());
  }
  expect(material.unshared(), trail).toBeNull();
}

it.each([
  { answer: "taken", linked: false }, { answer: "refused", linked: false }, { answer: "lost", linked: false },
  // The body names the node, so there is hardly a rename left to fail.
  { answer: "taken", linked: true },
] as const)("keeps its promises through every two steps after a rename that was $answer (names linked by the server: $linked)", async ({ answer, linked }) => {
  const material = await open({ linked });
  for (const first of Object.keys(STEPS)) for (const second of Object.keys(STEPS)) await walk(material, answer, [first, second]);
}, 120_000);
