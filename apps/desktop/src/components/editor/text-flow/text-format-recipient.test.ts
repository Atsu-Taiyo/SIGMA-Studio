import { afterEach, describe, expect, it } from "vitest";
import {
  chooseBlockForTextFormat,
  clearTextFormatTarget,
  holdCaretForTextFormat,
  holdsCaretForTextFormat,
  isBlockChosenForTextFormat,
  resolveTextFormatRecipient,
} from "./text-format-recipient";

const source = { editor: "source", focused: false, holdsCaret: false, replica: false, ownsSelectedBlock: true };
const replica = { editor: "replica", focused: true, holdsCaret: false, replica: true, ownsSelectedBlock: true };

describe("text format recipient", () => {
  it("prefers the focused replica and keeps that recipient after focus changes", () => {
    const event = new Event("format");
    expect(resolveTextFormatRecipient(event, [source, replica])).toBe("replica");
    expect(resolveTextFormatRecipient(event, [{ ...source, focused: true }, { ...replica, focused: false }])).toBe("replica");
  });
  it("uses only the source when a toolbar input owns focus", () => {
    expect(resolveTextFormatRecipient(new Event("format"), [{ ...replica, focused: false }, source])).toBe("source");
    expect(resolveTextFormatRecipient(new Event("format"), [{ ...replica, focused: false }])).toBeNull();
  });
  it("returns to the surface the caret was left in when a toolbar input owns focus", () => {
    const left = { ...replica, focused: false, holdsCaret: true };
    expect(resolveTextFormatRecipient(new Event("format"), [source, left])).toBe("replica");
    expect(resolveTextFormatRecipient(new Event("format"), [{ ...source, focused: true }, left])).toBe("source");
  });
  it("waits for an unregistered running-region editor's listener", () => {
    const event = new Event("format");
    expect(resolveTextFormatRecipient(event, [source], true)).toBeNull();
    expect(resolveTextFormatRecipient(event, [source, { ...source, editor: "header", focused: true }], true)).toBe("header");
    const blurred = new Event("format");
    expect(resolveTextFormatRecipient(blurred, [{ ...source, ownsSelectedBlock: false }])).toBeNull();
    expect(resolveTextFormatRecipient(blurred, [{ ...source, editor: "header" }])).toBe("header");
  });
  it("ignores unrelated unfocused surfaces and chooses afresh for the next command", () => {
    expect(resolveTextFormatRecipient(new Event("format"), [{ ...source, ownsSelectedBlock: false }])).toBeNull();
    expect(resolveTextFormatRecipient(new Event("format"), [source, replica])).toBe("replica");
    expect(resolveTextFormatRecipient(new Event("format"), [source, { ...replica, focused: false }])).toBe("source");
  });
});

describe("text format target while the focus is outside the text", () => {
  afterEach(clearTextFormatTarget);

  it("is the caret that was left last, until the text gets the focus back", () => {
    const body = {};
    const header = {};
    holdCaretForTextFormat(body);
    expect(holdsCaretForTextFormat(body)).toBe(true);
    holdCaretForTextFormat(header);
    expect(holdsCaretForTextFormat(body)).toBe(false);
    expect(holdsCaretForTextFormat(header)).toBe(true);
    clearTextFormatTarget();
    expect(holdsCaretForTextFormat(header)).toBe(false);
  });

  it("is the whole block once it was chosen by its handle", () => {
    const body = {};
    holdCaretForTextFormat(body);
    chooseBlockForTextFormat("chosen");
    expect(holdsCaretForTextFormat(body)).toBe(false);
    expect(isBlockChosenForTextFormat("chosen")).toBe(true);
    expect(isBlockChosenForTextFormat("other")).toBe(false);
    expect(isBlockChosenForTextFormat(null)).toBe(false);
    holdCaretForTextFormat(body);
    expect(isBlockChosenForTextFormat("chosen")).toBe(false);
  });
});
