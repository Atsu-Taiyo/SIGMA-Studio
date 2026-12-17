import { useId, useMemo } from "react";
import type { SigmaBlock } from "@/features/document";
import { mathLineFonts } from "../../core/math-line-fonts";
import { mathLineFontSheet } from "../math-line-font-sheet";

export function useMathLineFonts(content: readonly SigmaBlock[]) {
  const scope = useId();
  const css = useMemo(() => mathLineFontSheet(scope, mathLineFonts(content)), [content, scope]);
  return { scope, css };
}
