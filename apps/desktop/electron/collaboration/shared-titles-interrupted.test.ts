import { afterEach, describe, expect, it, vi } from "vitest";
import { openMaterial, OTHER, OWNER, type Material } from "../../tests/helpers/shared-title-material";

vi.mock("electron", () => ({ safeStorage: {}, shell: {} }));

// What a title waits for on its way into the shared catalog, one thing at a time, and what can happen to the account
// or the share meanwhile. A title belongs to the account and the share it was given under: it goes with no other
// credentials and to no other node, and stays on record for the account until the user sends it again.
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/**
 * Every wait between a title given to the material and the catalog having it, in order: `name n` before the n-th of
 * its name starts, `name, done n` when it has its result and nothing has gone on with that yet. The material is
 * shared on its own next to a private one of the same name, so the title needs a number.
 */
const RENAME = [
  // `CollaborationSessions.update`, then `SharedTitles.change` and `run` keep the title, and the catalog keeps when
  // the material changed (`contentChanged`, MISS.md R40).
  "journal written 1", "journal written, done 1",
  "records written 1", "records written, done 1", "records written 2", "records written, done 2",
  "records written 3", "records written, done 3",
  // `deliverTitle`: the body goes first (`owedTitle`, `flush`).
  "title read 1", "title read, done 1",
  "credentials 1", "credentials, done 1", "sync answered 1", "sync answered, done 1",
  "credentials 2", "credentials, done 2", "updates answered 1", "updates answered, done 1",
  // Then what the server has is read (`mutate`, `online`, `refreshNow`).
  "credentials 3", "credentials 4", "library read 1", "credentials, done 3", "credentials, done 4",
  "capabilities answered 1", "delta answered 1", "capabilities answered, done 1", "delta answered, done 1",
  "library read, done 1", "records written 4", "records written, done 4", "title read 2", "title read, done 2",
  // A free name is looked for (`availableRename`, `listFiles`), goes into the body (`retitle`) and to the catalog.
  "library read 2", "library read, done 2", "journal written 2", "journal written, done 2",
  "credentials 5", "credentials, done 5", "rename answered 1", "rename answered, done 1",
  // The catalog is read again, while the body goes to the server with the number.
  "credentials 6", "credentials 7", "library read 3", "credentials, done 6", "credentials, done 7",
  "capabilities answered 2", "delta answered 2", "capabilities answered, done 2", "delta answered, done 2", "library read, done 3",
  "credentials 8", "credentials, done 8", "sync answered 2", "sync answered, done 2", "journal written 3", "journal written, done 3",
  "credentials 9", "credentials, done 9", "updates answered 2", "updates answered, done 2",
  // What it came to is kept (`compareTitle`, `settle`).
  "records written 5", "records written, done 5", "title read 3", "title read, done 3", "records written 6", "records written, done 6",
];
/** The same for reading the catalog while a title is on record that the server did not take (`reconcile`). */
const READING = [
  "credentials 1", "credentials 2", "library read 1", "credentials, done 1", "credentials, done 2",
  "capabilities answered 1", "delta answered 1", "capabilities answered, done 1", "delta answered, done 1", "library read, done 1",
  "title read 1", "title read, done 1", "records written 1", "records written, done 1",
];
/** The same for a name given in the library (`renameDocument`), until the server has it. */
const LIBRARY = [
  "credentials 1", "credentials, done 1", "library read 1", "library read, done 1", "delta answered 1", "delta answered, done 1",
  "records written 1", "records written, done 1", "library read 2", "library read, done 2",
  "credentials 2", "credentials, done 2", "rename answered 1", "rename answered, done 1",
];

