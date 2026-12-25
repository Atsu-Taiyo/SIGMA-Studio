import { expect, it } from "vitest";
import type { SigmaDocument } from "@/features/document";
import { withAssets } from "./shared-images";

it("puts the images of a shared material inside it, each read once, and leaves one which cannot be had", async () => {
  const asked: string[] = [];
  const document = { content: [{ props: { src: "sigma-doc-storage://a" } }, { props: { src: "sigma-doc-storage://a?ready=2" } }, { props: { src: "sigma-doc-storage://b" } }, { props: { src: "data:image/png;base64,AA" } }],
    text: "sigma-doc-storage://a" } as unknown as SigmaDocument;
  const before = structuredClone(document);
  const whole = await withAssets(document, async id => {
    asked.push(id);
    if (id === "b") throw new Error("ASSET_NOT_FOUND");
    return `data:${id}`;
  });
  expect(whole).toEqual({ content: [{ props: { src: "data:a" } }, { props: { src: "data:a" } }, { props: { src: "sigma-doc-storage://b" } }, { props: { src: "data:image/png;base64,AA" } }], text: "sigma-doc-storage://a" });
  expect(asked).toEqual(["a", "b"]);
  expect(document).toEqual(before);
});
