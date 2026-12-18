#!/usr/bin/env node
/**
 * Builds the ZIP of the Sigma Studio app for ChatGPT (the plugin submitted at platform.openai.com/plugins)
 * from `apps/chatgpt-plugin/`, and checks it against OpenAI's submission rules first.
 *
 *   node apps/desktop/scripts/build-chatgpt-plugin.mjs            draft: placeholders allowed
 *   node apps/desktop/scripts/build-chatgpt-plugin.mjs --release  refuses placeholders and example URLs
 *   ... --out <file.zip>                                          default: tmp/chatgpt-plugin/sigma-studio-<version>.zip
 *
 * The ZIP holds only what OpenAI reads: `plugin.json`, `mcp.json`, `skills/`, `assets/`. The logo (also the
 * composer icon) is the app icon (`apps/desktop/build/icon.png`). The demo video URL is not in the ZIP: it is
 * entered in the dashboard's Review details. Rules and limits: docs/chatgpt-app-submission.md.
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const repository = path.resolve(desktop, "../..");
export const PLUGIN_SOURCE = path.join(repository, "apps/chatgpt-plugin");
const LOGO_SOURCE = path.join(desktop, "build/icon.png");
const TOOLS_SOURCE = path.join(desktop, "src/features/chatgpt-app/tools.ts");
const LOGO_PATH = "assets/logo.png";
/** Icon fields besides `logo` (required for submission). `composerIcon` is required for Codex; the dark ones are optional. */
const OTHER_ICON_FIELDS = ["composerIcon", "logoDark", "composerIconDark"];

export const CATEGORIES = [
  "Productivity", "Creativity", "Developer Tools", "Business & Operations", "Data & Analytics", "Communication",
  "Education & Research", "Security", "Finance", "Healthcare", "Travel", "Entertainment", "Other",
];
/** Listing text may not name prices, plans, trials or discounts (Plugin guidelines). */
const COMMERCE_WORDS = /\b(?:price|pricing|subscription|subscribe|trial|discount|upgrade|pro plan|premium)\b|[$¥€£]\s?\d|円|料金|無料|有料|プラン|割引|体験版|サブスク/iu;
const PLACEHOLDER = /__OWNER_[A-Z_]+__/u;
const length = (value) => Array.from(value).length;

/** The tool names the remote MCP server publishes (`name: "…"` in the tools module). */
export async function publishedToolNames() {
  const source = await readFile(TOOLS_SOURCE, "utf8");
  return [...source.matchAll(/^ {4}name: "([a-z_]+)",$/gmu)].map((match) => match[1]);
}

export async function readPluginSource(root = PLUGIN_SOURCE) {
  const manifest = JSON.parse(await readFile(path.join(root, "plugin.json"), "utf8"));
  const mcp = JSON.parse(await readFile(path.join(root, "mcp.json"), "utf8"));
  const skills = {};
  for (const entry of await readdir(path.join(root, "skills"), { withFileTypes: true })) {
    if (entry.isDirectory()) skills[entry.name] = await readFile(path.join(root, "skills", entry.name, "SKILL.md"), "utf8");
  }
  return { manifest, mcp, skills, logo: await readFile(LOGO_SOURCE) };
}

function frontmatter(text) {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/u.exec(text);
  if (!match) return undefined;
  const fields = Object.fromEntries(match[1].split("\n").map((line) => /^([a-z_]+):\s*(.*)$/u.exec(line)).filter(Boolean)
    .map(([, key, value]) => [key, value.replace(/^"(.*)"$/u, "$1")]));
  return { fields, body: match[2] };
}

