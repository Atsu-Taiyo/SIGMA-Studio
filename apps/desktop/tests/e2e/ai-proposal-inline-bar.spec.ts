import { expect, test, type Locator, type Page } from "@playwright/test";

import type { OverlayShape, SigmaBlock, SigmaDocument } from "@/features/document";
import type { ProposalMergeBasis } from "@/lib/ai/proposal-merge-basis";
import type { DesktopMcpEditProposalSummary } from "@/types/desktop";
import { grabShapeFromBody } from "./body-overlay-entry";
import { installDesktopRuntimeMock } from "./desktop-runtime-mock";
import { expectHittable } from "./hit-testing";
import { pageProposalControls } from "./ai-proposal-controls";
import { selectUiOptionInPage } from "./ui-select";

/**
 * 提案の見せ方は「紙面内インライン」の 1 方式。紙面のカードは対象の段幅のまま、寸法の上限も
 * 内部スクロールも持たずに置かれ、承認操作は先頭の細いバー (`AiProposalDecisionBar`) 1 種類だけ。
 * 図形だけの提案は本文フローを持たないので、同じバーを図形のそばに付ける。
 *
 * 提案は実行を流さずに最初から置く (`initialProposals`)。配置と操作だけを見る。
 */

test.describe.configure({ timeout: 90_000 });

const FILE_ID = "file_e2e_document";
const CREATED_AT = "2026-01-01T00:00:00.000Z";
const LONG_ROWS = 60;

const paragraph = (id: string, text: string): SigmaBlock => ({ id, type: "paragraph", children: [{ type: "text", text }] });

function rectangle(id: string, anchorBlockId: string): OverlayShape {
  return {
    id,
    type: "geo",
    x: 60,
    y: 0,
    rotation: 0,
    anchor: { type: "block", blockId: anchorBlockId, dx: 60, dy: 24 },
    props: {
      w: 120,
      h: 60,
      geo: "rectangle",
      fill: "solid",
      color: "#111111",
      fillColor: "#ffffff",
      labelColor: "#111111",
      dash: "solid",
      size: "m",
    },
  } as unknown as OverlayShape;
}

function createDocument(): SigmaDocument {
  const content: SigmaBlock[] = [
    paragraph("para_target", "提案を受ける段落です。"),
    ...Array.from({ length: 4 }, (_, index) => paragraph(`para_pad_${index}`, `続きの本文 ${index + 1}`)),
    paragraph("para_shape_anchor", "図形がぶら下がる段落です。"),
  ];
  return {
    version: "2.0",
    docId: "ai_proposal_inline_bar_e2e",
    metadata: { title: "提案バーE2E" },
    content,
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
    pageLayout: {
      overlay: {
        overlaySnapshot: { version: 1, shapes: [rectangle("bar_shape", "para_shape_anchor")], assets: {} },
      },
    },
  } as unknown as SigmaDocument;
}

function proposal(
  proposalId: string,
  draft: DesktopMcpEditProposalSummary["draft"],
  changedIds: string[],
): DesktopMcpEditProposalSummary {
  return {
    proposalId,
    fileId: FILE_ID,
    baseRevision: 1,
    baseDocId: "ai_proposal_inline_bar_e2e",
    title: "提案バーE2E",
    summary: draft.summary,
    plan: draft.plan,
    warnings: [],
    changedIds,
    provider: "chatgpt",
    runId: `run_${proposalId}`,
    roomId: `room_${proposalId}`,
    draft,
    status: "pending",
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  };
}

/** 対象段落の後ろに `rows` 行を挿入する提案 (連ねた挿入なので 1 枚のカードにまとまる)。 */
function longInsertion(rows: number): DesktopMcpEditProposalSummary {
  return proposal("proposal_long", {
    summary: "長い挿入",
    plan: ["段落を挿入する"],
    warnings: [],
    operations: Array.from({ length: rows }, (_, index) => ({
      operation: "insertAfter" as const,
      summary: "段落を挿入",
      targetId: index === 0 ? "para_target" : `long_row_${index - 1}`,
      insertedBlock: paragraph(`long_row_${index}`, `提案で足す行${index}`) as never,
    })),
  }, ["para_target"]);
}

function shapeMove(): DesktopMcpEditProposalSummary {
  return proposal("proposal_shape", {
    summary: "図形を動かす",
    plan: ["図形を右へ移動する"],
    warnings: [],
    operations: [],
    mutationOperations: [{ operation: "updateOverlayShape", summary: "図形を右へ移動", shapeId: "bar_shape", patch: { x: 220 } }],
  }, ["bar_shape"]);
}

function bodyAndShape(): DesktopMcpEditProposalSummary {
  return proposal("proposal_mixed", {
    summary: "本文と図形",
    plan: ["段落を書き換え、図形を動かす"],
    warnings: [],
    operations: [{
      operation: "replace",
      summary: "段落を置き換え",
      targetId: "para_target",
      replacementBlock: paragraph("para_target", "本文と図形を同時に直した段落") as never,
    }],
    mutationOperations: [{ operation: "updateOverlayShape", summary: "図形を右へ移動", shapeId: "bar_shape", patch: { x: 220 } }],
  }, ["para_target", "bar_shape"]);
}

function pageLayoutOnly(): DesktopMcpEditProposalSummary {
  return proposal("proposal_layout", {
    summary: "上の余白を広げます",
    plan: ["余白を変える"],
    warnings: [],
    operations: [],
    mutationOperations: [{ operation: "updatePageLayout", summary: "上の余白を広げる", patch: { marginsMm: { top: 20 } } } as never],
  }, []);
}

function shapeAndLayout(): DesktopMcpEditProposalSummary {
  return proposal("proposal_shape_layout", {
    summary: "図形を動かして余白を広げます",
    plan: ["図形を動かし、余白を変える"],
    warnings: [],
    operations: [],
    mutationOperations: [
      { operation: "updateOverlayShape", summary: "図形を右へ移動", shapeId: "bar_shape", patch: { x: 220 } },
      { operation: "updatePageLayout", summary: "上の余白を広げる", patch: { marginsMm: { top: 20 } } } as never,
    ],
  }, ["bar_shape"]);
}

function missingAnchor(): DesktopMcpEditProposalSummary {
  return proposal("proposal_missing", {
    summary: "見つからない段落の書き換え",
    plan: ["段落を書き換える"],
    warnings: [],
    operations: [{
      operation: "replace",
      summary: "段落を置き換え",
      targetId: "not_in_document",
      replacementBlock: paragraph("not_in_document", "どこにも置けない本文") as never,
    }],
  }, ["not_in_document"]);
}

function secondShapeMove(): DesktopMcpEditProposalSummary {
  return { ...proposal("proposal_shape_2", {
    summary: "図形をもう一度動かす",
    plan: ["図形を下へ移動する"],
    warnings: [],
    operations: [],
    mutationOperations: [{ operation: "updateOverlayShape", summary: "図形を下へ移動", shapeId: "bar_shape", patch: { y: 60 } }],
  }, ["bar_shape"]), sessionLabel: "図形の整理" } as DesktopMcpEditProposalSummary;
}

async function open(
  page: Page,
  proposals: DesktopMcpEditProposalSummary[],
  document: SigmaDocument = createDocument(),
): Promise<void> {
  await page.setViewportSize({ width: 1500, height: 950 });
  await installDesktopRuntimeMock(page, document, { ai: { enabled: true, initialProposals: proposals } });
  await page.goto("/");
  await expect(page.locator(".text-flow-editor").first()).toBeVisible();
  await expect(page.locator(".startup-splash")).toBeHidden();
}

/** 紙面のカードの正本 (続きの複製ではない)。 */
function pageCard(page: Page, targetId: string): Locator {
  return page.locator(`.page-flow [data-flow-extension-node-id^="extension:ai-proposal:${targetId}:"]`);
}

