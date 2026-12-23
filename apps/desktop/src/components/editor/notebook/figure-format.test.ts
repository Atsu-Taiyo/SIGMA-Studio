import { describe, expect, it, vi } from "vitest";
import type { OverlayShape } from "@/features/document";
import { parityRows } from "../../../../tests/helpers/ipad-pc-parity";
import { buildInsertShape } from "../overlay-canvas/shapes/create-shape";
import { listShapeMenuItems, type ShapeMenuEntry } from "../overlay-canvas/shape-action-menu";
import { figureFormat, TABLET_MENU, tabletMenu } from "./figure-format";
import { menuPlace } from "./FigureMenu";
import { formatTabs } from "./FormatPanel";

const make = (command: string, id: string, x = 0) =>
  buildInsertShape({ kind: "insert", command } as Parameters<typeof buildInsertShape>[0], { x, y: 0 }, { x: x + 100, y: 80 }, id)!;
const format = (chosen: OverlayShape[], { locked = false, act = vi.fn(), used = vi.fn() } = {}) =>
  figureFormat({ chosen, chosenIds: new Set(chosen.map(s => s.id)), locked, assets: {}, act }, used);
const names = (entries: readonly ShapeMenuEntry[]) => entries.map(entry => entry.kind === "separator" ? "-" : entry.kind === "item" ? entry.id : entry.kind);

describe("the format of figures on the tablet", () => {
  it("has the settings which the figures have", () => {
    const tabs = (...chosen: OverlayShape[]) => formatTabs(format(chosen)!);
    expect(tabs(make("rectangle", "a"))).toEqual(["fill", "stroke", "arrange"]);
    expect(tabs(make("arrow", "a"))).toEqual(["stroke", "arrange"]);
    expect(tabs(make("arrow", "a"), make("circle", "b"))).toEqual(["fill", "stroke", "arrange"]);
    expect(tabs(make("text", "a"))).toEqual(["text", "fill", "stroke", "arrange"]);
    expect(tabs(make("text", "a"), make("circle", "b"))).toEqual(["fill", "stroke", "arrange"]);
    expect(formatTabs(format([make("rectangle", "a")], { locked: true })!)).toEqual(["arrange"]);
    expect(formatTabs(format([make("text", "a")], { locked: true })!)).toEqual(["arrange"]);
    expect(format([])).toBeUndefined();
  });

  it("goes through a group to its members, and arranges the group as one", () => {
    const group = { id: "g", type: "group", x: 0, y: 0, props: {} } as OverlayShape;
    const { shape, units } = format([group, { ...make("rectangle", "a"), parentId: "g" }, { ...make("circle", "b", 200), parentId: "g" }, make("triangle", "c", 400)])!;
    expect(units.map(s => s.id)).toEqual(["g", "c"]);
    expect(shape.selection.selectedShapes.map(s => s.id)).toEqual(["a", "b", "c"]);
    expect(shape.selection).toMatchObject({ grouped: true, canAlign: true, canDistribute: false });
  });

  it("makes a fill seen which cannot be seen, and remembers each color", () => {
    const act = vi.fn(), used = vi.fn(), clear = make("rectangle", "a");
    Object.assign(clear.props, { fill: "solid", fillColor: "#112233", fillOpacity: 0 });
    const { shape } = format([clear], { act, used })!;
    shape.applyStyle(shape.fillColorPatch("#ff0000"));
    expect(act).toHaveBeenCalledWith({ type: "style", style: expect.objectContaining({ fill: "solid", fillColor: "#ff0000" }) });
    expect(act.mock.calls[0][0].style.fillOpacity).toBeGreaterThan(0);
    shape.applyStyle({ color: "#00ff00" });
    shape.applyStyle({ dash: "dashed" });
    expect(used.mock.calls).toEqual([["#ff0000"], ["#00ff00"]]);
  });
});

describe("the menu of figures on the tablet", () => {
  it("has the groups of the editor of the material, with a line between two of them", () => {
    const one = names(tabletMenu(format([make("rectangle", "a")])!.entries)), many = names(tabletMenu(format([make("rectangle", "a"), make("circle", "b", 200), make("circle", "c", 400)])!.entries));
    for (const list of [one, many]) {
      expect(list).toEqual(expect.arrayContaining(["lock", "duplicate", "delete", "submenu"]));
      expect(list.at(0)).not.toBe("-"); expect(list.at(-1)).not.toBe("-");
      expect(list.join(" ")).not.toContain("- -");
    }
    expect(many).toEqual(expect.arrayContaining(["group", "grid", "distribute.horizontal", "distribute.vertical"]));
  });

  it("offers nothing which the table of both apps calls missing", () => {
    const row = (id: string) => parityRows().find(({ pc }) => pc.includes("menu:" + id))!;
    const offered = Object.entries(TABLET_MENU).flatMap(([id, has]) => has ? [id] : []);
    expect(offered.filter(id => row(id).change !== "yes")).toEqual([]);
    const shown = listShapeMenuItems(tabletMenu(format([make("rectangle", "a"), make("circle", "b", 200), make("circle", "c", 400)])!.entries));
    expect(shown.map(item => item.id).filter(id => !offered.includes(id))).toEqual([]);
  });

  it("opens beside what is chosen, and where there is no room at the press", () => {
    const press = { x: 400, y: 300 };
    expect(menuPlace({ left: 100, right: 300, top: 200 }, 834, press)).toEqual({ x: 316, y: 200 });
    expect(menuPlace({ left: 500, right: 800, top: 200 }, 834, press)).toEqual({ x: 224, y: 200 });
    expect(menuPlace({ left: 60, right: 780, top: 200 }, 834, press)).toEqual(press);
  });
});
