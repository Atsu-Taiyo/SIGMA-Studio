import { promises as fs } from "node:fs";
import path from "node:path";
import type { InkStore } from "../../src/features/collaboration/client/ink-store";
import { durableWrite } from "./journal";

/** The unsent handwriting of a shared material as files of `directory`: the `ink/` of the material's record. */
export function inkFolder(directory: string): InkStore {
  const file = (name: string) => path.join(directory, name);
  const made = () => fs.mkdir(directory, { recursive: true, mode: 0o700 });
  return {
    async names() {
      await made();
      return fs.readdir(directory);
    },
    read: (name) => fs.readFile(file(name), "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    }),
    async write(name, text) {
      await made();
      await durableWrite(file(name), text);
    },
    remove: (name) => fs.rm(file(name), { force: true }),
  };
}
