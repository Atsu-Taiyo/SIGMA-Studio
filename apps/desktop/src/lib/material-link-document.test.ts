import { describe, expect, it } from "vitest";
import { ensurePageLayout, type SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { prepareLinkedMaterial, withoutSharedStorageImages } from "./material-link-document";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const SHARED = "sigma-doc-storage://0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function overlay(images: Record<string, string>) {
  return {
    overlaySnapshot: {
      version: 1,
      shapes: Object.keys(images).map((assetId) => ({ id: `shape_${assetId}`, type: "image", x: 0, y: 0, props: { assetId, w: 100, h: 80 } })),
      assets: Object.fromEntries(Object.entries(images).map(([id, src]) => [id, {
        id, type: "image", props: { w: 100, h: 80, name: `${id}.png`, isAnimated: false, mimeType: "image/png", src, fileSize: 10 },
      }])),
    },
  };
}

function publishedMaterial(title = "公開教材"): SigmaDocument {
  const base = ensurePageLayout(createBlankDocument(title));
  return { ...base, docId: "published-material", pageLayout: { ...base.pageLayout!, overlay: overlay({ asset_shared: SHARED, asset_bundled: PNG }) } } as SigmaDocument;
}

const ports = { now: () => "2026-12-10T00:00:00.000Z", createId: (prefix: string) => `${prefix}_new` };

describe("public material from a link", () => {
  it("keeps only images bundled in the material: a shared-storage image is dropped like a missing image, its shape stays", () => {
    const prepared = prepareLinkedMaterial(JSON.parse(JSON.stringify(publishedMaterial())), { fileName: "a.sigma", ports, createDocumentId: () => "doc_new" });
    expect(prepared).not.toBeNull();
    const snapshot = prepared!.document.pageLayout?.overlay?.overlaySnapshot;
    expect(Object.keys(snapshot?.assets ?? {})).toEqual(["asset_bundled"]);
    expect(snapshot?.assets.asset_bundled?.props.src).toBe(PNG);
    expect(snapshot?.shapes.map((shape) => shape.id)).toEqual(["shape_asset_shared", "shape_asset_bundled"]);
    // Nothing is left that the app's `sigma-doc-storage:` handler could read from a shared session or the sharing server.
    expect(JSON.stringify(prepared!.document)).not.toContain("sigma-doc-storage:");
    expect(prepared!.recoveryIssues).toEqual([expect.objectContaining({
      kind: "overlayAsset",
      path: ["pageLayout", "overlay", "overlaySnapshot", "assets", "asset_shared"],
      id: "asset_shared",
      type: "image",
    })]);
  });

  it("finds shared-storage images wherever the material keeps images, and leaves a material without them untouched", () => {
    const material = publishedMaterial();
    const withHeader = {
      ...material,
      pageLayout: { ...material.pageLayout, header: { overlay: overlay({ asset_header: ` ${SHARED.toUpperCase()}` }) } },
    } as unknown as SigmaDocument;
    const stripped = withoutSharedStorageImages(withHeader);
    expect(JSON.stringify(stripped.document)).not.toMatch(/sigma-doc-storage:/i);
    expect(stripped.issues.map((issue) => issue.path.join("/")).sort()).toEqual([
      "pageLayout/header/overlay/overlaySnapshot/assets/asset_header",
      "pageLayout/overlay/overlaySnapshot/assets/asset_shared",
    ]);
    // The input is not changed.
    expect(JSON.stringify(withHeader)).toContain(SHARED);
    const plain = ensurePageLayout(createBlankDocument("画像なし"));
    expect(withoutSharedStorageImages(plain)).toEqual({ document: plain, issues: [] });
  });

  it("gives the copy a new id, the material's own title (the file name only when it has none) and refuses what is not a SigmaDoc", () => {
    const prepared = prepareLinkedMaterial(publishedMaterial("  東大 2022 理系 第5問 "), { fileName: "todai-2022-rikei-5.sigma", ports, createDocumentId: () => "doc_new" });
    expect(prepared?.document.docId).toBe("doc_new");
    expect(prepared?.document.metadata.title).toBe("東大 2022 理系 第5問");
    expect(prepared?.document.updatedAt).toBe("2026-12-10T00:00:00.000Z");
    const untitled = prepareLinkedMaterial(publishedMaterial("  "), { fileName: "todai-2022-rikei-5.sigma", ports, createDocumentId: () => "doc_new" });
    expect(untitled?.document.metadata.title).toBe("todai-2022-rikei-5");
    for (const value of [null, "text", { hello: "world" }, []]) {
      expect(prepareLinkedMaterial(value, { fileName: "a.sigma", ports, createDocumentId: () => "doc_new" }), JSON.stringify(value)).toBeNull();
    }
  });
});