const target = (material: Material) => {
  const node = material.server.nodes.get(material.nodeId)!;
  return { kind: "document" as const, catalogNodeId: node.id, sharedDocumentId: node.sharedDocumentId! };
};
const ACCOUNT_EVENTS: Record<string, (material: Material) => Promise<unknown>> = {
  "another account signs in": (material) => material.signIn(OTHER),
  "another account signs in, then this one again": (material) => Promise.all([material.signIn(OTHER), material.signIn(OWNER)]),
  "the account signs out": (material) => material.signOut(),
  "the account signs out and in again": (material) => Promise.all([material.signOut(), material.signIn(OWNER)]),
};
const SHARE_EVENTS: Record<string, (material: Material) => Promise<unknown>> = {
  "the share is ended here": (material) => material.app.catalog.end(target(material), "stop"),
  "the share is ended elsewhere": async (material) => { material.server.remove(material.nodeId); await material.refresh(); },
  "the material is shared anew": (material) => material.shareAnew("C"),
  "the material is deleted": (material) => material.app.local.deleteFile(material.fileId),
};

const open = () => openMaterial(cleanups, { alone: true, beside: "B" });
const renames = ({ server }: Material) => server.asked.filter(({ route }) => route.endsWith("/rename"));
/** Numbers the waits by name, in the order they come. */
function numbered(reached: (wait: string) => Promise<void> | void) {
  const counts = new Map<string, number>();
  return (name: string) => {
    counts.set(name, (counts.get(name) ?? 0) + 1);
    return reached(`${name} ${counts.get(name)}`);
  };
}
/** Starts `run`, stops it at `wait`, lets `event` happen, and goes on. `known`: the event was over by then. */
async function interrupt(material: Material, run: () => unknown, wait: string, event: (material: Material) => Promise<unknown>) {
  const held = Promise.withResolvers<void>();
  const reached = new Promise<void>((resolve) => {
    material.setPause(numbered((name) => { if (name !== wait) return; resolve(); return held.promise; }));
  });
  const running = Promise.resolve(run()).catch(() => {});
  await reached;
  material.setPause(undefined);
  let known = false;
  const happened = event(material).finally(() => { known = true; }).catch(() => {});
  // Most events end immediately; others wait for what is being held.
  await Promise.race([happened, new Promise((resolve) => setTimeout(resolve, 15))]);
  const at = { known, renames: renames(material).length };
  held.resolve();
  await Promise.all([running, happened]);
  await material.quiet();
  return at;
}
/** Nothing of the material went to the server with another account's credentials, and nothing is on record for one. */
async function expectOnlyOwn(material: Material) {
  const { asked } = material.server;
  expect(asked.filter(({ account, route }) => account !== OWNER && (route.endsWith("/rename") || route.startsWith(`/documents/${material.bodyId}/`)))).toEqual([]);
  expect(await material.records(OTHER)).toEqual({});
}
/** The account is back. The catalog has the body's title, or the account's windows say it does not and can send it. */
async function expectKeptForOwner(material: Material) {
  const sent = renames(material).length;
  await material.signIn(OWNER);
  await material.refresh();
  await material.quiet();
  expect(renames(material)).toHaveLength(sent);
  const shown = await material.shown();
  if (material.listed() !== material.body()) {
    expect(shown).toEqual([{ nodeId: material.nodeId, title: material.body(), state: "failed", retrying: false }]);
    await material.app.catalog.retryTitle(material.nodeId);
    await material.quiet();
  } else expect(shown).toEqual([]);
  expect([material.listed(), await material.shown(), await material.records(OWNER)]).toEqual([material.body(), [], {}]);
}

/** The waits of `run`, with everything that follows from it. */
async function waitsOf(material: Material, run: () => unknown) {
  const seen: string[] = [];
  material.setPause(numbered((wait) => { seen.push(wait); }));
  await run();
  await material.settled();
  await material.quiet();
  return seen;
}
const cases = (waits: string[], events: object) => waits.flatMap((wait) => Object.keys(events).map((event) => ({ wait, event })));

