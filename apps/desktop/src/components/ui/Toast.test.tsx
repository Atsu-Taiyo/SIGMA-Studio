import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { readStylesheet } from "../../../tests/helpers/read-stylesheet";
import { Toast } from "./Toast";

describe("Toast", () => {
  it("reads a failure out as an alert, and shows its icon and a named close button", () => {
    const html = renderToStaticMarkup(<Toast kind="error" onClose={() => undefined}>移動できませんでした</Toast>);
    expect(html).toContain('role="alert"');
    expect(html).toContain('data-toast="error"');
    expect(html).toContain("lucide-triangle-alert");
    expect(html).toContain('aria-label="閉じる"');
  });

  it("gives every ghost button on the dark surface its light colour, and not only the close button", () => {
    const css = readStylesheet(new URL("./Toast.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const ghosts = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => [selector.trim(), body.trim()])
      .filter(([selector]) => selector.includes('[data-tone="ghost"]'));
    expect(ghosts).toEqual([
      ['.toast[data-toast] [data-tone="ghost"]', "color: inherit;"],
      ['.toast[data-toast] [data-tone="ghost"]:hover:not(:disabled)', "background: color-mix(in srgb, var(--background) 16%, transparent);"],
      ['.toast[data-toast] [data-tone="ghost"]:focus-visible', "outline-color: var(--background);"],
    ]);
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
