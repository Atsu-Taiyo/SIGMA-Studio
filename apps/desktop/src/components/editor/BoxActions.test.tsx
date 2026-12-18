// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { BoxActions } from "./BoxActions";
import { boxActions } from "./box-actions";

it.each(["button", "page", "text"] as const)("uses the same box commands on %s", async surface => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const handlers = { editTitle: vi.fn(), settings: vi.fn(), copy: vi.fn(), unwrap: vi.fn(), delete: vi.fn() };
  const actions = <BoxActions boxId="target" handlers={handlers} surface={surface} />;
  try {
    await act(async () => root.render(surface === "page"
      ? <ContextMenu point={{ x: 0, y: 0 }} onClose={vi.fn()}>{actions}</ContextMenu> : actions));
    const buttons = [...document.querySelectorAll<HTMLElement>(surface === "page" ? '[role="menuitem"]' : "button")];
    expect(buttons.map(button => button.textContent)).toEqual(["タイトルを編集…", "boxの設定…", "boxをコピー", "枠だけ外す", "boxを削除"]);
    for (const [index, id] of boxActions.entries()) {
      act(() => buttons[index].click());
      expect(handlers[id]).toHaveBeenCalledWith("target");
    }
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
