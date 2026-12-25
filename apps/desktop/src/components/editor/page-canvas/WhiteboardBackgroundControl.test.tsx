// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setAppLocale } from "@/lib/i18n/react";
import { PaperChoice } from "../notebook/PaperPicture";
import { WhiteboardBackgroundControl } from "./WhiteboardBackgroundControl";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  setAppLocale("ja");
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  setAppLocale("ja");
  container.remove();
});

function radios(): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
}

async function press(key: string): Promise<void> {
  await act(async () => {
    (document.activeElement ?? radios()[0]).dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true }),
    );
  });
}

function markup(background: "none" | "lines" | "grid" | "dots") {
  return renderToStaticMarkup(
    <WhiteboardBackgroundControl value={background} onChange={vi.fn()} />,
  );
}

describe("WhiteboardBackgroundControl", () => {
  it("offers the grounds without an end as one labelled radio group", () => {
    const html = markup("dots");

    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('aria-label="キャンバスの背景"');
    expect(html.match(/role="radio"/g)).toHaveLength(4);
  });

  it("has the names and the order of the choice of paper", async () => {
    await act(async () => {
      root.render(<>
        <WhiteboardBackgroundControl value="dots" onChange={vi.fn()} />
        <PaperChoice board label="用紙" value="dots" change={vi.fn()} />
      </>);
    });
    const [here, paper] = Array.from(container.querySelectorAll('[role="radiogroup"]'), (group) => (
      Array.from(group.querySelectorAll('[role="radio"]'), (radio) => radio.getAttribute("aria-label") ?? radio.textContent)
    ));

    expect(here).toEqual(["無地", "横罫", "方眼", "ドット"]);
    expect(here).toEqual(paper);
  });

  it("switches every accessible label with the app locale", async () => {
    await act(async () => {
      root.render(<WhiteboardBackgroundControl value="dots" onChange={vi.fn()} />);
    });
    await act(async () => setAppLocale("en"));

    expect(container.querySelector('[role="radiogroup"]')?.getAttribute("aria-label")).toBe("Canvas background");
    expect(radios().map((radio) => radio.getAttribute("aria-label"))).toEqual(["Blank", "Ruled", "Grid", "Dots"]);
  });

  it("checks exactly the current ground", () => {
    for (const value of ["none", "lines", "grid", "dots"] as const) {
      const html = markup(value);
      expect(html.match(/aria-checked="true"/g), value).toHaveLength(1);
      expect(html.match(/aria-checked="false"/g), value).toHaveLength(3);
    }
  });

  it("reuses the floating zoom-pill styling instead of inventing a new one", () => {
    // 視覚言語はズームピルと共有する (globals.css で両クラスを並べている)。
    // ただし識別クラスは分ける — 同じクラスにすると `.whiteboard-zoom-controls` を
    // 指している既存のテストやスタイルが、どちらのピルか区別できなくなる。
    expect(markup("grid")).toContain('class="whiteboard-background-controls"');
    expect(markup("grid")).not.toContain("whiteboard-zoom-controls");
  });

  it("keeps exactly one stop in the tab order", () => {
    // radiogroup は「Tab で 1 回、あとは矢印」が約束。どれも Tab で拾えてはいけない。
    const html = markup("dots");

    expect(html.match(/tabindex="0"/g)).toHaveLength(1);
    expect(html.match(/tabindex="-1"/g)).toHaveLength(3);
  });

  it("moves the selection with the arrow keys", async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(<WhiteboardBackgroundControl value="grid" onChange={onChange} />);
    });

    radios()[2].focus();
    await press("ArrowRight");
    expect(onChange).toHaveBeenLastCalledWith("dots");

    await press("ArrowLeft");
    expect(onChange).toHaveBeenLastCalledWith("lines");
  });

  it("jumps to the ends with Home and End", async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(<WhiteboardBackgroundControl value="grid" onChange={onChange} />);
    });

    radios()[2].focus();
    await press("End");
    expect(onChange).toHaveBeenLastCalledWith("dots");

    await press("Home");
    expect(onChange).toHaveBeenLastCalledWith("none");
  });

  it("wraps from the last choice back to the first", async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(<WhiteboardBackgroundControl value="dots" onChange={onChange} />);
    });

    radios()[3].focus();
    await press("ArrowRight");

    expect(onChange).toHaveBeenLastCalledWith("none");
  });
});
