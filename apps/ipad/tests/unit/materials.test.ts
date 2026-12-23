// @vitest-environment jsdom
import { expect, it } from "vitest";
import type { OverlayShape } from "@/features/document";
import type { MaterialContent } from "@/types/material";
import { nativeMaterials } from "../../materials";

const box: OverlayShape = { id: "box", type: "geo", x: 0, y: 0, props: { geo: "rectangle", w: 40, h: 30, color: "#111111", labelColor: "#111111", fill: "none", dash: "solid", size: "m" } };
const content: MaterialContent = { blocks: [], overlaySnapshot: { version: 1, shapes: [box], assets: {} } };

/** What the app does with the files of the shelf (`SharedBridge.swift`). */
function app(files = new Map<string, string>()) {
  const calls: string[] = [];
  let refused: string | undefined, slow: Promise<void> | undefined;
  return {
    files, calls,
    refuse(method?: string) { refused = method; },
    wait(until?: Promise<void>) { slow = until; },
    channel: {
      async postMessage(message: Record<string, unknown>) {
        const { method, name, text } = message as { method: string; name: string; text: string };
        calls.push(method);
        await slow;
        if (method === refused) throw new Error("SHARED_FILE_FAILED");
        if (method === "shelfNames") return [...files.keys()];
        if (method === "shelfRead") return files.get(name) ?? null;
        if (method === "shelfWrite") files.set(name, text);
        else if (method === "shelfRemove") files.delete(name);
        else throw new Error("SHARED_REQUEST_FAILED");
        return null;
      },
    },
  };
}

it("is left to the store of the page where no app is around it", () => {
  expect(nativeMaterials()).toBeUndefined();
});

it("keeps each material as one file of the app, which another note reads", async () => {
  const side = app(), shelf = nativeMaterials(side.channel)!;
  const made = await shelf.createMaterial({ name: "長方形", content });
  expect([...side.files.keys()]).toEqual([made.id + ".json"]);
  const other = nativeMaterials(side.channel)!;
  expect(await other.listMaterials()).toMatchObject([{ id: made.id, name: "長方形", source: "user", content: { overlaySnapshot: { shapes: [{ id: "box" }] } } }]);

  await other.updateMaterialMetadata(made.id, { name: "新しい名前", tags: ["図"] });
  expect(await shelf.listMaterials()).toMatchObject([{ name: "新しい名前", tags: ["図"] }]);

  expect(await shelf.deleteMaterial(made.id)).toEqual({ ok: true });
  expect(side.files.size).toBe(0);
  expect(await other.listMaterials()).toEqual([]);
  expect(await other.deleteMaterial(made.id)).toMatchObject({ ok: false });
});

it("leaves a damaged file where it is and shows the others", async () => {
  const side = app(new Map([["material_1.json", "{\"id\":"], ["material_2.json", "{}"]])), shelf = nativeMaterials(side.channel)!;
  const { id } = await shelf.createMaterial({ name: "ある", content });
  expect((await shelf.listMaterials()).map(item => item.id)).toEqual([id]);
  expect(side.files.get("material_1.json")).toBe("{\"id\":");
});

it("says in words what the app could not do", async () => {
  const side = app(), shelf = nativeMaterials(side.channel)!;
  const { id } = await shelf.createMaterial({ name: "ある", content });
  for (const [method, run, said] of [
    ["shelfNames", () => shelf.listMaterials(), "素材を読み込めませんでした"],
    ["shelfWrite", () => shelf.createMaterial({ name: "ほか", content }), "素材を保存できませんでした"],
    ["shelfRemove", () => shelf.deleteMaterial(id), "素材を削除できませんでした"],
  ] as const) {
    side.refuse(method);
    await expect(run()).rejects.toThrow(said);
  }
  // What was refused does not keep the next one waiting.
  side.refuse();
  await shelf.updateMaterialMetadata(id, { name: "次" });
  expect(await shelf.listMaterials()).toMatchObject([{ name: "次" }]);
});

it("does one change after the other, so that neither writes over the other", async () => {
  const side = app(), shelf = nativeMaterials(side.channel)!;
  const { id } = await shelf.createMaterial({ name: "ある", content });
  let go!: () => void;
  side.wait(new Promise(done => { go = done; }));
  const both = [shelf.updateMaterialMetadata(id, { name: "名前" }), shelf.updateMaterialMetadata(id, { tags: ["図"] })];
  go();
  await Promise.all(both);
  expect(await shelf.listMaterials()).toMatchObject([{ name: "名前", tags: ["図"] }]);
});
