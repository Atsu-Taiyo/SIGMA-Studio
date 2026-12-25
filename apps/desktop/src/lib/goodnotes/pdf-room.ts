/** Where each page of a PDF gets ruled room to write: nowhere, below the page, or beside it. */
export const PDF_ROOMS = ["none", "below", "beside"] as const;
export type PdfRoom = (typeof PDF_ROOMS)[number];

/** How much paper that adds to the right of the page and below it, counted in pages. */
export const PDF_ROOM_SIZES: Readonly<Record<PdfRoom, { right: number; below: number }>> = {
  none: { right: 0, below: 0 },
  below: { right: 0, below: .5 },
  beside: { right: .6, below: 0 },
};
