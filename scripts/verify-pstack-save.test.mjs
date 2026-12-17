import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { expectedMismatch, verifyStage } from "./verify-pstack-save.mjs";

test("pstack docs and license match the selected cursor/plugins 21fd23b1 git blobs (offline)", () => {
  const blobs = {
    "pstack-LICENSE": "6b5400237fdf6545be0b8fae370d6f2fcff8fb25",
    "principle-prove-it-works/SKILL.md": "1c293b3c3ad0f7cb021858b17e7588d30a0a1acb",
    "principle-test-behavior-not-implementation/SKILL.md": "094b9427aa64294afd64d83e9495a5ee303631e0",
    "benchmark-checklist/SKILL.md": "88546fa684c003625a13d61b975ced97b8fcb90e",
  };
  for (const [name, blob] of Object.entries(blobs)) {
    const source = readFileSync(new URL("../.agents/skills/" + name, import.meta.url), "utf8").replaceAll("\r\n", "\n");
    assert.equal(createHash("sha1").update("blob " + Buffer.byteLength(source) + "\0" + source).digest("hex"), blob, name);
  }
});

const expected = { title: "題名", body: "本文" };
const initial = {
  saved: {
    fileId: "a", documentFileId: "a", docId: "d", documentId: "d", revision: 3, title: "題名",
    blocks: [{ type: "paragraph", text: ["本", "文"] }], navigation: "navigate",
  },
  ui: { visible: true, count: 1, texts: ["本文\n"] },
};

test("reload must preserve intent, stored identity and revision even when UI and storage agree on wrong data", () => {
  verifyStage(initial, expected);
  const current = { saved: { ...initial.saved, navigation: "reload" }, ui: initial.ui };
  verifyStage(current, expected, initial);
  for (const delta of [
    { fileId: "b", documentFileId: "b" }, { documentId: "other" }, { revision: 4 }, { title: "other" },
    { blocks: [] }, { blocks: [{ type: "paragraph", text: ["本文本文"] }] }, { navigation: "navigate" },
  ]) {
    assert.throws(() => verifyStage({ ...current, saved: { ...current.saved, ...delta } }, expected, initial));
  }
  assert.throws(() => verifyStage({ ...current, ui: { ...current.ui, texts: ["題名"] } }, expected, initial));
  assert.throws(() => verifyStage({
    saved: { ...current.saved, blocks: [{ type: "paragraph", text: ["旧版"] }] },
    ui: { ...current.ui, texts: ["旧版"] },
  }, expected, initial));
});

test("negative control requires the intended editor mismatch, not a failed command or missing element", () => {
  const stderr = "Locator: locator('.page-flow .ProseMirror').first()\nExpected substring: \"題名\"\nReceived string:    \"本文\"\n";
  assert.ok(expectedMismatch({ code: 1, stderr }, expected));
  assert.ok(!expectedMismatch({ code: 0, stderr }, expected));
  for (const wrong of [
    "Run not ready", "element(s) not found", stderr.replace("本文", "別"), stderr.replace("題名", "別"),
    stderr.replace(".page-flow .ProseMirror", ".title"), stderr.split("Received")[0] + "Error: element(s) not found",
  ]) assert.ok(!expectedMismatch({ code: 1, stderr: wrong }, expected));
});
