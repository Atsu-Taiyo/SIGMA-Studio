import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { RendererCrashNoticeView } from "./RendererCrashNotice";

const render = (repeated: boolean, fromWorkspace: boolean) => renderToStaticMarkup(
  <RendererCrashNoticeView repeated={repeated} fromWorkspace={fromWorkspace} />,
);

describe("RendererCrashNotice", () => {
  it("says what is kept and what may be lost, and offers to reopen", () => {
    const html = render(false, false);
    expect(html).toContain("保存済みの内容は残っています。");
    expect(html).toContain("保存されていないことがあります。");
    expect(html).toContain("もう一度開く");
    expect(html).not.toContain("教材一覧を開く");
  });

  it("offers the library after a repeated crash, unless the library itself crashed", () => {
    expect(render(true, false)).toContain("教材一覧を開く");
    const library = render(true, true);
    expect(library).not.toContain("教材一覧を開く");
    expect(library).toContain("アプリを終了して、もう一度起動してください。");
  });
});
