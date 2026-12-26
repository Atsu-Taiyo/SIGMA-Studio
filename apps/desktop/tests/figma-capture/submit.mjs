#!/usr/bin/env node
/**
 * Sends recorded screens to Figma, all on one sheet:
 *
 *   node tests/figma-capture/submit.mjs <capture ID> <sheet title> <record name> [<record name> ...]
 *
 * The capture ID comes from the Figma MCP tool `generate_figma_design` (a call with the `fileKey` and
 * the page's `nodeId` gives one single-use ID). Records are `tmp/figma-capture/<name>.json`, made by
 * `pnpm run figma:record`. Prints where each screen sits on the sheet, to name and sort the frames.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { INVENTORY } from "./inventory.mjs";
import { adjust, sheet } from "./layers.mjs";

const dir = process.env.SIGMA_FIGMA_CAPTURE_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../tmp/figma-capture");
const [captureId, title, ...names] = process.argv.slice(2);
if (!/^[0-9a-f-]{36}$/.test(captureId ?? "") || names.length === 0 || names.some((name) => !/^[\w-]+$/.test(name))) {
  console.error("usage: submit.mjs <capture ID> <sheet title> <record name> [<record name> ...]");
  process.exit(2);
}

const read = (file) => JSON.parse(readFileSync(path.join(dir, file), "utf8"));
const { payload, places } = sheet(names.map((name) => ({
  ...INVENTORY.find((screen) => screen.name === name), name, document: adjust(read(`${name}.json`), existsSync(path.join(dir, `${name}.lines.json`)) ? read(`${name}.lines.json`) : []),
})), { title });
const body = JSON.stringify({ captureId, payload: JSON.stringify(payload), captureIndex: 0 });

for (let attempt = 0; ; attempt += 1) {
  const response = await fetch(`https://mcp.figma.com/mcp/capture/${captureId}/submit?bindVariables=true`, { method: "POST", headers: { "Content-Type": "application/json" }, body });
  const answer = await response.json().catch(() => ({}));
  if (response.ok && !answer.error) break;
  // Only Figma's own "wait this long" is followed; any other refusal stops here.
  if (response.status === 429 && answer.errorCode === "CAPTURE_SUBMIT_RATE_LIMITED" && answer.retry_after_seconds > 0 && attempt < 3) {
    await new Promise((resolve) => setTimeout(resolve, answer.retry_after_seconds * 1000));
    continue;
  }
  console.error(`Figma refused the sheet: ${response.status} ${answer.errorCode ?? answer.error ?? response.statusText}`);
  process.exit(1);
}
console.log(JSON.stringify({ bytes: body.length, places }));