test("a body proposal card leads with the decision bar and shows its whole content without size caps", async ({ page }) => {
  await open(page, [longInsertion(LONG_ROWS)]);
  const node = pageCard(page, "para_target");
  await expect(node).toHaveCount(1);
  const card = node.locator("[data-ai-proposal-card]");
  await expect(card).toHaveAttribute("data-ai-proposal-card", "page");

  // 承認バーはカードの最初の行。カードには見えない場所取りを残し、本物は図形より上の層に重ねる。
  const firstChildIsBarPlaceholder = await card.evaluate((element) => {
    const head = element.firstElementChild;
    return Boolean(head?.hasAttribute("data-page-control-placeholder") && head.firstElementChild?.hasAttribute("data-ai-proposal-bar"));
  });
  expect(firstChildIsBarPlaceholder).toBe(true);
  await expect(pageProposalControls(page).locator("[data-ai-proposal-bar]")).toHaveCount(1);
  // 持ち上げた本物は場所取りにぴったり重なる (ズームしても)。
  for (const zoom of ["100", "150"]) {
    await selectUiOptionInPage(page, "ズーム", zoom);
    await expect.poll(async () => {
      const placeholderBox = (await card.locator("[data-page-control-placeholder]").boundingBox())!;
      const liftedBox = (await pageProposalControls(page).boundingBox())!;
      return Math.max(...(["x", "y", "width", "height"] as const).map((key) => Math.abs(liftedBox[key] - placeholderBox[key])));
    }, { message: `zoom ${zoom}` }).toBeLessThanOrEqual(1);
  }
  await selectUiOptionInPage(page, "ズーム", "100");

  // 寸法の上限も内部スクロールも無い。カードの中身は全部描かれ、切り取られない。
  const caps = await card.evaluate((element) => {
    const offenders: string[] = [];
    for (const candidate of [element, ...element.querySelectorAll<HTMLElement>("*")]) {
      const style = getComputedStyle(candidate);
      if (style.maxHeight !== "none") offenders.push(`${candidate.className}: max-height ${style.maxHeight}`);
      if (/(auto|scroll)/.test(style.overflowY)) offenders.push(`${candidate.className}: overflow-y ${style.overflowY}`);
    }
    return { offenders, clipped: element.scrollHeight > element.clientHeight + 1 };
  });
  expect(caps.offenders).toEqual([]);
  expect(caps.clipped).toBe(false);

  // 幅は対象の段幅のまま (固定幅を持たない)。内容は適用後の本文と同じ幅で組む。
  const nodeBox = await node.boundingBox();
  const cardBox = await card.boundingBox();
  const targetBox = await page.locator('.page-flow [data-sigma-doc-id="para_target"]').first().boundingBox();
  const proposedBox = await card.locator("[data-ai-proposal-content] .print-paragraph").first().boundingBox();
  expect(nodeBox).not.toBeNull();
  expect(cardBox).not.toBeNull();
  expect(targetBox).not.toBeNull();
  expect(proposedBox).not.toBeNull();
  expect(Math.abs(cardBox!.width - nodeBox!.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(proposedBox!.width - targetBox!.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(proposedBox!.x - targetBox!.x)).toBeLessThanOrEqual(1);

  // 長い提案はページの境目で切れ、続きは次のページに描かれる。続きの複製には操作が描かれない。
  const replica = page.locator("[data-flow-extension-replica]").first();
  await expect(replica).toBeAttached();
  await expect(replica).toContainText(`提案で足す行${LONG_ROWS - 1}`);
  const replicaBars = replica.locator("[data-ai-proposal-bar]");
  for (const bar of await replicaBars.all()) {
    await expect(bar).toBeHidden();
  }
  await expect(pageProposalControls(page).locator("[data-ai-proposal-bar]")).toBeVisible();
  await expect(pageProposalControls(page).getByRole("button", { name: "適用", exact: true })).toBeVisible();
});

test("hiding the content keeps only the bar, and the content can be shown again", async ({ page }) => {
  await open(page, [longInsertion(3)]);
  const card = pageCard(page, "para_target").locator("[data-ai-proposal-card]");
  const content = card.locator("[data-ai-proposal-content]");
  await expect(content).toBeVisible();
  const openHeight = (await card.boundingBox())!.height;

  await pageProposalControls(page).getByRole("button", { name: "内容を隠す", exact: true }).click();
  await expect(content).toBeHidden();
  await expect(pageProposalControls(page).locator("[data-ai-proposal-bar]")).toBeVisible();
  await expect(pageProposalControls(page).getByRole("button", { name: "適用", exact: true })).toBeVisible();
  await expect.poll(async () => (await card.boundingBox())!.height).toBeLessThan(openHeight);

  await pageProposalControls(page).getByRole("button", { name: "内容を表示", exact: true }).click();
  await expect(content).toBeVisible();
  await expect(content).toContainText("提案で足す行2");
});

test("an apply failure is shown on the bar and the proposal can be applied again", async ({ page }) => {
  await open(page, [longInsertion(1)]);
  await page.evaluate(() => {
    (window as unknown as { __sigmaFailNextMcpApproval?: string }).__sigmaFailNextMcpApproval = "E2Eで承認を失敗させました";
  });
  await pageProposalControls(page).getByRole("button", { name: "適用", exact: true }).click();
  // 失敗の理由はバーのすぐ下の行 (バーは折り返さない 1 行のまま)。
  await expect(pageProposalControls(page).locator("[data-ai-proposal-bar] + [data-ai-proposal-bar-details]")).toContainText("E2Eで承認を失敗させました");

  await pageProposalControls(page).getByRole("button", { name: "適用", exact: true }).click();
  await expect(pageCard(page, "para_target")).toHaveCount(0);
  await expect(page.locator('.page-flow [data-sigma-doc-id="long_row_0"]').first()).toContainText("提案で足す行0");
});

test("the discard reason popover opened from a bar is not clipped", async ({ page }) => {
  await open(page, [longInsertion(LONG_ROWS)]);
  await pageProposalControls(page).getByRole("button", { name: "破棄", exact: true }).click();
  const popover = page.getByRole("group", { name: "破棄する理由" });
  await expect(popover).toBeVisible();
  const visibility = await popover.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const points = [
      [rect.left + 4, rect.top + 4],
      [rect.right - 4, rect.top + 4],
      [rect.left + 4, rect.bottom - 4],
      [rect.right - 4, rect.bottom - 4],
    ];
    return {
      insideViewport: rect.top >= 0 && rect.left >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth,
      hits: points.map(([x, y]) => element.contains(document.elementFromPoint(x, y))),
    };
  });
  expect(visibility.insideViewport).toBe(true);
  expect(visibility.hits).toEqual([true, true, true, true]);
  await expect(popover.getByRole("textbox")).toBeFocused();
});

test("a proposal that changes both body and shapes has one decision bar in the page flow", async ({ page }) => {
  await open(page, [bodyAndShape()]);
  const card = pageCard(page, "para_target").locator("[data-ai-proposal-card]");
  await expect(card).toBeVisible();
  const canvas = page.locator(".page-canvas");
  // 操作できるバーは 1 本 (カードに残る場所取りは複製と同じく見せない)。
  await expect(canvas.locator("[data-ai-proposal-bar]:not([data-replica])")).toHaveCount(1);
  await expect(canvas.getByRole("button", { name: "適用", exact: true })).toHaveCount(1);
  await expect(page.locator('[data-ai-proposal-card="overlay"]')).toHaveCount(0);
  // 図形の変更前と変更後は紙面に常に出ている。
  await expect(page.locator('.overlay-shape.ai-diff-before-shape[data-overlay-shape-id="bar_shape"]').first()).toBeVisible();
  await expect(page.locator('.overlay-shape.ai-diff-after-shape[data-overlay-shape-id="bar_shape"]').first()).toBeVisible();
});

