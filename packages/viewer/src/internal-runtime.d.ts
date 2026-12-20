/**
 * Build-only module boundaries. The package build aliases these module ids to
 * Sigma Studio's canonical static renderer and validator, then bundles them.
 * Keeping the declarations local prevents desktop source paths from leaking
 * into the published `.d.ts` files.
 */
declare module "@sigma-studio/viewer-internal/print-surface" {
  interface SigmaDocPrintSurfaceProps {
    document: import("./types.js").SigmaDocument;
    /** Read only to resolve shape references (a chart's source table); nothing is drawn from it. */
    referenceDocument: import("./types.js").SigmaDocument;
    /** Which parts of a problem to lay out; a hidden part leaves no blank line. Everything when omitted. */
    problemDisplay?: Readonly<Record<"problem" | "solution" | "hints", boolean>>;
    displayMode?: "vertical" | "spread" | "grid";
    includePrintPageStyle?: boolean;
    stackClassName?: string;
    renderPageFrame?: (args: {
      page: { id: string; number: number };
      totalPages: number;
      pageNode: import("react").ReactNode;
    }) => import("react").ReactNode;
  }

  export const SigmaDocPrintSurface: import("react").ComponentType<SigmaDocPrintSurfaceProps>;
}

declare module "@sigma-studio/viewer-internal/schema" {
  export function parseSigmaDocument(input: unknown): import("./types.js").SigmaDocument;
  /**
   * Read-only tolerant recovery for one overlay snapshot: drops shapes/assets
   * that fail structural validation (e.g. a callout persisted before the
   * tail-based redesign) instead of failing, mirroring what Sigma Studio's
   * own file-open path already does for the whole document.
   */
  export function recoverOverlaySnapshot(snapshot: unknown): {
    snapshot: import("./overlay-types.js").OverlaySnapshot;
    issues: ReadonlyArray<{ kind: "shape" | "asset" | "snapshot"; index?: number; key?: string; id?: string; type?: string }>;
  };
}

declare module "@sigma-studio/viewer-internal/css-safety" {
  /** No control characters, CSS escape, delimiter, or fetching/evaluating token. */
  export function isSafeCssScalar(value: unknown): value is string;
  /** A safe scalar shaped like a color: `#rgb[a]`, a keyword, or `rgb()`/`hsl()`. */
  export function isSafeCssColor(value: unknown): value is string;
  /** A safe scalar shaped like a font family list. */
  export function isSafeCssFontFamily(value: unknown): value is string;
}

declare module "@sigma-studio/viewer-internal/flow-surface" {
  type ProblemAreaKind = import("./types.js").ProblemAreaKind;
  type SigmaDocFlowAreaLabels = Partial<Record<ProblemAreaKind, string>>;

  interface SigmaDocFlowSurfaceProps {
    document: import("./types.js").SigmaDocument;
    /** Read only to resolve shape references (a chart's source table); nothing is drawn from it. */
    referenceDocument: import("./types.js").SigmaDocument;
    areaLabels?: SigmaDocFlowAreaLabels;
    className?: string;
  }

  /** Page-free, measurement-free document surface that renders in one static pass. */
  export const SigmaDocFlowSurface: import("react").ComponentType<SigmaDocFlowSurfaceProps>;
  export function getDefaultFlowAreaLabels(locale: "ja" | "en"): SigmaDocFlowAreaLabels;
  export function planFlowFigures(document: import("./types.js").SigmaDocument): {
    figures: ReadonlyArray<{ id: string; anchorBlockId: string; placement: "before" | "after" | "replace" }>;
    omittedShapeIds: readonly string[];
  };
}
