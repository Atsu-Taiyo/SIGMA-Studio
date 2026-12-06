import { copyFile, lstat, mkdir, readFile, readlink, rmdir, symlink } from "node:fs/promises";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";

export function skillFile(): string {
  const resources = path.dirname(path.dirname(__dirname));
  return __dirname.includes(`${path.sep}app.asar${path.sep}`)
    ? path.join(resources, "skills", "sigma", "SKILL.md")
    : path.join(__dirname, "..", "cli", "skill", "SKILL.md");
}

export async function exportSkill(directory: string): Promise<string> {
  const destination = path.resolve(directory);
  await mkdir(destination, { recursive: true });
  const file = path.join(destination, "SKILL.md");
  await copyFile(skillFile(), file, constants.COPYFILE_EXCL);
  return file;
}

interface Link {
  destination: string;
  target: string;
  type: "file" | "dir";
}

async function existing(destination: string) {
  return lstat(destination).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

export async function installSkillAndCommand({ dryRun, launcher }: { dryRun: boolean; launcher?: string }) {
  const home = os.homedir();
  const directory = path.join(home, ".agents", "skills", "sigma");
  const file = path.join(directory, "SKILL.md");
  const links: Link[] = [".claude", ".grok"].map((client) => {
    const destination = path.join(home, client, "skills", "sigma");
    return { destination, target: path.relative(path.dirname(destination), directory), type: "dir" };
  });
  if (launcher) links.unshift({ destination: path.join(home, ".local", "bin", "sigma"), target: launcher, type: "file" });

  const source = await readFile(skillFile());
  const currentDirectory = await existing(directory);
  if (currentDirectory) {
    const currentFile = currentDirectory.isDirectory() ? await existing(file) : null;
    if (!currentFile?.isFile() || !(await readFile(file)).equals(source)) {
      throw new Error(`既存のスキルは上書きできません: ${directory}`);
    }
  }
  const createLinks: Link[] = [];
  for (const link of links) {
    const current = await existing(link.destination);
    if (!current) {
      createLinks.push(link);
    } else if (!current.isSymbolicLink() ||
      path.resolve(path.dirname(link.destination), await readlink(link.destination)) !==
      path.resolve(path.dirname(link.destination), link.target)) {
      throw new Error(`既存のインストール先は上書きできません: ${link.destination}`);
    }
  }
  if (!dryRun) {
    if (!currentDirectory) {
      await mkdir(path.dirname(directory), { recursive: true });
      await mkdir(directory);
      try {
        await copyFile(skillFile(), file, constants.COPYFILE_EXCL);
      } catch (error) {
        await rmdir(directory).catch(() => {});
        throw error;
      }
    }
    for (const link of createLinks) {
      await mkdir(path.dirname(link.destination), { recursive: true });
      await symlink(link.target, link.destination, link.type);
    }
  }
  return { dryRun, skill: file, links };
}