/** 紙面の全面を覆う塗りの四角を、図形の一番上に重ねる (どの操作の下にも図形がある配置)。 */
function withCoverShape(document: SigmaDocument = createDocument()): SigmaDocument {
  const snapshot = document.pageLayout!.overlay!.overlaySnapshot!;
  const base = rectangle("cover_shape", "para_target") as OverlayShape & { props: Record<string, unknown>; anchor: Record<string, unknown> };
  const cover = {
    ...base,
    x: 0,
    anchor: { ...base.anchor, dx: 0, dy: -40 },
    props: { ...base.props, w: 680, h: 900, color: "#88aadd", fillColor: "#88aadd" },
  } as OverlayShape;
  return {
    ...document,
    pageLayout: { ...document.pageLayout, overlay: { ...document.pageLayout!.overlay, overlaySnapshot: { ...snapshot, shapes: [...snapshot.shapes, cover] } } },
  } as SigmaDocument;
}

/** 押した点の最前面がその操作で、押すと図形を掴まずに操作が効く。 */
async function pressOverShape(page: Page, button: Locator): Promise<void> {
  const box = (await button.boundingBox())!;
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  expect(await button.evaluate((element, { x, y }) => element.contains(document.elementFromPoint(x, y)), point)).toBe(true);
  await page.mouse.click(point.x, point.y);
}

for (const [label, proposals] of [["body", () => [longInsertion(1)]], ["shape-only", () => [shapeMove()]]] as const) {
  test(`the ${label} proposal's apply button sits above the shapes and applies without grabbing the shape below`, async ({ page }) => {
    await open(page, proposals(), withCoverShape());
    const controls = label === "body" ? pageProposalControls(page) : page.locator('[data-ai-proposal-card="overlay"]');
    const apply = controls.getByRole("button", { name: "適用", exact: true });
    await expect(apply).toBeVisible();
    await pressOverShape(page, apply);
    await expect(controls).toHaveCount(0);
    await expect(page.locator('[data-overlay-editing="true"]')).toHaveCount(0);
    await expect(page.locator(".overlay-shape.selected")).toHaveCount(0);
    if (label === "body") {
      await expect(page.locator('.page-flow [data-sigma-doc-id="long_row_0"]').first()).toContainText("提案で足す行0");
    } else {
      await expect.poll(async () => (await savedShape(page, "bar_shape"))?.x).toBe(220);
    }
  });
}

test("a shape-only proposal attaches the same bar beside the shape and never alternates before/after", async ({ page }) => {
  await open(page, [shapeMove()]);
  const widget = page.locator('[data-ai-proposal-card="overlay"]');
  await expect(widget).toHaveCount(1);
  await expect(widget.locator("[data-ai-proposal-bar]")).toBeVisible();
  await expect(widget).toContainText("AI図形の変更案");
  await expect(page.locator(".page-flow [data-ai-proposal-card]")).toHaveCount(0);

  // 矢印の吹き出しは無い。
  const arrow = await widget.evaluate((element) => getComputedStyle(element, "::after").content);
  expect(arrow === "none" || arrow === "normal").toBe(true);

  const before = page.locator('.overlay-shape.ai-diff-before-shape[data-overlay-shape-id="bar_shape"]').first();
  const after = page.locator('.overlay-shape.ai-diff-after-shape[data-overlay-shape-id="bar_shape"]').first();
  await expect(before).toBeVisible();
  await expect(after).toBeVisible();
  await expect(before).toHaveCSS("animation-name", "none");
  await expect(after).toHaveCSS("animation-name", "none");
  const read = () => page.evaluate(() => {
    const opacity = (selector: string) => {
      const element = document.querySelector(selector);
      return element ? getComputedStyle(element).opacity : "missing";
    };
    return {
      before: opacity('.overlay-shape.ai-diff-before-shape[data-overlay-shape-id="bar_shape"]'),
      after: opacity('.overlay-shape.ai-diff-after-shape[data-overlay-shape-id="bar_shape"]'),
    };
  });
  const first = await read();
  await page.waitForTimeout(1_400);
  expect(await read()).toEqual(first);
  expect(first.before).toBe("1");
  expect(Number(first.after)).toBeGreaterThan(0);

  // 重なって見づらいときは、変更前をバーから隠せる。
  await widget.getByRole("button", { name: "変更前を隠す", exact: true }).click();
  await expect(before).toHaveCSS("opacity", "0");
  await widget.getByRole("button", { name: "変更前を表示", exact: true }).click();
  await expect(before).toHaveCSS("opacity", "1");

  await widget.getByRole("button", { name: "適用", exact: true }).click();
  await expect(widget).toHaveCount(0);
});

for (const [label, proposals] of [
  ["a shape change plus a page-layout change", () => [shapeAndLayout()]],
  ["a page-layout change only", () => [pageLayoutOnly()]],
  ["a body change whose block is not on the page", () => [missingAnchor()]],
] as const) {
  test(`a proposal with no card in the page flow still gets one usable bar: ${label}`, async ({ page }) => {
    await open(page, proposals());
    await expect(page.locator(".page-flow [data-ai-proposal-card]")).toHaveCount(0);
    const bar = page.locator('[data-ai-proposal-card="overlay"]');
    await expect(bar).toHaveCount(1);
    const apply = bar.getByRole("button", { name: "適用", exact: true });
    await expect(apply).toBeEnabled();
    await expectHittable(apply);
    await expectHittable(bar.getByRole("button", { name: "破棄", exact: true }));
  });
}

test("a shape-and-layout proposal without a card puts its bar beside the shape", async ({ page }) => {
  await open(page, [shapeAndLayout()]);
  const bar = page.locator('[data-ai-proposal-card="overlay"]');
  await expect(bar).toContainText("図形を動かして余白を広げます");
  const shape = page.locator('.overlay-shape.ai-diff-after-shape[data-overlay-shape-id="bar_shape"]').first();
  const [barBox, shapeBox] = [await bar.boundingBox(), await shape.boundingBox()];
  expect(barBox && shapeBox).toBeTruthy();
  // 図形のすぐ上か下にあり、横は図形にかかる。
  const verticalGap = Math.min(Math.abs(barBox!.y + barBox!.height - shapeBox!.y), Math.abs(barBox!.y - (shapeBox!.y + shapeBox!.height)));
  expect(verticalGap).toBeLessThanOrEqual(80);
  expect(barBox!.x).toBeLessThan(shapeBox!.x + shapeBox!.width);
  expect(barBox!.x + barBox!.width).toBeGreaterThan(shapeBox!.x);
});

test("bars of two shape-only proposals for the same shape never cover each other", async ({ page }) => {
  await open(page, [shapeMove(), secondShapeMove()]);
  const bars = page.locator('[data-ai-proposal-card="overlay"]');
  await expect(bars).toHaveCount(2);
  const [first, second] = [await bars.nth(0).boundingBox(), await bars.nth(1).boundingBox()];
  const overlap = Math.min(first!.y + first!.height, second!.y + second!.height) - Math.max(first!.y, second!.y);
  const horizontalOverlap = Math.min(first!.x + first!.width, second!.x + second!.width) - Math.max(first!.x, second!.x);
  expect(horizontalOverlap > 0 && overlap > 0).toBe(false);
  for (const index of [0, 1]) {
    await expectHittable(bars.nth(index).getByRole("button", { name: "適用", exact: true }));
    await expectHittable(bars.nth(index).getByRole("button", { name: "破棄", exact: true }));
  }
});

test("a hidden before shape can be neither picked nor dragged", async ({ page }) => {
  await open(page, [shapeMove()]);
  const bar = page.locator('[data-ai-proposal-card="overlay"]');
  const before = page.locator('.overlay-shape.ai-diff-before-shape[data-overlay-shape-id="bar_shape"]').first();
  const box = (await before.boundingBox())!;
  await bar.getByRole("button", { name: "変更前を隠す", exact: true }).click();
  await expect(before).toHaveCSS("pointer-events", "none");
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

  // 本文から図形を掴む操作 (Ctrl/Cmd+クリック → クリック) でも、見えない変更前は選ばれない。
  await page.keyboard.down("ControlOrMeta");
  await page.mouse.click(center.x, center.y);
  await page.keyboard.up("ControlOrMeta");
  await page.mouse.click(center.x, center.y);
  await expect(page.locator('.overlay-shape.selected[data-overlay-shape-id="bar_shape"]')).toHaveCount(0);
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  await page.mouse.move(center.x + 80, center.y + 40, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => page.evaluate(() => {
    const saved = JSON.parse(window.localStorage.getItem("sigma-studio:e2e-document") ?? "null");
    return saved?.pageLayout?.overlay?.overlaySnapshot?.shapes?.find((shape: { id?: string }) => shape.id === "bar_shape")?.x ?? 60;
  })).toBe(60);
});

