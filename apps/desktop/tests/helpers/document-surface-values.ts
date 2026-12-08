import { readFileSync } from "node:fs";
import path from "node:path";

const VALUES_PATH = path.resolve(import.meta.dirname, "../../src/app/document-surface-values.css");
const DOCUMENT_VALUE = /var\((--(?:shadow-)?doc-[\w-]+)\)/g;

/** `document-surface-values.css` の `:root` が定義する紙面の値 (`--doc-*`・`--shadow-doc-*`)。 */
export function documentSurfaceValues(): Map<string, string> {
  const source = readFileSync(VALUES_PATH, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return new Map([...source.matchAll(/(--(?:shadow-)?doc-[\w-]+)\s*:\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]));
}

/**
 * CSS の `var(--doc-*)` を紙面の値に置き換える。紙面が描く値を、同じ値を直書きする写し
 * (自己完結の SVG に書く style、MathLive の編集中の数式の style など) と比べるテスト用。
 */
export function resolveDocumentSurfaceValues(css: string): string {
  const values = documentSurfaceValues();
  return css.replace(DOCUMENT_VALUE, (_match, name: string) => {
    const value = values.get(name);
    if (value === undefined) {
      throw new Error(`${name} は document-surface-values.css に無い`);
    }
    return value;
  });
}
