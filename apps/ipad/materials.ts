import { createCurrentLocaleTranslator } from "@/lib/i18n";
import { parseMaterialItem } from "@/lib/materials";
import { createMaterialRepository } from "@/lib/runtime/browser/material-repository";
import type { BrowserStoreTransaction } from "@/lib/runtime/browser/store-backend";
import type { MaterialRepository } from "@/lib/runtime/types";
import { callNative, sharedChannel } from "./shared/native";

const words = createCurrentLocaleTranslator("editor");

/**
 * The shelf of materials as files of the app, one for each (`shelfNames`… in `SharedBridge.swift`). WebKit may delete all that
 * a page has stored when the iPad runs out of room, and these were made by hand. They belong to this iPad, not to an account.
 */
export function nativeMaterials(channel = sharedChannel()): MaterialRepository | undefined {
  if (!channel) return;
  const ask = <T>(method: string, failed: `status.material${"sLoad" | "Save" | "Delete"}Failed`, params?: Record<string, unknown>) =>
    callNative<T>(method, params, channel).catch(() => { throw new Error(words(failed)); });
  const read = async (name: string) => {
    const text = await ask<string | null>("shelfRead", "status.materialsLoadFailed", { name });
    // One which is damaged stays where it is, and does not keep the others away.
    try { return text ? parseMaterialItem(JSON.parse(text)) ?? undefined : undefined; } catch { return undefined; }
  };
  const files: BrowserStoreTransaction = {
    get: async <T>(_: string, id: string) => await read(id + ".json") as T | undefined,
    async getAll<T>() {
      const names = await ask<string[]>("shelfNames", "status.materialsLoadFailed");
      return (await Promise.all(names.map(read))).filter(item => !!item) as T[];
    },
    put: (_, id, value) => ask<void>("shelfWrite", "status.materialSaveFailed", { name: id + ".json", text: JSON.stringify(value) }),
    delete: (_, id) => ask<void>("shelfRemove", "status.materialDeleteFailed", { name: id + ".json" }),
  };
  // A change reads a file and writes it again. The next one waits until that is done.
  let last: Promise<unknown> = Promise.resolve();
  return createMaterialRepository({
    read: (_, run) => run(files),
    write(_, run) {
      const done = last.then(() => run(files));
      last = done.catch(() => {});
      return done;
    },
  });
}

let own: MaterialRepository | undefined;
/** The same for every note. In a browser, where no app is around the page, its own store keeps them. */
export const materials = () => own ??= nativeMaterials();