test("the decision bar stays one line and is never split by a page boundary", async ({ page }) => {
  // 用紙を低くし、提案カードの始まる位置をずらしながら、ページ境目がカードの頭に来る配置を作る。
  const referencing = { ...longInsertion(12), sourceReferences: [
    { type: "document", fileId: "file_reference", title: "参照した教材のとても長い名前の例" },
    { type: "web", url: "https://example.com/very/long/reference/path" },
  ] } as DesktopMcpEditProposalSummary;
  for (const filler of [6, 7, 8, 9, 10]) {
    const document = createDocument();
    document.content = [
      ...Array.from({ length: filler }, (_, index) => paragraph(`filler_${index}`, `前置きの本文 ${index}`)),
      ...document.content,
    ];
    document.pageLayout = {
      ...document.pageLayout,
      preset: "custom",
      orientation: "portrait",
      pageSize: { widthMm: 150, heightMm: 120 },
      marginsMm: { top: 12, right: 12, bottom: 12, left: 12 },
    } as SigmaDocument["pageLayout"];
    await open(page, [referencing], document);
    const card = pageCard(page, "para_target").locator("[data-ai-proposal-card]");
    await expect(card).toHaveCount(1);
    const bar = pageProposalControls(page).locator("[data-ai-proposal-bar]");
    const barBox = (await bar.boundingBox())!;
    // 折り返さない 1 行 (操作ボタン 1 つ分の高さ)。
    expect(barBox.height, `filler=${filler}`).toBeLessThanOrEqual(40);
    // バーの操作は切り取られずに押せる (切れ目がバーの中に来ない)。
    for (const name of ["破棄", "適用", "内容を隠す", "適用後だけを表示"]) {
      await expectHittable(pageProposalControls(page).getByRole("button", { name, exact: true }));
    }
    // 参照元はバーの外 (すぐ下の行)。バーと一緒に図形より上の層に出る。
    await expect(pageProposalControls(page).getByText("参照した教材のとても長い名前の例")).toBeVisible();
  }
});

function withSecondShape(): SigmaDocument {
  const document = createDocument();
  const snapshot = document.pageLayout!.overlay!.overlaySnapshot!;
  return {
    ...document,
    pageLayout: {
      ...document.pageLayout,
      overlay: {
        ...document.pageLayout!.overlay,
        overlaySnapshot: { ...snapshot, shapes: [...snapshot.shapes, { ...rectangle("other_shape", "para_target"), x: 420 }] },
      },
    },
  } as SigmaDocument;
}

const selectedShape = (page: Page, id: string) => page.locator(`.overlay-canvas-editor .overlay-shape.selected[data-overlay-shape-id="${id}"]`);

test("hiding the before state drops the hidden shape from the current selection", async ({ page }) => {
  await open(page, [shapeMove()]);
  const before = page.locator('.overlay-shape.ai-diff-before-shape[data-overlay-shape-id="bar_shape"]').first();
  await grabShapeFromBody(page, before);
  await expect(selectedShape(page, "bar_shape")).toHaveCount(1);

  // カードは、選んだ図形の回転ハンドルを避けて上へ動く。動く前に押すと、離した時にはボタンが外れている。
  const card = page.locator('[data-ai-proposal-card="overlay"]');
  await expect.poll(async () => {
    const [{ y, height }, handle] = [(await card.boundingBox())!, (await page.locator(".overlay-rotate-handle").boundingBox())!];
    return handle.y - (y + height);
  }).toBeGreaterThanOrEqual(0);
  await card.getByRole("button", { name: "変更前を隠す", exact: true }).click();
  await expect(selectedShape(page, "bar_shape")).toHaveCount(0);
  await expect(page.locator(".overlay-canvas-editor .overlay-shape.selected")).toHaveCount(0);
});

test("select-all on the canvas leaves a hidden before shape out", async ({ page }) => {
  await open(page, [shapeMove()], withSecondShape());
  await page.locator('[data-ai-proposal-card="overlay"]').getByRole("button", { name: "変更前を隠す", exact: true }).click();
  const other = page.locator('.page-overlay-preview .overlay-shape[data-overlay-shape-id="other_shape"]').first();
  await grabShapeFromBody(page, other);
  await expect(selectedShape(page, "other_shape")).toHaveCount(1);

  await page.keyboard.press("ControlOrMeta+A");
  await expect(selectedShape(page, "other_shape")).toHaveCount(1);
  await expect(selectedShape(page, "bar_shape")).toHaveCount(0);
});

/**
 * 提案が上書きする段落の、AI が書いた時点の内容 (提案ストアが保存する `mergeBasis` と同じ形)。
 * スキーマ (と数式の描画器) をテストの Node 側へ読み込まないよう、ストアの計算は使わず書く。
 */
function basisOf(block: SigmaBlock): ProposalMergeBasis {
  return { version: 1, entities: { [block.id]: { kind: "block", value: block as never } } };
}

test("a proposal whose target the human edited previews the merged content and says so on its bar", async ({ page }) => {
  // 提案の後に人が対象の別の位置を直した教材。承認と同じ三者マージの replay で、紙面のカードは
  // 人の編集 (red) と AI の変更 (dog) の両方を含む内容を見せ、バーに一言を添える。合成の正しさ
  // そのもの (保存・再読込) は tests/electron/ai-proposal-merge.spec.ts が実アプリで確かめる。
  const withTarget = (text: string): SigmaDocument => {
    const document = createDocument();
    return { ...document, content: [paragraph("para_target", text), ...document.content.slice(1)] };
  };
  const draft: DesktopMcpEditProposalSummary["draft"] = {
    summary: "語を直す",
    plan: ["語を直す"],
    warnings: [],
    operations: [{
      operation: "replace",
      summary: "段落を置き換え",
      targetId: "para_target",
      replacementBlock: paragraph("para_target", "The dog sat on the mat.") as never,
    }],
  };
  const merged = { ...proposal("proposal_merged", draft, ["para_target"]), mergeBasis: basisOf(paragraph("para_target", "The cat sat on the mat.")) };
  await open(page, [merged], withTarget("The cat sat on the red mat."));

  const card = pageCard(page, "para_target").locator("[data-ai-proposal-card]");
  await expect(card.locator("[data-ai-proposal-content]")).toContainText("The dog sat on the red mat.");
  await expect(pageProposalControls(page).locator("[data-ai-proposal-bar-details] [data-ai-proposal-merge-notice]")).toHaveText("現在の編集内容に合わせて提案を調整しました");
  // 合成で解決できる変更なので、競合の通知 (破棄・上書き・作り直し) は出さない。
  await expect(page.locator(".ai-stale-proposals")).toHaveCount(0);
});

test("a proposal nobody edited around carries no merge notice", async ({ page }) => {
  const draft: DesktopMcpEditProposalSummary["draft"] = {
    summary: "段落を直す",
    plan: ["段落を直す"],
    warnings: [],
    operations: [{
      operation: "replace",
      summary: "段落を置き換え",
      targetId: "para_target",
      replacementBlock: paragraph("para_target", "提案で直した段落です。") as never,
    }],
  };
  await open(page, [{ ...proposal("proposal_plain", draft, ["para_target"]), mergeBasis: basisOf(paragraph("para_target", "提案を受ける段落です。")) }]);
  const card = pageCard(page, "para_target").locator("[data-ai-proposal-card]");
  await expect(card.locator("[data-ai-proposal-content]")).toContainText("提案で直した段落です。");
  await expect(pageProposalControls(page).locator("[data-ai-proposal-merge-notice]")).toHaveCount(0);
});

