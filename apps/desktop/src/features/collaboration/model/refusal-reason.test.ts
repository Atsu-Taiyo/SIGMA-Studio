import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript-compiler-api";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { SigmaDocumentSchema } from "@/lib/sigma-doc-schema";
import { AiEditSessionDraftSchema } from "@/lib/ai/sigma-doc-edit-schema";
import { parseTypeScriptSource } from "../../../../tests/helpers/source-dependencies";
import {
  readRefusalCode,
  readRefusalReason,
  REFUSAL_ERROR_CODES,
  REFUSAL_ERROR_NAMES,
  REFUSAL_ISSUE_CODES,
  REFUSAL_PATH_FIELDS,
  REFUSAL_REASON_CODES,
} from "./refusal-reason";

/** Material and personal details, including names that look like identifiers (the server's own test list). */
const PRIVATE = [
  "第2問の解答", "田中太郎", "taro.tanaka@example.com", "090-1234-5678", "https://drive.example.com/d/abc",
  "0b6c1f3e-2a4d-4c8e-9f10-123456789abc", "Tanaka", "Hanako", "TanakaTaro", "hanakoYamada", "TANAKA_TARO",
];
const src = fileURLToPath(new URL("../../..", import.meta.url));
/** The app's own sources under `dir` (tests left out). */
const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? sources(path.join(dir, entry.name)) : /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path.join(dir, entry.name)] : []);

