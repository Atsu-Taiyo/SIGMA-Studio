import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ICONS, iconName, type IconName, type NamedIcon } from "@/components/ui/icons";

/**
 * What a button does has one picture, the one of the desktop app. The screens of the iPad draw it with `Icon`
 * (`components/ui/Icon.tsx`) by the name of what it does (`components/ui/icons.ts`), and take no picture from elsewhere.
 * `tests/browser/same-icons.spec.ts` compares what is drawn with the editor of the material.
 */
const REPO = join(import.meta.dirname, "../../../.."), SCREENS = ["apps/ipad", "apps/desktop/src/components/editor/notebook"], NOT_SCREENS = /^(node_modules|tests|Web|build|Notebook|NotebookUITests|SigmaNotebook\.xcodeproj)$/;
const files = (dir: string): string[] => readdirSync(join(REPO, dir), { withFileTypes: true }).flatMap(entry => {
  const path = `${dir}/${entry.name}`;
  if (entry.isDirectory()) return NOT_SCREENS.test(entry.name) ? [] : files(path);
  return /\.tsx?$/.test(path) && !/\.(test|d)\.tsx?$/.test(path) ? [path] : [];
});
const sources = SCREENS.flatMap(files).map(path => ({ path, text: readFileSync(join(REPO, path), "utf8") }));
const having = (pattern: RegExp) => sources.filter(({ text }) => pattern.test(text)).map(({ path }) => path);

describe("iPad の画面の絵", () => {
  it("絵は Icon で出し、アイコンのライブラリを直接読み込まない", () => {
    expect(sources.length).toBeGreaterThan(60);
    expect(having(/["']lucide(-[a-z]+)?(\/[^"']*)?["']/), "components/ui/icons.ts に操作を足し、<Icon name=…/> で出す").toEqual([]);
  });

  it("自分で描く svg は、紙の上の線と、アプリの印だけ", () => {
    expect(having(/<svg\b|createElementNS\(/).sort()).toEqual([
      "apps/desktop/src/components/editor/notebook/LassoMark.tsx", // 囲んでいる線
      "apps/desktop/src/components/editor/notebook/PencilPalette.tsx", // 色と太さの弧
      "apps/desktop/src/components/editor/notebook/SelectionFrame.tsx", // 囲んだ手書きの形
      "apps/desktop/src/components/editor/notebook/live-ink.ts", // 書いている線
      "apps/ipad/NoteMark.tsx", // アプリの印
    ]);
  });
});

describe("操作の名前", () => {
  const named = (Object.keys(ICONS) as IconName[]).filter((name): name is NamedIcon => "word" in ICONS[name]);
  it("同じ名前の操作に、絵が2つ無い", () => {
    const pictures = new Map<string, unknown>();
    for (const name of named) {
      const word = iconName(name, "ja"), { picture } = ICONS[name];
      expect(pictures.get(word) ?? picture, `${name} ${word}`).toBe(picture);
      pictures.set(word, picture);
    }
  });
  it.each(["ja", "en"] as const)("%s: 名前のある操作は、どれも辞書の言葉を返す", locale => {
    for (const name of named) {
      const word = iconName(name, locale);
      expect(word, name).toMatch(/\S/);
      expect(word, name).not.toBe(ICONS[name].word[1]);
      expect(word, name).not.toContain("{{");
    }
  });
});