/**
 * 「適用後だけを表示」: 差分の装飾を外し、本文の変更前を畳んで、承認後の紙面の姿だけを組む。既定は差分の表示。
 * 状態はカードの外 (紙面の拡張) にあるので、改ページで切れたカードの続きも同じ表示になる。
 */
function replaceWithRows(rows: number, targetId = "para_target"): DesktopMcpEditProposalSummary {
  const original = createDocument().content.find((block) => block.id === targetId)!;
  return { ...proposal("proposal_result", {
    summary: "段落を書き換えて行を足す",
    plan: ["段落を書き換える", "行を足す"],
    warnings: [],
    operations: [
      {
        operation: "replace" as const,
        summary: "段落を置き換え",
        targetId,
        replacementBlock: paragraph(targetId, "提案で書き換えた段落です。") as never,
      },
      ...Array.from({ length: rows }, (_, index) => ({
        operation: "insertAfter" as const,
        summary: "段落を挿入",
        targetId: index === 0 ? targetId : `result_row_${index - 1}`,
        insertedBlock: paragraph(`result_row_${index}`, `適用後に並ぶ行${index}`) as never,
      })),
    ],
  }, [targetId]), mergeBasis: basisOf(original) };
}

const RESULT_ONLY_COUNTER = "AiProposalResultOnly.notLaidOut";

async function counter(page: Page, name: string): Promise<number> {
  return page.evaluate((counterName) => (
    (window as unknown as { __SIGMA_STUDIO_PERFORMANCE__?: { counters: Record<string, number> } })
      .__SIGMA_STUDIO_PERFORMANCE__?.counters?.[counterName] ?? 0
  ), name);
}

async function savedContent(page: Page): Promise<unknown> {
  return page.evaluate(() => JSON.parse(window.localStorage.getItem("sigma-studio:e2e-document") ?? "null")?.content ?? null);
}

test("showing only the result folds the before text and drops every change mark, on the continuation too, and switching back restores the diff", async ({ page }) => {
  await open(page, [replaceWithRows(LONG_ROWS)]);
  const card = pageCard(page, "para_target").locator("[data-ai-proposal-card]");
  const before = page.locator('.page-flow [data-sigma-doc-id="para_target"]').first();
  const content = card.locator("[data-ai-proposal-content]");
  const replica = page.locator("[data-flow-extension-replica]").first();

  // 既定は差分の表示: 本文の変更前は薄い赤、カードは変わった単語の印と追加側の下地。
  await expect(before).toHaveClass(/text-flow-change-before/);
  await expect(before).toBeVisible();
  await expect(content).toHaveAttribute("data-presentation", "diff");
  await expect(content.locator('[style*="--ai-proposal-word-added-mark"]').first()).toBeAttached();
  await expect(content.locator('[data-change="added"]')).toHaveCount(1);
  await expect(replica).toBeAttached();
  await expect(replica.locator('[data-change="added"]').first()).toBeAttached();
  const diffCardTop = (await card.boundingBox())!.y;
  const beforeTop = (await before.boundingBox())!.y;

  await pageProposalControls(page).getByRole("button", { name: "適用後だけを表示", exact: true }).click();

  // 変更前の本文は畳まれ (描画矩形を持たない)、カードがその位置に上がる。
  await expect(before).toHaveClass(/text-flow-change-collapsed/);
  await expect(before).toBeHidden();
  await expect.poll(async () => (await card.boundingBox())!.y).toBeLessThan(diffCardTop);
  expect((await card.boundingBox())!.y).toBeGreaterThanOrEqual(beforeTop - 24);
  // カードは印も下地も無い適用後の内容だけ。
  await expect(content).toHaveAttribute("data-presentation", "after");
  await expect(content).toContainText("提案で書き換えた段落です。");
  await expect(content.locator('[style*="--ai-proposal-word-"]')).toHaveCount(0);
  await expect(content.locator("[data-change]")).toHaveCount(0);
  await expect(pageProposalControls(page).getByRole("button", { name: "変更箇所を表示", exact: true })).toHaveAttribute("aria-pressed", "true");
  // 改ページで切れた続き (複製) も同じ表示。
  await expect(replica).toBeAttached();
  await expect(replica.locator('[data-ai-proposal-content][data-presentation="after"]').first()).toBeAttached();
  await expect(replica.locator("[data-change]")).toHaveCount(0);
  await expect(replica).toContainText(`適用後に並ぶ行${LONG_ROWS - 1}`);
  // バーは 1 行のまま、操作は押せる。
  expect((await pageProposalControls(page).locator("[data-ai-proposal-bar]").boundingBox())!.height).toBeLessThanOrEqual(40);
  for (const name of ["破棄", "適用", "内容を隠す", "変更箇所を表示"]) {
    await expectHittable(pageProposalControls(page).getByRole("button", { name, exact: true }));
  }
  // ふつうの置き換え・挿入は適用後の姿に組めるので、注記の代わりの経路は通らない。
  expect(await counter(page, RESULT_ONLY_COUNTER)).toBe(0);
  await expect(pageProposalControls(page).locator("[data-ai-proposal-result-notice]")).toHaveCount(0);

  await pageProposalControls(page).getByRole("button", { name: "変更箇所を表示", exact: true }).click();

  await expect(before).toBeVisible();
  await expect(before).toHaveClass(/text-flow-change-before/);
  await expect(content).toHaveAttribute("data-presentation", "diff");
  await expect(content.locator('[style*="--ai-proposal-word-added-mark"]').first()).toBeAttached();
  await expect.poll(async () => Math.abs((await card.boundingBox())!.y - diffCardTop)).toBeLessThanOrEqual(1);
});

test("the applied result is the same whether or not only the result is shown", async ({ page }) => {
  await open(page, [replaceWithRows(3)]);
  await pageProposalControls(page).getByRole("button", { name: "適用", exact: true }).click();
  await expect(pageCard(page, "para_target")).toHaveCount(0);
  const appliedFromDiff = await savedContent(page);

  await open(page, [replaceWithRows(3)]);
  await pageProposalControls(page).getByRole("button", { name: "適用後だけを表示", exact: true }).click();
  await expect(page.locator('.page-flow [data-sigma-doc-id="para_target"]').first()).toBeHidden();
  await pageProposalControls(page).getByRole("button", { name: "適用", exact: true }).click();
  await expect(pageCard(page, "para_target")).toHaveCount(0);

  expect(await savedContent(page)).toEqual(appliedFromDiff);
  // 適用後の本文は畳まれずに描かれる (畳む印は提案と一緒に消える)。
  const applied = page.locator('.page-flow [data-sigma-doc-id="para_target"]').first();
  await expect(applied).toBeVisible();
  await expect(applied).toContainText("提案で書き換えた段落です。");
  await expect(page.locator(".page-flow .text-flow-change-collapsed")).toHaveCount(0);
});

