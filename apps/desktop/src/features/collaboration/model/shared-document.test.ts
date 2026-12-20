import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { SharedDocument } from "./shared-document";
import {
  decodeSyncMessage,
  syncStepOne,
  syncStepTwo,
  syncUpdate,
} from "./protocol";
import type { ObjectValue } from "./value";

function initial(): ObjectValue {
  return {
    version: "2.0",
    docId: "doc-1",
    metadata: { title: "教材" },
    content: [
      {
        id: "p1",
        type: "paragraph",
        children: [{ type: "text", text: "日本語の問題" }],
      },
      {
        id: "p2",
        type: "paragraph",
        children: [{ type: "text", text: "解説" }],
      },
    ],
    pageLayout: {
      overlay: {
        overlaySnapshot: {
          shapes: [
            {
              id: "shape1",
              type: "geo",
              x: 0,
              y: 0,
              rotation: 0,
              props: { color: "black", w: 100, h: 100 },
            },
          ],
          assets: {},
        },
      },
    },
  };
}
function replicas() {
  const a = new SharedDocument();
  a.initialize(initial(), { sharedDocumentId: "shared-1", epoch: 1 });
  return [a, new SharedDocument(a.snapshot())] as const;
}
function edit(
  doc: SharedDocument,
  change: (value: ReturnType<typeof initial>) => void,
) {
  const before = doc.project();
  const after = structuredClone(before);
  change(after);
  doc.change(before, after);
}
function paragraph(doc: ObjectValue, index = 0): ObjectValue {
  return (doc.content as ObjectValue[])[index];
}
function setText(doc: ObjectValue, text: string, index = 0) {
  paragraph(doc, index).children = [{ type: "text", text }];
}
function shapes(doc: ObjectValue): ObjectValue[] {
  return (
    ((doc.pageLayout as ObjectValue).overlay as ObjectValue)
      .overlaySnapshot as ObjectValue
  ).shapes as ObjectValue[];
}
function merge(a: SharedDocument, b: SharedDocument) {
  const first = a.snapshot(),
    second = b.snapshot();
  a.applyUpdate(second);
  b.applyUpdate(first);
  a.applyUpdate(second);
  b.applyUpdate(first);
  expect(a.project()).toEqual(b.project());
}

