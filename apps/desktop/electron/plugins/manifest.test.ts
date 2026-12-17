import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";

import { EXTENSION_MENU_LIMITS } from "@/lib/extension-contracts";

import { compareVersions, digest, isVersion, MAX_FILE_BYTES, MAX_PACKAGE_BYTES, MAX_PACKAGE_FILES, validateCatalog, verifyCatalog, type CatalogPlugin } from "./manifest";

const worker = Buffer.from("// worker\nmodule.exports = {};\n");

function plugin(contributes?: unknown): CatalogPlugin {
  return {
    id: "sample-tool", name: "サンプル", description: "説明", version: "1.0.0", minAppVersion: "0.510.0",
    entry: "worker.cjs", capabilities: ["document-conversion"],
    files: [{ path: "worker.cjs", kind: "code", sha256: digest(worker), bytes: worker.length }],
    ...(contributes === undefined ? {} : { contributes: contributes as CatalogPlugin["contributes"] }),
  };
}

const catalog = (...plugins: CatalogPlugin[]) => ({ schema: 1, sequence: 1, plugins });
const button = (id: string, overrides: Record<string, unknown> = {}) => ({
  type: "button", id, label: "取り込む", action: { type: "import-file", command: "convert", extensions: [".smp"] }, ...overrides,
});
const menu = (...items: unknown[]) => ({ menu: { sections: [{ title: "見出し", items }] } });

describe("large signed font packages", () => {
  const font = (index: number, bytes: number) => {
    const sha256 = index.toString(16).padStart(64, "0");
    return { path: `fonts/${sha256}.ttf`, kind: "font" as const, sha256, bytes, family: `Family ${index}`, displayName: `Family ${index}`, portable: true, complete: true };
  };

  it("verifies a signed package with hundreds of complete fonts above the old size limits", () => {
    const pack = plugin();
    pack.files.push(...Array.from({ length: 315 }, (_, index) => font(index, 3 * 1024 * 1024)));
    pack.files[1] = font(0, 37 * 1024 * 1024);
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const payload = Buffer.from(JSON.stringify(catalog(pack)));
    const envelope = { payload: payload.toString("base64"), signature: sign(null, payload, privateKey).toString("base64") };
    expect(verifyCatalog(envelope, publicKey.export({ type: "spki", format: "pem" }) as string).plugins[0].files).toHaveLength(316);
  });

  it("still rejects oversized individual assets, packages and file counts", () => {
    const oversizedFile = plugin();
    oversizedFile.files.push(font(1, MAX_FILE_BYTES + 1));
    expect(() => validateCatalog(catalog(oversizedFile))).toThrow("verification-failed");
    const oversizedPackage = plugin();
    oversizedPackage.files.push(...Array.from({ length: Math.floor(MAX_PACKAGE_BYTES / MAX_FILE_BYTES) + 1 }, (_, index) => font(index, MAX_FILE_BYTES)));
    expect(() => validateCatalog(catalog(oversizedPackage))).toThrow("verification-failed");
    const tooMany = plugin();
    tooMany.files.push(...Array.from({ length: MAX_PACKAGE_FILES }, (_, index) => font(index, 32)));
    expect(() => validateCatalog(catalog(tooMany))).toThrow("verification-failed");
  });
});

