import { createContext, type ReactNode } from "react";
import type { ShapeMenuEntry } from "./shape-action-menu";

export const OverlayMenuExtras = createContext<ReactNode>(null);
export const OverlayFormatControls = createContext<((entry: Extract<ShapeMenuEntry, { kind: "format" }>) => ReactNode) | null>(null);