describe("a title on its way into the catalog", () => {
  const give = (material: Material) => material.rename("B");

  it("waits for what the tables list, and nothing else", async () => {
    const material = await open();
    expect((await waitsOf(material, () => give(material))).sort()).toEqual([...RENAME].sort());
    expect([material.body(), material.listed()]).toEqual(["B-2", "B-2"]);
  });

  it.each(cases(RENAME, ACCOUNT_EVENTS))("stays with its account when, at `$wait`, $event", async ({ wait, event }) => {
    const material = await open();
    const at = await interrupt(material, () => give(material), wait, ACCOUNT_EVENTS[event]);
    // Not on record before the account was back, the title is the second signing in's to send.
    if (!wait.startsWith("journal written") || !event.endsWith("again")) expect(renames(material)).toHaveLength(at.renames);
    expect(renames(material).length).toBeLessThanOrEqual(1);
    // The number is written into the body only by a signing in that can send it.
    if (!renames(material).length && RENAME.indexOf(wait) < RENAME.indexOf("journal written 2")) expect(material.body()).toBe("B");
    await expectOnlyOwn(material);
    await expectKeptForOwner(material);
  });

  it.each(cases(RENAME, SHARE_EVENTS))("stays with its share when, at `$wait`, $event", async ({ wait, event }) => {
    const material = await open();
    const { nodeId } = material;
    const at = await interrupt(material, () => give(material), wait, SHARE_EVENTS[event]);
    if (at.known) expect(renames(material)).toHaveLength(at.renames);
    await material.refresh();
    await material.quiet();
    expect(renames(material).filter(({ route }) => route !== `/catalog/nodes/${nodeId}/rename`)).toEqual([]);
    expect(await material.shown()).toEqual([]);
    // Private, or shared anew: nothing is left of the ended share.
    if (event === "the share is ended here" || event === "the material is shared anew") expect(await material.records(OWNER)).toEqual({});
    if (event === "the material is shared anew") {
      expect(material.nodeId).not.toBe(nodeId);
      expect([material.listed(), material.body()]).toEqual(["C", "C"]);
    }
  });

  it.each(Object.keys(ACCOUNT_EVENTS))("stays with its account when, behind another change of the catalog, %s", async (event) => {
    const material = await open();
    const answer = Promise.withResolvers<void>();
    material.server.hold = answer.promise;
    const other = material.app.catalog.renameDocument("", material.fileId, "A2").catch(() => {});
    await vi.waitFor(() => expect(renames(material)).toHaveLength(1));
    give(material);
    // Its turn would be next.
    await vi.waitFor(() => expect(material.server.asked.at(-1)!.route).toMatch(/updates$/));
    await new Promise((resolve) => setTimeout(resolve, 15));
    const happened = ACCOUNT_EVENTS[event](material).catch(() => {});
    answer.resolve();
    await Promise.all([other, happened]);
    await material.quiet();
    expect(renames(material)).toHaveLength(1);
    await expectOnlyOwn(material);
    await expectKeptForOwner(material);
  });

  it("cut off by a sign-out says nothing about the same one sent after signing in again", async () => {
    const material = await open();
    const cut = Promise.withResolvers<void>();
    const reached = new Promise<void>((resolve) => {
      material.setPause(numbered((wait) => { if (wait !== "library read, done 2") return; resolve(); return cut.promise; }));
    });
    give(material);
    await reached;
    material.setPause(undefined);
    const back = Promise.all([material.signOut(), material.signIn(OWNER)]);
    await vi.waitFor(async () => expect(await material.shown()).toMatchObject([{ title: "B", retrying: false }]));
    const answer = Promise.withResolvers<void>();
    material.server.hold = answer.promise;
    await material.app.catalog.retryTitle(material.nodeId);
    cut.resolve();
    await vi.waitFor(() => expect(renames(material)).toHaveLength(1));
    expect(await material.shown()).toMatchObject([{ retrying: true }]);
    answer.resolve();
    await back;
    await material.quiet();
    expect([renames(material).length, material.listed(), material.body(), await material.shown()]).toEqual([1, "B-2", "B-2", []]);
  });

  it("is compared with the catalog as it is once the title is read", async () => {
    const material = await open();
    material.server.allowRename(material.nodeId, false);
    // What it came to: this account may not rename the material. Meanwhile its owner gives it the same name.
    await interrupt(material, () => give(material), "title read 3", async () => {
      material.server.renameListed(material.nodeId, "B");
      await material.refresh();
    });
    expect([renames(material), material.body(), await material.shown()]).toEqual([[], "B", []]);
  });

  it.each(["journal written 1", "library read, done 2"])("is there for its account after another one signed in at `%s` and the app ended", async (wait) => {
    const material = await open();
    await interrupt(material, () => give(material), wait, ACCOUNT_EVENTS["another account signs in"]);
    await material.restartApp({ closed: true });
    expect(await material.shown()).toEqual([]);
    await expectKeptForOwner(material);
    expect(material.listed()).toBe("B-2");
  });

  it("of a material still being shared waits for its own account, though another one lists the material too", async () => {
    const material = await open();
    const held = Promise.withResolvers<void>();
    await expect(material.shareAnew("C", async () => {
      // The server lists the material, and this device has not read that yet.
      await vi.waitFor(() => expect(material.server.asked.at(-1)!.route).toMatch(/initialize$/));
      give(material);
      await material.save();
      expect(material.body()).toBe("B");
      const switched = material.signIn(OTHER);
      held.resolve();
      await switched;
    }, held.promise)).rejects.toThrow("ACCOUNT_CHANGED");
    await material.quiet();
    expect([...material.server.nodes.values()].filter(({ kind }) => kind === "document").map(({ name }) => name)).toEqual(["C"]);
    await expectOnlyOwn(material);

    await material.signIn(OWNER);
    await material.refresh();
    await material.quiet();
    expect([...material.server.nodes.values()].filter(({ kind }) => kind === "document").map(({ name }) => name)).toEqual(["B-2"]);
    expect([material.body(), await material.shown()]).toEqual(["B-2", []]);
    await expectOnlyOwn(material);
  });
});

