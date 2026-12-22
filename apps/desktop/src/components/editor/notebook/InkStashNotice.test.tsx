import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { createTranslator } from "@/lib/i18n";

import { InkStashNotice } from "./InkStashNotice";

describe("InkStashNotice", () => {
  it("tells how many strokes could not be added, with the two choices, without stopping the work", () => {
    const html = renderToStaticMarkup(<InkStashNotice count={3} onPlace={() => undefined} onDiscard={() => undefined} />);
    expect(html).toContain('data-toast="warning"');
    expect(html).toContain("ページが消えていたため、入れられなかった線が 3 本あります");
    expect(html).toContain(">新しいページに入れる</button>");
    expect(html).toContain(">捨てる</button>");
    // 画面を覆うダイアログにはしない。
    expect(html).not.toContain('role="dialog"');
  });

  it("shows nothing when nothing was kept aside", () => {
    expect(renderToStaticMarkup(<InkStashNotice count={0} onPlace={() => undefined} onDiscard={() => undefined} />)).toBe("");
  });

  it("has the English words", () => {
    const t = createTranslator("en", "editor");
    expect(t("notebook.stashNotice", { value: 2 })).toBe("2 strokes could not be added because their page was removed");
    expect(t("notebook.stashPlace")).toBe("Add to a new page");
    expect(t("notebook.stashDiscard")).toBe("Discard");
  });
});
