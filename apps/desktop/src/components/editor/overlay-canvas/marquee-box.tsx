import type { ComponentProps } from "react";
import type { OverlayBounds } from "./types";

/** The rectangle which is pulled around what is to be chosen, in the editor of the material, in its header and footer, and in the notebook. */
export function MarqueeBox({ bounds, scale, style, ...rest }: Omit<ComponentProps<"div">, "className" | "children"> & {
  bounds: OverlayBounds;
  /** On paper which is zoomed under it (the notebook), its line is as wide on the screen at every zoom. */
  scale?: number;
}) {
  const { x, y, w, h } = bounds;
  return (
    <div
      {...rest}
      className="overlay-marquee-box"
      style={{
        left: x,
        top: y,
        ...(scale ? { width: w * scale, height: h * scale, transform: `scale(${1 / scale})`, transformOrigin: "0 0" } : { width: w, height: h }),
        ...style,
      }}
    />
  );
}
