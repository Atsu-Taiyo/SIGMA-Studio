// Records which files of the repository each unit test file reads or lists by itself (not through imports).
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");
const OUT = process.env.SIGMA_READS_OUT!;
const store = globalThis as unknown as { __reads?: Map<string, string>; __hooked?: boolean };
store.__reads = new Map();
if (!store.__hooked) {
  store.__hooked = true;
  const note = (how: string, target: unknown) => {
    try {
      const file = target instanceof URL ? fileURLToPath(target) : typeof target === "string" ? target : Buffer.isBuffer(target) ? target.toString() : null;
      if (!file) return;
      const relative = path.relative(ROOT, path.resolve(file));
      if (relative.startsWith("..") || relative.includes("node_modules")) return;
      store.__reads!.set(relative, how);
    } catch { /* not a path */ }
  };
  const wrap = (owner: Record<string, unknown>, name: string, how: string) => {
    const original = owner[name] as (...args: unknown[]) => unknown;
    if (typeof original !== "function") return;
    owner[name] = function (this: unknown, ...args: unknown[]) { note(how, args[0]); return original.apply(this, args); };
    Object.assign(owner[name] as object, original);
  };
  const real = fs as unknown as Record<string, unknown>;
  for (const name of ["readFileSync", "readFile", "createReadStream", "openSync", "open"]) wrap(real, name, "read");
  for (const name of ["readdirSync", "readdir", "globSync", "opendirSync"]) wrap(real, name, "list");
  for (const name of ["existsSync", "statSync"]) wrap(real, name, "look");
  const promises = fs.promises as unknown as Record<string, unknown>;
  for (const name of ["readFile", "open"]) wrap(promises, name, "read");
  for (const name of ["readdir", "glob", "opendir"]) wrap(promises, name, "list");
  const child = process.getBuiltinModule("node:child_process") as unknown as Record<string, unknown>;
  for (const name of ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"]) {
    const original = child[name] as (...args: unknown[]) => unknown;
    child[name] = function (this: unknown, ...args: unknown[]) {
      store.__reads!.set(`run:${path.basename(String(args[0])).slice(0, 40)}`, "run");
      for (const arg of Array.isArray(args[1]) ? args[1] : []) if (typeof arg === "string" && /\.(c|m)?(j|t)s$/.test(arg)) note("run", arg);
      return original.apply(this, args);
    };
    Object.assign(child[name] as object, original);
  }
  syncBuiltinESMExports();
}
afterAll(() => {
  const file = path.relative(path.join(ROOT, "apps/desktop"), expect.getState().testPath ?? "?");
  const reads = [...store.__reads!].map(([target, how]) => `${how}\t${target}`);
  fs.appendFileSync(OUT, `${JSON.stringify({ file, reads })}\n`);
});
