// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { OverlayShape } from "@/features/document";
import { setAppLocale } from "@/lib/i18n/react";
import { methanol } from "../../../../tests/helpers/chemistry";
import { useStructureEditor } from "./use-structure-editor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it.each(["move", "delete", "lock", "AI lock", "viewer", "peer edit", "switch", "close"])(
  "groups live edits and protects the figure after %s", async change => {
    setAppLocale("ja");
    const root = createRoot(document.createElement("div"));
    const shapesRef = { current: [structuredClone(methanol)] as OverlayShape[] };
    const ports = {
      documentId: "doc", writable: true, shapesRef, locked: new Set<string>(), setShapes: vi.fn(),
      explicitlySavedShapeStatesRef: { current: new WeakSet<OverlayShape[]>() },
      flushOverlayChange: vi.fn(), commitOverlayChangeNow: vi.fn(),
    };
    let open!: (id: string) => void;
    function Canvas() {
      const { editChemistry, editor } = useStructureEditor({ ...ports, shapes: shapesRef.current });
      open = editChemistry;
      return editor;
    }
    const render = () => act(async () => root.render(<Canvas />));
    const click = (selector: string) => act(async () => {
      const element = document.querySelector(selector)!;
      element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    try {
      await render();
      await act(async () => open(methanol.id));
      await click('[aria-label="原子 1 H3C"]');
      await click('[aria-pressed="false"][data-charge-tool]');
      await click('[aria-label="上の電子点"]');
      await click('[aria-label="上の電子点"]');
      await click('[aria-label="原子の電荷を増やす"]');
      await click('[aria-label="原子の電荷を増やす"]');
      const svg = () => document.querySelector(".chemical-structure-svg")!;
      expect(svg().textContent).toBe("H3C2+OH");
      expect(svg().querySelectorAll("circle")).toHaveLength(2);
      const button = (name: string) => Array.from(document.querySelectorAll("button")).find(b => b.textContent === name)!;
      expect(button("ラベルを変更")).toBeUndefined();
      await click('button[aria-label="N"]');
      expect(svg().textContent).toBe("N2+OH");
      await act(async () => button("削除").click());
      expect(svg().textContent).toBe("OH");
      await click('[aria-label="元に戻す"]');
      await click('[aria-label="やり直す"]');
      expect(svg().textContent).toBe("OH");
      await click('[aria-label="元に戻す"]');
      const calls = ports.commitOverlayChangeNow.mock.calls;
      expect(calls.length).toBeGreaterThan(4);
      expect(calls[0][0].historyGroup).toBeTruthy();
      expect(new Set(calls.map(([options]) => options.historyGroup)).size).toBe(1);
      expect(button("適用")).toBeUndefined();
      expect(shapesRef.current[0]).toMatchObject({ props: { spec: { nodes: [{ label: "N", charge: 2 }, { label: "OH" }] } } });
      ports.commitOverlayChangeNow.mockClear();
      if (change === "move") shapesRef.current = [{ ...shapesRef.current[0], x: 235 }];
      if (change === "delete") shapesRef.current = [];
      if (change === "lock") shapesRef.current = [{ ...methanol, locked: true }];
      if (change === "AI lock") ports.locked.add(methanol.id);
      if (change === "viewer") ports.writable = false;
      if (change === "peer edit") {
        const remote = structuredClone(methanol);
        remote.props.spec.nodes[0].label = "Cl";
        shapesRef.current = [remote];
      }
      if (change === "switch") ports.documentId = "other";
      if (change === "close") await click('[aria-label="閉じる"]');
      await render();
      if (change === "switch" || change === "close") {
        expect(document.querySelector('[role="dialog"]')).toBeNull();
      } else {
        await click('[aria-label="原子 1 N"]');
        await click('button[aria-label="Cl"]');
      }
      if (change === "move") {
        expect(ports.commitOverlayChangeNow).toHaveBeenCalledOnce();
        expect(shapesRef.current).toMatchObject([{ id: methanol.id, x: 235, props: {
          spec: { nodes: [{ key: "a", label: "Cl", charge: 2, electrons: { top: 2 } }, { label: "OH" }] },
        } }]);
      } else expect(ports.commitOverlayChangeNow).not.toHaveBeenCalled();
    } finally { await act(async () => root.unmount()); }
  },
);