describe("a title on record", () => {
  const failed = async () => {
    const material = await open();
    material.server.answers = ["refused"];
    material.rename("B");
    await material.settled();
    await material.quiet();
    return material;
  };

  it("is compared with the catalog at what the table lists, and nothing else", async () => {
    const material = await failed();
    expect((await waitsOf(material, () => material.refresh())).sort()).toEqual([...READING].sort());
  });

  it.each(cases(READING, { ...ACCOUNT_EVENTS, ...SHARE_EVENTS }))("is neither sent nor lost when, at `$wait`, $event", async ({ wait, event }) => {
    const material = await failed();
    const at = await interrupt(material, () => material.refresh(), wait, { ...ACCOUNT_EVENTS, ...SHARE_EVENTS }[event]);
    expect([at.renames, renames(material).length]).toEqual([1, 1]);
    await expectOnlyOwn(material);
    if (event in ACCOUNT_EVENTS) return expectKeptForOwner(material);
    await material.refresh();
    expect(await material.shown()).toEqual([]);
  });
});

describe("a name given in the library", () => {
  const give = (material: Material) => material.app.catalog.renameDocument("", material.fileId, "B");

  it("waits for what the table lists, and nothing else", async () => {
    const material = await open();
    const waits = await waitsOf(material, () => give(material));
    expect(waits.slice(0, waits.indexOf(LIBRARY.at(-1)!) + 1).sort()).toEqual([...LIBRARY].sort());
    expect(material.listed()).toBe("B-2");
  });

  it.each(cases(LIBRARY, { ...ACCOUNT_EVENTS, ...SHARE_EVENTS }))("goes with its own account, to its own share, when, at `$wait`, $event", async ({ wait, event }) => {
    const material = await open();
    const { nodeId } = material;
    const at = await interrupt(material, () => give(material), wait, { ...ACCOUNT_EVENTS, ...SHARE_EVENTS }[event]);
    if (event in ACCOUNT_EVENTS || at.known) expect(renames(material)).toHaveLength(at.renames);
    expect(renames(material).filter(({ route }) => route !== `/catalog/nodes/${nodeId}/rename`)).toEqual([]);
    await expectOnlyOwn(material);
  });
});