function arrayMembershipStrings(source: string): string[] {
  const strings: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "includes" && ts.isArrayLiteralExpression(node.expression.expression)) {
      for (const element of node.expression.expression.elements) {
        if (ts.isStringLiteralLike(element)) strings.push(element.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(parseTypeScriptSource(source));
  return strings;
}

describe("a refusal's reason as this app shows and logs it", () => {
  it("keeps the reasons the server writes, without their function names", () => {
    expect(readRefusalReason("custom@content.#.children")).toBe("custom@content.#.children");
    expect(readRefusalReason("invalid_union@content.#.type invalid_type@content.#.children.#.text"))
      .toBe("invalid_union@content.#.type invalid_type@content.#.children.#.text");
    expect(readRefusalReason("invalid_value@content.#.children.#.marks.#")).toBe("invalid_value@content.#.children.#.marks.#");
    expect(readRefusalReason("custom@*.#.*.*.* in validate < approve < fetch")).toBe("custom@*.#.*.*.*");
    expect(readRefusalReason("custom@")).toBe("custom@");
    expect(readRefusalReason("MISSING_PRECONDITION")).toBe("MISSING_PRECONDITION");
    expect(readRefusalReason("UNDRAWABLE_FORMULA")).toBe("UNDRAWABLE_FORMULA");
    expect(readRefusalReason("Error in applyDraft")).toBe("Error");
    expect(readRefusalReason("Error in unknown")).toBe("Error");
    expect(readRefusalReason("SigmaValidationError(fontSizeRange) in validate")).toBe("SigmaValidationError(fontSizeRange)");
  });

  it("writes '*' for an issue code or field name it does not know", () => {
    expect(readRefusalReason("invalid_value@content.#.hanakoYamada")).toBe("invalid_value@content.#.*");
    expect(readRefusalReason("tanaka_taro@metadata.title")).toBe("*@metadata.title");
    expect(readRefusalReason("taro@example")).toBe("*@*");
    expect(readRefusalReason("SigmaValidationError(TanakaTaro)")).toBe("SigmaValidationError");
  });

  it("keeps nothing of a reason of any other shape", () => {
    for (const text of PRIVATE) expect(readRefusalReason(text), text).toBeUndefined();
    for (const value of [
      "taro.tanaka@example.com in x", "Tanaka in applyDraft", "UNKNOWN_CODE", "custom@content 田中", "custom@content.#.children,",
      "a@b c@d e@f g@h", "Error: 第2問の解答", "x".repeat(301), "", 3, null, { code: "custom" },
    ]) expect(readRefusalReason(value), String(value)).toBeUndefined();
  });

  it("drops a last issue the server cut short at 300 characters", () => {
    const issue = `custom@${Array.from({ length: 11 }, () => "decorations").join(".")}`;
    const cut = `${issue} ${issue} invalid_val`;
    expect(cut.length).toBeGreaterThanOrEqual(280);
    expect(readRefusalReason(cut)).toBe(`${issue} ${issue}`);
    // A short reason is not cut: a broken last word means it is not the server's.
    expect(readRefusalReason("custom@content invalid_val")).toBeUndefined();
  });

  it("gives the same reason again when it reads one it returned", () => {
    for (const value of ["custom@content.#.children in x", "Error in y", "MISSING_PRECONDITION", "invalid_value@content.#.hanakoYamada"]) {
      const once = readRefusalReason(value);
      expect(readRefusalReason(once)).toBe(once);
    }
  });
});

/**
 * The server keeps its own lists (Internal `apps/collaboration/src/refusal-reason.ts`). Each of its lists is
 * part of what the public sources define, so these checks keep this app's lists covering them.
 */
describe("the lists this app reads a reason with", () => {
  /** The fixed field names of a schema (wrappers, unions, pipes and fields opened up). */
  function fieldNames(schema: unknown, names = new Set<string>(), seen = new Set<unknown>()): Set<string> {
    const def = (schema as { _zod?: { def?: Record<string, unknown> } } | null)?._zod?.def;
    if (!def || seen.has(schema)) return names;
    seen.add(schema);
    if (def.type === "object") for (const [name, value] of Object.entries(def.shape as object)) { names.add(name); fieldNames(value, names, seen); }
    if (def.type === "lazy") fieldNames((def.getter as () => unknown)(), names, seen);
    for (const key of ["innerType", "in", "out", "element", "valueType", "left", "right", "catchall", "rest"]) fieldNames(def[key], names, seen);
    for (const option of [...(def.options as unknown[] | undefined) ?? [], ...(def.items as unknown[] | undefined) ?? []]) fieldNames(option, names, seen);
    return names;
  }

  it("names every fixed field of the document and AI edit schemas (the server shows a part of them)", () => {
    const names = fieldNames(AiEditSessionDraftSchema, fieldNames(SigmaDocumentSchema));
    // When this fails, a schema gained or lost a field: write the list again from `expected`.
    const expected = [...names].sort();
    expect([...REFUSAL_PATH_FIELDS].sort()).toEqual(expected);
    // The server's fields (Internal #44) are among them.
    for (const name of ["content", "children", "marks", "overlaySnapshot", "operations", "insertedBlock", "widthMm", "pageColumnRules"])
      expect(REFUSAL_PATH_FIELDS.has(name), name).toBe(true);
  });

  it("knows every issue code of the zod this app runs", () => {
    for (const code of Object.values(z.ZodIssueCode)) expect(REFUSAL_ISSUE_CODES.has(code), code).toBe(true);
  });

  it("knows every code the shared document model the server runs throws", () => {
    // The model files the server runs as they are (its `public-sources.json`).
    const files = ["approval", "comment-positions", "inserted-ids", "presence", "protocol", "reinserted-ids", "rich-text", "shared-document", "value"];
    const thrown = new Set(files.flatMap((file) => [
      ...readFileSync(path.join(src, "features/collaboration/model", `${file}.ts`), "utf8").matchAll(/new Error\("([A-Z][A-Z0-9_]+)"\)/g),
    ].map((match) => match[1])));
    expect(thrown.size).toBeGreaterThan(5);
    for (const code of thrown) expect(REFUSAL_REASON_CODES.has(code), code).toBe(true);
  });

  it("names only error classes that exist", () => {
    const declared = new Set(sources(path.join(src, "lib")).concat(sources(path.join(src, "features/document")))
      .flatMap((file) => [...readFileSync(file, "utf8").matchAll(/class (\w+) extends \w*Error\b/g)].map((match) => match[1])));
    for (const name of REFUSAL_ERROR_NAMES)
      expect(name in globalThis || declared.has(name) || name === "ZodError", name).toBe(true);
  });
});

describe("a refusal's code as this app shows and logs it", () => {
  it("finds literal refusal codes in membership checks without mistaking identifier names for strings", () => {
    const source = `
      [DEFAULT_BODY_FONT_FAMILY, DEFAULT_SERIF_BODY_FONT_FAMILY, TEX_BODY_FONT_FAMILY].includes(family);
      [
        "MISSING_ASSET",
        RECOVERY_REQUIRED,
        'NEW_SERVER_CODE',
      ].includes(error.message);
      // ["COMMENT_ONLY"].includes(error.message);
    `;
    expect(arrayMembershipStrings(source)).toEqual(["MISSING_ASSET", "NEW_SERVER_CODE"]);
  });

  it("keeps a code this app knows and writes the HTTP status for any other", () => {
    expect(readRefusalCode("INVALID_REQUEST", 400)).toBe("INVALID_REQUEST");
    expect(readRefusalCode("ACCESS_DENIED", 403)).toBe("ACCESS_DENIED");
    expect(readRefusalCode("BILLING_PROVIDER_REDIRECT", 503)).toBe("BILLING_PROVIDER_REDIRECT");
    for (const text of PRIVATE) expect(readRefusalCode(text, 400), text).toBe("HTTP_400");
    expect(readRefusalCode("HANAKO_YAMADA_0312", 409)).toBe("HTTP_409");
    expect(readRefusalCode({ code: "INVALID_REQUEST" }, 400)).toBe("HTTP_400");
    expect(readRefusalCode("TANAKA_TARO", 4000)).toBe("HTTP_ERROR");
    expect(readRefusalCode("TANAKA_TARO", "400")).toBe("HTTP_ERROR");
    // Read again, a code it returned stays the same.
    for (const [code, status] of [["INVALID_REQUEST", 400], ["TANAKA_TARO", 400], ["TANAKA_TARO", 4000]] as const)
      expect(readRefusalCode(readRefusalCode(code, status), status)).toBe(readRefusalCode(code, status));
  });

  it("knows every code this app compares a refusal with (or raises itself)", () => {
    // Where the app reads the sync server's replies, the code-shaped words an error's message or code is
    // compared with. A server code missing from the list would turn into HTTP_<status> and go unnoticed.
    const readers = [
      ...sources(path.join(src, "features/collaboration")),
      ...sources(path.join(src, "components/workspace")),
      ...sources(path.join(src, "../electron/collaboration")),
      ...sources(path.join(src, "../cli")),
    ];
    const compared = [
      /(?:===|!==)\s*"([^"\n]*)"/g, // message === "CODE"
      /"([^"\n]*)"\s*(?:===|!==)/g,
      /includes\(\s*"([^"\n]*)"\s*\)/g, // message.includes("CODE")
      /case\s+"([^"\n]*)"/g,
      /\/((?:[^/\n\\]|\\.)+)\/[a-z]*\.test\(/g, // /CODE|OTHER/.test(message)
    ];
    const read = new Set<string>();
    const addWords = (value: string) => {
      for (const word of value.matchAll(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g)) read.add(word[0]);
    };
    for (const file of readers) {
      const text = readFileSync(file, "utf8");
      for (const pattern of compared) for (const match of text.matchAll(pattern))
        // A regex escape glued to a code (`/\bAGENT_TOKEN_LIMIT\b/`) would hide it from the word boundary.
        addWords(match[1].replace(/\\[A-Za-z]/g, " "));
      if (text.includes("includes")) arrayMembershipStrings(text).forEach(addWords);
    }
    // Codes the app raises itself, anywhere.
    const raised = new Set([...sources(src), ...sources(path.join(src, "../electron"))].flatMap((file) => [
      ...readFileSync(file, "utf8").matchAll(/(?:Error|CollaborationHttpError)\(\s*"([A-Z][A-Z0-9_]+)"|error: "([A-Z][A-Z0-9_]+)"|const [A-Z_]+ = "([A-Z][A-Z0-9_]+)"/g),
    ].map((match) => match[1] ?? match[2] ?? match[3])));
    expect(read.size).toBeGreaterThan(10);
    const unknown = [...read].filter((code) => !REFUSAL_ERROR_CODES.has(code) && !raised.has(code)
      // A pattern's prefix (`AUTH_PROVIDER` for every provider failure) and the status a code becomes.
      && ![...REFUSAL_ERROR_CODES].some((known) => known.startsWith(`${code}_`)) && !/^HTTP_\d*$/.test(code));
    expect(unknown).toEqual([]);
  });

  it("knows every code the web app's own server answers with", () => {
    const worker = readFileSync(path.join(src, "../../web/worker.mjs"), "utf8");
    const codes = [...worker.matchAll(/error: "([A-Z][A-Z0-9_]+)"/g)].map((match) => match[1]);
    expect(codes.length).toBeGreaterThan(3);
    for (const code of codes) expect(REFUSAL_ERROR_CODES.has(code), code).toBe(true);
  });
});
