import { describe, expect, it } from "vitest";
import { contentAssetId, isSharedAssetContent, prepareSharedAssets, sharedImageSource, storageAssetIds } from "./shared-assets";

describe("sharedImageSource", () => {
  // An SVG as drawing apps save it: an XML declaration and a license comment push `<svg` past 4 KiB.
  const svg = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n<!--\n${"Permission is hereby granted to use this drawing.\n".repeat(100)}-->\n`
    + '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>');

  it("types a shared image by the server's Content-Type, wherever its markup starts", () => {
    expect(svg.indexOf("<svg")).toBeGreaterThan(4096);
    expect(sharedImageSource("image/svg+xml", svg)).toBe(`data:image/svg+xml;base64,${svg.toString("base64")}`);
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    expect(sharedImageSource("image/png", png)).toBe(`data:image/png;base64,${png.toString("base64")}`);
  });

  it("refuses an image without a type, or of a type the app does not take, whatever its bytes look like", () => {
    expect(() => sharedImageSource(null, svg)).toThrow("INVALID_ASSET");
    expect(() => sharedImageSource("application/octet-stream", svg)).toThrow("INVALID_ASSET");
    expect(() => sharedImageSource("image/svg+xml", new Uint8Array())).toThrow("INVALID_ASSET");
  });
});

describe("shared image ids", () => {
  const bytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>');
  const uuid = "3f2b8c1e-5d4a-4e6b-9c7d-0a1b2c3d4e5f";

  it("finds the images a material refers to by content hash and by the UUID a shared session gives an added image", async () => {
    const shared = await prepareSharedAssets({ assets: {
      first: { id: "first", type: "image", props: { src: `data:image/svg+xml;base64,${bytes.toString("base64")}` } },
    } }, async () => {});
    const hash = contentAssetId(bytes);
    expect(shared.assets.first.props.src).toBe(`sigma-doc-storage://${hash}`);
    const material = { ...shared, later: { id: "later", type: "image", props: { src: `sigma-doc-storage://${uuid}` } }, caption: `see sigma-doc-storage://${uuid}` };
    expect(storageAssetIds(material).sort()).toEqual([hash, uuid].sort());
  });

  it("holds an image named by its content to its hash, and takes one named by a UUID as the server returns it", () => {
    expect(isSharedAssetContent(contentAssetId(bytes), bytes)).toBe(true);
    expect(isSharedAssetContent(contentAssetId(bytes), Buffer.from("<svg/>"))).toBe(false);
    expect(isSharedAssetContent(uuid, bytes)).toBe(true);
  });
});
