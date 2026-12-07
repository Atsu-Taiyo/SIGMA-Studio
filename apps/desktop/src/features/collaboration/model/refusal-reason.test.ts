import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { SigmaDocumentSchema } from "@/lib/sigma-doc-schema";
import { AiEditSessionDraftSchema } from "@/lib/ai/sigma-doc-edit-schema";
import {
  readRefusalReason,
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

describe("a refusal's reason as this app shows and logs it", () => {
  it("keeps the reasons the server writes, without their function names", () => {
    expect(readRefusalReason("custom@content.#.children")).toBe("custom@content.#.children");
    expect(readRefusalReason("invalid_union@content.#.type invalid_type@content.#.children.#.text"))
      .toBe("invalid_union@content.#.type invalid_type@content.#.children.#.text");
    expect(readRefusalReason("invalid_value@content.#.children.#.marks.#")).toBe("invalid_value@content.#.children.#.marks.#");
    expect(readRefusalReason("custom@*.#.*.*.* in validate < approve < fetch")).toBe("custom@*.#.*.*.*");
    expect(readRefusalReason("custom@")).toBe("custom@");
    expect(readRefusalReason("MISSING_PRECONDITION")).toBe("MISSING_PRECONDITION");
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
    const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? sources(path.join(dir, entry.name)) : /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path.join(dir, entry.name)] : []);
    const declared = new Set(sources(path.join(src, "lib")).concat(sources(path.join(src, "features/document")))
      .flatMap((file) => [...readFileSync(file, "utf8").matchAll(/class (\w+) extends \w*Error\b/g)].map((match) => match[1])));
    for (const name of REFUSAL_ERROR_NAMES)
      expect(name in globalThis || declared.has(name) || name === "ZodError", name).toBe(true);
  });
});
