import { createOverlayImageAsset } from "../overlay-canvas/image-file";
import { PHOTO_LONG_SIDE, PHOTO_QUALITY, type Photo } from "./photos";

/**
 * A picture file, made ready as the app makes those from the library or the camera (`Photos.swift`): upright, at most
 * `longSide` long, a JPEG of `PHOTO_QUALITY`. Drawing it anew leaves out what the camera wrote into the file (the place,
 * the time). A picture which is partly clear stays a PNG, and an SVG stays one, so that it can still become figures.
 */
export async function preparePhoto(file: File, longSide = PHOTO_LONG_SIDE): Promise<Photo | undefined> {
  const name = file.name || undefined;
  if (file.type === "image/svg+xml") {
    const { src, w, h, mimeType } = (await createOverlayImageAsset(file)).props;
    return src ? { src, width: w, height: h, mimeType: mimeType ?? file.type, bytes: file.size, name } : undefined;
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return undefined;
  }
  try {
    const factor = Math.min(1, longSide / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * factor)), height = Math.max(1, Math.round(bitmap.height * factor));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return undefined;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, width, height);
    const clear = file.type !== "image/jpeg" && seeThrough(context.getImageData(0, 0, width, height).data);
    const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, clear ? "image/png" : "image/jpeg", PHOTO_QUALITY));
    if (!blob) return undefined;
    const src = await new Promise<string>((done, fail) => {
      const reader = new FileReader();
      reader.onload = () => done(String(reader.result));
      reader.onerror = () => fail(reader.error);
      reader.readAsDataURL(blob);
    });
    return { src, width, height, mimeType: blob.type, bytes: blob.size, ...(name ? { name } : {}) };
  } finally {
    bitmap.close();
  }
}

function seeThrough(pixels: Uint8ClampedArray) {
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i] < 255) return true;
  return false;
}
