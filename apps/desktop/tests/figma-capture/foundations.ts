import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as lucide from "lucide-react";
import type { Page } from "@playwright/test";
import { APP_ROOT, WINDOW } from "../docs-shots/harness";

/**
 * The foundations sheet: colours, type, spacing, corners, shadows and icons, drawn inside the running app
 * with its own stylesheet. Nothing is written by hand: names come from `:root` in the CSS, values from the
 * browser, type from the front matter of DESIGN.md, and the counts from the source.
 */
const SRC = path.join(APP_ROOT, "src");

function sources(dir = SRC): { file: string; code: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(file);
    return /\.(css|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [{ file, code: readFileSync(file, "utf8") }] : [];
  });
}

const escape = (value: string) => value.replace(/[&<>"]/g, (sign) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[sign]!);

type TypeToken = { name: string; size: string; weight: string; lineHeight: string };

/** `typography:` of DESIGN.md's front matter. */
export function typography(design: string): TypeToken[] {
  const block = /^typography:\n((?: {2}.*\n)+)/m.exec(design)?.[1] ?? "";
  return block.split(/^ {2}(?=\S)/m).filter(Boolean).map((entry) => {
    const value = (key: string) => new RegExp(`${key}: (.+)`).exec(entry)?.[1] ?? "";
    return { name: entry.slice(0, entry.indexOf(":")), size: value("fontSize"), weight: value("fontWeight"), lineHeight: value("lineHeight") || "normal" };
  });
}

/** How many times each value of a CSS property is written, most used first. */
export function tally(css: string, property: string): [string, number][] {
  const counts = new Map<string, number>();
  for (const [, value] of css.matchAll(new RegExp(`(?<![\\w-])${property}:\\s*([^;}]+)[;}]`, "g"))) counts.set(value!.trim(), (counts.get(value!.trim()) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
}

/** Lucide icons the source imports, with the number of files that use each. */
export function usedIcons(files: { code: string }[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const { code } of files) {
    for (const [, names] of code.matchAll(/import\s*\{([^}]*)\}\s*from "lucide-react"/g)) {
      for (const part of names!.split(",")) {
        const name = part.trim().split(" as ")[0]!.trim();
        if (/^[A-Z]/.test(name) && name in lucide) counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
  }
  return [...counts].sort((a, b) => a[0].localeCompare(b[0]));
}

export async function foundations(page: Page): Promise<void> {
  const files = sources();
  const css = files.filter(({ file }) => file.endsWith(".css")).map(({ code }) => code).join("\n").replace(/\/\*[\s\S]*?\*\//g, "");
  const everything = files.map(({ code }) => code).join("\n");
  const uses = (name: string) => everything.split(`var(${name})`).length - 1 + (everything.split(`var(${name},`).length - 1);
  const names = [...new Set([...css.matchAll(/:root\s*\{([^}]*)\}/g)].flatMap(([, body]) => [...body!.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]!)))];
  // Each token is read where it is used, so `var()` and `color-mix()` arrive as the final value.
  const values = await page.evaluate((names) => {
    const probe = document.body.appendChild(document.createElement("div"));
    const read = (name: string) => {
      const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      probe.style.cssText = `color: rgb(1, 2, 3); color: var(${name})`;
      if (!CSS.supports("color", raw)) return { name, raw, color: null };
      const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
      canvas.fillStyle = getComputedStyle(probe).color;
      canvas.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
      const hex = `#${[r, g, b].map((part) => part!.toString(16).padStart(2, "0")).join("")}`.toUpperCase();
      return { name, raw, color: a === 255 ? hex : `${getComputedStyle(probe).color}` };
    };
    const result = names.map(read);
    probe.remove();
    return result;
  }, names);

  const section = (title: string, note: string, body: string, columns: string) =>
    `<section id="${escape(title)}" aria-label="${escape(title)}" style="display:flex;flex-direction:column;gap:16px"><h2 style="margin:0;font-size:22px;font-weight:650">${escape(title)}</h2><p style="margin:0;font-size:12px;color:var(--text-secondary)">${escape(note)}</p><div style="display:grid;gap:16px;grid-template-columns:${columns}">${body}</div></section>`;
  const caption = (name: string, value: string, count?: number) =>
    `<div style="display:flex;flex-direction:column;gap:2px;overflow-wrap:anywhere"><strong style="font-size:12px;font-weight:650">${escape(name)}</strong><span style="font-size:11px;color:var(--text-secondary)">${escape(value)}</span>${count === undefined ? "" : `<span style="font-size:11px;color:var(--text-muted)">${count} か所で使用</span>`}</div>`;
  const item = (name: string, specimen: string, value: string, count?: number) =>
    `<div id="${escape(name)}" aria-label="${escape(name)}" style="display:flex;flex-direction:column;gap:8px">${specimen}${caption(name, value, count)}</div>`;

  const isUi = (name: string) => !name.startsWith("--doc-");
  const colours = (wanted: (name: string) => boolean) => values.filter(({ name, color }) => color && wanted(name))
    .map(({ name, color }) => item(name, `<div style="height:64px;border-radius:8px;border:1px solid #e5e5e5;background:var(${name})"></div>`, color!, uses(name))).join("");
  const group = (prefix: string, specimen: (name: string) => string) => values.filter(({ name }) => name.startsWith(prefix))
    .map(({ name, raw }) => item(name, specimen(name), raw, uses(name))).join("");
  const design = typography(readFileSync(path.join(APP_ROOT, "../../DESIGN.md"), "utf8"));
  const written = (property: string, pattern: RegExp) => tally(css, property).filter(([value]) => pattern.test(value))
    .map(([value, count]) => item(value, "", `${count} か所`)).join("");
  const icons = usedIcons(files);

  const html = `<main id="基礎" aria-label="基礎" style="box-sizing:border-box;width:${WINDOW.width}px;padding:64px;display:flex;flex-direction:column;gap:64px;background:#fff;color:var(--text-primary)">
    <header style="display:flex;flex-direction:column;gap:8px"><h1 style="margin:0;font-size:32px;font-weight:650">基礎</h1><p style="margin:0;font-size:13px;color:var(--text-secondary)">値と使用数は、アプリのコード（src の CSS と TSX、DESIGN.md）から自動で出しています。手で書いた値はありません。</p></header>
    ${section("色", "画面の色。controls.css の :root と palette.css", colours(isUi), "repeat(8, minmax(0, 1fr))")}
    ${section("紙面の色", "教材の紙面で使う色。document-surface-values.css", colours((name) => !isUi(name)), "repeat(8, minmax(0, 1fr))")}
    ${section("文字", "DESIGN.md の段階。大きさ / 太さ / 行の高さ", design.map(({ name, size, weight, lineHeight }) =>
      item(name, `<div style="font-family:${name === "document-body" ? "var(--editor-body-font-family)" : "var(--app-ui-font-family)"};font-size:${size};font-weight:${weight};line-height:${lineHeight}">二次関数の最大・最小 Aa 123</div>`, `${size} / ${weight} / ${lineHeight}`)).join(""), "repeat(4, minmax(0, 1fr))")}
    ${section("実際に書かれている文字の大きさ", "CSS の font-size。10・11・12・13・14・16・18・20・22px 以外は決まりの外", written("font-size", /^[\d.]+px$/), "repeat(10, minmax(0, 1fr))")}
    ${section("実際に書かれている文字の太さ", "CSS の font-weight。DESIGN.md の段階は 400・450・650", written("font-weight", /^\d+$/), "repeat(10, minmax(0, 1fr))")}
    ${section("余白", "--space-*", group("--space-", (name) => `<div style="height:64px;display:flex;align-items:center"><div style="height:24px;width:var(${name});background:var(--primary-200)"></div></div>`), "repeat(9, minmax(0, 1fr))")}
    ${section("角丸", "--radius-*", group("--radius-", (name) => `<div style="height:80px;border:1px solid var(--border-strong);background:var(--surface);border-radius:var(${name})"></div>`), "repeat(7, minmax(0, 1fr))")}
    ${section("実際に書かれている角丸", "CSS の border-radius の直書き（トークンを通さないもの）", written("border-radius", /^[\d.]+(px|%)$/), "repeat(10, minmax(0, 1fr))")}
    ${section("影", "--shadow-*", group("--shadow-", (name) => `<div style="height:96px;margin:16px;background:#fff;border-radius:var(--radius-control);box-shadow:var(${name})"></div>`), "repeat(2, minmax(0, 1fr))")}
    ${section("実際に書かれている影", "CSS の box-shadow の直書き（上位24件。トークンを通さないもの）", tally(css, "box-shadow").filter(([value]) => value !== "none" && !/^var\(--shadow/.test(value) && !value.includes("inherit")).slice(0, 24).map(([value, count]) =>
      item(value.replace(/\s+/g, " "), `<div style="height:56px;margin:16px;background:#fff;border-radius:var(--radius-control);box-shadow:${escape(value)}"></div>`, `${count} か所`)).join(""), "repeat(4, minmax(0, 1fr))")}
    ${section("アイコン", `Lucide。コードで使っている ${icons.length} 種類。大きさ 24px・線の太さ 2（Lucide の既定）で並べた`, icons.map(([name, count]) =>
      item(name, renderToStaticMarkup(createElement((lucide as unknown as Record<string, lucide.LucideIcon>)[name]!, { size: 24 })), `${count} ファイル`)).join(""), "repeat(12, minmax(0, 1fr))")}
  </main>`;
  const height = await page.evaluate((html) => {
    document.body.innerHTML = html;
    document.documentElement.style.overflow = document.body.style.overflow = "visible";
    document.documentElement.style.height = document.body.style.height = "auto";
    return Math.ceil(document.querySelector("main")!.getBoundingClientRect().height);
  }, html);
  await page.setViewportSize({ width: WINDOW.width, height });
}
