import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProgressBar, type ProgressBarProps } from "./ProgressBar";
import styles from "./ProgressBar.module.css";

const draw = (props: Partial<ProgressBarProps> = {}) => renderToStaticMarkup(<ProgressBar label="教材変換の準備の進み具合" {...props} />);
const read = (html: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(html)?.[1];

describe("ProgressBar", () => {
  it("どこまで進んだかを、幅と、読み上げる名前と値の両方で出す", () => {
    const html = draw({ percent: 37.4 });
    expect(["role", "aria-label", "aria-valuemin", "aria-valuemax", "aria-valuenow", "aria-valuetext"].map((name) => read(html, name)))
      .toEqual(["progressbar", "教材変換の準備の進み具合", "0", "100", "37", undefined]);
    expect(read(html, "style")).toBe("width:37.4%");
  });

  it.each([[-5, "0", "0%"], [0, "0", "0%"], [0.2, "1", "0.2%"], [99.6, "100", "99.6%"], [130, "100", "100%"]])(
    "%s を 0〜100 に収め、少しでも進んでいれば 0 とは読まない", (percent, now, width) => {
      const html = draw({ percent });
      expect([read(html, "aria-valuenow"), read(html, "style")]).toEqual([now, `width:${width}`]);
    });

  it.each([undefined, null, Number.NaN])("どこまで進んだか分からない間 (%s) は、値を決めつけずに帯を流す", (percent) => {
    const html = draw({ percent });
    expect(read(html, "aria-valuenow")).toBeUndefined();
    expect(read(html, "style")).toBeUndefined();
    expect(html).toContain(`<span class="${styles.moving}">`);
  });

  it("残りが少ないときと使い切ったときは、色と、割合の代わりに読む文を変えられる", () => {
    expect(read(draw({ percent: 42 }), "data-tone")).toBe("neutral");
    const html = draw({ percent: 100, tone: "danger", valueText: "上限に達しています" });
    expect([read(html, "data-tone"), read(html, "aria-valuetext")]).toEqual(["danger", "上限に達しています"]);
  });
});

/** 棒を自分で描くと、高さと色が画面ごとに分かれる。OS の `<progress>` も、色と高さがほかと違う。 */
it("進み具合と使用量の棒は、どの画面も ProgressBar で出す", () => {
  const src = fileURLToPath(new URL("../../", import.meta.url));
  const screens = (readdirSync(src, { recursive: true }) as string[]).filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"));
  const own = screens.filter((file) => /<progress\b|role="progressbar"/.test(readFileSync(src + file, "utf8"))).map((file) => file.replaceAll("\\", "/"));
  expect(own.sort()).toEqual([
    "components/ui/ProgressBar.tsx",
    // ページを読み込む間、アドレスの行の下の端に重ねる 2px の線。場所を取る棒ではない。
    "features/right-dock/view/BrowserPanel.tsx",
  ]);
});
