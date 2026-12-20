import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseSkillFile } from "@/lib/ai/skill-frontmatter";
import { materialDesign } from "@/lib/i18n/dictionaries/ja/material-design";
import { OFFICIAL_SKILL_DEFINITIONS, type OfficialSkillDefinition } from "../electron/official-skill-definitions";

declare const __SIGMA_CLI_SKILL__: string;
declare const __SIGMA_CLI_OFFICIAL_SKILLS__: Record<string, string> | undefined;

export const CLI_SKILL_ID = "sigma";

export interface CliSkillSummary {
  id: string;
  name: string;
  title: string;
  description: string;
  tags: string[];
  version: string;
  source: "bundled" | "workspace";
  kind: "cli" | "official" | "workspace";
  bundledPath?: string;
  filePath?: string;
}

export interface CliSkillDocument extends CliSkillSummary {
  content: string;
}

/** Where the manual shows the design guide. SIGMA AI sends the same text, so the manual holds no copy. */
const DESIGN_GUIDE_MARK = "<!-- material-design -->";

export async function readSkill(): Promise<string> {
  const manual = typeof __SIGMA_CLI_SKILL__ === "string"
    ? __SIGMA_CLI_SKILL__
    : await readFile(path.join(__dirname, "skill", "SKILL.md"), "utf8");
  return manual.replace(DESIGN_GUIDE_MARK, () => materialDesign);
}

function officialSkillName(definition: OfficialSkillDefinition): string {
  return path.dirname(definition.bundledPath);
}

async function readOfficialSkillContent(definition: OfficialSkillDefinition): Promise<string> {
  if (typeof __SIGMA_CLI_OFFICIAL_SKILLS__ === "object" && __SIGMA_CLI_OFFICIAL_SKILLS__ !== null) {
    const bundled = __SIGMA_CLI_OFFICIAL_SKILLS__[definition.bundledPath];
    if (typeof bundled === "string") return bundled;
  }
  return readFile(path.join(__dirname, "..", "electron", "official-skills", definition.bundledPath), "utf8");
}

export async function listBundledSkills(version: string): Promise<CliSkillSummary[]> {
  const cliRaw = await readSkill();
  const cliParsed = parseSkillFile(cliRaw);
  const cliSkill: CliSkillSummary = {
    id: CLI_SKILL_ID,
    name: cliParsed.name || CLI_SKILL_ID,
    title: "Sigma CLI（共有教材の読み書き・PDF 出力）",
    description: cliParsed.description ?? "",
    tags: ["CLI", "共有教材", "PDF", "MCP"],
    version,
    source: "bundled",
    kind: "cli",
    bundledPath: "cli/skill/SKILL.md",
  };
  const officialSkills: CliSkillSummary[] = OFFICIAL_SKILL_DEFINITIONS.map((definition) => ({
    id: definition.id,
    name: officialSkillName(definition),
    title: definition.title,
    description: definition.description,
    tags: [...definition.tags],
    version,
    source: "bundled",
    kind: "official",
    bundledPath: definition.bundledPath,
  }));
  return [cliSkill, ...officialSkills];
}

export async function readBundledSkill(query: string, version: string): Promise<CliSkillDocument | null> {
  const needle = query.trim().toLowerCase();
  if (!needle) return null;
  const skills = await listBundledSkills(version);
  const matched = skills.find((skill) => skill.id.toLowerCase() === needle || skill.name.toLowerCase() === needle);
  if (!matched) return null;
  if (matched.kind === "cli") {
    return { ...matched, content: await readSkill() };
  }
  const definition = OFFICIAL_SKILL_DEFINITIONS.find((item) => item.id === matched.id);
  if (!definition) return null;
  return { ...matched, content: await readOfficialSkillContent(definition) };
}

async function tryParseWorkspaceSkill(filePath: string): Promise<CliSkillSummary | null> {
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = parseSkillFile(raw);
    const dirName = path.basename(path.dirname(filePath));
    const name = parsed.name?.trim() || dirName;
    if (!name) return null;
    return {
      id: name,
      name,
      title: name,
      description: parsed.description || "",
      tags: [],
      version: "workspace",
      source: "workspace",
      kind: "workspace",
      filePath,
    };
  } catch {
    return null;
  }
}

/**
 * Discovers workspace skills under one or more directories (`<dir>/SKILL.md` or `<dir>/<skill>/SKILL.md`).
 */
export async function discoverWorkspaceSkills(directories: readonly string[]): Promise<CliSkillSummary[]> {
  const found = new Map<string, CliSkillSummary>();
  for (const dir of directories) {
    const resolved = path.resolve(dir);
    const info = await stat(resolved).catch(() => null);
    if (!info?.isDirectory()) continue;
    const direct = await tryParseWorkspaceSkill(path.join(resolved, "SKILL.md"));
    if (direct && !found.has(direct.name.toLowerCase())) found.set(direct.name.toLowerCase(), direct);
    const entries = await readdir(resolved, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skill = await tryParseWorkspaceSkill(path.join(resolved, entry.name, "SKILL.md"));
      if (skill && !found.has(skill.name.toLowerCase())) found.set(skill.name.toLowerCase(), skill);
    }
  }
  return [...found.values()].sort((left, right) => left.name.localeCompare(right.name));
}

export async function exportSkill(directory: string): Promise<string> {
  const destination = path.resolve(directory);
  await mkdir(destination, { recursive: true });
  const file = path.join(destination, "SKILL.md");
  await writeFile(file, await readSkill(), { flag: "wx" });
  return file;
}

export async function exportNamedSkill(query: string, directory: string, version: string): Promise<{ skill: CliSkillSummary; file: string } | null> {
  const doc = await readBundledSkill(query, version);
  if (!doc) return null;
  const destination = path.resolve(directory, doc.name);
  await mkdir(destination, { recursive: true });
  const file = path.join(destination, "SKILL.md");
  await writeFile(file, doc.content, { flag: "wx" });
  const summary: CliSkillSummary = {
    id: doc.id,
    name: doc.name,
    title: doc.title,
    description: doc.description,
    tags: doc.tags,
    version: doc.version,
    source: doc.source,
    kind: doc.kind,
    ...(doc.bundledPath ? { bundledPath: doc.bundledPath } : {}),
    ...(doc.filePath ? { filePath: doc.filePath } : {}),
  };
  return { skill: summary, file };
}

export async function exportAllSkills(directory: string, version: string): Promise<Array<{ id: string; name: string; file: string }>> {
  const skills = await listBundledSkills(version);
  const exported: Array<{ id: string; name: string; file: string }> = [];
  for (const summary of skills) {
    const result = await exportNamedSkill(summary.name, directory, version);
    if (result) exported.push({ id: summary.id, name: summary.name, file: result.file });
  }
  return exported;
}
