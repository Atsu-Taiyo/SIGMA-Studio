import { expect, test, type Page } from "@playwright/test";

import { installDesktopRuntimeMock } from "./desktop-runtime-mock";
import type { CodeBlockNode, ParagraphNode, SigmaDocument } from "@/types/sigma-doc";

// Some blocks begin with an editing control floated out of the line: the AI run's stop button and
// the code block's "⋯". The caret at the very start of such a block must still move with ← and take
// typed text, also at the start of the document (`components/tiptap/editor-control-anchor.ts`).

test.describe.configure({ timeout: 90_000 });

function paragraph(id: string, text: string): ParagraphNode {
  return { id, type: "paragraph", children: [{ type: "text", text }] };
}

function createDocument(): SigmaDocument {
  return {
    version: "2.0",
    docId: "ai_edit_lock_caret_doc",
    metadata: { title: "AI実行中のカーソル" },
    content: [
      paragraph("para_first", "一次関数のグラフは直線です。"),
      paragraph("para_second", "二次関数のグラフは放物線です。"),
    ],
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
  };
}

async function setup(page: Page, document: SigmaDocument = createDocument()): Promise<void> {
  await page.setViewportSize({ width: 1500, height: 950 });
  await installDesktopRuntimeMock(page, document, { ai: { enabled: true } });
  // The stand-in runtime offers ChatGPT, not the default SIGMA AI. Keep a choice that is already there.
  await page.addInitScript(() => {
    const key = "sigma-studio:ai-edit-model-preferences";
    if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify({ provider: "chatgpt" }));
  });
  await page.goto("/");
  await expect(page.locator(".text-flow-editor").first()).toBeVisible();
  await expect(page.locator(".startup-splash")).toBeHidden();
}

function block(page: Page, blockId: string) {
  return page.locator(`.text-flow-editor [data-sigma-doc-id="${blockId}"]`).first();
}

/** Asks the AI about the first character of the paragraph, so the rest of it stays editable. */
async function startRunOnFirstCharacter(page: Page, blockId: string): Promise<void> {
  await block(page, blockId).evaluate((target) => {
    const text = target.firstChild;
    if (!text || text.nodeType !== Node.TEXT_NODE) throw new Error("paragraph text missing");
    target.scrollIntoView({ block: "center" });
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 1);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toHaveLength(1);
  await page.locator('.selection-action-popover button[aria-label="AIに追加"][data-reference-kind="textSelection"]').click();
  const composer = page.locator(".ai-chat-composer--inline");
  await composer.locator("textarea").fill("SLOW 選択した一文字だけを確認してください");
  await composer.locator(".ai-chat-send-button").click();
  await expect(block(page, blockId)).toHaveClass(/ai-edit-locked-block-partial/);
  await expect(block(page, blockId).locator(".ai-edit-lock-char")).toHaveCount(1);
  // Clicking away closes the ⌘K field; the run keeps going.
  await page.locator(".ai-inline-catcher").click({ force: true });
  await expect(page.locator(".ai-inline-catcher")).toHaveCount(0);
}

/** Clicks on the left half of the reserved first character, which puts the caret at the paragraph start. */
async function clickParagraphStart(page: Page, blockId: string): Promise<void> {
  const box = await block(page, blockId).locator(".ai-edit-lock-char").boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.click(box!.x + box!.width * 0.2, box!.y + box!.height / 2);
  await expect.poll(() => page.evaluate(() => {
    const selection = window.getSelection();
    return selection?.isCollapsed && selection.focusNode?.parentElement?.closest(".ai-edit-lock-char") !== null
      ? selection.focusOffset
      : null;
  })).toBe(0);
}

async function savedText(page: Page, blockId: string): Promise<string> {
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("sigma-studio:e2e-document")!) as SigmaDocument);
  const found = saved.content.find((candidate) => candidate.id === blockId) as ParagraphNode | CodeBlockNode;
  return found.children.map((node) => node.type === "text" ? node.text : "").join("");
}

test("← at the start of the first paragraph during a run keeps the caret and the typed text", async ({ page }) => {
  await setup(page);
  await startRunOnFirstCharacter(page, "para_first");
  await clickParagraphStart(page, "para_first");

  // Typed right after the key, as a person typing quickly does.
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.insertText("先頭");
  await expect(block(page, "para_first")).toContainText("先頭一次関数");
  await page.keyboard.insertText("への追記");
  await expect(block(page, "para_first")).toContainText("先頭への追記一次関数");
  await expect(block(page, "para_first").locator(".ai-edit-lock-char")).toHaveText("一");
  await expect.poll(() => savedText(page, "para_first")).toBe("先頭への追記一次関数のグラフは直線です。");
});

test("← at the start of a later paragraph during a run moves to the end of the paragraph above", async ({ page }) => {
  await setup(page);
  await startRunOnFirstCharacter(page, "para_second");
  await clickParagraphStart(page, "para_second");

  await page.keyboard.press("ArrowLeft");
  await page.keyboard.insertText("追記");
  await expect(block(page, "para_first")).toHaveText("一次関数のグラフは直線です。追記");
  await expect.poll(() => savedText(page, "para_first")).toBe("一次関数のグラフは直線です。追記");
  await expect.poll(() => savedText(page, "para_second")).toBe("二次関数のグラフは放物線です。");
});

test("← at the start of a code block that opens the document keeps the caret and the typed text", async ({ page }) => {
  const document = createDocument();
  document.content = [
    { type: "codeBlock", id: "code_first", language: "text", children: [{ type: "text", text: "let a = 1;" }] },
    paragraph("para_after", "コードの後の本文です。"),
  ];
  await setup(page, document);
  const code = block(page, "code_first");
  await expect(code.locator("[data-code-block-action-button='true']")).toHaveCount(1);
  const box = await code.evaluate((element) => {
    const walker = window.document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let text: Node | null = null;
    while (walker.nextNode()) {
      if (!walker.currentNode.parentElement?.closest('[contenteditable="false"]')) {
        text = walker.currentNode;
        break;
      }
    }
    if (!text) throw new Error("code text missing");
    const range = window.document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 1);
    const rect = range.getBoundingClientRect();
    return { x: rect.left + rect.width * 0.2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(box.x, box.y);
  await expect.poll(() => page.evaluate(() => window.getSelection()?.focusOffset)).toBe(0);

  await page.keyboard.press("ArrowLeft");
  await page.keyboard.insertText("// ");
  await expect(code).toContainText("// let a = 1;");
  await expect.poll(() => savedText(page, "code_first")).toBe("// let a = 1;");
});
