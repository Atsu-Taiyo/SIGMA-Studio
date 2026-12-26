import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { listOfficialTemplates } from "@/lib/official-templates";
import { SHOTS } from "./docs-shots/manifest";
import { INVENTORY, SAME_AS } from "./figma-capture/inventory.mjs";
import { adjust, drawMarkers, sheet } from "./figma-capture/layers.mjs";
import { colour, compare, shadowLayers, type Values } from "./figma-capture/tokens.mjs";

/** The list of screens for Figma stays in step with the scenes, and the layers sent are ones Figma accepts. */
const scenes = readFileSync(path.join(__dirname, "figma-capture/scenes.ts"), "utf8");
const names = INVENTORY.map((screen) => screen.name);

const loop = (prefix: string) => {
  const list = new RegExp(`of \\[((?:\\["[^"]+", "[^"]+"\\](?:, )?)+)\\] as const\\)(?:(?!as const)[\\s\\S])*?take\\(\`${prefix}-\\$\\{label\\}`).exec(scenes)?.[1] ?? "";
  return [...list.matchAll(/\["[^"]+", "([^"]+)"\]/g)].map((match) => `${prefix}-${match[1]}`);
};

type Node = { nodeType: number; id: string; tag?: string; text?: string; content?: string; attributes?: Record<string, string>; styles?: Record<string, string>; rect: { x: number; y: number; width: number; height: number }; childNodes?: Node[]; computedStyles?: unknown; pseudoElementStyles?: unknown };
let id = 0;
const element = (tag: string, rect: [number, number, number, number], styles: Record<string, string>, childNodes: Node[] = [], more: Partial<Node> = {}): Node =>
  ({ nodeType: 1, id: `h2d-node-${++id}`, tag, attributes: {}, styles, rect: { x: rect[0], y: rect[1], width: rect[2], height: rect[3] }, childNodes, ...more });
const words = (text: string, rect: [number, number, number, number]): Node => ({ nodeType: 3, id: `h2d-node-${++id}`, text, rect: { x: rect[0], y: rect[1], width: rect[2], height: rect[3] } });
const screen = (root: Node) => ({ root, viewportRect: { x: 0, y: 0, width: 400, height: 300 }, assets: {}, fonts: { KaTeX_Main: { usages: [] }, inter: { usages: [] } } });
const all = (node: Node): Node[] => [node, ...(node.childNodes ?? []).flatMap(all)];
const textOf = (node: Node) => all(node).map((item) => item.text ?? "").join("");

describe("the list of screens for Figma", () => {
  it("names every recorded screen once", () => {
    expect(new Set(names).size).toBe(names.length);
    const guide = SHOTS.filter((shot) => !shot.gone).map((shot) => shot.file.replace(/\.jpg$/, ""));
    const own = [...scenes.matchAll(/take(?:\(|, )"([a-z0-9-]+)"/g)].map((match) => match[1]!);
    const templates = listOfficialTemplates().map((template) => `tpl-${template.id.replace("official_template_", "").replaceAll("_", "-")}`);
    const recorded = new Set([...guide, ...own, ...loop("menu"), ...loop("appmenu"), ...templates]);
    expect([...names, ...Object.keys(SAME_AS)].sort()).toEqual([...recorded].sort());
    for (const same of Object.values(SAME_AS)) expect(names).toContain(same);
  });

  it("points at files that exist", () => {
    for (const { name, sources } of INVENTORY) {
      expect(sources.length, name).toBeGreaterThan(0);
      for (const file of sources) expect(existsSync(path.join(__dirname, "../src", file)), `${name}: ${file}`).toBe(true);
    }
  });
});

describe("the layers sent to Figma", () => {
  it("draws a formula as one vector drawing without unreadable numbers", () => {
    const math = { fontFamily: "KaTeX_Main", fontSize: "20px", color: "rgb(0, 0, 0)" };
    const formula = element("SPAN", [10, 10, 40, 24], math, [words("2+x", [10, 10, 40, 24])]);
    const { root, fonts } = adjust(screen(element("DIV", [0, 0, 400, 300], {}, [formula])));
    const [drawn] = root.childNodes;
    expect(drawn).toMatchObject({ tag: "SVG", attributes: { "aria-label": "数式" }, childNodes: [] });
    expect(drawn.computedStyles).toBeDefined();
    expect(drawn.content).toContain("<path d=\"M");
    expect(drawn.content).not.toMatch(/NaN|Infinity|undefined/);
    expect(Object.keys(fonts)).toEqual(["inter"]);
  });

  it("keeps the words of a line that mixes text with an inline box", () => {
    const line = element("P", [0, 0, 200, 20], { display: "block", fontSize: "16px" }, [
      words("前の文", [0, 0, 48, 20]), element("SPAN", [48, 0, 40, 20], { display: "inline-block" }, [words("囲み", [50, 0, 32, 20])]), words("後の文", [88, 0, 48, 20]),
    ]);
    const { root } = adjust(screen(element("DIV", [0, 0, 400, 300], {}, [line])));
    expect(textOf(root)).toBe("前の文囲み後の文");
    expect(root.childNodes[0].childNodes.map((piece: Node) => [piece.styles!.position, piece.rect.x])).toEqual([["absolute", 0], ["absolute", 48], ["absolute", 88]]);
  });

  it("writes the app's own list markers as text", () => {
    const item = (y: number) => element("LI", [24, y, 100, 20], { color: "black", fontFamily: "Inter" }, [words("項目", [24, y, 32, 20])], { pseudoElementStyles: { marker: { width: "24px" } } });
    const list = element("OL", [0, 0, 200, 40], { listStyleType: "sigma-doc-paren-decimal" }, [item(0), item(20)]);
    const { root } = adjust(screen(element("DIV", [0, 0, 400, 300], {}, [list])));
    expect(textOf(root)).toBe("(1)項目(2)項目");
    expect(root.childNodes[0].styles.listStyleType).toBe("none");
  });

  it("turns the whiteboard's dots and the arrowheads into plain shapes", () => {
    const board = element("DIV", [0, 0, 40, 40], { backgroundImage: "radial-gradient(circle, rgba(0, 0, 0, 0.2) 0px, rgba(0, 0, 0, 0.2) 1px, transparent 1px)", backgroundSize: "20px 20px", backdropFilter: "blur(2px)" });
    const { root } = adjust(screen(board));
    expect(root.styles).not.toHaveProperty("backgroundImage");
    expect(root.styles).not.toHaveProperty("backdropFilter");
    expect(root.childNodes[0].content.match(/M/g)).toHaveLength(4);

    const arrow = drawMarkers('<svg><defs><marker id="tip" refX="4" refY="2" orient="auto"><path d="M0 0 L4 2 L0 4 Z" fill="#111"/></marker></defs><line x1="0" y1="10" x2="50" y2="10" stroke-width="2" marker-end="url(#tip)"/></svg>');
    expect(arrow).not.toContain("marker");
    expect(arrow).toContain('d="M42.000 6.000 L50.000 10.000 L42.000 14.000 Z"');
  });

  it("puts every screen at its own place, with its title and files above it", () => {
    const make = (name: string) => ({ name, title: `題 ${name}`, sources: ["components/a.tsx"], document: screen(element("BODY", [0, 0, 400, 300], {}, [words(name, [0, 0, 10, 10])])) });
    const { places, payload } = sheet([make("a"), make("b")], { title: "見本", columns: 1, gap: 100 });
    expect(places).toEqual({ a: { x: 0, y: 100 }, b: { x: 0, y: 500 } });
    const nodes = all(payload.root as Node);
    expect(new Set(nodes.map((node) => node.id)).size).toBe(nodes.length);
    expect(textOf(payload.root as Node)).toBe("題 acomponents/a.tsxa題 bcomponents/a.tsxb");
  });
});

describe("the Figma variables against the code", () => {
  const ring = { set: "部品に書かれた値", name: "色/focus-ring", scopes: ["EFFECT_COLOR"], value: "#1f5eff38" };
  const code: Values = {
    variables: [{ set: "CSS の変数", name: "面/surface", scopes: ["FRAME_FILL"], code: "var(--surface)", value: "#fafafa" }, ring],
    styles: [{ name: "title-lg", size: 18, weight: 650, line: 135, font: "Inter" }],
    shadows: { "shadow-floating": "0 24px 64px -32px rgb(17 17 17 / 45%), 0 4px 16px rgb(17 17 17 / 8%)", "shadow-focus-ring": "0 0 0 2px color-mix(in srgb, var(--accent) 22%, transparent)" },
  };
  const figma: Values = { ...code, shadows: { "shadow-floating": "0 24 64 -32 #11111173, 0 4 16 0 #11111114", "shadow-focus-ring": "0 0 0 2 #1f5eff38" } };

  it("reads the colours the tokens are written in", () => {
    const read = (name: string) => ({ "text-secondary": "#555555", "text-muted": "#8a8a8a" })[name] ?? "";
    expect(colour("color-mix(in srgb, var(--text-secondary) 66%, var(--text-muted))", read).map(Math.round)).toEqual([103, 103, 103, 1]);
    expect(colour("color-mix(in srgb, #1f5eff 22%, transparent)", read).map((part) => +part.toFixed(2))).toEqual([31, 94, 255, 0.22]);
    expect(() => colour("hsl(0 0% 0%)", read)).toThrow("読めない色");
  });

  it("finds nothing when both agree, and says what differs when they do not", () => {
    expect(shadowLayers(code.shadows["shadow-floating"]!, "")).toBe(figma.shadows["shadow-floating"]);
    expect(compare(code, figma)).toEqual([]);
    const changed: Values = {
      variables: [{ ...code.variables[0]!, value: "#ffffff", scopes: ["ALL_SCOPES"] }, ring, { ...ring, name: "色/extra" }],
      styles: [{ ...code.styles[0]!, weight: 600 }],
      shadows: { ...figma.shadows, "shadow-floating": "0 1 2 0 #000000" },
    };
    expect(compare(code, changed)).toEqual([
      "値が違う: 面/surface コード #fafafa / Figma #ffffff",
      "使える場面が違う: 面/surface",
      "コードに無い: 色/extra",
      "文字スタイルが違う: title-lg コード Inter 18/650/135 / Figma Inter 18/600/135",
      "影が違う: shadow-floating コード 0 24 64 -32 #11111173, 0 4 16 0 #11111114 / Figma 0 1 2 0 #000000",
    ]);
    expect(compare(code, { variables: [], styles: [], shadows: {} })).toHaveLength(5);
  });
});
