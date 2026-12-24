import { getSchema } from "@tiptap/core";
import { DEFAULT_MATH_RENDER_ENVIRONMENT } from "@/lib/math-environment";
import { Window } from "happy-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InlineMathNodeView, requestInlineMathEdit } from "@/components/tiptap/inline-math-extension";
import { createRichTextEngineExtensions } from "@/components/tiptap/rich-text-engine";
import { renderMathHtml } from "@/features/rendering/adapters";

/**
 * 数式ノードの表示は素の DOM。**打鍵で作り直された文書でも、tex が同じなら DOM を触らない**のが
 * この WI の肝なので、そこを固定する (React ノードビューだった頃は全数式が毎回調停されていた)。
 */
const windowRef = new Window();
const schema = getSchema(createRichTextEngineExtensions({ enableMathDelimiters: true }));

beforeEach(() => {
  (globalThis as { document?: unknown }).document = windowRef.document;
  (globalThis as { window?: unknown }).window = windowRef;
  // `CustomEvent` も happy-dom のものに揃える (グローバルのままだと dispatchEvent が受け取らない)。
  (globalThis as { CustomEvent?: unknown }).CustomEvent = windowRef.CustomEvent;
});

afterEach(() => {
  delete (globalThis as { document?: unknown }).document;
  delete (globalThis as { window?: unknown }).window;
  delete (globalThis as { CustomEvent?: unknown }).CustomEvent;
});

function mathNode(tex: string, id = "m1") {
  return schema.nodes.mathInline.create({ id, tex });
}

function createNodeView(tex: string, id = "m1") {
  const node = mathNode(tex, id);
  // 選択の通知はブロック id を文書から引くので、本物の doc を持たせる。
  const doc = schema.nodes.doc.create(null, [
    schema.nodes.paragraph.create({ sigmaDocId: "p1" }, [node]),
  ]);
  const surface = { dom: document.createElement("div"), focus: () => undefined };
  const editor = { isDestroyed: false, state: { doc }, view: surface } as never;
  const view = new InlineMathNodeView(
    { decorations: [], editor, getPos: () => 1, node },
    { mathEnvironment: TEST_MATH_ENVIRONMENT },
  );
  return { node, view, editor };
}

/** 根 (`view.dom`) は折り返し用の `inline-math-glue`。状態と属性はその中の外枠に出る。 */
function frameOf(view: InlineMathNodeView): HTMLElement {
  return view.dom.firstElementChild as HTMLElement;
}

/** 既定の描画環境。ここは DOM の形を見るテストなので前文マクロは持たせない。 */
const TEST_MATH_ENVIRONMENT = DEFAULT_MATH_RENDER_ENVIRONMENT;

