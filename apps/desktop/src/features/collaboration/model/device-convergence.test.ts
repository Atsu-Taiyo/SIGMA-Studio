import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createBlankDocument } from "@/lib/blank-document";
import { SharedDocument } from "./shared-document";
import type { ObjectValue } from "./value";

/**
 * A device and the sharing server end with the same document (`formal/shared-sync`, Replicas.lean `idle_devices_agree`).
 * The proof asks one thing of a device: every change it makes to its own replica is one it sends. Yjs broke that by
 * itself (Bugs.lean `private_cleanup_never_heals`): after an update of another writer it deleted formatting it took for
 * redundant, in a transaction of its own that no transport sends. `patches/yjs@13.6.33.patch` turns that off.
 */
type Character = { text: string; marks?: string[]; color?: string };
type Run = Character & { type: "text" };

const characters = (document: ObjectValue): Character[] => ((document.content as ObjectValue[])[0].children as unknown as Run[])
  .flatMap(({ text, marks, color }) => Array.from(text, (character) => ({ text: character, marks, color })));
/** `*` after each bold character. */
const shown = (document: ObjectValue) => characters(document).map(({ text, marks }) => text + (marks ? "*" : "")).join("");
function write(document: ObjectValue, edit: (characters: Character[]) => void): ObjectValue {
  const next = structuredClone(document), all = characters(document), runs: Run[] = [];
  edit(all);
  for (const { text, marks, color } of all) {
    const last = runs.at(-1);
    if (last && JSON.stringify([last.marks, last.color]) === JSON.stringify([marks, color])) last.text += text;
    else runs.push({ type: "text", text, ...(marks && { marks }), ...(color && { color }) });
  }
  (next.content as ObjectValue[])[0].children = (runs.length ? runs : [{ type: "text", text: "" }]) as unknown as ObjectValue[];
  return next;
}
const bold = (from: number, count: number) => (all: Character[]) => { for (const character of all.slice(from, from + count)) character.marks = ["bold"]; };

/** The server cleans up, as unpatched Yjs does, and sends its cleanup with the update that caused it. */
function room(text: string, devices: number, { cleaning = false } = {}) {
  const server = new SharedDocument();
  server.doc.clientID = 1000;
  server.doc.cleanupFormatting = true;
  server.initialize(JSON.parse(JSON.stringify({ ...createBlankDocument("書式"), content: [{ type: "paragraph", id: "p", children: [{ type: "text", text }] }] })) as ObjectValue,
    { sharedDocumentId: "shared", epoch: 1 });
  const seats = Array.from({ length: devices }, (_, index) => {
    const replica = new SharedDocument(server.snapshot());
    replica.doc.clientID = index + 1;
    replica.doc.cleanupFormatting = cleaning;
    return { replica, outbox: [] as Uint8Array[], inbox: [] as Uint8Array[] };
  });
  const updatesOf = (document: SharedDocument, act: () => void) => {
    const updates: Uint8Array[] = [];
    const hear = (update: Uint8Array, _origin: unknown, _doc: Y.Doc, transaction: Y.Transaction) => { if (transaction.local) updates.push(update); };
    document.doc.on("update", hear);
    act();
    document.doc.off("update", hear);
    return updates;
  };
  const all = {
    server, seats,
    edit(index: number, change: (characters: Character[]) => void) {
      const { replica, outbox } = seats[index], before = replica.project();
      outbox.push(...updatesOf(replica, () => replica.change(before, write(before, change))));
    },
    send(index: number) {
      const update = seats[index].outbox.shift();
      if (!update) return;
      const cleaned = updatesOf(server, () => server.applyUpdate(update));
      for (const { inbox } of seats) inbox.push(Y.mergeUpdates([update, ...cleaned]));
    },
    receive(index: number) {
      const update = seats[index].inbox.shift();
      if (update) seats[index].replica.applyUpdate(update);
    },
    sync(index: number) { seats[index].replica.applyUpdate(server.difference(seats[index].replica.vector())); },
    /** Every write is sent, every update received, and both ask the server what they miss. */
    settle() {
      seats.forEach(({ outbox }, index) => { while (outbox.length) all.send(index); });
      seats.forEach(({ inbox }, index) => { while (inbox.length) all.receive(index); all.sync(index); });
    },
    /** `Replicas.Inv`: all that a device's Yjs document holds is with the server, or in an update the device still has to send. */
    owesNothingElse: () => seats.every(({ replica, outbox }) => {
      const known = new Y.Doc();
      for (const update of [server.snapshot(), ...outbox]) Y.applyUpdate(known, update);
      const before = Y.snapshot(known);
      Y.applyUpdate(known, replica.snapshot());
      return Y.equalSnapshots(before, Y.snapshot(known));
    }),
    agreed: () => seats.every(({ replica }) => JSON.stringify(characters(replica.project())) === JSON.stringify(characters(server.project()))),
  };
  return all;
}

/** Bold one character, type bold in front of it, while the other device makes the first two bold. */
function boldTogether(options?: { cleaning?: boolean }) {
  const all = room("abcd", 2, options);
  all.edit(0, bold(0, 1));
  all.edit(0, (characters) => { characters.unshift({ text: "Y", marks: ["bold"] }); });
  all.edit(1, bold(0, 2));
  all.settle();
  return all;
}

