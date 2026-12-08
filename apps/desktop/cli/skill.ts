import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

declare const __SIGMA_CLI_SKILL__: string;

export async function readSkill(): Promise<string> {
  return typeof __SIGMA_CLI_SKILL__ === "string"
    ? __SIGMA_CLI_SKILL__
    : readFile(path.join(__dirname, "skill", "SKILL.md"), "utf8");
}

export async function exportSkill(directory: string): Promise<string> {
  const destination = path.resolve(directory);
  await mkdir(destination, { recursive: true });
  const file = path.join(destination, "SKILL.md");
  await writeFile(file, await readSkill(), { flag: "wx" });
  return file;
}
