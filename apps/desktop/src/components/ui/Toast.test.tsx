import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Toast } from "./Toast";

describe("Toast", () => {
  it("reads a failure out as an alert, and shows its icon and a named close button", () => {
    const html = renderToStaticMarkup(<Toast kind="error" onClose={() => undefined}>移動できませんでした</Toast>);
    expect(html).toContain('role="alert"');
    expect(html).toContain('data-toast="error"');
    expect(html).toContain("lucide-triangle-alert");
    expect(html).toContain('aria-label="閉じる"');
  });

  it("keeps progress and success polite, without a close button", () => {
    for (const kind of ["progress", "success"] as const) {
      const html = renderToStaticMarkup(<Toast kind={kind}>保存しました</Toast>);
      expect(html).toContain('role="status"');
      expect(html).not.toContain("<button");
    }
  });

  it("keeps an empty region for screen readers without drawing anything in it", () => {
    const html = renderToStaticMarkup(<Toast kind={null} />);
    expect(html).toContain('role="status"');
    expect(html).toContain('data-toast="empty"');
    expect(html).not.toContain("<svg");
  });
});
