import type { OutputProfileName, SigmaDocument } from "@/features/document";
import type { AppLocale } from "@/lib/i18n";
import { resolveOutputProfile } from "@/lib/print-renderer";
import { areStructurallyEqual } from "@/lib/structural-equality";

export type ComparisonBase = { document: SigmaDocument; revision: number } & (
  { afterRevision: number } | { draftBaseRevision: number }
);

type Rect = { left: number; top: number; width: number; height: number };
type Target = Rect & { id: string; problem: boolean };
export type PageTargets = Target[];
type Pair = { beforePage: number | null; afterPage: number | null };
type Region = Rect & { targetIds: string[] };
export type Difference = Pair & {
  kind: "unchanged" | "modified" | "added" | "removed";
  regions: Region[];
  image?: string;
};

type Paper = { pageCount: number; pageWidthMm: number; pageHeightMm: number };
export function comparisonReport(base: ComparisonBase, document: SigmaDocument, profile: OutputProfileName,
  before: Paper, after: Paper, fontsChanged: boolean, pages: Difference[]) {
  const warnings: string[] = [];
  if (base.document.docId !== document.docId) warnings.push("教材 ID が異なるため、ページの対応は目安です。");
  if (before.pageWidthMm !== after.pageWidthMm || before.pageHeightMm !== after.pageHeightMm) {
    warnings.push("用紙寸法が異なります。拡大縮小せず左上を揃えて比較しました。");
  }
  if (fontsChanged) warnings.push("紙面で使われるフォントの指定が異なります。");
  if (!areStructurallyEqual(resolveOutputProfile(base.document, profile), resolveOutputProfile(document, profile))) {
    warnings.push("同じ出力プロファイルで解答などの表示設定が異なります。配布前に両方の紙面を確認してください。");
  }
  if ("draftBaseRevision" in base && base.draftBaseRevision !== base.revision) {
    warnings.push("下書きの基準版ではなく、現在の共有教材と、そこへ下書きを重ねた結果を比較しました。");
  }
  const paper = ({ pageCount, pageWidthMm, pageHeightMm }: Paper) => ({ pageCount, pageWidthMm, pageHeightMm });
  return {
    before: { ...paper(before), revision: base.revision },
    after: { ...paper(after), ...("afterRevision" in base ? { revision: base.afterRevision } : { draftBaseRevision: base.draftBaseRevision }) },
    outputProfile: profile, unit: "css-px", warnings, pages,
    changedPages: pages.filter(p => p.kind === "modified").map(p => p.afterPage!),
    addedPages: pages.filter(p => p.kind === "added").map(p => p.afterPage!),
    removedPages: pages.filter(p => p.kind === "removed").map(p => p.beforePage!),
  };
}

/** The ID-bearing boxes actually visible in the settled PDF windows, not an estimate from SigmaDoc.
 * Runs inside the print page. Keep this function self-contained for ChromiumPage.evaluate. */
export function measureTargets(surface: Element) {
  const fonts = new Set<string>();
  const pages = Array.from(surface.querySelectorAll<HTMLElement>(".paged-surface-pages > .paged-surface-page-slot > .paged-surface-page"), page => {
    // Fractional sheet origins can put one row of the grey preview shadow inside a screenshot.
    // Paint only the outside edge white; unlike trimming pixels this cannot hide a printed rule.
    page.style.boxShadow = "0 0 0 1px white";
    const sheet = page.getBoundingClientRect();
    const targets: PageTargets = [];
    const selector = "[data-problem-id],[data-sigma-doc-id],.overlay-shape[data-overlay-shape-id]:not(.overlay-shape-hit-target)";
    for (const node of page.querySelectorAll<HTMLElement>(selector)) {
      const id = node.dataset.overlayShapeId ?? node.dataset.problemId ?? node.dataset.sigmaDocId;
      if (!id) continue;
      const r = node.getBoundingClientRect();
      const left = Math.max(r.left, sheet.left), right = Math.min(r.right, sheet.right);
      const top = Math.max(r.top, sheet.top), bottom = Math.min(r.bottom, sheet.bottom);
      if (left >= right || top >= bottom || getComputedStyle(node).visibility === "hidden") continue;
      targets.push({ id, problem: !!node.dataset.problemId, left: left - sheet.left, top: top - sheet.top,
        width: right - left, height: bottom - top });
    }
    // Include inline font changes, not just the default family on the outer paragraph.
    const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const parent = walker.currentNode.parentElement;
      if (!parent || !walker.currentNode.textContent?.trim() || parent.closest("style,script,annotation")) continue;
      const style = getComputedStyle(parent);
      if (style.visibility === "visible") fonts.add(style.fontFamily);
    }
    return targets;
  });
  return { pages, fonts: [...fonts].sort() };
}