/** mulberry32: the same edits in every run. */
function numbers(seed: number) {
  return (below: number) => {
    seed = (seed + 0x6D2B79F5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return Math.floor((((value ^ (value >>> 14)) >>> 0) / 4294967296) * below);
  };
}
/** How many of the runs leave a device with another document than the server's, or at some step with a change it will never send. */
function diverged(runs: number, options?: { cleaning?: boolean }) {
  let documents = 0, unsent = 0;
  for (let seed = 1; seed <= runs; seed++) {
    const next = numbers(seed), all = room("abcdefgh", 2, options);
    let owes = true;
    for (let step = 0; step < 24; step++) {
      const index = next(2), kind = next(10);
      if (kind >= 8) all.receive(index);
      else if (kind === 7) all.sync(index);
      else if (kind >= 5) all.send(index);
      else all.edit(index, (characters) => {
        const from = next(characters.length + 1), count = 1 + next(4);
        if (kind === 0) characters.splice(from, count);
        else if (kind === 1) characters.splice(from, 0, { text: String.fromCharCode(65 + next(26)), ...(next(2) ? { marks: ["bold"] } : {}) });
        else for (const character of characters.slice(from, from + count)) {
          if (kind === 2) delete character.marks;
          else if (kind === 3) character.marks = ["bold"];
          else character.color = next(2) ? "#ff0000" : "#0000ff";
        }
      });
      owes &&= all.owesNothingElse();
    }
    all.settle();
    if (!all.agreed()) documents++;
    if (!owes || !all.owesNothingElse()) unsent++;
  }
  return { documents, unsent };
}

describe("a device's replica of a shared material", () => {
  it("shows what the server has after two devices make overlapping text bold at once", () => {
    const { server, seats, agreed } = boldTogether();
    expect(shown(server.project())).toBe("Y*a*bcd");
    expect(seats.map(({ replica }) => shown(replica.project()))).toEqual(["Y*a*bcd", "Y*a*bcd"]);
    expect(agreed()).toBe(true);
  });

  it("would keep another document for good with the cleanup of Yjs", () => {
    const all = boldTogether({ cleaning: true });
    const seen = () => all.seats.map(({ replica }) => shown(replica.project()));
    expect(seen()).toEqual(["Y*a*bcd", "Ya*bcd"]);
    // Neither the reconciliation nor a later edit brings the lost formatting back.
    for (const index of [0, 1, 1]) all.sync(index);
    all.edit(0, (characters) => { characters.push({ text: "!" }); });
    all.settle();
    expect(seen()).toEqual(["Y*a*bcd!", "Ya*bcd!"]);
    // Giving the text its formatting again on the device does: that is a write, and is sent.
    all.edit(1, bold(0, 1));
    all.settle();
    expect(seen()).toEqual(["Y*a*bcd!", "Y*a*bcd!"]);
  });

  it("agrees with the server after any order of edits, deliveries and reconciliations", () => {
    expect(diverged(150)).toEqual({ documents: 0, unsent: 0 });
    // The same runs do find the drift where it is.
    const cleaning = diverged(150, { cleaning: true });
    expect(cleaning.documents).toBeGreaterThan(0);
    expect(cleaning.unsent).toBeGreaterThan(cleaning.documents);
  }, 60_000);

  it("holds after each move what the proved model says", () => {
    type Move = { move: "write" | "accept" | "ack" | "push" | "sync"; device: number; fact?: number; index?: number; server: number[]; has: number[][]; waiting: number[] };
    const moves = JSON.parse(readFileSync(path.resolve(__dirname, "../../../../../../formal/shared-sync/replicas.json"), "utf8")) as Move[];
    expect(new Set(moves.map(({ move }) => move))).toEqual(new Set(["write", "accept", "ack", "push", "sync"]));
    const { server, seats } = room("abc", 2);
    // A fact is one key of the metadata, written by a client of its own: no update waits for another to be readable.
    const written = new Map<number, Uint8Array>();
    const facts = (document: SharedDocument) => Object.keys(document.project().metadata as ObjectValue)
      .flatMap((key) => key.startsWith("fact") ? [Number(key.slice(4))] : []).sort((a, b) => a - b);
    for (const { move, device, fact, index, server: serverFacts, has, waiting } of moves) {
      const { replica, outbox } = seats[device];
      if (move === "write") {
        replica.doc.clientID = 2000 + fact!;
        const before = replica.project(), updates: Uint8Array[] = [];
        const hear = (update: Uint8Array) => { updates.push(update); };
        replica.doc.on("update", hear);
        replica.change(before, { ...before, metadata: { ...before.metadata as ObjectValue, [`fact${fact}`]: 1 } });
        replica.doc.off("update", hear);
        expect(updates).toHaveLength(1);
        written.set(fact!, updates[0]);
        outbox.push(updates[0]);
      } else if (move === "accept") server.applyUpdate(outbox[index!]);
      else if (move === "ack") outbox.splice(index!, 1);
      else if (move === "push") replica.applyUpdate(written.get(fact!)!);
      else replica.applyUpdate(server.difference(replica.vector()));
      expect([facts(server), seats.map((seat) => facts(seat.replica)), seats.map((seat) => seat.outbox.length)]).toEqual([serverFacts, has, waiting]);
    }
  });

  it("is made with the patched Yjs in the window and in Electron's main process", () => {
    // The window loads the ES module, and main the CommonJS build.
    const main = createRequire(import.meta.url)("yjs") as typeof Y;
    for (const yjs of [Y, main]) expect(new yjs.Doc().cleanupFormatting).toBe(false);
  });
});