test("a folded before block takes no edit while only the result is shown", async ({ page }) => {
  await open(page, [replaceWithRows(1, "para_pad_1")]);
  const card = pageCard(page, "para_pad_1").locator("[data-ai-proposal-card]");
  await pageProposalControls(page).getByRole("button", { name: "適用後だけを表示", exact: true }).click();
  const folded = page.locator('.page-flow [data-sigma-doc-id="para_pad_1"]').first();
  await expect(folded).toBeHidden();
  const previous = page.locator('.page-flow [data-sigma-doc-id="para_pad_0"]').first();
  await previous.click();
  // 直前の段落の末尾で Delete: 畳んだ変更前を結合しようとする編集は通らない。
  await previous.evaluate((element) => {
    const text = element.querySelector("p, h1, h2, h3") ?? element;
    const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
    let last: Text | null = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) last = node as Text;
    const selection = window.getSelection()!;
    selection.collapse(last ?? text, last ? last.length : 0);
  });
  await page.keyboard.press("Delete");
  await expect(page.locator(".text-flow-edit-guard-notice").first())
    .toHaveText("適用後だけを表示している間は、隠している変更前を編集できません。「変更箇所を表示」に戻すと編集できます。");
  await page.keyboard.type("X");

  const saved = () => page.evaluate(() => {
    const document = JSON.parse(window.localStorage.getItem("sigma-studio:e2e-document") ?? "null");
    const textOf = (id: string) => document?.content?.find((block: { id: string }) => block.id === id)
      ?.children?.map((node: { text?: string }) => node.text ?? "").join("");
    return { pad0: textOf("para_pad_0"), pad1: textOf("para_pad_1") };
  });
  // 前の段落には打てる (畳んだブロックだけが守られる)。
  await expect.poll(async () => (await saved()).pad0).toBe("続きの本文 1X");
  expect((await saved()).pad1).toBe("続きの本文 2");
  await expect(card).toBeVisible();
  await expect(folded).toBeHidden();
});

test("showing only the result hides the before shape and draws the proposed shape without its outline", async ({ page }) => {
  await open(page, [bodyAndShape()]);
  const beforeShape = page.locator('.overlay-shape.ai-diff-before-shape[data-overlay-shape-id="bar_shape"]').first();
  await expect(beforeShape).toHaveCSS("opacity", "1");
  await expect(pageProposalControls(page).getByRole("button", { name: "変更前を隠す", exact: true })).toBeVisible();

  await pageProposalControls(page).getByRole("button", { name: "適用後だけを表示", exact: true }).click();

  await expect(beforeShape).toHaveCSS("opacity", "0");
  await expect(beforeShape).toHaveCSS("pointer-events", "none");
  const resultShape = page.locator('.overlay-shape.ai-result-only-shape[data-overlay-shape-id="bar_shape"]').first();
  await expect(resultShape).toBeVisible();
  await expect(resultShape).toHaveCSS("outline-style", "none");
  await expect(page.locator('.overlay-shape.ai-diff-after-shape[data-overlay-shape-id="bar_shape"]')).toHaveCount(0);
  // 変更前は隠れているので「変更前を隠す」は出さない。
  await expect(pageProposalControls(page).getByRole("button", { name: "変更前を隠す", exact: true })).toHaveCount(0);

  await pageProposalControls(page).getByRole("button", { name: "変更箇所を表示", exact: true }).click();
  await expect(beforeShape).toHaveCSS("opacity", "1");
  await expect(page.locator('.overlay-shape.ai-diff-after-shape[data-overlay-shape-id="bar_shape"]').first()).toBeVisible();
});

const RESULT_ONLY_LOCK = "適用後だけを表示している間は、隠している変更前を編集できません。「変更箇所を表示」に戻すと編集できます。";

/** 保存された段落の文字。 */
async function savedText(page: Page, id: string): Promise<string | undefined> {
  return page.evaluate((blockId) => {
    const saved = JSON.parse(window.localStorage.getItem("sigma-studio:e2e-document") ?? "null");
    return saved?.content?.find((block: { id: string }) => block.id === blockId)
      ?.children?.map((node: { text?: string }) => node.text ?? "").join("");
  }, id);
}

/** 段落の文字の端にキャレットを置く (macOS の合成キーに頼らない)。 */
async function placeCaret(page: Page, id: string, edge: "start" | "end"): Promise<void> {
  const block = page.locator(`.page-flow [data-sigma-doc-id="${id}"]`).first();
  await block.click();
  // 焦点を受けた直後の編集面は、少し後に DOM の選択を自分の状態へ合わせ直す (ProseMirror の focus)。
  // 置いた選択がそれで戻されたら置き直す。
  await expect.poll(() => block.evaluate((element, at) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node as Text);
    const target = at === "start" ? texts[0] : texts.at(-1);
    const node = target ?? element;
    const offset = at === "start" || !target ? 0 : target.length;
    const selection = window.getSelection()!;
    if (selection.anchorNode === node && selection.anchorOffset === offset) return true;
    selection.collapse(node, offset);
    return false;
  }, edge)).toBe(true);
}

test("Backspace at the start of the paragraph after the card does not join it into the folded before block", async ({ page }) => {
  // カードは para_pad_1 の後ろに入るので、para_pad_2 は別の編集面の先頭: Backspace は面をまたぐ結合になる。
  await open(page, [replaceWithRows(1, "para_pad_1")]);
  const card = pageCard(page, "para_pad_1").locator("[data-ai-proposal-card]");
  await pageProposalControls(page).getByRole("button", { name: "適用後だけを表示", exact: true }).click();
  const folded = page.locator('.page-flow [data-sigma-doc-id="para_pad_1"]').first();
  await expect(folded).toBeHidden();

  await placeCaret(page, "para_pad_2", "start");
  await page.keyboard.press("Backspace");
  await expect(page.locator(".text-flow-edit-guard-notice").first()).toHaveText(RESULT_ONLY_LOCK);
  // キャレットは見えないブロックへ移らず、その場に打てる。
  await page.keyboard.type("Y");

  await expect.poll(() => savedText(page, "para_pad_2")).toBe("Y続きの本文 3");
  expect(await savedText(page, "para_pad_1")).toBe("続きの本文 2");
  await expect(folded).toBeHidden();
  await expect(card).toBeVisible();
});

test("Enter at the end of the paragraph before a folded block adds a paragraph and leaves the folded block alone", async ({ page }) => {
  await open(page, [replaceWithRows(1, "para_pad_1")]);
  await pageProposalControls(page).getByRole("button", { name: "適用後だけを表示", exact: true }).click();
  await expect(page.locator('.page-flow [data-sigma-doc-id="para_pad_1"]').first()).toBeHidden();

  await placeCaret(page, "para_pad_0", "end");
  await page.keyboard.press("Enter");
  await page.keyboard.type("新しい段落");

  await expect.poll(() => page.evaluate(() => {
    const saved = JSON.parse(window.localStorage.getItem("sigma-studio:e2e-document") ?? "null");
    const ids: string[] = saved?.content?.map((block: { id: string }) => block.id) ?? [];
    const index = ids.indexOf("para_pad_0");
    const next = saved?.content?.[index + 1];
    return next?.children?.map((node: { text?: string }) => node.text ?? "").join("");
  })).toBe("新しい段落");
  expect(await savedText(page, "para_pad_1")).toBe("続きの本文 2");
  await expect(page.locator('.page-flow [data-sigma-doc-id="para_pad_1"]').first()).toBeHidden();
});

test("undo cannot change a folded block it cannot show, and works again once the changes are shown", async ({ page }) => {
  await open(page, [replaceWithRows(1, "para_pad_1")]);
  // 差分の表示のまま対象の段落を直す (保留中の対象はロックしない)。
  await placeCaret(page, "para_pad_1", "end");
  await page.keyboard.type("Z");
  await expect.poll(() => savedText(page, "para_pad_1")).toBe("続きの本文 2Z");

  await pageProposalControls(page).getByRole("button", { name: "適用後だけを表示", exact: true }).click();
  await expect(page.locator('.page-flow [data-sigma-doc-id="para_pad_1"]').first()).toBeHidden();
  const undo = page.getByRole("button", { name: "元に戻す", exact: true });
  await undo.click();
  await expect(page.locator(".save-state").first()).toContainText(RESULT_ONLY_LOCK);
  expect(await savedText(page, "para_pad_1")).toBe("続きの本文 2Z");

  await pageProposalControls(page).getByRole("button", { name: "変更箇所を表示", exact: true }).click();
  await undo.click();
  await expect.poll(() => savedText(page, "para_pad_1")).toBe("続きの本文 2");
});

