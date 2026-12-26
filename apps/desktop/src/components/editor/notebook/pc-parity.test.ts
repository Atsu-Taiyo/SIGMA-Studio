import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listImportKinds } from "@/components/transfer/import-kinds";
import { listOutputFormats } from "@/components/transfer/output-formats";
import { ja } from "@/lib/i18n/dictionaries/ja";
import type { Translate } from "@/lib/i18n";
import { EDITOR_COMMAND_SHORTCUTS } from "@/lib/editor-command-shortcuts";
import { boxActions } from "../box-actions";
import { SHAPE_MENU_ICONS } from "../overlay-canvas/context-menu";
import { buildLineToolItems, buildShapeGallerySections } from "../overlay-canvas/shape-gallery";
import type { FormatControl } from "../overlay-canvas/shape-action-menu";
import type { SelectionToolbarTextBinding } from "../editor-shell/selection-toolbar/binding";
import type { OverlaySelectionStylePatch } from "../page-overlay-types";
import { isMissing, parityRows, PC_PARITY, type ParityRow } from "../../../../tests/helpers/ipad-pc-parity";

const HERE = import.meta.dirname, EDITOR = join(HERE, ".."), ROOT = join(HERE, "../../../../../..");
const DOC = join(ROOT, "docs/ipad-pc-parity.md");

type Operations<T> = { [K in keyof T]-?: NonNullable<T[K]> extends (...args: never[]) => unknown ? K : never }[keyof T];
/** Lists of types: the type check fails when the editor of the material gets another one, and the test then asks for its row. */
const FORMATS: Record<FormatControl, true> = { text: true, stroke: true, fill: true, lineStyle: true, lineEndpoints: true, opacity: true };
const STYLES: Record<keyof OverlaySelectionStylePatch, true> = {
  color: true, fillColor: true, strokeOpacity: true, fillOpacity: true, fill: true, dash: true, roughness: true, rounded: true, size: true, opacity: true, arrowheadStart: true, arrowheadEnd: true,
};
const TEXT: Record<Operations<SelectionToolbarTextBinding>, true> = {
  toggleInline: true, applyBlockStyle: true, applyBlockStructure: true, setFontSize: true, stepFontSize: true, toggleBoxed: true, selectBoxedVariant: true,
  setBoxedPaddingY: true, setBoxedRoundness: true, setTextColor: true, setTextBackgroundColor: true, applyTextAlign: true, insertBoxBlock: true,
};

/** The words of a menu, each of which is something to press. `except`: titles, hints and messages among them. */
function words(section: object, except: RegExp, prefix = ""): string[] {
  return Object.entries(section).flatMap(([key, value]) => {
    if (typeof value === "object") return words(value, except, prefix + key + ".");
    return except.test(prefix + key) ? [] : [prefix + key];
  });
}
const raw = ((key: string) => key) as Translate<"shape"> & Translate<"chrome">;
const tools = [...buildLineToolItems(raw), ...buildShapeGallerySections(raw).flatMap(section => section.items)];
/** Everything the editor of the material offers, by the list it is in. */
const PC: Record<string, string[]> = {
  menu: Object.keys(SHAPE_MENU_ICONS),
  format: Object.keys(FORMATS),
  style: Object.keys(STYLES),
  text: Object.keys(TEXT),
  command: EDITOR_COMMAND_SHORTCUTS.map(command => command.id),
  tool: tools.map(tool => tool.command ?? "image"),
  box: [...boxActions],
  table: words(ja.shape.table, /^(formula\.|mixed|fontSizeAria|moveMenu|placeHint|dragHint)/),
  // `hintsArea` is a name which goes into the words of `addArea` and `deleteArea`.
  body: words(ja.editor.pageMenu, /^hintsArea$/),
  app: words(ja.chrome.appMenu, /(^aria$|\.label$|^insert\.shape$)/),
  output: listOutputFormats({ isDesktopApp: true, isEmbedded: false, isNotebook: false }, raw).map(format => format.value),
  import: listImportKinds({ readsPdf: true, here: { content: true, image: true } }, raw).map(kind => kind.value),
  // `math.label` is the button: the rest are its tooltip and the panel behind it.
  insert: Object.keys(ja.chrome.insert).filter(key => !["shape", "line"].includes(key)),
  find: words(ja.chrome.search, /^(label|tooltip|openReplace|closeReplace|matchCount|searching)$/),
};

