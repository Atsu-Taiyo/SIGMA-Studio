import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LocalTemplateStore } from "./local-template-store";
import type { SigmaDocument } from "@/types/sigma-doc";

describe("LocalTemplateStore", () => {
  let userDataDir: string;
  let store: LocalTemplateStore;

  beforeEach(async () => {
    userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "template-store-"));
    store = new LocalTemplateStore(userDataDir);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(userDataDir, { recursive: true, force: true });
  });

  it("creates, lists, renames, and deletes templates", async () => {
    const created = await store.createTemplate({
      workspaceId: "workspace_a",
      name: "  二段組プリント  ",
      document: sampleDocument(),
    });
    expect(created.name).toBe("二段組プリント");
    expect(created.workspaceId).toBe("workspace_a");

    expect(await store.listTemplates("workspace_a")).toEqual([created]);

    const renamed = await store.renameTemplate(created.id, "計算ドリル");
    expect(renamed).toMatchObject({ id: created.id, name: "計算ドリル", createdAt: created.createdAt });
    expect((await store.listTemplates("workspace_a"))[0]?.name).toBe("計算ドリル");

    await expect(store.deleteTemplate(created.id)).resolves.toEqual({ ok: true });
    expect(await store.listTemplates("workspace_a")).toEqual([]);
  });

  it("scopes templates by workspace", async () => {
    const inA = await store.createTemplate({ workspaceId: "workspace_a", name: "A用", document: sampleDocument() });
    const inB = await store.createTemplate({ workspaceId: "workspace_b", name: "B用", document: sampleDocument() });

    expect((await store.listTemplates("workspace_a")).map((t) => t.id)).toEqual([inA.id]);
    expect((await store.listTemplates("workspace_b")).map((t) => t.id)).toEqual([inB.id]);
    expect((await store.listTemplates()).map((t) => t.id).sort()).toEqual([inA.id, inB.id].sort());
  });

  it("rejects templates with an invalid document", async () => {
    await expect(
      store.createTemplate({
        workspaceId: "workspace_a",
        name: "壊れた",
        document: { version: "1.0" } as unknown as SigmaDocument,
      }),
    ).rejects.toThrow("テンプレートの内容が正しくありません。");
  });

  it("ignores invalid JSON and invalid template rows", async () => {
    await fs.mkdir(path.join(userDataDir, "data"), { recursive: true });
    const templatesPath = path.join(userDataDir, "data", "templates.json");

    await fs.writeFile(templatesPath, "{not json", "utf8");
    expect(await store.listTemplates()).toEqual([]);

    await fs.writeFile(templatesPath, JSON.stringify({
      version: 1,
      templates: [
        {
          version: 1,
          id: "template_valid",
          workspaceId: "workspace_a",
          name: "有効",
          document: sampleDocument(),
          createdAt: "2026-06-20T00:00:00.000Z",
          updatedAt: "2026-06-20T00:00:00.000Z",
        },
        {
          version: 1,
          id: "template_invalid",
          workspaceId: "workspace_a",
          name: "無効",
          document: { version: "broken" },
          createdAt: "2026-06-20T00:00:00.000Z",
          updatedAt: "2026-06-20T00:00:00.000Z",
        },
      ],
    }), "utf8");

    expect((await store.listTemplates()).map((template) => template.id)).toEqual(["template_valid"]);
  });

  describe("the templates saved earlier", () => {
    const templatesPath = () => path.join(userDataDir, "data", "templates.json");
    const names = async () => (await store.listTemplates()).map((template) => template.name).sort();
    const create = (name: string) => store.createTemplate({ workspaceId: "workspace_a", name, document: sampleDocument() });
    /** data フォルダの下にあるすべてのファイルの中身。 */
    async function everythingOnDisk(): Promise<string> {
      const entries = await fs.readdir(path.join(userDataDir, "data"), { recursive: true, withFileTypes: true });
      const files = entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
      return (await Promise.all(files.map((file) => fs.readFile(file, "utf8")))).join("\n");
    }

    beforeEach(async () => {
      await create("一次関数");
      await create("二次関数");
    });

    it("stay when the file cannot be read once", async () => {
      vi.spyOn(fs, "readFile").mockRejectedValueOnce(Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" }));

      await expect(create("三角比")).rejects.toThrow("EBUSY");

      expect(await names()).toEqual(["一次関数", "二次関数"]);
    });

    it("stay on disk when the file was cut short and a new template is saved", async () => {
      const saved = await fs.readFile(templatesPath(), "utf8");
      const cutShort = saved.slice(0, saved.lastIndexOf("二次関数") + 2);
      await fs.writeFile(templatesPath(), cutShort, "utf8");

      await create("三角比");

      expect(await names()).toEqual(["三角比"]);
      expect(await everythingOnDisk()).toContain(cutShort);
    });

    it("stay byte for byte when the file was cut in the middle of a character", async () => {
      const saved = await fs.readFile(templatesPath());
      const cutInsideCharacter = saved.subarray(0, saved.indexOf("二次関数") + 1);
      await fs.writeFile(templatesPath(), cutInsideCharacter);

      await create("三角比");

      const recoveryDir = path.join(userDataDir, "data", "recovery");
      const copies = await Promise.all((await fs.readdir(recoveryDir)).map((name) => fs.readFile(path.join(recoveryDir, name))));
      expect(copies.some((copy) => copy.equals(cutInsideCharacter))).toBe(true);
    });

    it("stay on disk when keeping the cut file stops halfway and the save is tried again", async () => {
      const saved = await fs.readFile(templatesPath(), "utf8");
      const cutShort = saved.slice(0, saved.lastIndexOf("二次関数") + 2);
      await fs.writeFile(templatesPath(), cutShort, "utf8");
      const writeFile = fs.writeFile.bind(fs);
      vi.spyOn(fs, "writeFile").mockImplementationOnce(async (file, data) => {
        await writeFile(file, Buffer.from(data as string | Buffer).subarray(0, 40));
        throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      });

      await expect(create("三角比")).rejects.toThrow("ENOSPC");
      expect(await fs.readFile(templatesPath(), "utf8")).toBe(cutShort);
      await create("三角比");

      expect(await names()).toEqual(["三角比"]);
      expect(await everythingOnDisk()).toContain(cutShort);
    });

    it("stay when a write stops before it finishes", async () => {
      const writeFile = fs.writeFile.bind(fs);
      vi.spyOn(fs, "writeFile").mockImplementationOnce(async (file, data) => {
        await writeFile(file, String(data).slice(0, 40), "utf8");
        throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      });

      await expect(create("三角比")).rejects.toThrow("ENOSPC");

      expect(await names()).toEqual(["一次関数", "二次関数"]);
      expect(await fs.readdir(path.join(userDataDir, "data"))).toEqual(["templates.json"]);
    });

    it("stay when two templates are saved at the same time", async () => {
      await Promise.all([create("三角比"), create("指数関数")]);

      expect(await names()).toEqual(["一次関数", "三角比", "二次関数", "指数関数"]);
    });

    it("stay in the file when this version cannot read one of them and another is renamed", async () => {
      const file = JSON.parse(await fs.readFile(templatesPath(), "utf8")) as { templates: Array<{ id: string; name: string; document: { version: string } }> };
      const [unreadable, readable] = file.templates;
      unreadable.document.version = "3.0";
      await fs.writeFile(templatesPath(), JSON.stringify(file), "utf8");
      expect(await names()).toEqual([readable.name]);

      await store.renameTemplate(readable.id, "計算ドリル");

      const after = JSON.parse(await fs.readFile(templatesPath(), "utf8")) as { templates: Array<{ id: string; name: string }> };
      expect(after.templates.map((template) => template.name).sort()).toEqual([unreadable.name, "計算ドリル"].sort());
    });
  });

  it("returns an error result when deleting a missing template", async () => {
    await expect(store.deleteTemplate("missing")).resolves.toEqual({
      ok: false,
      error: "テンプレートが見つかりません。",
    });
  });
});

function sampleDocument(): SigmaDocument {
  return {
    version: "2.0",
    docId: "template_doc",
    metadata: { title: "テンプレ教材" },
    content: [
      {
        id: "intro",
        type: "paragraph",
        children: [{ type: "text", text: "本文" }],
      },
    ],
    outputProfiles: {
      student: {},
      teacher: {},
      answerBook: {},
    },
  };
}
