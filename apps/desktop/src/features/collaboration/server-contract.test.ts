import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { afterEach, describe, expect, it } from "vitest";
import { namesFromOutsideContract, statementsAtLoad } from "../../../tests/helpers/server-contract";

/**
 * With every hash of `GET /contract` the same, the server runs the same code as the app (`formal/shared-sync`,
 * Contract.lean `matching_contract_same_code`). The proof asks that whatever the files of the contract import is in the
 * contract too. Where a name comes through a file outside it, `names.json` holds where the name ends, and
 * `scripts/check-collaboration-server.mjs` compares that between the server's copy and the commit of a release.
 *
 * `files.json` is the server's list. A changed `names.json` means that the server and the app run different code until the
 * server's copy is synced (MISS.md R21): write it with `vitest run src/features/collaboration/server-contract.test.ts -u`.
 */
const root = path.resolve(__dirname, "../../..");
const fixtures = path.join(root, "tests/fixtures/server-contract");
const contract = JSON.parse(readFileSync(path.join(fixtures, "files.json"), "utf8")) as string[];
/** Message text. It changes with almost every release and decides nothing the server accepts. */
const MESSAGES = "src/lib/i18n/dictionaries/";

const made: string[] = [];
afterEach(() => { for (const directory of made.splice(0)) rmSync(directory, { recursive: true, force: true }); });
/** A small app: file names to sources. */
function app(files: Record<string, string>): string {
  const directory = mkdtempSync(path.join(tmpdir(), "sigma-contract-"));
  made.push(directory);
  for (const [file, source] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    writeFileSync(path.join(directory, file), source);
  }
  return directory;
}

describe("the files the sharing server runs", () => {
  it("get each name that comes from outside the contract from the file on record", async () => {
    await expect(JSON.stringify(namesFromOutsideContract(root, contract), null, 2) + "\n")
      .toMatchFileSnapshot(path.join(fixtures, "names.json"));
  });

  it("import no file outside the contract that does something when it is loaded", async () => {
    const { metafile } = await build({
      stdin: { contents: contract.map((file) => `import "./${file}";`).join("\n"), resolveDir: root },
      absWorkingDir: root, bundle: true, write: false, metafile: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], packages: "external", logLevel: "silent",
    });
    const run = Object.entries(Object.values(metafile.outputs)[0].inputs).flatMap(([file, { bytesInOutput }]) => bytesInOutput > 0 ? [file] : []);
    const outside = run.filter((file) => !contract.includes(file) && !file.startsWith(MESSAGES) && file !== "<stdin>");
    // A constant worked out when the file is loaded changes nothing for the others; a statement of its own can.
    expect(outside.filter((file) => statementsAtLoad(readFileSync(path.join(root, file), "utf8")).length > 0)).toEqual([]);
    expect(statementsAtLoad('import "./x";\nexport const ratio = 4 / 3;\nexport function f() { ratio; }\nregistry.set("a", f);\nif (ratio) f();\n'))
      .toEqual(['registry.set("a", f);', "if (ratio) f();"]);
  });

  it("are noticed to run other code when a file outside the contract hands a name on from elsewhere", () => {
    const files = {
      "src/rules.ts": 'import { limit, type Shape } from "@/shapes";\nimport * as all from "./shapes";\nexport const check = (shape: Shape) => shape.size < limit && all;\n',
      "src/shapes/index.ts": 'export { limit } from "./new";\nexport type { Shape } from "./old";\n',
      "src/shapes/new.ts": "export const limit = 10;\n",
      "src/shapes/old.ts": "export const limit = 20;\nexport interface Shape { size: number }\n",
    };
    const listed = ["src/rules.ts", "src/shapes/new.ts", "src/shapes/old.ts"];
    expect(namesFromOutsideContract(app(files), listed)).toEqual({ "src/rules.ts <- src/shapes/index.ts#limit": "src/shapes/new.ts#limit" });
    expect(namesFromOutsideContract(app({ ...files, "src/shapes/index.ts": files["src/shapes/index.ts"].replace("./new", "./old") }), listed))
      .toEqual({ "src/rules.ts <- src/shapes/index.ts#limit": "src/shapes/old.ts#limit" });
    // Nothing to hold on record when the file is in the contract itself.
    expect(namesFromOutsideContract(app(files), [...listed, "src/shapes/index.ts"])).toEqual({});
  });
});
