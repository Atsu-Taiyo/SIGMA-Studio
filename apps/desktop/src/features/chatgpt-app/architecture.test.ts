import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { getModuleSpecifiers } from "../../../tests/helpers/source-dependencies";

const directory = new URL("./", import.meta.url);
const sources = readdirSync(directory)
  .filter((name) => /\.ts$/u.test(name) && !name.includes(".test."))
  .map((name) => ({ name, text: readFileSync(fileURLToPath(new URL(name, directory)), "utf8") }));

/**
 * The Internal Worker vendors only `apps/desktop/src` and runs on Workers, so the tools may not reach the
 * desktop app, the CLI, the local MCP server, UI code or Node.
 */
it("imports nothing from Node, the desktop app, the CLI, the local MCP server or the UI", () => {
  const forbidden = sources.flatMap(({ name, text }) => getModuleSpecifiers(text)
    .filter((specifier) => specifier.startsWith("node:") || /(^|\/)(electron|cli|mcp|components|app)\//u.test(specifier)
      || specifier.startsWith("@/components/") || specifier === "react" || specifier.startsWith("react/") || specifier.startsWith("react-dom"))
    .map((specifier) => `${name}: ${specifier}`));
  expect(sources.length).toBeGreaterThan(0);
  expect(forbidden).toEqual([]);
});

it("takes from the MCP SDK only the server's type", () => {
  const sdk = sources.flatMap(({ name, text }) => getModuleSpecifiers(text)
    .filter((specifier) => specifier.startsWith("@modelcontextprotocol/"))
    .map((specifier) => `${name}: ${specifier}`));
  expect(sdk).toEqual(["index.ts: @modelcontextprotocol/sdk/server/mcp.js"]);
  expect(sources.find(({ name }) => name === "index.ts")!.text).toContain('import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";');
});