test("search does not find text in a folded block, and replacing cannot rewrite it unseen", async ({ page }) => {
  await open(page, [replaceWithRows(1, "para_pad_1")]);
  await pageProposalControls(page).getByRole("button", { name: "適用後だけを表示", exact: true }).click();
  await expect(page.locator('.page-flow [data-sigma-doc-id="para_pad_1"]').first()).toBeHidden();

  await page.getByRole("button", { name: "検索置換", exact: true }).click();
  const widget = page.locator(".find-widget");
  const query = widget.getByRole("textbox", { name: "検索", exact: true });
  await query.fill("続きの本文 2");
  await expect(widget.locator(".find-count")).toHaveText("0 件");
  await query.press("Enter");
  await expect(page.locator(".save-state").first()).toContainText("検索結果がありません");

  // 見える段落と畳んだ段落の両方に当たる置換は、畳んだ段落を見えないまま書き換えるので断る。
  await query.fill("続きの本文");
  await expect(widget.locator(".find-count")).toHaveText("3 件");
  await widget.getByRole("button", { name: "置換を開く", exact: true }).click();
  await widget.getByRole("textbox", { name: "置換", exact: true }).fill("本文");
  await widget.getByRole("button", { name: "すべて置換", exact: true }).click();
  await expect(page.locator(".save-state").first()).toContainText(RESULT_ONLY_LOCK);
  expect(await savedText(page, "para_pad_1")).toBe("続きの本文 2");
  expect(await savedText(page, "para_pad_0")).toBe("続きの本文 1");

  // 差分の表示に戻すと、畳んでいた段落も探せる (外を押すと検索の枠は閉じるので開き直す)。
  await pageProposalControls(page).getByRole("button", { name: "変更箇所を表示", exact: true }).click();
  if (!(await widget.isVisible())) {
    await page.getByRole("button", { name: "検索置換", exact: true }).click();
  }
  await expect(widget.locator(".find-count")).toHaveText("4 件");
});

test("Backspace inside the same editor after a folded block is refused, and the page shows what is saved", async ({ page }) => {
  // para_pad_1 と para_pad_2 を消す提案: カードは para_pad_1 の後ろ。para_pad_2 は次の編集面の先頭に畳まれ、
  // para_pad_3 は同じ編集面でその直後にある (面の中の結合になる)。
  const original = createDocument().content;
  const block = (id: string) => original.find((candidate) => candidate.id === id)!;
  const deletion: DesktopMcpEditProposalSummary = {
    ...proposal("proposal_delete", {
      summary: "段落を消す",
      plan: ["段落を消す"],
      warnings: [],
      operations: [],
      mutationOperations: [{ operation: "deleteBlocks", summary: "段落を削除", blockIds: ["para_pad_1", "para_pad_2"] }],
    }, ["para_pad_1", "para_pad_2"]),
    mergeBasis: { version: 1, entities: {
      para_pad_1: { kind: "block", value: block("para_pad_1") as never },
      para_pad_2: { kind: "block", value: block("para_pad_2") as never },
    } },
  };
  await open(page, [deletion]);
  await pageProposalControls(page).getByRole("button", { name: "適用後だけを表示", exact: true }).click();
  const folded = page.locator('.page-flow [data-sigma-doc-id="para_pad_2"]').first();
  await expect(folded).toBeHidden();
  const following = page.locator('.page-flow [data-sigma-doc-id="para_pad_3"]').first();

  await placeCaret(page, "para_pad_3", "start");
  await page.keyboard.press("Backspace");
  await expect(page.locator(".text-flow-edit-guard-notice").first()).toHaveText(RESULT_ONLY_LOCK);

  // 画面にも保存にも para_pad_3 はそのまま残り、畳んだ段落も変わらない。
  await expect(following).toBeVisible();
  await expect(following).toHaveText("続きの本文 4");
  expect(await savedText(page, "para_pad_3")).toBe("続きの本文 4");
  expect(await savedText(page, "para_pad_2")).toBe("続きの本文 3");
  // 以後もその面で打てる (変更口が断り続ける状態にならない)。
  await page.keyboard.type("Z");
  await expect.poll(() => savedText(page, "para_pad_3")).toBe("Z続きの本文 4");
});

test("undo cannot move a shape whose before state is hidden while only the result is shown", async ({ page }) => {
  const document = createDocument();
  const shape = document.pageLayout!.overlay!.overlaySnapshot!.shapes[0]!;
  const target = document.content.find((block) => block.id === "para_target")!;
  await open(page, [{ ...bodyAndShape(), mergeBasis: { version: 1, entities: {
    para_target: { kind: "block", value: target as never },
    bar_shape: { kind: "shape", value: shape as never },
  } } }], document);
  const savedX = () => page.evaluate(() => {
    const saved = JSON.parse(window.localStorage.getItem("sigma-studio:e2e-document") ?? "null");
    return saved?.pageLayout?.overlay?.overlaySnapshot?.shapes?.find((candidate: { id?: string }) => candidate.id === "bar_shape")?.x ?? null;
  });
  // 差分の表示のまま、人が図形を動かす (保留中の対象はロックしない)。
  const before = page.locator('.overlay-shape.ai-diff-before-shape[data-overlay-shape-id="bar_shape"]').first();
  await grabShapeFromBody(page, before);
  const box = (await before.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect.poll(savedX).not.toBe(60);
  const moved = await savedX();
  // 図形の編集を抜けてから紙面のカードを押す (編集中の図形の層が上に重なる): Escape で選択を外し、本文を押す。
  await page.keyboard.press("Escape");
  const body = page.locator('.page-flow [data-sigma-doc-id="para_pad_0"]').first();
  const bodyBox = (await body.boundingBox())!;
  await page.mouse.click(bodyBox.x + 40, bodyBox.y + bodyBox.height / 2);
  await expect(page.locator('[data-overlay-editing="true"]')).toHaveCount(0);

  await pageProposalControls(page).getByRole("button", { name: "適用後だけを表示", exact: true }).click();
  await expect(before).toHaveCSS("opacity", "0");
  const undo = page.getByRole("button", { name: "元に戻す", exact: true });
  await undo.click();
  await expect(page.locator(".save-state").first()).toContainText(RESULT_ONLY_LOCK);
  expect(await savedX()).toBe(moved);

  // 差分の表示に戻せば巻き戻せる (図形の編集の後の 1 回目の取り消しは見た目の変化が無いことがある。learnings 参照)。
  await pageProposalControls(page).getByRole("button", { name: "変更箇所を表示", exact: true }).click();
  for (let attempt = 0; attempt < 2 && await savedX() !== 60; attempt += 1) {
    await undo.click();
    await expect.poll(savedX, { timeout: 3_000 }).toBe(60).catch(() => undefined);
  }
  expect(await savedX()).toBe(60);
});

/** 図形を足した教材 (固定先の段落と x を指定)。 */
function withShapes(...shapes: Array<{ id: string; anchorBlockId: string; x: number }>): SigmaDocument {
  const document = createDocument();
  const snapshot = document.pageLayout!.overlay!.overlaySnapshot!;
  const added = shapes.map(({ id, anchorBlockId, x }) => {
    const shape = rectangle(id, anchorBlockId) as OverlayShape & { anchor: { dx: number } };
    return { ...shape, x, anchor: { ...shape.anchor, dx: x } } as OverlayShape;
  });
  return {
    ...document,
    pageLayout: { ...document.pageLayout, overlay: { ...document.pageLayout!.overlay, overlaySnapshot: { ...snapshot, shapes: [...snapshot.shapes, ...added] } } },
  } as SigmaDocument;
}

/** 保存された図形 (保存がまだなら null)。 */
async function savedShape(page: Page, id: string): Promise<{ x?: number; anchor?: { blockId?: string; dx?: number; dy?: number } } | null> {
  return page.evaluate((shapeId) => {
    const saved = JSON.parse(window.localStorage.getItem("sigma-studio:e2e-document") ?? "null");
    return saved?.pageLayout?.overlay?.overlaySnapshot?.shapes?.find((shape: { id?: string }) => shape.id === shapeId) ?? null;
  }, id);
}

test("a paragraph a shape hangs from is not folded for the result only, and moving the shape saves its anchor", async ({ page }) => {
  await open(page, [replaceWithRows(1)], withShapes({ id: "anchored_shape", anchorBlockId: "para_target", x: 60 }));
  const card = pageCard(page, "para_target").locator("[data-ai-proposal-card]");
  const target = page.locator('.page-flow [data-sigma-doc-id="para_target"]').first();
  await pageProposalControls(page).getByRole("button", { name: "適用後だけを表示", exact: true }).click();

  // 畳んだブロックに固定された図形を作らない: 図形が固定された段落は畳まず、カードに注記を添えて数える。
  await expect(card.locator("[data-ai-proposal-content]")).toHaveAttribute("data-presentation", "after");
  await expect(pageProposalControls(page).locator("[data-ai-proposal-result-notice]")).toBeVisible();
  await expect(target).toBeVisible();
  await expect(target).not.toHaveClass(/text-flow-change-collapsed/);
  expect(await counter(page, RESULT_ONLY_COUNTER)).toBeGreaterThan(0);

  // 適用後だけのまま図形を動かすと、保存される固定も動かした位置に合わせて更新される。
  // 図形の下半分は承認バー (図形より上の層) に隠れる。見えている上端を掴む。
  const preview = page.locator('.page-overlay-preview .overlay-shape[data-overlay-shape-id="anchored_shape"]').first();
  const previewBox = (await preview.boundingBox())!;
  await grabShapeFromBody(page, { x: previewBox.x + previewBox.width / 2, y: previewBox.y + 6 });
  const box = (await page.locator('.overlay-canvas-editor .overlay-shape[data-overlay-shape-id="anchored_shape"]').first().boundingBox())!;
  // 上端すぐは辺のつまみ。その下の、まだバーに隠れていない帯を掴む。
  await page.mouse.move(box.x + box.width / 2, box.y + 14);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 80, box.y + 14, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await savedShape(page, "anchored_shape"))?.anchor?.dx ?? 60).toBeGreaterThan(100);
  const moved = await savedShape(page, "anchored_shape");
  expect(moved?.anchor?.blockId).toBe("para_target");

  // 図形の編集を抜けてから切り替えを戻す (編集中の図形の層が上に重なる)。位置も保存も変わらない。
  await page.keyboard.press("Escape");
  const body = page.locator('.page-flow [data-sigma-doc-id="para_pad_0"]').first();
  const bodyBox = (await body.boundingBox())!;
  await page.mouse.click(bodyBox.x + 40, bodyBox.y + bodyBox.height / 2);
  await expect(page.locator('[data-overlay-editing="true"]')).toHaveCount(0);
  const shown = page.locator('.page-overlay-preview .overlay-shape[data-overlay-shape-id="anchored_shape"]').first();
  const beforeToggle = (await shown.boundingBox())!;
  await pageProposalControls(page).getByRole("button", { name: "変更箇所を表示", exact: true }).click();
  await expect(card.locator("[data-ai-proposal-content]")).toHaveAttribute("data-presentation", "diff");
  await expect.poll(async () => Math.abs((await shown.boundingBox())!.x - beforeToggle.x)).toBeLessThanOrEqual(1);
  expect(Math.abs((await shown.boundingBox())!.y - beforeToggle.y)).toBeLessThanOrEqual(1);
  expect((await savedShape(page, "anchored_shape"))?.anchor).toEqual(moved?.anchor);
});