/** Monotone alignment. Repeated header/footer IDs must not pull an inserted sheet toward the
 * preceding sheet. With no stable IDs, compare in reading order and count excess pages at the end. */
export function pairPages(before: PageTargets[], after: PageTargets[]): Pair[] {
  const keys = (pages: PageTargets[]) => {
    const occurrences = new Map<string, number>();
    const sets = pages.map(page => new Map(page.map(target => [target.id, target.problem ? 8 : 1])));
    for (const ids of sets) for (const id of ids.keys()) occurrences.set(id, (occurrences.get(id) ?? 0) + 1);
    for (const ids of sets) for (const id of ids.keys()) if (occurrences.get(id)! > 1) ids.delete(id);
    return sets;
  };
  const a = keys(before), b = keys(after);
  const m = a.length, n = b.length;
  const choices = new Uint8Array(m * n);
  const scores = new Float64Array(n + 1);
  for (let i = m - 1; i >= 0; i--) {
    let diagonal = 0;
    for (let j = n - 1; j >= 0; j--) {
      // Prefer a pair over two gaps on ties; a real ID match outweighs every position-only tie.
      let paired = diagonal + 1;
      for (const [id, weight] of a[i]) if (b[j].has(id)) paired += weight * (m + n + 1);
      diagonal = scores[j];
      const best = Math.max(paired, scores[j], scores[j + 1]);
      choices[i * n + j] = paired === best ? 0 : best === scores[j] ? 1 : 2;
      scores[j] = best;
    }
  }
  const pairs: Pair[] = [];
  for (let i = 0, j = 0; i < m || j < n;) {
    const step = i === m ? 2 : j === n ? 1 : choices[i * n + j];
    pairs.push({ beforePage: step === 2 ? null : ++i, afterPage: step === 1 ? null : ++j });
  }
  return pairs;
}

/** Compare actual decoded pixels. Neighbouring 12 CSS px tiles form one region; store tight ink
 * bounds, not the tile bounds. Runs in Chromium so the portable CLI needs no native image library. */