describe("shared document CRDT", () => {
  it("syncs comment recipient identities, preserves them on reply, and removes them on edit", () => {
    const [a, b] = replicas();
    const body: ObjectValue[] = [{ type: "text", text: "@共同編集者", mentionUserId: "recipient" }, { type: "text", text: " 確認をお願いします" }];
    edit(a, (value) => {
      value.comments = [{ id: "thread", anchor: { type: "block", blockId: "p1" }, messages: [{ id: "message", body }] }];
    });
    merge(a, b);
    const messages = (value: ObjectValue) => (value.comments as ObjectValue[])[0].messages as ObjectValue[];
    edit(b, (value) => { messages(value).push({ id: "reply", body: [{ type: "text", text: "確認しました" }] }); });
    edit(a, (value) => { setText(value, "更新した本文"); });
    merge(a, b);
    const reloaded = new SharedDocument(b.snapshot());
    expect(messages(reloaded.project())[0].body).toEqual(body);
    expect(messages(reloaded.project())).toHaveLength(2);
    edit(reloaded, (value) => { messages(value)[0].body = [{ type: "text", text: "宛先なし" }]; });
    merge(a, reloaded);
    expect(messages(new SharedDocument(a.snapshot()).project())[0].body).toEqual([{ type: "text", text: "宛先なし" }]);
  });
  it("merges table-cell text, problem solution, graph labels, and page settings independently after reload", () => {
    const value = initial();
    (value.content as ObjectValue[]).push({
      id: "problem1",
      type: "problem",
      prompt: [],
      solution: [
        {
          id: "solution1",
          type: "paragraph",
          children: [{ type: "text", text: "解説" }],
        },
      ],
    });
    shapes(value).push({
      id: "table1",
      type: "tableShape",
      x: 0,
      y: 0,
      props: {
        table: {
          cells: [
            {
              id: "cell1",
              rowId: "row1",
              columnId: "col1",
              content: [
                {
                  id: "cellP1",
                  type: "paragraph",
                  children: [{ type: "text", text: "cell" }],
                },
              ],
            },
          ],
        },
      },
    });
    shapes(value).push({
      id: "graph1",
      type: "graph2dShape",
      x: 10,
      y: 20,
      props: {
        labels: [{ id: "label1", text: "A" }],
        expressions: [{ id: "expr1", tex: "x^2" }],
      },
    });
    const a = new SharedDocument();
    a.initialize(value, { sharedDocumentId: "all-kinds", epoch: 1 });
    const b = new SharedDocument(a.snapshot());
    const cell = (doc: ObjectValue) =>
      (
        (
          ((shapes(doc)[1].props as ObjectValue).table as ObjectValue)
            .cells as ObjectValue[]
        )[0].content as ObjectValue[]
      )[0];
    edit(a, (doc) => {
      cell(doc).children = [{ type: "text", text: "Acell" }];
      (doc.pageLayout as ObjectValue).columns = 2;
    });
    edit(b, (doc) => {
      cell(doc).children = [{ type: "text", text: "cellB" }];
      (
        (doc.content as ObjectValue[])[2].solution as ObjectValue[]
      )[0].children = [{ type: "text", text: "新しい解説" }];
      ((shapes(doc)[2].props as ObjectValue).labels as ObjectValue[])[0].text =
        "B";
    });
    merge(a, b);
    const restored = new SharedDocument(a.snapshot()).project();
    expect(cell(restored).children).toEqual([{ type: "text", text: "AcellB" }]);
    expect((restored.pageLayout as ObjectValue).columns).toBe(2);
    expect(JSON.stringify(restored)).toContain("新しい解説");
    expect(
      ((shapes(restored)[2].props as ObjectValue).labels as ObjectValue[])[0]
        .text,
    ).toBe("B");
  });
  it("keeps resize dimensions together with position when transforms compete", () => {
    const [a, b] = replicas();
    edit(a, (doc) => {
      shapes(doc)[0].x = 100;
      (shapes(doc)[0].props as ObjectValue).w = 200;
    });
    edit(b, (doc) => {
      shapes(doc)[0].x = 20;
      (shapes(doc)[0].props as ObjectValue).w = 80;
    });
    merge(a, b);
    const shape = shapes(a.project())[0];
    expect([
      [100, 200],
      [20, 80],
    ]).toContainEqual([shape.x, (shape.props as ObjectValue).w]);
  });
  it("resolves edits of the same formula as one whole expression, without duplicate math ids", () => {
    const [a, b] = replicas();
    edit(a, (value) => {
      paragraph(value).children = [
        { type: "mathInline", id: "m1", tex: "x^2" },
      ];
    });
    merge(a, b);
    edit(a, (value) => {
      (paragraph(value).children as ObjectValue[])[0].tex = "x^3";
    });
    edit(b, (value) => {
      (paragraph(value).children as ObjectValue[])[0].tex = "\\\\frac{1}{x}";
    });
    merge(a, b);
    const nodes = paragraph(a.project()).children as ObjectValue[];
    expect(nodes).toHaveLength(1);
    expect(["x^3", "\\\\frac{1}{x}"]).toContain(nodes[0].tex);
    expect(new SharedDocument(a.snapshot()).project()).toEqual(a.project());
  });
  it("keeps range comments attached through remote insertion and reload", () => {
    const [a, b] = replicas();
    edit(a, (value) => {
      value.comments = [
        {
          id: "comment1",
          anchor: {
            type: "textRange",
            start: { blockId: "p1", offset: 1 },
            end: { blockId: "p1", offset: 3 },
            quote: "本語",
          },
          messages: [],
        },
      ];
    });
    merge(a, b);
    edit(b, (value) => setText(value, "追加日本語の問題"));
    merge(a, b);
    const comments = new SharedDocument(a.snapshot()).project()
      .comments as ObjectValue[];
    expect((comments[0].anchor as ObjectValue).start).toEqual({
      blockId: "p1",
      offset: 3,
    });
    expect((comments[0].anchor as ObjectValue).end).toEqual({
      blockId: "p1",
      offset: 5,
    });
  });
  it("keeps a range comment on its characters when lines are added before it and text just before it", () => {
    const [a, b] = replicas();
    const anchorOf = (doc: typeof a) => (doc.project().comments as ObjectValue[])[0].anchor as ObjectValue;
    const marked = (doc: typeof a) => {
      // An offset counts the characters, not the line breaks, as the editor's mark does.
      const text = String(((paragraph(doc.project()).children as ObjectValue[])[0]).text).replaceAll("\n", "");
      const { start, end } = anchorOf(doc) as { start: { offset: number }; end: { offset: number } };
      return text.slice(start.offset, end.offset);
    };
    edit(a, (value) => setText(value, "一行目\n二行目\n三行目"));
    edit(a, (value) => {
      value.comments = [{
        id: "comment1",
        anchor: { type: "textRange", start: { blockId: "p1", offset: 6 }, end: { blockId: "p1", offset: 9 }, quote: "三行目" },
        messages: [],
      }];
    });
    merge(a, b);
    expect(marked(b)).toBe("三行目");
    edit(b, (value) => setText(value, "追加\n\n一行目\n二行目\n三行目"));
    merge(a, b);
    expect(marked(a)).toBe("三行目");
    edit(b, (value) => setText(value, "追加\n\n一行目\n二行目です\n三行目"));
    merge(a, b);
    expect(marked(a)).toBe("三行目");
    expect(new SharedDocument(a.snapshot()).project()).toEqual(a.project());
  });
  it("has one initialized text fragment even when both users begin in an empty paragraph", () => {
    const a = new SharedDocument();
    const value = initial();
    (value.content as ObjectValue[])[0].children = [];
    a.initialize(value, { sharedDocumentId: "empty", epoch: 1 });
    const b = new SharedDocument(a.snapshot());
    edit(a, (doc) => setText(doc, "A"));
    edit(b, (doc) => setText(doc, "B"));
    merge(a, b);
    const text = (
      (a.project().content as ObjectValue[])[0].children as ObjectValue[]
    )
      .map((node) => node.text)
      .join("");
    expect([...text].sort().join("")).toBe("AB");
  });
  it("resolves cycles from concurrent nested moves with the same existing ids", () => {
    const value = initial();
    value.content = [
      { id: "a", type: "boxBlock", content: [] },
      { id: "b", type: "boxBlock", content: [] },
    ];
    const a = new SharedDocument();
    a.initialize(value, { sharedDocumentId: "tree", epoch: 1 });
    const b = new SharedDocument(a.snapshot());
    edit(a, (doc) => {
      const [first, second] = doc.content as ObjectValue[];
      second.content = [first];
      doc.content = [second];
    });
    edit(b, (doc) => {
      const [first, second] = doc.content as ObjectValue[];
      first.content = [second];
      doc.content = [first];
    });
    merge(a, b);
    const json = JSON.stringify(a.project());
    expect(json.match(/"id":"a"/g)).toHaveLength(1);
    expect(json.match(/"id":"b"/g)).toHaveLength(1);
  });
  it("roundtrips SigmaDoc and initializes once", () => {
    const [a] = replicas();
    expect(a.project()).toEqual(initial());
    expect(() =>
      a.initialize(initial(), { sharedDocumentId: "other", epoch: 1 }),
    ).toThrow("ALREADY_INITIALIZED");
    expect(new SharedDocument(a.snapshot()).project()).toEqual(initial());
    expect(a.getRichFragment("p1", "children")).toBeInstanceOf(Y.XmlFragment);
  });
  it("converges same-paragraph insertions with duplicate and reordered delivery", () => {
    const [a, b] = replicas();
    edit(a, (value) => setText(value, "新しい日本語の問題"));
    edit(b, (value) => setText(value, "日本語の問題です"));
    merge(a, b);
    expect(paragraph(a.project()).children).toEqual([
      { type: "text", text: "新しい日本語の問題です" },
    ]);
  });
  // Issue #249: an AI approval that changes two distant places of a paragraph replaced everything
  // between them, so text someone typed there concurrently (and comment anchors in it) moved.
  it("changes only the edited places of a paragraph, keeping the text between them", () => {
    const [a, b] = replicas();
    edit(a, (value) => setText(value, "一二三四五六七八九十"));
    merge(a, b);
    edit(a, (value) => setText(value, "【AI】一二三四五六七八九十【AI】"));
    edit(b, (value) => setText(value, "一二三四五【人】六七八九十"));
    merge(a, b);
    expect(paragraph(a.project()).children).toEqual([
      { type: "text", text: "【AI】一二三四五【人】六七八九十【AI】" },
    ]);
  });
  it("keeps a comment between two edited places on the characters it was on", () => {
    const [a, b] = replicas();
    edit(a, (value) => {
      setText(value, "一二三四五六七八九十");
      value.comments = [{
        id: "comment1",
        anchor: { type: "textRange", start: { blockId: "p1", offset: 4 }, end: { blockId: "p1", offset: 6 }, quote: "五六" },
        messages: [],
      }];
    });
    merge(a, b);
    edit(a, (value) => setText(value, "壱二三四五六七八九拾"));
    merge(a, b);
    const anchor = ((new SharedDocument(a.snapshot()).project().comments as ObjectValue[])[0].anchor as ObjectValue);
    expect(anchor.start).toEqual({ blockId: "p1", offset: 4 });
    expect(anchor.end).toEqual({ blockId: "p1", offset: 6 });
  });
  it("converges on concurrent stroke choices and retains unrelated style changes", () => {
    const [a, b] = replicas();
    edit(a, value => Object.assign(shapes(value)[0].props as ObjectValue, { color: "red", dash: "dashed", roughness: 1 }));
    edit(b, value => Object.assign(shapes(value)[0].props as ObjectValue, { color: "blue", size: "l", roughness: 2, radius: 12 }));
    merge(a, b);
    const props = shapes(a.project())[0].props as ObjectValue;
    expect(props).toEqual(shapes(b.project())[0].props);
    expect(props).toMatchObject({ dash: "dashed", size: "l", radius: 12 });
    expect([1, 2]).toContain(props.roughness);
    expect(["red", "blue"]).toContain(props.color);
  });
  it("retains concurrent independent shape attributes and atomic position pairs", () => {
    const [a, b] = replicas();
    edit(a, (value) => {
      (shapes(value)[0].props as ObjectValue).color = "red";
    });
    edit(b, (value) => {
      shapes(value)[0].x = 10;
      shapes(value)[0].y = 20;
    });
    merge(a, b);
    expect(shapes(a.project())[0]).toMatchObject({
      x: 10,
      y: 20,
      props: { color: "red" },
    });
    edit(a, (value) => {
      shapes(value)[0].x = 30;
      shapes(value)[0].y = 40;
    });
    edit(b, (value) => {
      shapes(value)[0].x = 50;
      shapes(value)[0].y = 60;
    });
    merge(a, b);
    const shape = shapes(a.project())[0];
    expect([
      [30, 40],
      [50, 60],
    ]).toContainEqual([shape.x, shape.y]);
  });
  it("does not resurrect deleted entities when delayed edits arrive", () => {
    const [a, b] = replicas();
    edit(a, (value) => {
      (value.content as ObjectValue[]).shift();
    });
    edit(b, (value) => setText(value, "遅れて届く修正"));
    merge(a, b);
    expect(
      (a.project().content as ObjectValue[]).map((node) => node.id),
    ).toEqual(["p2"]);
  });
  it("resolves concurrent moves to one placement per ID", () => {
    const [a, b] = replicas();
    edit(a, (value) => {
      (value.content as ObjectValue[]).reverse();
    });
    edit(b, (value) => {
      (value.content as ObjectValue[]).push({
        id: "p3",
        type: "paragraph",
        children: [{ type: "text", text: "追加" }],
      });
    });
    merge(a, b);
    const ids = (a.project().content as ObjectValue[]).map((node) => node.id);
    expect(new Set(ids).size).toBe(3);
    expect(ids.sort()).toEqual(["p1", "p2", "p3"]);
  });
  it("preserves unicode, formatting, and atomic inline formulas", () => {
    const [a, b] = replicas();
    edit(a, (value) => {
      paragraph(value).children = [
        { type: "text", text: "😀問題", bold: true },
        { type: "mathInline", id: "m1", tex: "x^2" },
      ];
    });
    b.applyUpdate(a.snapshot());
    const before = a.project();
    edit(a, (value) => {
      (paragraph(value).children as ObjectValue[])[0].bold = false;
    });
    edit(b, (value) => {
      (paragraph(value).children as ObjectValue[])[1].tex = "x^3";
    });
    merge(a, b);
    expect(paragraph(a.project()).children).toEqual([
      { type: "text", text: "😀問題", bold: false },
      { type: "mathInline", id: "m1", tex: "x^3" },
    ]);
    expect(paragraph(before).children).not.toEqual(
      paragraph(a.project()).children,
    );
  });
  it("undoes only local edits while retaining received edits", () => {
    const [a, b] = replicas();
    const history = a.createUndoManager();
    edit(a, (value) => setText(value, "日本語の問題A"));
    edit(b, (value) => setText(value, "B日本語の問題"));
    merge(a, b);
    history.undo();
    merge(a, b);
    expect(paragraph(a.project()).children).toEqual([
      { type: "text", text: "B日本語の問題" },
    ]);
  });
  it("does not leave a key without a value when an edit made together with another writer's is undone", () => {
    const [a, b] = replicas();
    const histories = [a, b].map((doc) => doc.createUndoManager());
    const setTitle = (doc: SharedDocument, title: string) => edit(doc, (value) => { value.metadata = { title }; });
    setTitle(a, "A");
    setTitle(b, "B");
    merge(a, b);
    // Which of the two stays is up to Yjs. Only its writer has something to undo.
    const kept = a.title();
    histories.forEach((history) => history.undo());
    merge(a, b);
    expect(a.title()).toBe(kept);

    const [doc, history] = kept === "A" ? [a, histories[0]] : [b, histories[1]];
    history.stopCapturing();
    setTitle(doc, "C");
    history.undo();
    expect(doc.title()).toBe(kept);
    history.redo();
    expect(doc.title()).toBe("C");
  });
  it("does not leave a key without a value when the edit being undone was put back by an earlier undo", () => {
    const [a, b] = replicas();
    const histories = [a, b].map((doc) => doc.createUndoManager());
    const setTitle = (doc: SharedDocument, title: string) => edit(doc, (value) => { value.metadata = { title }; });
    setTitle(a, "A");
    setTitle(b, "B");
    merge(a, b);
    const kept = a.title();
    const [doc, history] = kept === "A" ? [a, histories[0]] : [b, histories[1]];
    history.stopCapturing();
    setTitle(doc, "C");
    for (const expected of [kept, kept]) {
      history.undo();
      expect(doc.title()).toBe(expected);
    }
    history.redo();
    expect(doc.title()).toBe("C");
  });
  describe("one undo or redo, when the value it would take back has to stay", () => {
    const FIELDS = {
      "the title": { set: (value: ObjectValue, next: string) => { value.metadata = { title: next }; }, of: (value: ObjectValue) => (value.metadata as ObjectValue).title },
      "a shape's colour": { set: (value: ObjectValue, next: string) => { (shapes(value)[0].props as ObjectValue).color = next; }, of: (value: ObjectValue) => (shapes(value)[0].props as ObjectValue).color },
      "a shape's place": { set: (value: ObjectValue, next: string) => { shapes(value)[0].x = next.length; }, of: (value: ObjectValue) => shapes(value)[0].x },
    };
    type Field = keyof typeof FIELDS;
    const fields = Object.keys(FIELDS) as Field[];
    const body = (doc: SharedDocument) => (paragraph(doc.project(), 1).children as ObjectValue[])[0].text;
    /** `self`'s value is the one that stays when both give a key one at the same time. */
    function pair() {
      const [other, self] = [...replicas()].sort((a, b) => a.doc.clientID - b.doc.clientID);
      const history = self.createUndoManager();
      /** One step of `self`. */
      const step = (change: (value: ObjectValue) => void) => { history.stopCapturing(); edit(self, change); };
      const steps = () => [history.undoStack.length, history.redoStack.length];
      return { other, self, history, step, steps };
    }

    it.each(fields)("leaves the step before it alone: %s", (name) => {
      const { other, self, history, step, steps } = pair();
      const { set, of } = FIELDS[name];
      edit(other, (value) => setText(value, "相手の本文"));
      step((value) => setText(value, "自分の本文", 1));
      step((value) => set(value, "自分"));
      edit(other, (value) => set(value, "相手の値"));
      merge(other, self);
      const before = self.project();
      const kept = of(before);

      expect(history.undo()).toBeNull();
      expect(self.project()).toEqual(before);
      expect(steps()).toEqual([1, 0]);

      history.undo();
      expect([body(self), of(self.project()), steps()]).toEqual(["解説", kept, [0, 1]]);
      history.redo();
      expect([body(self), of(self.project()), steps()]).toEqual(["自分の本文", kept, [1, 0]]);
      merge(other, self);
      expect(paragraph(self.project()).children).toEqual([{ type: "text", text: "相手の本文" }]);
    });

    it.each(fields)("leaves the step after it alone when redone: %s", (name) => {
      const { other, self, history, step, steps } = pair();
      const { set, of } = FIELDS[name];
      step((value) => set(value, "自分"));
      step((value) => setText(value, "自分の本文", 1));
      merge(other, self);
      history.undo();
      history.undo();
      // Undone here, and given another value there, at the same time.
      edit(other, (value) => set(value, "相手の値"));
      merge(other, self);
      const before = self.project();
      expect([body(self), steps()]).toEqual(["解説", [0, 2]]);

      expect(history.redo()).toBeNull();
      expect(self.project()).toEqual(before);
      expect(steps()).toEqual([0, 1]);

      history.redo();
      expect([body(self), of(self.project()), steps()]).toEqual(["自分の本文", of(before), [1, 0]]);
      merge(other, self);
    });

    it("stops at each of several such steps in a row", () => {
      const { other, self, history, step, steps } = pair();
      step((value) => setText(value, "自分の本文", 1));
      for (const name of fields) {
        step((value) => FIELDS[name].set(value, "自分"));
        edit(other, (value) => FIELDS[name].set(value, "相手の値"));
      }
      merge(other, self);
      const before = self.project();
      for (let left = fields.length; left > 0; left--) {
        expect(steps()).toEqual([left + 1, 0]);
        history.undo();
        expect(self.project()).toEqual(before);
      }
      history.undo();
      expect([body(self), steps()]).toEqual(["解説", [0, 1]]);
      // Nothing is left to take back.
      history.undo();
      expect([body(self), steps()]).toEqual(["解説", [0, 1]]);
      history.redo();
      expect(self.project()).toEqual(before);
      merge(other, self);
    });

    it("takes back the rest of the step, and only that step", () => {
      const { other, self, history, step, steps } = pair();
      step((value) => { (shapes(value)[0].props as ObjectValue).h = 70; });
      step((value) => { value.metadata = { title: "自分" }; setText(value, "自分の本文", 1); });
      edit(other, (value) => { value.metadata = { title: "相手" }; });
      merge(other, self);
      history.undo();
      expect([self.title(), body(self), (shapes(self.project())[0].props as ObjectValue).h, steps()]).toEqual(["自分", "解説", 70, [1, 1]]);
      history.redo();
      expect([self.title(), body(self), steps()]).toEqual(["自分", "自分の本文", [2, 0]]);
      merge(other, self);
    });
  });
  it("rejects an invalid update without poisoning the authoritative replica", () => {
    const [a, b] = replicas();
    b.doc.getMap("header").set("epoch", 99);
    expect(() => a.prepareUpdate(b.snapshot(), () => {})).toThrow(
      "DOCUMENT_IDENTITY_CHANGED",
    );
    expect(a.identity().epoch).toBe(1);
    expect(a.project()).toEqual(initial());
  });
  it("uses the standard Yjs sync protocol", () => {
    const [a, b] = replicas();
    edit(a, (value) => setText(value, "更新"));
    const vector = decodeSyncMessage(syncStepOne(b.doc));
    expect(vector.kind).toBe("vector");
    const response = decodeSyncMessage(syncStepTwo(a.doc, vector.bytes));
    b.applyUpdate(response.bytes);
    expect(b.project()).toEqual(a.project());
    expect(decodeSyncMessage(syncUpdate(response.bytes)).bytes).toEqual(
      response.bytes,
    );
  });
});