const covers = (pattern: string, id: string) => pattern.endsWith("*") ? id.startsWith(pattern.slice(0, -1)) : pattern === id;
const rows = parityRows(), patterns = rows.flatMap(row => row.pc);
const offered = Object.entries(PC).flatMap(([source, ids]) => ids.map(id => source + ":" + id));

/** The code of the editor of the material, and that of a note on the iPad. */
function sources(dir: string, skip: RegExp): string {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (skip.test(path)) return [];
    if (entry.isDirectory()) return [sources(path, skip)];
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [readFileSync(path, "utf8")] : [];
  }).join("\n");
}
const SKIP = /node_modules|DerivedData|\/tests$|\/Web$|\/Notebook$/;

const CHANGE = { yes: "できる", part: "一部だけ", ribbon: "PC の画面に切り替えたときだけ", no: "できない" };
const plan = (row: ParityRow) => row.change === "yes" ? "済み" : row.unneeded ? "足さない（" + row.unneeded + "）" : "足す";
function page(): string {
  const missing = rows.filter(isMissing);
  return [
    "# iPad と PC でできることの表",
    "",
    "PC の SIGMA Studio でできる編集が、iPad の Σigma Note でもできるかの一覧です。`apps/desktop/tests/helpers/ipad-pc-parity.ts` から作るので、このファイルは直接直しません。",
    "",
    "- PC に操作が増えて表に無いと、`pc-parity.test.ts` が落ちます。行を足してから、`mise exec -- pnpm --dir apps/desktop exec vitest run src/components/editor/notebook/pc-parity.test.ts -u` で作り直します。",
    "- 「iPad で見える」は、PC で付けたものが iPad の紙面に出るかです。紙面を描く部品が PC と同じなので、紙に残るものはどれも見えます。紙に残らない操作は「—」です。",
    "- 「PC の画面に切り替えたときだけ」は、文字の道具の「書式・数式ツール」から PC と同じ帯を開けば変えられるものです。",
    "",
    `全部で ${rows.length} 項目。iPad でできるもの ${rows.filter(row => row.change === "yes").length}、足すもの ${missing.length}、足さないもの ${rows.filter(row => row.unneeded).length}。`,
    ...Object.entries(PC_PARITY).flatMap(([group, list]) => ["", "## " + group, "",
      "| 操作 | PC にある | iPad で見える | iPad で変えられる | 足すかどうか |", "| --- | --- | --- | --- | --- |",
      ...list.map(row => `| ${row.name} | ある | ${group === "ノートの扱い" || row.unneeded ? "—" : "見える"} | ${CHANGE[row.change]}${row.note ? "。" + row.note : ""} | ${plan(row)} |`)]),
    "",
    "## PC にも無いもの",
    "",
    "図形の影、図形の塗りの模様（斜線などはグラフの塗りだけ）、表のセルの結合と塗り、ふりがなは、PC にも変える所がありません。",
    "",
  ].join("\n");
}

describe("what a note on the iPad can do", () => {
  it("has a row for everything the editor of the material offers", () => {
    expect(offered.filter(id => !patterns.some(pattern => covers(pattern, id)))).toEqual([]);
  });
  it("names nothing the editor of the material no longer has", () => {
    const code = sources(EDITOR, /\/notebook$/) + sources(join(ROOT, "apps/desktop/src/lib"), /$^/);
    expect(patterns.filter(pattern => pattern.startsWith("code:") ? !code.includes(pattern.slice(5)) : !offered.some(id => covers(pattern, id)))).toEqual([]);
    expect(patterns.filter((pattern, i) => patterns.indexOf(pattern) !== i)).toEqual([]);
  });
  it("has the way in which each row tells", () => {
    const code = sources(HERE, SKIP) + sources(join(ROOT, "apps/ipad"), SKIP) + readFileSync(join(EDITOR, "EditorShell.tsx"), "utf8");
    expect(rows.flatMap(row => row.at ?? []).filter(way => !code.includes(way))).toEqual([]);
    expect(rows.filter(row => (row.change === "yes" || row.change === "part") && !row.at?.length).map(row => row.name)).toEqual([]);
  });
  it("is written down for people", async () => {
    await expect(page()).toMatchFileSnapshot(DOC);
  });
});
