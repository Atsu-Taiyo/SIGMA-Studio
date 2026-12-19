import path from "node:path";

/**
 * pdf.js に渡す資料フォルダ (cMapUrl・standardFontDataUrl・wasmUrl) を、PDF を読むすべての場所で同じ形にする。
 *
 * pdf.js は末尾が `/` でない値を "Invalid factory url" で拒む。Node では `${base}${name}` をそのまま
 * `fs.readFile` に渡すので、値は file:// URL ではなくファイルのパスでなければならない。Windows で
 * `path.sep` (`\`) を付けると拒まれて PDF が一度も読めなかったので、区切りを `/` にそろえる。Windows の fs も
 * Electron の asar (中で `path.normalize` を通す) も `/` 区切りのパスを読める。
 *
 * iccUrl は渡さない: pdf.js は ICC を XMLHttpRequest で同期に読むので、Node には無く CMYK の PDF で落ちる。
 */
export function pdfJsResourceDirs(packageRoot: string, platform: NodeJS.Platform = process.platform) {
  const platformPath = platform === "win32" ? path.win32 : path.posix;
  const dir = (name: string) => `${platformPath.join(packageRoot, name).replaceAll("\\", "/").replace(/\/+$/, "")}/`;
  return {
    cMapUrl: dir("cmaps"),
    standardFontDataUrl: dir("standard_fonts"),
    wasmUrl: dir("wasm"),
  };
}
