import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SigmaDocument } from "@/features/document";
import { listOfficialTemplates } from "@/lib/official-templates";
import { LocalTemplateStore } from "../electron/local-template-store";
import * as pdfExport from "./pdf-export";
import { runSigma } from "./sigma";
import { resolveDefaultWorkspaceId, resolveTemplateStoreLocation } from "./templates";

let tmpDir: string;
let templatesDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), "sigma-cli-templates-"));
  templatesDir = path.join(tmpDir, "store");
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(tmpDir, { recursive: true, force: true });
});

describe("template store path and workspace resolution", () => {
  it("resolves --templates-dir > SIGMA_STUDIO_USER_DATA_DIR > desktop userData > XDG standalone", async () => {
    const fakeHome = path.join(tmpDir, "home");
    const fakeXdg = path.join(tmpDir, "xdg-config");
    const desktopDataDir = path.join(fakeHome, "Library", "Application Support", "Sigma Studio", "data");

    const standalone = await resolveTemplateStoreLocation({
      platform: "darwin",
      homedir: fakeHome,
      env: { XDG_CONFIG_HOME: fakeXdg },
    });
    expect(standalone).toMatchObject({
      mode: "cli-standalone",
      userDataDir: path.join(fakeXdg, "sigma"),
      storeFile: path.join(fakeXdg, "sigma", "data", "templates.json"),
      storeFileExists: false,
    });

    await mkdir(desktopDataDir, { recursive: true });
    await writeFile(path.join(desktopDataDir, "library.json"), JSON.stringify({
      version: 4,
      activeWorkspaceId: "ws_desktop",
      workspaces: [{ id: "ws_desktop", name: "デスクトップ", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", deletedAt: null }],
      folders: [],
      files: [],
    }));

    const desktop = await resolveTemplateStoreLocation({
      platform: "darwin",
      homedir: fakeHome,
      env: { XDG_CONFIG_HOME: fakeXdg },
    });
    expect(desktop).toMatchObject({
      mode: "desktop-shared",
      userDataDir: path.join(fakeHome, "Library", "Application Support", "Sigma Studio"),
      storeFile: path.join(desktopDataDir, "templates.json"),
    });

    const envDir = path.join(tmpDir, "env-userdata");
    const fromEnv = await resolveTemplateStoreLocation({
      platform: "darwin",
      homedir: fakeHome,
      env: { XDG_CONFIG_HOME: fakeXdg, SIGMA_STUDIO_USER_DATA_DIR: envDir },
    });
    expect(fromEnv).toMatchObject({ mode: "env", userDataDir: envDir });

    const fromFlag = await resolveTemplateStoreLocation({
      templatesDir,
      platform: "darwin",
      homedir: fakeHome,
      env: { XDG_CONFIG_HOME: fakeXdg, SIGMA_STUDIO_USER_DATA_DIR: envDir },
    });
    expect(fromFlag).toMatchObject({ mode: "custom", userDataDir: templatesDir });
  });

  it("picks active non-deleted workspaceId from library.json, falling back to first live workspace or 'local'", async () => {
    const location = await resolveTemplateStoreLocation({ templatesDir });
    expect(await resolveDefaultWorkspaceId(location)).toEqual({ workspaceId: "local", source: "default" });

    await mkdir(path.join(templatesDir, "data"), { recursive: true });
    await writeFile(path.join(templatesDir, "data", "library.json"), JSON.stringify({
      version: 4,
      activeWorkspaceId: "ws_active",
      workspaces: [
        { id: "ws_first", name: "最初", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", deletedAt: null },
        { id: "ws_active", name: "選択中", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", deletedAt: null },
      ],
      folders: [],
      files: [],
    }));
    expect(await resolveDefaultWorkspaceId(location)).toEqual({ workspaceId: "ws_active", source: "library-active" });

    // If activeWorkspaceId points to a deleted workspace, fall back to first live workspace.
    await writeFile(path.join(templatesDir, "data", "library.json"), JSON.stringify({
      version: 4,
      activeWorkspaceId: "ws_deleted",
      workspaces: [
        { id: "ws_deleted", name: "削除済", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", deletedAt: "2026-02-01T00:00:00.000Z" },
        { id: "ws_live", name: "稼働中", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", deletedAt: null },
      ],
      folders: [],
      files: [],
    }));
    expect(await resolveDefaultWorkspaceId(location)).toEqual({ workspaceId: "ws_live", source: "library-first" });

    expect(await resolveDefaultWorkspaceId(location, "ws_live")).toEqual({ workspaceId: "ws_live", source: "explicit" });
    await expect(resolveDefaultWorkspaceId(location, "ws_nonexistent")).rejects.toMatchObject({
      code: "INVALID_INPUT",
      details: { availableWorkspaces: [{ id: "ws_live", name: "稼働中" }] },
    });
    await expect(resolveDefaultWorkspaceId(location, "official")).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(resolveDefaultWorkspaceId(location, "bad space")).rejects.toMatchObject({ code: "INVALID_INPUT" });

    // When library.json exists and ALL workspaces are deleted, reject both omitted and explicit --workspace
    await writeFile(path.join(templatesDir, "data", "library.json"), JSON.stringify({
      version: 4,
      activeWorkspaceId: "ws_deleted",
      workspaces: [
        { id: "ws_deleted", name: "削除済", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", deletedAt: "2026-02-01T00:00:00.000Z" },
      ],
      folders: [],
      files: [],
    }));
    await expect(resolveDefaultWorkspaceId(location)).rejects.toMatchObject({
      code: "INVALID_INPUT",
      details: { availableWorkspaces: [] },
    });
    await expect(resolveDefaultWorkspaceId(location, "ws_deleted")).rejects.toMatchObject({
      code: "INVALID_INPUT",
      details: { availableWorkspaces: [] },
    });
    await expect(resolveDefaultWorkspaceId(location, "local")).rejects.toMatchObject({
      code: "INVALID_INPUT",
      details: { availableWorkspaces: [] },
    });
  });

  it("rejects empty/whitespace --templates-dir and SIGMA_STUDIO_USER_DATA_DIR and rejects symlinks in store paths", async () => {
    expect(await runSigma(["template", "list", "--templates-dir", ""])).toMatchObject({
      exitCode: 1,
      output: { ok: false, error: { code: "INVALID_INPUT" } },
    });
    expect(await runSigma(["template", "list", "--templates-dir", "   "])).toMatchObject({
      exitCode: 1,
      output: { ok: false, error: { code: "INVALID_INPUT" } },
    });
    await expect(resolveTemplateStoreLocation({ templatesDir: "   " })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(resolveTemplateStoreLocation({ env: { SIGMA_STUDIO_USER_DATA_DIR: "   " } })).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });

    // Symlink at <store>/data must be rejected without reading or writing
    const realTarget = path.join(tmpDir, "real-data");
    const symlinkStore = path.join(tmpDir, "symlink-store");
    await mkdir(realTarget, { recursive: true });
    await mkdir(symlinkStore, { recursive: true });
    await symlink(realTarget, path.join(symlinkStore, "data"));
    await expect(runSigma(["template", "list", "--templates-dir", symlinkStore])).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });

    // Symlink at templates.json must also be rejected
    const fileSymlinkStore = path.join(tmpDir, "file-symlink-store");
    const outsideJson = path.join(tmpDir, "outside.json");
    await mkdir(path.join(fileSymlinkStore, "data"), { recursive: true });
    await writeFile(outsideJson, JSON.stringify({ version: 1, templates: [] }));
    await symlink(outsideJson, path.join(fileSymlinkStore, "data", "templates.json"));
    await expect(runSigma(["template", "list", "--templates-dir", fileSymlinkStore])).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });

    // Symlink in an ancestor segment (--templates-dir alias/nested where nested does not exist yet) must be rejected
    const outsideTarget = path.join(tmpDir, "outside-parent-target");
    await mkdir(outsideTarget, { recursive: true });
    const aliasPath = path.join(tmpDir, "alias");
    await symlink(outsideTarget, aliasPath);
    const nestedUnderAlias = path.join(aliasPath, "nested");
    const sourceSigma = path.join(tmpDir, "sym-source.sigma");
    await runSigma(["local", "create", sourceSigma]);
    await expect(runSigma(["template", "save", sourceSigma, "--name", "脱出試行", "--templates-dir", nestedUnderAlias])).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
    await expect(runSigma(["template", "list", "--templates-dir", nestedUnderAlias])).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });

    // Symlink at data/recovery must also be rejected
    const recoverySymlinkStore = path.join(tmpDir, "recovery-symlink-store");
    const recoveryTarget = path.join(tmpDir, "recovery-outside");
    await mkdir(path.join(recoverySymlinkStore, "data"), { recursive: true });
    await mkdir(recoveryTarget, { recursive: true });
    await symlink(recoveryTarget, path.join(recoverySymlinkStore, "data", "recovery"));
    await writeFile(path.join(recoverySymlinkStore, "data", "templates.json"), "{broken json");
    await expect(runSigma(["template", "list", "--templates-dir", recoverySymlinkStore])).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });
});

