/** これより暗い画素を、線や文字として数える。細い線はにじんで灰色に写るので、明るめに取る。 */
const INK_LUMINANCE = 200;

/** 描いたページを、インクのある画素 (1) と無い画素 (0) に分ける。 */
export function inkOf(canvas: import("@napi-rs/canvas").Canvas, ignoredEdge = 0): Uint8Array {
  const { width, height } = canvas;
  const { data } = canvas.getContext("2d").getImageData(0, 0, width, height);
  const ink = new Uint8Array(width * height);
  for (let y = ignoredEdge; y < height - ignoredEdge; y += 1) {
    for (let x = ignoredEdge; x < width - ignoredEdge; x += 1) {
      const offset = (y * width + x) * 4;
      const luminance = data[offset]! * 0.299 + data[offset + 1]! * 0.587 + data[offset + 2]! * 0.114;
      ink[y * width + x] = data[offset + 3]! > 32 && luminance < INK_LUMINANCE ? 1 : 0;
    }
  }
  return ink;
}
