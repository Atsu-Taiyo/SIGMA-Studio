import { createCanvas, loadImage } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { composePageComparison, measureRenderedPage } from "./page-comparison";

function page(width: number, height: number, color: string, frame = false): Buffer {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  context.fillStyle = color;
  context.fillRect(0, 0, width, height);
  if (frame) {
    context.lineWidth = 3;
    context.strokeRect(width * 0.1, height * 0.1, width * 0.8, height * 0.3);
  }
  return canvas.toBuffer("image/png");
}

async function pixels(png: Buffer) {
  const image = await loadImage(png);
  const canvas = createCanvas(image.width, image.height);
  canvas.getContext("2d").drawImage(image, 0, 0);
  return { ...image, width: image.width, height: image.height, at: (x: number, y: number) => [...canvas.getContext("2d").getImageData(Math.floor(x), Math.floor(y), 1, 1).data.slice(0, 3)] };
}

describe("composePageComparison", () => {
  it("puts a landscape source above the current page", async () => {
    const { png, arrangement } = await composePageComparison(page(800, 500, "#ff0000"), page(400, 250, "#0000ff"));
    const result = await pixels(png);
    expect(arrangement).toBe("stacked");
    expect(result.at(result.width / 2, 20)).toEqual([255, 0, 0]);
    expect(result.at(result.width / 2, result.height - 20)).toEqual([0, 0, 255]);
  });

  it("puts a portrait source on the left and keeps the picture within the size limit", async () => {
    const { png, arrangement } = await composePageComparison(page(2000, 3000, "#ff0000"), page(2000, 3000, "#0000ff"));
    const result = await pixels(png);
    expect(arrangement).toBe("sideBySide");
    expect(Math.max(result.width, result.height)).toBeLessThanOrEqual(2000);
    expect(result.at(10, 100)).toEqual([255, 0, 0]);
    expect(result.at(result.width - 10, 100)).toEqual([0, 0, 255]);
  });
});

describe("measureRenderedPage", () => {
  it("measures the drawn page the same way as a PDF", async () => {
    const measured = await measureRenderedPage(page(1050, 1485, "#ffffff", true), { widthMm: 210, heightMm: 297 });
    expect(measured?.geometry.pageLayout).toMatchObject({ preset: "A4", orientation: "portrait" });
    expect(measured?.geometry.frames).toHaveLength(1);
    expect(measured?.probe.findFrame(measured.geometry.frames[0]!)).toMatchObject({ w: measured?.geometry.frames[0]!.w });
    expect(measured?.probe.isCrossed(measured.geometry.frames[0]!)).toBe(false);
  });
});
