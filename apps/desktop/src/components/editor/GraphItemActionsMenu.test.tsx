// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import path from "node:path";

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SwitchField } from "@/components/ui/settings";

import { CARD_HOVER_REST_MS } from "./GraphItemActionsMenu";
import { GraphWidgetCard } from "./GraphSettingsControls";
import { GRAPH_CARD_DETAILS_GAP_PX } from "./graph-settings-panel-placement";

// 3D の立体・共通部分のカード。カード全体に乗ると詳細が開く。
let root: Root;
let card: HTMLElement;

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(
    <GraphWidgetCard label="回転体 の詳細設定" title={<span>回転体</span>} openDetailsOnCardHover>
      <SwitchField label="ワイヤー" checked={false} onCheckedChange={() => undefined} />
      <button type="button">オブジェクトを削除</button>
    </GraphWidgetCard>,
  ));
  card = host.querySelector<HTMLElement>(".graph-curve-editor")!;
  card.getBoundingClientRect = () => new DOMRect(300, 100, 293, 221);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  vi.useRealTimers();
});

const details = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="回転体 の詳細設定"]');
const fire = (type: string) => act(async () => { card.dispatchEvent(new MouseEvent(type)); });
const wait = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });

it("opens the details beside the card once the pointer rests on it, without covering the card", async () => {
  await fire("mouseenter");
  await wait(CARD_HOVER_REST_MS);
  expect(details()).not.toBeNull();
  expect(Number.parseFloat(details()!.style.left)).toBe(300 + 293 + GRAPH_CARD_DETAILS_GAP_PX);
  expect(details()!.style.top).toBe("100px");
});

it("opens nothing for a card the pointer only passes over", async () => {
  await fire("mouseenter");
  for (let step = 0; step < 5; step += 1) {
    await wait(CARD_HOVER_REST_MS - 50);
    await fire("mousemove");
  }
  expect(details()).toBeNull();
  await fire("mouseleave");
  await wait(1_000);
  expect(details()).toBeNull();
});

it("stays out of the way after a press inside the card until the pointer comes back", async () => {
  await fire("mouseenter");
  await fire("pointerdown");
  await fire("mousemove");
  await wait(1_000);
  expect(details()).toBeNull();

  await fire("mouseleave");
  await fire("mouseenter");
  await wait(CARD_HOVER_REST_MS);
  expect(details()).not.toBeNull();
});

// 詳細はメニューと同じ箱 (`shape-menu`) に入る。項目の「行の幅いっぱい・地の色なし」がスイッチにも効くと、
// スイッチが横に伸びて名前が縦に折れ、切れているときは見えなくなる。
it("does not stretch or hide a switch the way it lays out the menu's items", async () => {
  const style = document.createElement("style");
  style.textContent = readFileSync(path.resolve(process.cwd(), "src/app/styles/controls.css"), "utf8");
  document.head.append(style);
  await fire("mouseenter");
  await wait(CARD_HOVER_REST_MS);

  const item = getComputedStyle(details()!.querySelector("button:not([role])")!);
  expect([item.width, item.backgroundColor]).toEqual(["100%", "transparent"]);
  const toggle = getComputedStyle(details()!.querySelector('[role="switch"]')!);
  expect(toggle.width).not.toBe("100%");
  expect(toggle.backgroundColor).not.toBe("transparent");
});
