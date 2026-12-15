import type { Page } from "@playwright/test";
import { OLD_PICTURE_COLOR } from "./pdf-dense-graph3d.fixture";

export interface FigureInk {
  /** Pixels of the blue solids, whatever their shading, and the size of the box round them. */
  solid: number;
  width: number;
  height: number;
  /** Pixels of the older picture's flat colour. */
  old: number;
}

/**
 * Blue this wide in a row is a solid. Narrower blue is the z axis, its letter, or the edge of any other
 * letter, which Windows draws in colour on the screen.
 */
const SOLID_RUN_PX = 7;

export async function readInk(page: Page, png: Buffer): Promise<FigureInk> {
  return page.evaluate(async ({ source, oldColor, solidRun }) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
    const ink = { solid: 0, width: 0, height: 0, old: 0 };
    let [left, right, top, bottom] = [width, -1, height, -1];
    for (let y = 0; y < height; y += 1) {
      let run = 0;
      for (let x = 0; x < width; x += 1) {
        const at = (y * width + x) * 4;
        const [r, g, b] = [data[at]!, data[at + 1]!, data[at + 2]!];
        if (Math.abs(r - oldColor.r) + Math.abs(g - oldColor.g) + Math.abs(b - oldColor.b) < 40) ink.old += 1;
        run = b - r > 60 && b - g > 30 && g > r ? run + 1 : 0;
        if (run < solidRun) continue;
        ink.solid += run === solidRun ? solidRun : 1;
        left = Math.min(left, x - run + 1);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = y;
      }
    }
    return right < 0 ? ink : { ...ink, width: right - left + 1, height: bottom - top + 1 };
  }, { source: `data:image/png;base64,${png.toString("base64")}`, oldColor: OLD_PICTURE_COLOR, solidRun: SOLID_RUN_PX });
}