export async function comparePagePixels(before: string | null, after: string | null, pair: Pair, scale: number, locale: AppLocale) {
  const load = async (png: string | null) => {
    if (!png) return null;
    const image = new Image();
    image.src = "data:image/png;base64," + png;
    await image.decode();
    return image;
  };
  const left = await load(before), right = await load(after);
  const w = Math.max(left?.width ?? 0, right?.width ?? 0), h = Math.max(left?.height ?? 0, right?.height ?? 0);
  const canvas = document.createElement("canvas");
  const gap = 12 * scale, header = 36 * scale;
  canvas.width = 2 * w + gap;
  canvas.height = h + header;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const ja = locale === "ja";
  ctx.font = "bold " + 14 * scale + (ja ? 'px "M PLUS 1p", sans-serif' : "px sans-serif");
  ctx.fillStyle = "#e6eaef";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const sides = [
    { image: left, x: 0, number: pair.beforePage, label: right ? (ja ? "変更前" : "BEFORE") : (ja ? "削除" : "REMOVED"), color: "#b3382d" },
    { image: right, x: w + gap, number: pair.afterPage, label: left ? (ja ? "変更後" : "AFTER") : (ja ? "追加" : "ADDED"), color: "#006f75" },
  ];
  for (const side of sides) {
    ctx.fillStyle = side.image ? side.color : "#516070";
    ctx.fillRect(side.x, 0, w, header);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(side.number ? side.label + "   /   " + side.number : (ja ? "なし" : "—"), side.x + gap, 23 * scale);
    if (side.image) ctx.drawImage(side.image, side.x, header);
  }
  const regions: Rect[] = [];
  if (!left || !right) {
    regions.push({ left: 0, top: 0, width: w / scale, height: h / scale });
  } else {
    const tile = 12 * scale, columns = Math.ceil(w / tile), rows = Math.ceil(h / tile);
    const occupied = new Map<number, { x0: number; y0: number; x1: number; y1: number }>();
    const a = new Uint32Array(ctx.getImageData(0, header, w, h).data.buffer);
    const b = new Uint32Array(ctx.getImageData(w + gap, header, w, h).data.buffer);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const index = y * w + x;
      if (a[index] === b[index]) continue;
      const key = Math.floor(y / tile) * columns + Math.floor(x / tile);
      const box = occupied.get(key);
      if (!box) occupied.set(key, { x0: x, y0: y, x1: x + 1, y1: y + 1 });
      else {
        box.x0 = Math.min(box.x0, x);
        box.x1 = Math.max(box.x1, x + 1);
        box.y1 = y + 1;
      }
    }
    for (const [start, box] of occupied) {
      const stack = [start];
      occupied.delete(start);
      while (stack.length) {
        const key = stack.pop()!, x = key % columns, y = Math.floor(key / columns);
        for (let j = Math.max(0, y - 1); j <= Math.min(rows - 1, y + 1); j++) {
          for (let i = Math.max(0, x - 1); i <= Math.min(columns - 1, x + 1); i++) {
            const neighbour = j * columns + i, other = occupied.get(neighbour);
            if (!other) continue;
            occupied.delete(neighbour);
            stack.push(neighbour);
            box.x0 = Math.min(box.x0, other.x0);
            box.y0 = Math.min(box.y0, other.y0);
            box.x1 = Math.max(box.x1, other.x1);
            box.y1 = Math.max(box.y1, other.y1);
          }
        }
      }
      regions.push({ left: box.x0 / scale, top: box.y0 / scale, width: (box.x1 - box.x0) / scale, height: (box.y1 - box.y0) / scale });
    }
  }
  if (!regions.length) return null;
  for (const side of sides) {
    if (!side.image) continue;
    ctx.strokeStyle = side.color;
    ctx.fillStyle = side.color + "16";
    ctx.lineWidth = 1.5 * scale;
    for (const r of regions) {
      const x = Math.max(1, r.left - 2), y = Math.max(1, r.top - 2);
      const width = Math.min(w / scale - 1, r.left + r.width + 2) - x;
      const height = Math.min(h / scale - 1, r.top + r.height + 2) - y;
      ctx.fillRect(side.x + x * scale, header + y * scale, width * scale, height * scale);
      ctx.strokeRect(side.x + x * scale, header + y * scale, width * scale, height * scale);
    }
  }
  const png = canvas.toDataURL("image/png").split(",")[1];
  if (!png) throw new Error("差分画像が大きすぎます。");
  return { png, regions };
}

export function pageDifference(pair: Pair, regions: Rect[], targets: PageTargets, image: string): Difference {
  if (!regions.length) return { ...pair, kind: "unchanged", regions: [] };
  return {
    ...pair, kind: pair.beforePage === null ? "added" : pair.afterPage === null ? "removed" : "modified",
    image,
    regions: regions.map(r => ({
      ...r, targetIds: [...new Set(targets.filter(t =>
        t.left < r.left + r.width && t.left + t.width > r.left &&
        t.top < r.top + r.height && t.top + t.height > r.top).map(t => t.id))],
    })),
  };
}