describe("template list and show", () => {
  it("lists all 9 official templates offline with structured metadata and rejects --source cli", async () => {
    vi.stubEnv("SIGMA_AGENT_TOKEN", undefined);
    const listed = await runSigma(["template", "list", "--templates-dir", templatesDir]);
    expect(listed).toMatchObject({
      output: {
        ok: true,
        data: {
          store: { mode: "custom", userDataDir: templatesDir, storeFileExists: false },
          counts: { total: 9, official: 9, user: 0 },
        },
      },
    });
    const listData = (listed!.output as {
      data: {
        counts: Record<string, number>;
        templates: Array<{ id: string; key: string | null; source: string; paper: { widthMm: number } }>;
      };
    }).data;
    expect(listData.counts).not.toHaveProperty("cli");
    const templates = listData.templates;
    expect(templates.map((t) => t.id)).toEqual(listOfficialTemplates().map((t) => t.id));
    expect(templates.every((t) => t.source === "official")).toBe(true);
    expect(templates.find((t) => t.key === "todai")).toMatchObject({
      id: "official_template_todai",
      source: "official",
      paper: { preset: "B5", widthMm: 182, heightMm: 257 },
    });
    expect(templates.some((t) => t.id === "classroom-thirds" || t.id === "classroom-columns")).toBe(false);

    const filtered = await runSigma(["template", "list", "--source", "official", "--query", "東大", "--templates-dir", templatesDir]);
    expect(filtered).toMatchObject({
      output: {
        ok: true,
        data: {
          counts: { total: 1, official: 1, user: 0 },
          templates: [{ id: "official_template_todai" }],
        },
      },
    });

    await expect(runSigma(["template", "list", "--source", "cli", "--templates-dir", templatesDir])).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });

  it("shows AI design reference, outline, sampleBlocks, materialParts, and --full for all 9 official templates and rejects removed CLI-only templates", async () => {
    const shown = await runSigma(["template", "show", "guided_examples", "--sample-blocks", "2", "--templates-dir", templatesDir]);
    expect(shown).toMatchObject({
      output: {
        ok: true,
        data: {
          template: { id: "official_template_guided_examples", key: "guided_examples", source: "official" },
          design: {
            paper: { pageSize: { widthMm: 148, heightMm: 210 } },
            problemStyle: { count: expect.any(Number), withFrameCount: expect.any(Number) },
          },
          usage: {
            localCreate: "node sigma.cjs local create lesson.sigma --template guided_examples",
          },
        },
      },
    });
    const data = (shown!.output as { data: { sampleBlocks: unknown[]; outline: unknown[]; document?: unknown; materialParts?: unknown[] } }).data;
    expect(data.sampleBlocks).toHaveLength(2);
    expect(data.outline.length).toBeGreaterThan(0);
    expect(data.document).toBeUndefined();
    expect((data.materialParts ?? []).length).toBeGreaterThan(0);

    // Hyphenated key alias and --full
    const withFull = await runSigma(["template", "show", "guided-examples", "--full", "--templates-dir", templatesDir]);
    expect(withFull).toMatchObject({
      output: {
        ok: true,
        data: {
          template: { id: "official_template_guided_examples" },
          document: { version: "2.0", docId: "official_template_guided_examples" },
        },
      },
    });

    // All 9 official keys can be shown
    for (const key of [
      "guided_examples", "stepped_examples", "keypoint_examples",
      "kyotsu_test", "todai", "kyodai",
      "english_reading", "english_grammar", "english_writing",
    ]) {
      const res = await runSigma(["template", "show", key, "--templates-dir", templatesDir]);
      expect(res).toMatchObject({
        output: {
          ok: true,
          data: { template: { id: `official_template_${key}`, key, source: "official" } },
        },
      });
    }

    // Removed CLI-only templates are rejected with NOT_FOUND
    await expect(runSigma(["template", "show", "classroom-thirds", "--templates-dir", templatesDir])).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(runSigma(["template", "show", "classroom-columns", "--templates-dir", templatesDir])).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("extracts running-region align and fontSizePt (e.g. todai footer 10pt center) and includes update_page_layout customSizeMm guidance", async () => {
    const todai = await runSigma(["template", "show", "todai", "--templates-dir", templatesDir]);
    expect(todai).toMatchObject({
      output: {
        ok: true,
        data: {
          design: {
            runningRegions: {
              footer: {
                enabled: true,
                align: "center",
                fontSizesPt: [10],
                text: "— {page} —",
              },
            },
          },
          usage: {
            defaultOutputProfile: "teacher",
            pageLayoutPatch: {
              preset: "B5",
              orientation: "portrait",
              footer: { enabled: true, align: "center", text: "— {page} —" },
            },
          },
        },
      },
    });
    const todaiSizes = (todai!.output as { data: { design: { typography: { fontSizesPt: Array<{ sizePt: number }> } } } })
      .data.design.typography.fontSizesPt.map((entry) => entry.sizePt);
    expect(todaiSizes).toContain(10);

    // Custom paper template (guided_examples A5 custom) emits customSizeMm in pageLayoutPatch
    const guided = await runSigma(["template", "show", "guided_examples", "--templates-dir", templatesDir]);
    expect(guided).toMatchObject({
      output: {
        ok: true,
        data: {
          usage: {
            pageLayoutPatch: {
              preset: "custom",
              customSizeMm: { widthMm: 148, heightMm: 210 },
            },
            reproduceManually: expect.stringContaining("customSizeMm"),
          },
        },
      },
    });
  });

  it("uses teacher default profile for official templates and student default for user templates on --png-dir", async () => {
    const pngOfficial = path.join(tmpDir, "preview-official");
    const pngUser = path.join(tmpDir, "preview-user");
    const spy = vi.spyOn(pdfExport, "renderDocumentPreview").mockImplementation(async (args) => ({
      pageCount: 1,
      pageWidthMm: 182,
      pageHeightMm: 257,
      pngFiles: [path.join(args.pngDir ?? tmpDir, "page-1.png")],
    }));

    const officialRes = await runSigma(["template", "show", "todai", "--png-dir", pngOfficial, "--templates-dir", templatesDir]);
    expect(officialRes).toMatchObject({
      output: { ok: true, data: { preview: { outputProfile: "teacher" } } },
    });

    const sourceSigma = path.join(tmpDir, "user-preview.sigma");
    await runSigma(["local", "create", sourceSigma]);
    const saved = await runSigma(["template", "save", sourceSigma, "--name", "ユーザー見本", "--templates-dir", templatesDir]);
    const savedId = (saved!.output as { data: { template: { id: string } } }).data.template.id;

    const userRes = await runSigma(["template", "show", savedId, "--png-dir", pngUser, "--templates-dir", templatesDir]);
    expect(userRes).toMatchObject({
      output: { ok: true, data: { preview: { outputProfile: "student" } } },
    });

    // Explicit --output-profile overrides the default
    const overrideRes = await runSigma(["template", "show", savedId, "--png-dir", path.join(tmpDir, "preview-override"), "--output-profile", "teacher", "--templates-dir", templatesDir]);
    expect(overrideRes).toMatchObject({
      output: { ok: true, data: { preview: { outputProfile: "teacher" } } },
    });
    expect(spy).toHaveBeenCalledTimes(3);
  });
});

describe("template save, update, rename, delete, and local create --template", () => {
  it("saves a .sigma document as a user template, updates, renames, uses it in local create, and deletes it", async () => {
    const sourceSigma = path.join(tmpDir, "source.sigma");
    expect(await runSigma(["local", "create", sourceSigma, "--title", "週テスト原稿", "--paper-size", "B5"])).toMatchObject({
      output: { ok: true },
    });

    // dry-run does not write templates.json
    const drySave = await runSigma(["template", "save", sourceSigma, "--name", "週テストB5", "--dry-run", "--templates-dir", templatesDir]);
    expect(drySave).toMatchObject({
      output: {
        ok: true,
        data: {
          saved: false,
          dryRun: true,
          action: "create",
          store: { storeFileExists: false },
          template: { name: "週テストB5", workspaceId: "local", paper: { preset: "B5" } },
        },
      },
    });

    // actual save
    const saved = await runSigma(["template", "save", sourceSigma, "--name", "週テストB5", "--templates-dir", templatesDir]);
    expect(saved).toMatchObject({
      output: {
        ok: true,
        data: {
          saved: true,
          action: "create",
          store: { storeFileExists: true },
          template: { name: "週テストB5", workspaceId: "local", source: "user" },
        },
      },
    });
    const savedId = (saved!.output as { data: { template: { id: string } } }).data.template.id;
    expect(savedId).toMatch(/^template_/u);

    // Readable by LocalTemplateStore (same schema desktop uses)
    const store = new LocalTemplateStore(templatesDir);
    expect((await store.listTemplates("local")).map((t) => t.id)).toEqual([savedId]);

    // Reject --update combined with --workspace
    await expect(runSigma(["template", "save", sourceSigma, "--update", savedId, "--workspace", "other_ws", "--templates-dir", templatesDir])).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });

    // Update existing template with --update
    const revisedSigma = path.join(tmpDir, "revised.sigma");
    expect(await runSigma(["local", "create", revisedSigma, "--paper-size", "A4"])).toMatchObject({ output: { ok: true } });
    const updated = await runSigma(["template", "save", revisedSigma, "--update", savedId, "--templates-dir", templatesDir]);
    expect(updated).toMatchObject({
      output: {
        ok: true,
        data: {
          saved: true,
          action: "update",
          template: { id: savedId, name: "週テストB5", paper: { preset: "A4" } },
        },
      },
    });

    // Rename user template
    const renamed = await runSigma(["template", "rename", savedId, "--name", "週テストA4", "--templates-dir", templatesDir]);
    expect(renamed).toMatchObject({
      output: {
        ok: true,
        data: {
          renamed: true,
          previousName: "週テストB5",
          template: { id: savedId, name: "週テストA4" },
        },
      },
    });

    // Create a new .sigma from the saved user template by name and by ID
    const fromUserName = path.join(tmpDir, "from-user.sigma");
    expect(await runSigma(["local", "create", fromUserName, "--template", "週テストA4", "--title", "第1回テスト", "--templates-dir", templatesDir])).toMatchObject({
      output: { ok: true },
    });
    const readFromUser = await runSigma(["local", "read", fromUserName, "--full"]);
    expect(readFromUser).toMatchObject({
      output: {
        ok: true,
        data: {
          file: { createdAtSource: "local-id" },
          document: {
            metadata: { title: "第1回テスト" },
            pageLayout: { preset: "A4" },
          },
        },
      },
    });

    // Delete without --yes only previews
    const deletePreview = await runSigma(["template", "delete", savedId, "--templates-dir", templatesDir]);
    expect(deletePreview).toMatchObject({
      output: { ok: true, data: { deleted: false, dryRun: true, template: { id: savedId } } },
    });
    expect(await store.listTemplates()).toHaveLength(1);

    // Delete with --yes removes it
    const deleted = await runSigma(["template", "delete", savedId, "--yes", "--templates-dir", templatesDir]);
    expect(deleted).toMatchObject({
      output: { ok: true, data: { deleted: true, template: { id: savedId } } },
    });
    expect(await store.listTemplates()).toEqual([]);
  });

  it("creates local .sigma from all 9 official templates by short key and rejects --paper-size combination", async () => {
    for (const key of [
      "guided_examples", "stepped_examples", "keypoint_examples",
      "kyotsu_test", "todai", "kyodai",
      "english_reading", "english_grammar", "english_writing",
    ]) {
      const outFile = path.join(tmpDir, `${key}.sigma`);
      expect(await runSigma(["local", "create", outFile, "--template", key, "--title", `模試_${key}`])).toMatchObject({
        output: { ok: true },
      });
      const read = await runSigma(["local", "read", outFile, "--full"]);
      const doc = (read!.output as { data: { file: { createdAtSource: string }; document: SigmaDocument } }).data;
      expect(doc.file.createdAtSource).toBe("local-id");
      expect(doc.document.docId).toMatch(/^doc_local_/u);
      expect(doc.document.metadata.title).toBe(`模試_${key}`);
      expect(doc.document.content.length).toBeGreaterThan(1);
    }

    const todaiRead = await runSigma(["local", "read", path.join(tmpDir, "todai.sigma"), "--full"]);
    expect((todaiRead!.output as { data: { document: SigmaDocument } }).data.document.pageLayout).toMatchObject({
      preset: "B5",
      pageSize: { widthMm: 182, heightMm: 257 },
    });

    const badPaper = path.join(tmpDir, "bad-paper.sigma");
    await expect(runSigma(["local", "create", badPaper, "--template", "todai", "--paper-size", "A4"])).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });

  it("protects official templates from update/rename/delete, rejects removed CLI-only templates, and rejects ambiguous duplicate names", async () => {
    const sourceSigma = path.join(tmpDir, "base.sigma");
    await runSigma(["local", "create", sourceSigma]);

    await expect(runSigma(["template", "save", sourceSigma, "--update", "official_template_todai", "--templates-dir", templatesDir])).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
    await expect(runSigma(["template", "rename", "todai", "--name", "別名", "--templates-dir", templatesDir])).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
    await expect(runSigma(["template", "delete", "official_template_todai", "--yes", "--templates-dir", templatesDir])).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
    await expect(runSigma(["template", "delete", "classroom-thirds", "--yes", "--templates-dir", templatesDir])).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(runSigma(["template", "delete", "classroom-columns", "--yes", "--templates-dir", templatesDir])).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    // Duplicate names fail cleanly with candidate IDs
    await runSigma(["template", "save", sourceSigma, "--name", "重複名", "--workspace", "ws1", "--templates-dir", templatesDir]);
    await runSigma(["template", "save", sourceSigma, "--name", "重複名", "--workspace", "ws2", "--templates-dir", templatesDir]);
    await expect(runSigma(["template", "show", "重複名", "--templates-dir", templatesDir])).rejects.toMatchObject({
      code: "INVALID_INPUT",
      details: { candidates: expect.arrayContaining([expect.objectContaining({ workspaceId: "ws1" }), expect.objectContaining({ workspaceId: "ws2" })]) },
    });
  });

  it("rejects unknown options and foreign template options", async () => {
    expect(await runSigma(["list", "--source", "official"])).toMatchObject({
      exitCode: 1,
      output: { ok: false, error: { code: "INVALID_INPUT" } },
    });
    expect(await runSigma(["template", "list", "--update", "template_1"])).toMatchObject({
      exitCode: 1,
      output: { ok: false, error: { code: "INVALID_INPUT" } },
    });
    expect(await runSigma(["local", "read", path.join(tmpDir, "a.sigma"), "--templates-dir", templatesDir])).toMatchObject({
      exitCode: 1,
      output: { ok: false, error: { code: "INVALID_INPUT" } },
    });
  });

  it("reads unknown-field documents only with --allow-loss on template save", async () => {
    const rawFile = path.join(tmpDir, "with-extra.sigma");
    await runSigma(["local", "create", rawFile]);
    const parsed = JSON.parse(await readFile(rawFile, "utf8")) as Record<string, unknown>;
    parsed.futureExperimentalField = { keep: true };
    await writeFile(rawFile, JSON.stringify(parsed, null, 2));

    await expect(runSigma(["template", "save", rawFile, "--name", "未知項目あり", "--templates-dir", templatesDir])).rejects.toMatchObject({
      code: "DOCUMENT_UNSUPPORTED",
    });

    const allowed = await runSigma(["template", "save", rawFile, "--name", "未知項目あり", "--allow-loss", "--templates-dir", templatesDir]);
    expect(allowed).toMatchObject({
      output: {
        ok: true,
        data: {
          saved: true,
          lostFields: ["futureExperimentalField"],
        },
      },
    });
  });

  it("rejects duplicate IDs and unsafe template IDs across show, save --update, rename, and delete", async () => {
    const sourceSigma = path.join(tmpDir, "dup-base.sigma");
    await runSigma(["local", "create", sourceSigma]);
    const saved = await runSigma(["template", "save", sourceSigma, "--name", "元", "--templates-dir", templatesDir]);
    const savedId = (saved!.output as { data: { template: { id: string } } }).data.template.id;

    // Duplicate IDs in templates.json must be rejected cleanly without deleting/modifying
    const storeFile = path.join(templatesDir, "data", "templates.json");
    const parsed = JSON.parse(await readFile(storeFile, "utf8")) as { version: 1; templates: Array<Record<string, unknown>> };
    parsed.templates.push({ ...parsed.templates[0], name: "複製ID" });
    parsed.templates.push({ ...parsed.templates[0], id: "../evil;rm", name: "不正ID" });
    await writeFile(storeFile, JSON.stringify(parsed, null, 2));

    await expect(runSigma(["template", "show", savedId, "--templates-dir", templatesDir])).rejects.toMatchObject({
      code: "INVALID_INPUT",
      details: { duplicateId: savedId, count: 2 },
    });
    await expect(runSigma(["template", "save", sourceSigma, "--update", savedId, "--templates-dir", templatesDir])).rejects.toMatchObject({
      code: "INVALID_INPUT",
      details: { duplicateId: savedId, count: 2 },
    });
    await expect(runSigma(["template", "delete", savedId, "--yes", "--templates-dir", templatesDir])).rejects.toMatchObject({
      code: "INVALID_INPUT",
      details: { duplicateId: savedId, count: 2 },
    });

    // Unsafe IDs must be rejected on argument and never leaked into template list or usage.localCreate
    const listed = await runSigma(["template", "list", "--source", "user", "--templates-dir", templatesDir]);
    const listData = (listed!.output as { data: { skippedInvalidIds?: number; templates: Array<{ id: string }> } }).data;
    expect(listData.skippedInvalidIds).toBe(1);
    expect(listData.templates.some((t) => t.id === "../evil;rm")).toBe(false);

    await expect(runSigma(["template", "show", "../evil;rm", "--templates-dir", templatesDir])).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
    await expect(runSigma(["template", "rename", "../evil;rm", "--name", "無害", "--templates-dir", templatesDir])).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
    await expect(runSigma(["template", "delete", "../evil;rm", "--yes", "--templates-dir", templatesDir])).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
    await expect(runSigma(["template", "save", sourceSigma, "--update", "../evil;rm", "--templates-dir", templatesDir])).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });
});