describe("catalog menu contributions", () => {
  it("accepts a catalog without a menu and with a full menu", () => {
    expect(() => validateCatalog(catalog(plugin()))).not.toThrow();
    expect(() => validateCatalog(catalog(plugin(menu(
      { type: "text", text: "説明文" }, button("import-sample", { icon: "file-input", description: "補足" }), { type: "separator" },
    ))))).not.toThrow();
  });

  it.each([
    ["an unknown item type", menu({ type: "iframe", src: "https://example.test" })],
    ["an unknown action", menu(button("import-sample", { action: { type: "run-shell", command: "convert", extensions: [".smp"] } }))],
    ["a malformed command id", menu(button("import-sample", { action: { type: "import-file", command: "Bad Command", extensions: [".smp"] } }))],
    ["an extension without a dot", menu(button("import-sample", { action: { type: "import-file", command: "convert", extensions: ["smp"] } }))],
    ["a path-like extension", menu(button("import-sample", { action: { type: "import-file", command: "convert", extensions: ["../x"] } }))],
    ["no extensions", menu(button("import-sample", { action: { type: "import-file", command: "convert", extensions: [] } }))],
    ["an icon outside the fixed set", menu(button("import-sample", { icon: "https://example.test/x.png" }))],
    ["a duplicate item id", menu(button("import-sample"), button("import-sample"))],
    ["a control character in a label", menu(button("import-sample", { label: "取り込\u0007む" }))],
    ["a label that is too long", menu(button("import-sample", { label: "あ".repeat(EXTENSION_MENU_LIMITS.label + 1) }))],
    ["an empty text", menu({ type: "text", text: "  " })],
    ["an empty section list", { menu: { sections: [] } }],
    ["a section without items", { menu: { sections: [{ title: "見出し", items: [] }] } }],
    ["too many sections", { menu: { sections: Array.from({ length: EXTENSION_MENU_LIMITS.sections + 1 }, () => ({ items: [{ type: "separator" }] })) } }],
    ["too many items", menu(...Array.from({ length: EXTENSION_MENU_LIMITS.items + 1 }, (_, index) => button(`item-${index}`)))],
    ["a non-object contributes", "menu"],
  ])("rejects %s", (_name, contributes) => {
    expect(() => validateCatalog(catalog(plugin(contributes)))).toThrow("verification-failed");
  });

  it.each([
    ["a list of too many prefixes", Array.from({ length: 9 }, (_, index) => `Own${index}`)],
    ["a prefix with a punctuation character", ["Own/Brand"]],
    ["an empty prefix", [""]],
    ["an over-long prefix", ["a".repeat(41)]],
    ["a non-list", "Own"],
  ])("rejects %s for the extension's own font prefixes", (_name, prefixes) => {
    expect(() => validateCatalog(catalog({ ...plugin(), ownFontFamilyPrefixes: prefixes as string[] }))).toThrow("verification-failed");
  });

  it("accepts the extension's own font prefixes", () => {
    expect(() => validateCatalog(catalog({ ...plugin(), ownFontFamilyPrefixes: ["Own Brand", "Other-Face"] }))).not.toThrow();
  });

  it("rejects an unknown capability", () => {
    expect(() => validateCatalog(catalog({ ...plugin(), capabilities: ["shell"] }))).toThrow("verification-failed");
  });

  it("verifies the signature before looking at the content", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const pem = publicKey.export({ type: "spki", format: "pem" }) as string;
    const payload = Buffer.from(JSON.stringify(catalog(plugin(menu(button("import-sample"))))));
    const envelope = { payload: payload.toString("base64"), signature: sign(null, payload, privateKey).toString("base64") };
    expect(verifyCatalog(envelope, pem).plugins[0].contributes?.menu?.sections).toHaveLength(1);
    const other = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }) as string;
    expect(() => verifyCatalog(envelope, other)).toThrow("verification-failed");
    const forged = Buffer.from(JSON.stringify(catalog(plugin(menu(button("evil-item")))))).toString("base64");
    expect(() => verifyCatalog({ ...envelope, payload: forged }, pem)).toThrow("verification-failed");
  });
});


describe("folder import actions", () => {
  it("accepts folder and file actions together and old catalogs without menus", () => {
    const pack = plugin(menu(button("file"), button("folder", { action: { type: "import-folder", command: "convert-native", extensions: [".smp", ".XYZ"] } })));
    expect(validateCatalog(catalog(pack, { ...plugin(), id: "legacy" })).plugins).toHaveLength(2);
  });
  it.each([
    { type: "execute", command: "convert", extensions: [".smp"] },
    { type: "import-folder", command: "../run", extensions: [".smp"] },
    { type: "import-folder", command: "convert", extensions: [] },
    { type: "import-folder", command: "convert", extensions: ["../smp"] },
  ])("rejects invalid action %j", action => {
    expect(() => validateCatalog(catalog(plugin(menu(button("folder", { action })))))).toThrow("verification-failed");
  });
});

describe("app versions", () => {
  it("treats the 0.<year>.<pr> releases as newer than the 0.557.0 numbering", () => {
    for (const version of ["0.2026.916", "0.2027.1"]) {
      expect(isVersion(version)).toBe(true);
      expect(compareVersions(version, "0.557.0")).toBe(1);
      // Plugins published for the old numbering stay compatible.
      expect(compareVersions(version, "0.510.0")).toBe(1);
    }
    expect(compareVersions("0.2026.917", "0.2026.916")).toBe(1);
    expect(compareVersions("0.2027.1", "0.2026.916")).toBe(1);
  });
});