test("moving another shape while only the result is shown is saved even when a hidden shape hangs from a shown paragraph", async ({ page }) => {
  const document = withShapes({ id: "other_shape", anchorBlockId: "para_pad_0", x: 420 });
  const shape = document.pageLayout!.overlay!.overlaySnapshot!.shapes[0]!;
  const target = document.content.find((block) => block.id === "para_target")!;
  await open(page, [{ ...bodyAndShape(), mergeBasis: { version: 1, entities: {
    para_target: { kind: "block", value: target as never },
    bar_shape: { kind: "shape", value: shape as never },
  } } }], document);
  await pageProposalControls(page).getByRole("button", { name: "適用後だけを表示", exact: true }).click();
  await expect(page.locator('.overlay-shape.ai-diff-before-shape[data-overlay-shape-id="bar_shape"]').first()).toHaveCSS("opacity", "0");

  // 保存時の付け替えは、隠した図形 (bar_shape) の保存済みの固定を測り直して書き換えない (書き換えると
  // 変更口が保存全体を断る)。
  const other = page.locator('.page-overlay-preview .overlay-shape[data-overlay-shape-id="other_shape"]').first();
  await grabShapeFromBody(page, other);
  const box = (await page.locator('.overlay-canvas-editor .overlay-shape[data-overlay-shape-id="other_shape"]').first().boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await savedShape(page, "other_shape"))?.x ?? 420).toBeGreaterThan(450);
  expect((await savedShape(page, "bar_shape"))?.anchor).toEqual({ type: "block", blockId: "para_shape_anchor", dx: 60, dy: 24 });
  await expect(page.locator(".save-state").first()).not.toContainText(RESULT_ONLY_LOCK);
});

test("deleting a block while only the result is shown re-anchors every shape on it, the hidden one too, and it sits right once the changes are shown", async ({ page }) => {
  const document = withShapes({ id: "other_shape", anchorBlockId: "para_shape_anchor", x: 420 });
  const shape = document.pageLayout!.overlay!.overlaySnapshot!.shapes[0]!;
  const target = document.content.find((block) => block.id === "para_target")!;
  await open(page, [{ ...bodyAndShape(), mergeBasis: { version: 1, entities: {
    para_target: { kind: "block", value: target as never },
    bar_shape: { kind: "shape", value: shape as never },
  } } }], document);
  const hiddenBefore = page.locator('.overlay-shape.ai-diff-before-shape[data-overlay-shape-id="bar_shape"]').first();
  await pageProposalControls(page).getByRole("button", { name: "適用後だけを表示", exact: true }).click();
  await expect(hiddenBefore).toHaveCSS("opacity", "0");

  // 削除の付け替えは直前の計測を基準にする。開いた直後は基準がまだ無いので、先に 1 文字打って測らせる。
  await placeCaret(page, "para_pad_3", "end");
  await page.keyboard.type("!");
  await expect.poll(() => savedText(page, "para_pad_3")).toBe("続きの本文 4!");
  // 両方の図形 (隠した変更前の bar_shape と、ふつうの other_shape) がぶら下がる段落を、前の段落へ結合して消す。
  await placeCaret(page, "para_shape_anchor", "start");
  await page.keyboard.press("Backspace");
  await expect.poll(() => savedText(page, "para_pad_3")).toBe("続きの本文 4!図形がぶら下がる段落です。");

  // 隠した図形も同じように付け替わる (消えた固定先からの選び直しは変更口が通す)。
  await expect.poll(async () => (await savedShape(page, "bar_shape"))?.anchor?.blockId ?? "para_shape_anchor").not.toBe("para_shape_anchor");
  const [bar, other] = [await savedShape(page, "bar_shape"), await savedShape(page, "other_shape")];
  expect(bar?.anchor?.blockId).toBe(other?.anchor?.blockId);
  expect(bar?.anchor?.dy).toBe(other?.anchor?.dy);
  await expect(page.locator(".save-state").first()).not.toContainText(RESULT_ONLY_LOCK);

  // 表示を戻すと、隠していた図形は消した段落の高さぶん上へ詰まった位置 (同じ固定のふつうの図形と同じ高さ) にある。
  await pageProposalControls(page).getByRole("button", { name: "変更箇所を表示", exact: true }).click();
  await expect(hiddenBefore).toHaveCSS("opacity", "1");
  const otherShown = page.locator('.page-overlay-preview .overlay-shape[data-overlay-shape-id="other_shape"]').first();
  await expect.poll(async () => Math.abs((await hiddenBefore.boundingBox())!.y - (await otherShown.boundingBox())!.y)).toBeLessThanOrEqual(1);
});