function pngSize(bytes) {
  const signature = "89504e470d0a1a0a";
  if (Buffer.from(bytes.subarray(0, 8)).toString("hex") !== signature) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/**
 * What would make OpenAI refuse the package, as sentences. `release` also refuses what is still a
 * placeholder (`__OWNER_…__` or an example host).
 */
export function validatePlugin({ manifest, mcp, skills, logo }, { release = false, toolNames }) {
  const problems = [];
  const check = (ok, message) => { if (!ok) problems.push(message); };
  const line = (value, max, name) => {
    check(typeof value === "string" && value.trim().length > 0, `${name} is empty`);
    if (typeof value !== "string") return;
    check(length(value) <= max, `${name} is ${length(value)} characters (at most ${max})`);
    check(!/\n/u.test(value), `${name} must be one line`);
  };
  const url = (value, name) => {
    if (typeof value === "string" && PLACEHOLDER.test(value)) {
      check(!release, `${name} is still a placeholder`);
      return;
    }
    check(typeof value === "string" && /^https:\/\/[^\s]+$/u.test(value) && length(value) <= 1024, `${name} must be an https URL`);
    if (release) check(!/\bexample\.(?:com|org|net)\b/u.test(value ?? ""), `${name} still points at an example host`);
  };

  check(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u.test(manifest.name ?? ""), "name must be ASCII letters, digits, _ or -, at most 64");
  check(/^\d+\.\d+\.\d+$/u.test(manifest.version ?? ""), "version must be semantic (1.0.0)");
  check(manifest.$schema === "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", "plugin.json needs the Agent Plugins $schema");
  check(typeof manifest.description === "string" && length(manifest.description) <= 1024, "description must be at most 1,024 characters");
  if (PLACEHOLDER.test(manifest.author?.name ?? "")) check(!release, "author.name is still a placeholder");
  else line(manifest.author?.name, 120, "author.name");

  const openai = manifest.extensions?.["com.openai"] ?? {};
  const listing = openai.interface ?? {};
  line(listing.displayName, 30, "displayName");
  check(!/mcp|plug-?in|openai|chatgpt|gpt/iu.test(listing.displayName ?? ""), "displayName may not contain MCP, Plugin, OpenAI or ChatGPT");
  line(listing.shortDescription, 30, "shortDescription");
  check(typeof listing.longDescription === "string" && length(listing.longDescription) <= 4000, "longDescription must be at most 4,000 characters");
  if (PLACEHOLDER.test(listing.developerName ?? "")) check(!release, "developerName is still a placeholder");
  else line(listing.developerName, 80, "developerName");
  check(CATEGORIES.includes(listing.category), `category must be one of: ${CATEGORIES.join(", ")}`);
  check(Array.isArray(listing.capabilities) && listing.capabilities.length <= 20, "capabilities: at most 20");
  for (const [index, capability] of (listing.capabilities ?? []).entries()) line(capability, 120, `capabilities[${index}]`);
  const prompts = listing.defaultPrompt ?? [];
  check(Array.isArray(prompts) && prompts.length <= 3, "defaultPrompt: at most 3");
  for (const [index, prompt] of prompts.entries()) {
    line(prompt, 128, `defaultPrompt[${index}]`);
    check(!prompt.includes("@"), `defaultPrompt[${index}] may not @mention`);
  }
  check(new Set(prompts.map((prompt) => prompt.trim().toLowerCase())).size === prompts.length, "defaultPrompt entries must differ");
  for (const key of ["websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL"]) url(listing[key], key);
  check(listing.logo === `./${LOGO_PATH}`, `logo must be ./${LOGO_PATH}`);
  for (const key of OTHER_ICON_FIELDS.filter((field) => listing[field] !== undefined)) {
    check(listing[key] === `./${LOGO_PATH}`, `${key} must be ./${LOGO_PATH} (the only icon in the ZIP)`);
  }
  const size = pngSize(logo);
  check(size && size.width === size.height && size.width >= 48 && size.width <= 4096 && logo.byteLength <= 5 * 1024 * 1024,
    "logo must be a square PNG of 48–4,096 px and at most 5 MiB");

  const translations = openai.publication?.translations ?? {};
  const texts = [manifest.description, listing.displayName, listing.shortDescription, listing.longDescription, ...(listing.capabilities ?? []),
    ...prompts, ...Object.values(translations).flatMap((item) => [item.subtitle, item.description])];
  for (const text of texts) check(!COMMERCE_WORDS.test(text ?? ""), `listing text may not mention prices or plans: "${String(text).slice(0, 40)}"`);
  for (const [locale, item] of Object.entries(translations)) {
    line(item.subtitle, 30, `translations.${locale}.subtitle`);
    check(typeof item.description === "string" && length(item.description) <= 4000, `translations.${locale}.description must be at most 4,000 characters`);
  }

  const cases = openai.review?.test_cases ?? {};
  check(cases.positive?.length === 5, "exactly 5 positive test cases");
  check(cases.negative?.length === 3, "exactly 3 negative test cases");
  for (const [index, item] of (cases.positive ?? []).entries()) {
    for (const key of ["description", "prompt", "tools_triggered", "expected_behavior"]) {
      check(typeof item[key] === "string" && item[key].trim(), `positive[${index}].${key} is required`);
    }
    for (const tool of String(item.tools_triggered ?? "").split(",").map((name) => name.trim()).filter(Boolean)) {
      check(toolNames.includes(tool), `positive[${index}] names a tool the server does not publish: ${tool}`);
    }
  }
  for (const [index, item] of (cases.negative ?? []).entries()) {
    for (const key of ["description", "prompt"]) check(typeof item[key] === "string" && item[key].trim(), `negative[${index}].${key} is required`);
  }
  const covered = new Set((cases.positive ?? []).flatMap((item) => String(item.tools_triggered ?? "").split(",").map((name) => name.trim())));
  for (const tool of toolNames) check(covered.has(tool), `no positive test case triggers ${tool}`);
  // Optional in the ZIP; a value here is managed by the ZIP and cannot be edited in Review details.
  if (openai.review?.demo_recording_url !== undefined) url(openai.review.demo_recording_url, "demo_recording_url");
  check(openai.review?.commerce === false, "commerce must be false (no goods are sold)");
  check(typeof openai.publication?.release_notes === "string" && openai.publication.release_notes.trim(), "release_notes are required");
  check(Array.isArray(openai.publication?.countries) && openai.publication.countries.every((code) => /^[A-Z]{2}$/u.test(code)), "countries must be uppercase country codes");

  check(mcp.$schema === "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json", "mcp.json needs the Agent Plugins $schema");
  const servers = Object.entries(mcp.mcpServers ?? {});
  check(servers.length === 1, "mcp.json must name exactly one server");
  for (const [name, server] of servers) {
    check(server.type === "streamable-http", `${name}: type must be streamable-http`);
    url(server.url, `${name}.url`);
    check(!server.headers, `${name}: headers are not allowed for a public server`);
    const auth = server.extensions?.["com.openai"]?.auth ?? {};
    check(auth.type === "oauth", `${name}: auth.type must be oauth`);
    for (const key of ["authorizationUrl", "tokenUrl"]) url(auth[key], `${name}.auth.${key}`);
    check(["dcr", "cimd", "provided"].includes(auth.client?.mode), `${name}: auth.client.mode must be dcr, cimd or provided`);
    if (auth.client?.mode === "dcr") url(auth.registrationUrl, `${name}.auth.registrationUrl`);
    check(!JSON.stringify(auth).match(/secret|private/iu), `${name}: no client secret or key in the ZIP`);
  }

  const skillNames = Object.keys(skills);
  check(skillNames.length >= 1, "at least one skill is required");
  for (const [directory, text] of Object.entries(skills)) {
    const parsed = frontmatter(text);
    check(parsed, `skills/${directory}/SKILL.md needs a YAML header`);
    if (!parsed) continue;
    check(parsed.fields.name === directory, `skills/${directory}: name must be ${directory}`);
    check(typeof parsed.fields.description === "string" && parsed.fields.description.trim(), `skills/${directory}: description is required`);
    check(length(`${manifest.name}:${directory}`) <= 64, `skills/${directory}: plugin and skill name together must be at most 64 characters`);
    check(parsed.body.trim().length > 0, `skills/${directory}: instructions are empty`);
    for (const tool of text.matchAll(/`([a-z]+_[a-z_]+)`/gu)) {
      if (/^(?:list|search|read|create|add|get)_/u.test(tool[1])) check(toolNames.includes(tool[1]), `skills/${directory} names an unknown tool: ${tool[1]}`);
    }
  }
  if (release) check(!PLACEHOLDER.test(JSON.stringify(manifest)), "plugin.json still has placeholders");
  return problems;
}

/** The ZIP, with fixed dates so the same source makes the same bytes. */
export async function packPlugin({ manifest, mcp, skills, logo }) {
  const zip = new JSZip();
  const date = new Date("2026-01-01T00:00:00Z");
  const add = (name, content) => zip.file(name, content, { date, createFolders: false });
  add("plugin.json", `${JSON.stringify(manifest, null, 2)}\n`);
  add("mcp.json", `${JSON.stringify(mcp, null, 2)}\n`);
  for (const [directory, text] of Object.entries(skills).sort()) add(`skills/${directory}/SKILL.md`, text);
  add(LOGO_PATH, logo);
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE", platform: "UNIX" });
}

async function main(argv) {
  const release = argv.includes("--release");
  const outIndex = argv.indexOf("--out");
  const source = await readPluginSource();
  const problems = validatePlugin(source, { release, toolNames: await publishedToolNames() });
  if (problems.length) {
    console.error(`The plugin package is not ready${release ? " for release" : ""}:\n- ${problems.join("\n- ")}`);
    process.exitCode = 1;
    return;
  }
  const out = outIndex >= 0 ? path.resolve(argv[outIndex + 1]) : path.join(repository, "tmp/chatgpt-plugin", `sigma-studio-${source.manifest.version}.zip`);
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, await packPlugin(source));
  console.log(`${release ? "Release" : "Draft"} plugin package: ${path.relative(process.cwd(), out)}`);
  if (release && !source.manifest.extensions["com.openai"].review?.demo_recording_url) {
    console.log("Enter the demo video URL in Review details on platform.openai.com/plugins before submitting.");
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