describe("InlineMathNodeView", () => {
  it("exposes canonical selected math without changing the editing cursor coordinates", () => {
    const { view } = createNodeView("x");
    let selection: { tex: string; cursor: number; getCanonicalTex?: (tex?: string) => string } | undefined;
    const listener = (event: Event) => { selection = (event as CustomEvent).detail; };
    windowRef.addEventListener("sigma-studio:select-inline-math", listener as never);
    try {
      view.update(mathNode("x").mark([schema.marks.bold.create()]), []);
      view.selectNode();
      expect(selection).toMatchObject({ tex: "x", cursor: 1 });
      expect(selection?.getCanonicalTex?.()).toBe(String.raw`\boldsymbol{x}`);
      expect(selection?.getCanonicalTex?.("new+1")).toBe(String.raw`\boldsymbol{new+1}`);
      const readCanonical = selection?.getCanonicalTex;
      view.update(mathNode("y").mark([schema.marks.italic.create()]), []);
      expect(readCanonical?.()).toBe(String.raw`\mathit{y}`);
      expect(readCanonical?.("new+2")).toBe(String.raw`\mathit{new+2}`);
    } finally {
      windowRef.removeEventListener("sigma-studio:select-inline-math", listener as never);
      view.destroy();
    }
  });
  it.each(["bold", "italic"])("keeps an uncommitted draft across a %s-only update", (mark) => {
    const { view } = createNodeView("x^2");
    const editing = view as unknown as { editing: boolean; editingTex: string | null; renderEditingField: () => void };
    const render = vi.spyOn(editing, "renderEditingField").mockImplementation(() => {});
    editing.editing = true;
    editing.editingTex = "x^3+1";
    view.selectNode();
    let selectedTex: string | undefined;
    const listener = (event: Event) => { selectedTex = (event as CustomEvent).detail.tex; };
    windowRef.addEventListener("sigma-studio:select-inline-math", listener as never);
    try {
      view.update(mathNode("x^2").mark([schema.marks[mark].create()]), []);
      expect(editing.editingTex).toBe("x^3+1");
      expect(selectedTex).toBe("x^3+1");
      expect(render).toHaveBeenCalledOnce();
      view.update(mathNode("y^2").mark([schema.marks[mark].create()]), []);
      expect(editing.editingTex).toBe("y^2");
    } finally {
      windowRef.removeEventListener("sigma-studio:select-inline-math", listener as never);
      render.mockRestore();
      editing.editing = false;
      view.destroy();
    }
  });
  it.each(["bold", "italic"])("keeps %s in the static layout box on each input", (mark) => {
    const { view } = createNodeView("x");
    view.update(mathNode("x").mark([schema.marks[mark].create()]), []);
    const input = view as unknown as { handleEditingInput: (tex: string, cursor: number) => void };
    input.handleEditingInput("y+1", 3);
    const canonical = mark === "bold" ? String.raw`\boldsymbol{y+1}` : String.raw`\mathit{y+1}`;
    expect(frameOf(view).firstElementChild?.innerHTML).toBe(renderMathHtml(canonical, TEST_MATH_ENVIRONMENT));
    view.destroy();
  });
  it("builds the shared static math DOM", () => {
    const { view } = createNodeView("x^2");

    expect(view.dom.className).toBe("inline-math-glue");
    expect(view.dom.contentEditable).toBe("false");
    expect(view.dom.childElementCount).toBe(1);
    expect(frameOf(view).className).toBe("inline-math-node");
    expect(frameOf(view).getAttribute("data-sigma-doc-math-inline")).toBe("");
    expect(frameOf(view).getAttribute("data-id")).toBe("m1");
    expect(frameOf(view).getAttribute("data-tex")).toBe("x^2");
    expect(frameOf(view).getAttribute("title")).toBe("x^2");
    expect(frameOf(view).contentEditable).toBe("false");
    expect(frameOf(view).firstElementChild?.className).toBe("math-preview math-preview-inline");
    expect(frameOf(view).firstElementChild?.innerHTML).toBe(renderMathHtml("x^2", TEST_MATH_ENVIRONMENT));
  });

  it("does not touch the DOM when the formula did not change", () => {
    // 打鍵のたびに文書は作り直されるが、数式の中身は変わっていない。ここで DOM を書き換えると
    // 文書中の全数式が打鍵ごとに作り直される (この WI が消したかったコスト)。
    const { view } = createNodeView("x^2");
    const body = frameOf(view).firstElementChild as HTMLElement;
    const markup = body.innerHTML;

    expect(view.update(mathNode("x^2"), [])).toBe(true);

    expect(frameOf(view).firstElementChild).toBe(body);
    expect(body.innerHTML).toBe(markup);
  });

  it("rewrites only the body when the formula changes", () => {
    const { view } = createNodeView("x^2");
    const body = frameOf(view).firstElementChild as HTMLElement;

    expect(view.update(mathNode(String.raw`\frac{1}{2}`), [])).toBe(true);

    expect(frameOf(view).firstElementChild).toBe(body);
    expect(frameOf(view).getAttribute("data-tex")).toBe(String.raw`\frac{1}{2}`);
    expect(frameOf(view).getAttribute("title")).toBe(String.raw`\frac{1}{2}`);
    expect(body.innerHTML).toBe(renderMathHtml(String.raw`\frac{1}{2}`, TEST_MATH_ENVIRONMENT));
  });

  it("updates the rendered formula when only its text formatting changes", () => {
    const { view } = createNodeView("x^2");
    const body = frameOf(view).firstElementChild as HTMLElement;
    const bold = schema.nodes.mathInline.create({ id: "m1", tex: "x^2" }, null, [schema.marks.bold.create()]);
    expect(view.update(bold, [])).toBe(true);
    expect(body.innerHTML).toBe(renderMathHtml(String.raw`\boldsymbol{x^2}`, TEST_MATH_ENVIRONMENT));
    expect(frameOf(view).getAttribute("data-tex")).toBe(String.raw`\boldsymbol{x^2}`);
    view.update(mathNode("x^2"), []);
    expect(body.innerHTML).toBe(renderMathHtml("x^2", TEST_MATH_ENVIRONMENT));
  });

  it("follows the id when the node is replaced by one with a new id", () => {
    const { view } = createNodeView("x^2", "m1");

    view.update(mathNode("x^2", "m2"), []);

    expect(frameOf(view).getAttribute("data-id")).toBe("m2");
  });

  it("refuses a node of another type so ProseMirror rebuilds the view", () => {
    const { view } = createNodeView("x^2");

    expect(view.update(schema.nodes.paragraph.create(), [])).toBe(false);
  });

  it("marks and unmarks the selected formula", () => {
    const { view } = createNodeView("x^2");

    view.selectNode();
    expect(frameOf(view).classList.contains("selected")).toBe(true);

    view.deselectNode();
    expect(frameOf(view).classList.contains("selected")).toBe(false);
  });

  it("keeps events to itself only while editing", () => {
    // 編集中は `<math-field>` がキーもポインタも持つ。非編集時に握ると本文側の選択が壊れる。
    const { view } = createNodeView("x^2");

    expect(view.stopEvent()).toBe(false);
  });

  it("blocks editing while the AI edit lock decoration is on the node", () => {
    // ロックの本体は `filterTransaction` (書き込みを拒否) だが、ロック中の数式は編集にも
    // 入れない。装飾は ProseMirror がこのノードビューに配るので、そこから読む。
    const { view } = createNodeView("x^2");
    const lockDecoration = { type: { attrs: { "data-edit-guard-atom": "true" } } } as never;

    view.update(mathNode("x^2"), [lockDecoration]);
    view.selectNode();

    expect(frameOf(view).classList.contains("editing")).toBe(false);
  });

  it("moves decoration attributes from the line-wrapping root to the math frame", async () => {
    // ProseMirror は装飾を根 (`inline-math-glue`) に付ける。CSS と採寸は外枠に付いたものとして
    // 読むので外枠へ写し、根は折り返し用の素の inline のまま保つ。根に AI ロックの
    // `display: inline-block` や囲みランの padding が残ると、数式の直後でまた折り返す。
    const { view } = createNodeView("x^2");
    const decoration = (attrs: Record<string, string>) => ({ type: { attrs } }) as never;
    view.selectNode();

    view.update(mathNode("x^2"), [
      decoration({ class: "text-selected" }),
      decoration({ class: "ai-edit-lock-atom", "data-edit-guard-atom": "true", style: "padding-left: 3px" }),
    ]);
    expect([...frameOf(view).classList]).toEqual(["inline-math-node", "selected", "text-selected", "ai-edit-lock-atom"]);
    expect(frameOf(view).getAttribute("data-edit-guard-atom")).toBe("true");
    expect(frameOf(view).style.paddingLeft).toBe("3px");

    // ProseMirror が根に書いた分は、次のマイクロタスクで外れる。
    view.dom.classList.add("text-selected", "ai-edit-lock-atom");
    view.dom.setAttribute("data-edit-guard-atom", "true");
    view.dom.style.cssText += ";padding-left: 3px";
    await Promise.resolve();
    expect(view.dom.className).toBe("inline-math-glue");
    expect(view.dom.getAttributeNames().sort()).toEqual(["class", "contenteditable"]);

    view.update(mathNode("x^2"), []);
    expect([...frameOf(view).classList]).toEqual(["inline-math-node", "selected"]);
    expect(frameOf(view).hasAttribute("data-edit-guard-atom")).toBe(false);
    expect(frameOf(view).style.paddingLeft).toBe("");
    view.destroy();
  });

  it("puts a word joiner at the head of the root while the formula follows an opening bracket", () => {
    // 前の字が始めの括弧の数式に装飾が付く (`createInlineMathJoinerPlugin`)。包みの先頭の U+2060 が括弧と数式を
    // つなぐ。装飾の属性は外枠へは写さない (静的レンダラの外枠と同じ形に保つ)。
    const { view } = createNodeView("x^2");
    const decoration = (attrs: Record<string, string>) => ({ type: { attrs } }) as never;

    view.update(mathNode("x^2"), [decoration({ "data-inline-math-joins-preceding": "" })]);
    expect(view.dom.firstChild?.textContent).toBe("\u2060");
    expect(view.dom.childNodes).toHaveLength(2);
    expect(frameOf(view).hasAttribute("data-inline-math-joins-preceding")).toBe(false);

    view.update(mathNode("x^2"), [decoration({ "data-inline-math-joins-preceding": "" }), decoration({ class: "text-selected" })]);
    expect(view.dom.childNodes).toHaveLength(2);

    view.update(mathNode("x^2"), []);
    expect(view.dom.childNodes).toHaveLength(1);
    expect(view.dom.firstChild).toBe(frameOf(view));
    view.destroy();
  });

  it("stops answering edit requests once destroyed", async () => {
    // 破棄後に編集へ入ると、IME の入力ソースを取ったまま返さないビューができる
    // (`restoreDesktopInputSource` を呼ぶ主が居ない)。
    const { view, editor } = createNodeView("x^2", "m9");
    vi.useFakeTimers();
    try {
      requestInlineMathEdit(editor, "m9");
      view.destroy();
      await vi.advanceTimersByTimeAsync(400);
      expect(frameOf(view).classList.contains("editing")).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it("tells the formula panel again when the selected formula is rewritten", () => {
    // undo/redo や AI 適用で選択中の数式が変わったとき、知らせ直さないとパネルが古い TeX を
    // 編集し続ける。
    const { view } = createNodeView("x^2");
    const seen: string[] = [];
    const listener = (event: Event) => {
      seen.push(String((event as CustomEvent).detail?.tex ?? ""));
    };
    windowRef.addEventListener("sigma-studio:select-inline-math", listener as never);

    view.selectNode();
    view.update(mathNode("y^2"), []);
    windowRef.removeEventListener("sigma-studio:select-inline-math", listener as never);

    expect(seen).toEqual(["x^2", "y^2"]);
  });

  it("ignores DOM mutations (the body is rewritten by hand)", () => {
    const { view } = createNodeView("x^2");

    expect(view.ignoreMutation({ type: "childList", target: frameOf(view) } as never)).toBe(true);
    expect(view.ignoreMutation({ type: "selection", target: frameOf(view) })).toBe(true);
  });

  it("lets ProseMirror read a selection that exactly encloses the formula", () => {
    // 根 (`inline-math-glue`) を境にした選択は、根で包む前は段落の上の選択だった。
    const { view } = createNodeView("x^2");

    expect(view.ignoreMutation({ type: "selection", target: view.dom })).toBe(false);
  });
});
