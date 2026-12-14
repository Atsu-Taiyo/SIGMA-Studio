import { createBlankDocument } from "@/lib/blank-document";

export function futureFigureDocument() {
  return {
    ...createBlankDocument("将来の図"),
    pageLayout: {
      preset: "A4",
      overlay: { overlaySnapshot: {
        version: 1, assets: {},
        shapes: [{ id: "future", type: "futureDiagram", x: 22, y: 30, props: { formula: "test" } }],
      } },
    },
  };
}
