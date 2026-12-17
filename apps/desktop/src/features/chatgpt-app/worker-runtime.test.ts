import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { FakeChatGptAppServer, paragraph } from "../../../tests/helpers/chatgpt-app-server";
import type * as Entry from "./index";

const desktop = fileURLToPath(new URL("../../../", import.meta.url));

/** structuredClone for the plain values the tools clone, made inside the sandbox's own realm. */
const REALM_CLONE = `globalThis.structuredClone = function clone(value) {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(clone);
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof Map) return new Map([...value].map(([key, item]) => [clone(key), clone(item)]));
  if (value instanceof Set) return new Set([...value].map(clone));
  if (ArrayBuffer.isView(value)) return value.slice();
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
};`;

/**
 * The tools as the Internal Worker runs them: bundled with its settings (`apps/collaboration/wrangler.jsonc`
 * and its runtime tests: worker conditions, `mathlive` → `mathlive/ssr`), then run where only the Web
 * platform exists. No `process`, `Buffer`, `require` or Node module is there, so a Node-only API anywhere
 * in what the tools import fails this test.
 */
it("runs on the Workers platform without any Node API", async () => {
  const bundle = await build({
    absWorkingDir: desktop,
    entryPoints: ["src/features/chatgpt-app/index.ts"],
    tsconfig: "tsconfig.json",
    bundle: true, write: false, metafile: true, format: "iife", globalName: "SigmaChatGpt", platform: "browser",
    conditions: ["workerd", "worker", "browser"], alias: { mathlive: "mathlive/ssr" }, external: ["node:*"], logLevel: "silent",
  });
  const nodeImports = Object.values(bundle.metafile.inputs)
    .flatMap((input) => input.imports.filter((item) => item.path.startsWith("node:")).map((item) => item.path));
  expect(nodeImports).toEqual([]);

  const web = {
    Response, Request, Headers, URL, URLSearchParams, TextEncoder, TextDecoder, crypto, atob, btoa, console,
    setTimeout, clearTimeout, AbortSignal, AbortController, ReadableStream, queueMicrotask, performance, WebAssembly, Intl,
  };
  const context = vm.createContext({ ...web });
  // The host's structuredClone would hand back objects of the host's realm; a Worker's makes its own.
  vm.runInContext(REALM_CLONE, context);
  vm.runInContext(bundle.outputFiles[0].text, context);
  const entry = context.SigmaChatGpt as typeof Entry;

  const server = new FakeChatGptAppServer();
  const { id } = server.addMaterial("既存の教材", [paragraph("p1", "一行目")]);
  const tools = new Map(entry.createChatGptAppTools({
    collaboration: (path, init) => server.request(path, init), openUrl: (nodeId) => `https://studio.example/open/document/${nodeId}`, locale: "ja",
  }).map((tool) => [tool.name, tool]));
  const call = (name: string, input: unknown) => entry.callChatGptAppTool(tools.get(name)!, input, "ja");

  const created = await call("create_material", { title: "新しい教材", content: "解は $x=\\frac{1}{2}$ です。" });
  expect(created.isError).toBeFalsy();
  const materialId = (created.structuredContent as { materialId: string }).materialId;
  expect(await call("read_material", { materialId })).toMatchObject({ structuredContent: { blocks: [{ text: "解は $x=\\frac{1}{2}$ です。" }] } });
  expect(await call("add_to_material", { materialId: id, problems: [{ prompt: "$1+1$ を計算せよ。" }] }))
    .toMatchObject({ structuredContent: { addedBlocks: 1 } });
  expect(await call("search_materials", { query: "frac" })).toMatchObject({ structuredContent: { results: [{ materialId }] } });
  expect(await call("get_profile", {})).toMatchObject({ structuredContent: { materialCount: 2 } });
});
