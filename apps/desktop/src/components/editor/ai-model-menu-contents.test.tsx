// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Menu, MenuContent, MenuTrigger } from "@/components/ui/Menu";
import { createTranslator } from "@/lib/i18n";
import { AiModelMenuContents } from "./ai-model-menu-contents";

const t = createTranslator("ja", "ai");
const onSelectModel = vi.fn();
const onSelectEffort = vi.fn();
function ModelMenu({ supported = true }: { supported?: boolean }) {
  const [open, setOpen] = useState(true);
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger>モデル</MenuTrigger>
      <MenuContent className="ai-chat-model-menu">
        <AiModelMenuContents t={t} provider="claude" selectedProviderLabel="Claude"
          selectedModel="first" selectedModelLabel="First" reasoningEffort="low"
          selectedReasoningEffortLabel="Low" reasoningEffortSupported={supported}
          reasoningEfforts={["low", "high"]} modelOptions={[{ id: "first", label: "First", description: "First model details" }, { id: "second", label: "Second" }]}
          modelCatalogLoading={false} modelCatalogError={null}
          onSelectModel={onSelectModel} onSelectEffort={onSelectEffort} />
      </MenuContent>
    </Menu>
  );
}

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const subTrigger = (kind: "model" | "effort") =>
  document.querySelector<HTMLElement>(`.ai-chat-model-submenu-trigger[data-kind="${kind}"]`)!;
const submenu = (kind: "model" | "effort") =>
  document.querySelector<HTMLElement>(`.ai-chat-model-submenu[data-kind="${kind}"]`);
const pressArrowRight = (element: HTMLElement) =>
  act(async () => element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));

describe("shared model menu", () => {
  it("opens the model submenu by keyboard, delegates selection, and closes the whole menu", async () => {
    await act(async () => root.render(<ModelMenu />));
    expect(subTrigger("model").getAttribute("role")).toBe("menuitem");
    expect(subTrigger("model").getAttribute("aria-haspopup")).toBe("menu");
    expect(submenu("model")).toBeNull();

    await pressArrowRight(subTrigger("model"));
    expect(submenu("model")?.getAttribute("role")).toBe("menu");
    expect(submenu("model")?.getAttribute("aria-label")).toBe("モデルを選択");
    const choices = [...submenu("model")!.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(choices.map((choice) => [choice.textContent, choice.getAttribute("aria-checked")])).toEqual([
      ["FirstClaude", "true"],
      ["SecondClaude", "false"],
    ]);
    expect(choices[0].title).toBe("First model details");

    await act(async () => choices[1].click());
    expect(onSelectModel).toHaveBeenCalledWith({ id: "second", label: "Second" });
    expect(document.querySelector(".ai-chat-model-menu")).toBeNull();
  });

  it("lists the effort choices and hands the picked one back", async () => {
    await act(async () => root.render(<ModelMenu />));
    await pressArrowRight(subTrigger("effort"));
    const choices = [...submenu("effort")!.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(choices.map((choice) => choice.getAttribute("aria-checked"))).toEqual(["true", "false"]);
    await act(async () => choices[1].click());
    expect(onSelectEffort).toHaveBeenCalledWith("high");
    expect(document.querySelector(".ai-chat-model-menu")).toBeNull();
  });

  it("keeps unsupported reasoning effort unavailable", async () => {
    await act(async () => root.render(<ModelMenu supported={false} />));
    const trigger = subTrigger("effort");
    expect(trigger.getAttribute("aria-disabled")).toBe("true");
    expect(trigger.textContent).toContain("このモデルでは非対応");
    await pressArrowRight(trigger);
    expect(submenu("effort")).toBeNull();
    expect(onSelectEffort).not.toHaveBeenCalled();
  });
});