/**
 * A page with no shapes has no `pageLayout.overlay` yet. Two replicas that add the first shape at
 * once each create it; one map is kept, and the shapes listed in the other were no longer shown,
 * although their content and placement stayed in the document (MISS.md R34).
 */
describe("lists whose container two replicas created at once", () => {
  function blankPage(): ObjectValue {
    return { ...initial(), pageLayout: {} };
  }
  /**
   * Applies the repair `doc` offers after its write, as a device does once the server takes it (it
   * comes back as the server's update). Returns it.
   */
  function accepted(doc: SharedDocument): Uint8Array | undefined {
    const repair = doc.offerRepair();
    if (repair) doc.applyUpdate(repair);
    return repair;
  }
  /** A device's write, then the repair it offers, taken by the server. */
  function deviceEdit(doc: SharedDocument, change: (value: ObjectValue) => void) {
    edit(doc, change);
    accepted(doc);
  }
  /** A device's undo or redo, then the repair it offers, taken by the server. */
  function step(doc: SharedDocument, manager: Y.UndoManager, direction: "undo" | "redo") {
    manager[direction]();
    accepted(doc);
  }
  function addShape(doc: SharedDocument, id: string, x: number) {
    edit(doc, (value) => {
      const layout = value.pageLayout as ObjectValue;
      layout.overlay ??= { overlaySnapshot: { shapes: [], assets: {} } };
      shapes(value).push({ id, type: "geo", x, y: 0, rotation: 0, props: { color: "black", w: 50, h: 50 } });
    });
  }
  const shapeIds = (doc: SharedDocument) => shapes(doc.project()).map((shape) => shape.id).sort();
  /** Both replicas add a shape to the blank page before seeing the other's. */
  function lostShape() {
    const a = new SharedDocument();
    a.initialize(blankPage(), { sharedDocumentId: "shared-1", epoch: 1 });
    const b = new SharedDocument(a.snapshot());
    addShape(a, "from_a", 10);
    addShape(b, "from_b", 200);
    merge(a, b);
    // The loss this repairs: one replica's shape is not shown.
    expect(shapeIds(a)).toHaveLength(1);
    return [a, b] as const;
  }

  it("shows the lost shape again from the next write, on both replicas", () => {
    const [a, b] = lostShape();
    deviceEdit(a, (value) => setText(value, "次の編集"));
    expect(shapeIds(a)).toEqual(["from_a", "from_b"]);
    expect(shapes(a.project()).find((shape) => shape.id === "from_b")).toMatchObject({ x: 200 });
    merge(a, b);
    expect(shapeIds(b)).toEqual(["from_a", "from_b"]);
  });

  it("shows each shape once when both replicas repair at the same time, and the server takes both", () => {
    const [a, b] = lostShape();
    const server = new SharedDocument(a.snapshot());
    const vector = server.vector();
    deviceEdit(a, (value) => setText(value, "Aの編集"));
    deviceEdit(b, (value) => setText(value, "Bの編集", 1));
    for (const update of [a.difference(vector), b.difference(vector)]) {
      server.prepareUpdate(update, () => {}).destroy();
      server.applyUpdate(update);
    }
    expect(shapeIds(server)).toEqual(["from_a", "from_b"]);
    merge(a, b);
    expect(shapeIds(a)).toEqual(["from_a", "from_b"]);
    expect(a.project()).toEqual(server.project());
  });

  it("repairs once: later writes and repeated merges change nothing more", () => {
    const [a, b] = lostShape();
    const repairs: Uint8Array[] = [];
    for (const text of ["1回目", "2回目", "3回目"]) {
      edit(a, (value) => setText(value, text));
      const repair = accepted(a);
      if (repair) repairs.push(repair);
      merge(a, b);
    }
    expect(repairs).toHaveLength(1);
    expect(shapeIds(a)).toEqual(["from_a", "from_b"]);
  });

  it("keeps the repair when the write that made it is undone", () => {
    const [a] = lostShape();
    const history = a.createUndoManager();
    deviceEdit(a, (value) => setText(value, "戻す編集"));
    step(a, history, "undo");
    expect(paragraph(a.project()).children).toEqual([{ type: "text", text: "日本語の問題" }]);
    expect(shapeIds(a)).toEqual(["from_a", "from_b"]);
  });

  it("brings back shapes a saved material already lost, on its next edit after opening", () => {
    const [a] = lostShape();
    const reopened = new SharedDocument(a.snapshot());
    expect(shapeIds(reopened)).toHaveLength(1);
    deviceEdit(reopened, (value) => setText(value, "開いて編集"));
    expect(shapeIds(reopened)).toEqual(["from_a", "from_b"]);
  });

  /**
   * As `lostShape`, with each replica's undo history: an edit of its own paragraph, then its first
   * shape, each a step of its own.
   */
  function lostShapeWithHistory() {
    const a = new SharedDocument();
    a.initialize(blankPage(), { sharedDocumentId: "shared-1", epoch: 1 });
    const b = new SharedDocument(a.snapshot());
    const history = new Map([a, b].map((doc) => [doc, doc.createUndoManager()] as const));
    deviceEdit(a, (value) => setText(value, "Aの本文", 0));
    deviceEdit(b, (value) => setText(value, "Bの本文", 1));
    history.forEach((manager) => manager.stopCapturing());
    addShape(a, "from_a", 10);
    addShape(b, "from_b", 200);
    history.forEach((manager) => manager.stopCapturing());
    merge(a, b);
    const [shown] = shapeIds(a);
    // `winner` made the figure layer that was kept; `loser`'s shape lost its place.
    const [winner, loser] = shown === "from_a" ? [a, b] : [b, a];
    return {
      winner, loser, kept: shown, lost: shown === "from_a" ? "from_b" : "from_a",
      /** The shape this replica inserted, and its own paragraph with the edit before it. */
      own: (doc: SharedDocument) => (doc === a ? "from_a" : "from_b"),
      body: (doc: SharedDocument) => (doc === a ? { index: 0, text: "Aの本文" } : { index: 1, text: "Bの本文" }),
      undo: (doc: SharedDocument) => step(doc, history.get(doc)!, "undo"),
      redo: (doc: SharedDocument) => step(doc, history.get(doc)!, "redo"),
    };
  }
  /** Sends what `from` has that `to` lacks through the server's check, as the server would. */
  function send(from: SharedDocument, to: SharedDocument) {
    const update = from.difference(to.vector());
    to.prepareUpdate(update, () => {}).destroy();
    to.applyUpdate(update);
  }

  it("keeps the other's shape when the replica whose figure layer was kept undoes its own first shape", () => {
    const { winner, loser, kept, lost, undo } = lostShapeWithHistory();
    deviceEdit(loser, (value) => setText(value, "置き直す編集"));
    merge(winner, loser);
    expect(shapeIds(winner)).toEqual(["from_a", "from_b"]);
    undo(winner);
    expect(shapeIds(winner)).toEqual([lost]);
    send(winner, loser);
    expect(shapeIds(loser)).toEqual([lost]);
    // The next edit leaves it where it is.
    deviceEdit(loser, (value) => setText(value, "次の編集"));
    merge(winner, loser);
    expect(shapeIds(winner)).toEqual([lost]);
    expect(shapeIds(winner)).not.toContain(kept);
  });

  it("puts the other's shape back before undoing, when nothing has repaired it yet", () => {
    const { winner, loser, lost, undo } = lostShapeWithHistory();
    undo(winner);
    expect(shapeIds(winner)).toEqual([lost]);
    send(winner, loser);
    expect(shapeIds(loser)).toEqual([lost]);
  });

  it("redoes the undone shape into the same figure layer", () => {
    const { winner, loser, undo, redo } = lostShapeWithHistory();
    deviceEdit(loser, (value) => setText(value, "置き直す編集"));
    merge(winner, loser);
    undo(winner);
    redo(winner);
    expect(shapeIds(winner)).toEqual(["from_a", "from_b"]);
    send(winner, loser);
    expect(shapeIds(loser)).toEqual(["from_a", "from_b"]);
  });

  it("retains the first shape's empty layer for unseen concurrent inserts", () => {
    const doc = new SharedDocument();
    doc.initialize(blankPage(), { sharedDocumentId: "shared-1", epoch: 1 });
    const before = doc.project();
    const history = doc.createUndoManager();
    addShape(doc, "only", 10);
    step(doc, history, "undo");
    // An empty list here may already have entries on another replica. Keep the very same Y.Array.
    expect(doc.project()).toEqual({ ...before, pageLayout: { overlay: { overlaySnapshot: { shapes: [], assets: {} } } } });
    expect(doc.doc.getMap("placements").has("only")).toBe(false);
    expect(doc.doc.getMap("entities").has("only")).toBe(false);
    // An ordinary undo marks nothing deleted: the same shape can come back as it was. The record
    // that this client repairs (MISS.md R34) is not part of the undone step.
    expect(doc.doc.getMap("deleted").toJSON()).toEqual({});
    expect(doc.doc.getMap("repairingClients").toJSON()).toEqual({ [String(doc.doc.clientID)]: 1 });
    step(doc, history, "redo");
    expect(shapeIds(doc)).toEqual(["only"]);
  });

  it.each(["body", "header", "footer"])("keeps only the %s layer's ancestors and allows explicit deletion", region => {
    const doc = new SharedDocument();
    const blank = blankPage();
    delete blank.pageLayout;
    doc.initialize(blank, { sharedDocumentId: "shared-1", epoch: 1 });
    const history = doc.createUndoManager();
    const empty = { overlaySnapshot: { version: 1, shapes: [], assets: {} } };
    const layout = (overlay: ObjectValue): ObjectValue => region === "body" ? { overlay } : { [region]: { overlay } };
    edit(doc, value => {
      value.pageLayout = { preset: "A3", ...layout({
        updatedAt: "now", overlaySnapshot: { version: 1, shapes: shapes(initial()), assets: {} },
      }) };
    });
    history.undo();
    expect(doc.project().pageLayout).toEqual(layout(empty));
    history.redo();
    expect(doc.project().pageLayout).toMatchObject({ preset: "A3" });
    history.stopCapturing();
    edit(doc, value => { value.pageLayout = { preset: "A4" }; });
    expect(doc.project().pageLayout).toEqual({ preset: "A4" });
    history.undo();
    expect(doc.project().pageLayout).toMatchObject({ preset: "A3", ...layout({ overlaySnapshot: { shapes: shapes(initial()) } }) });
    history.redo();
    expect(doc.project().pageLayout).toEqual({ preset: "A4" });
    doc.destroy();
  });

  const UNDO_CASES = (["winner", "loser"] as const).flatMap((side) =>
    (["before any repair", "after the other replica's edit repaired", "after its own edit repaired"] as const)
      .map((when) => [side, when] as const));

  it.each(UNDO_CASES)("undo and redo on the %s's side, %s, take back only its first shape and keep its edit before it", (side, when) => {
    const setup = lostShapeWithHistory();
    const self = side === "winner" ? setup.winner : setup.loser;
    const other = self === setup.winner ? setup.loser : setup.winner;
    const both = ["from_a", "from_b"];
    const ownBody = () => paragraph(self.project(), setup.body(self).index).children;
    const editBefore = [{ type: "text", text: setup.body(self).text }];
    if (when === "after the other replica's edit repaired") {
      deviceEdit(other, (value) => setText(value, "相手の次の編集", setup.body(other).index));
      send(other, self);
      expect(shapeIds(self)).toEqual(both);
    } else if (when === "after its own edit repaired") {
      deviceEdit(self, (value) => setText(value, "自分の次の編集", setup.body(self).index));
      send(self, other);
      expect(shapeIds(self)).toEqual(both);
      // The first undo takes back that edit, not the repair that came with it.
      setup.undo(self);
      expect(ownBody()).toEqual(editBefore);
      expect(shapeIds(self)).toEqual(both);
      send(self, other);
    }
    for (let round = 0; round < 2; round++) {
      setup.undo(self);
      expect(shapeIds(self)).toEqual([setup.own(other)]);
      expect(ownBody()).toEqual(editBefore);
      send(self, other);
      expect(other.project()).toEqual(self.project());
      setup.redo(self);
      expect(shapeIds(self)).toEqual(both);
      expect(ownBody()).toEqual(editBefore);
      send(self, other);
      expect(other.project()).toEqual(self.project());
    }
    // The other replica's next edit leaves both shapes as they are.
    deviceEdit(other, (value) => setText(value, "その後の編集", setup.body(other).index));
    send(other, self);
    expect(shapeIds(self)).toEqual(both);
    expect(self.project()).toEqual(other.project());
  });

  it.each(["undo first", "repair first"])("shows nothing missing when the other replica lists a shape again while its maker undoes it (server takes the %s)", (order) => {
    const { winner, loser, kept, body, undo } = lostShapeWithHistory();
    const server = new SharedDocument(winner.snapshot());
    const vector = server.vector();
    undo(loser);
    deviceEdit(winner, (value) => setText(value, "同時の編集", body(winner).index));
    const updates = [loser.difference(vector), winner.difference(vector)];
    if (order === "repair first") updates.reverse();
    for (const update of updates) {
      server.prepareUpdate(update, () => {}).destroy();
      server.applyUpdate(update);
    }
    expect(shapeIds(server)).toEqual([kept]);
    merge(winner, loser);
    expect(winner.project()).toEqual(server.project());
    expect(paragraph(winner.project(), body(loser).index).children).toEqual([{ type: "text", text: body(loser).text }]);
  });

  it("does not bring back a shape that was deleted", () => {
    const [a] = lostShape();
    const [shown] = shapeIds(a);
    deviceEdit(a, (value) => { shapes(value).splice(0, 1); });
    deviceEdit(a, (value) => setText(value, "消した後の編集"));
    expect(shapeIds(a)).not.toContain(shown);
    expect(shapeIds(a)).toHaveLength(1);
  });
});
