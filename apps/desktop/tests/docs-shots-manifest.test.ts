import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GROUPS, SHOTS } from "./docs-shots/manifest";

/**
 * The usage guide's picture list (`tests/docs-shots/manifest.ts`) and its scenes stay in step: every
 * picture has one name, and every picture the script takes is taken by a scene of its group.
 */
const SCENES_DIR = path.join(__dirname, "docs-shots/scenes");
const sceneSources = readdirSync(SCENES_DIR).filter((file) => file.endsWith(".ts")).map((file) => readFileSync(path.join(SCENES_DIR, file), "utf8"));
const source = sceneSources.join("\n");

describe("usage guide pictures", () => {
  it("names every picture once, as a guide image", () => {
    const files = SHOTS.map((shot) => shot.file);
    expect(new Set(files).size).toBe(files.length);
    for (const file of files) expect(file).toMatch(/^[a-z0-9-]+\.jpg$/);
  });

  it("has a scene for every group with pictures to take", () => {
    for (const group of GROUPS) {
      if (SHOTS.every((shot) => shot.group !== group || shot.gone)) continue;
      expect(source, group).toMatch(new RegExp(`["\\s]${group.replace(/[-]/g, "\\-")}"?:\\s*async`));
    }
  });

  it("takes every picture that is not marked gone, and no other", () => {
    const taken = new Set([...source.matchAll(/shot\("([a-z0-9-]+\.jpg)"/g)].map((match) => match[1]));
    const expected = SHOTS.filter((shot) => !shot.gone).map((shot) => shot.file);
    expect([...taken].sort()).toEqual([...expected].sort());
  });
});
