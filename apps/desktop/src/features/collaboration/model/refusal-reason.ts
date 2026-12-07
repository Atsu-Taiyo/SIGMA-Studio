import { SIGMA_VALIDATION_CODES } from "@/features/document/validation-error";

/**
 * Which check refused a request to the sharing server (the `reason` of its refusal), as this app shows it
 * and keeps it in its logs.
 *
 * The server builds the reason only from names written in its code (Internal
 * `apps/collaboration/src/refusal-reason.ts`):
 * - schema issues: up to 3 of `<issue code>@<path>`, the path made of field names, `#` (an index) and `*`,
 *   then maybe ` in <function names>`;
 * - one of its error codes (`DUPLICATE_ID`);
 * - an error name, maybe with a validation code (`SigmaValidationError(fontSizeRange)`), ` in <function names>`.
 *
 * The app does not take that on trust: a server of another version, or one that misbehaves, could send any
 * text, and the reason goes on screen and into `ledger.log`. Every word is checked again here. Listed codes,
 * issue codes, error names and field names are kept; an issue code or field name this app does not know is
 * written `*`; function names are left out (a function can be named at run time). A reason of any other
 * shape is not kept at all, and the refusal shows only its code.
 */

/** Codes the server sends as the whole reason: its `REFUSAL_CODES` (Internal #44). */
export const REFUSAL_REASON_CODES: ReadonlySet<string> = new Set([
  "ADMIN_REQUIRED", "ALREADY_INITIALIZED", "ASSET_TYPE", "AUTH_CONFIGURATION", "AUTH_EXPIRED", "AUTH_IDENTITY_CHANGED",
  "AUTH_PROVIDER_INVALID_RESPONSE", "AUTH_REQUIRED", "BACKUP_UNAVAILABLE", "BILLING_ACCOUNT_MISMATCH", "BILLING_CONFIGURATION",
  "BILLING_PRICE_MISMATCH", "BILLING_RECONCILIATION_REQUIRED", "BILLING_UNAVAILABLE", "CATALOG_RESPONSE", "CYCLIC_DOCUMENT",
  "DOCUMENT_IDENTITY_CHANGED", "DOCUMENT_LIMIT", "DOCUMENT_UNAVAILABLE", "DUPLICATE_ID", "EDITOR_REQUIRED", "EPOCH_CHANGED",
  "FORBIDDEN", "IMMUTABLE_ASSET", "INITIALIZATION_REQUIRED", "INTEGRATION_NOT_CONFIGURED", "INVALID_APPROVAL", "INVALID_ASSET",
  "INVALID_ASSET_REFERENCE", "INVALID_AWARENESS", "INVALID_BATCH", "INVALID_CATEGORY", "INVALID_DISPLAY_NAME", "INVALID_DOCUMENT",
  "INVALID_ENTITY_LIST", "INVALID_FIELD", "INVALID_ID", "INVALID_INLINE_NODE", "INVALID_INVITATION", "INVALID_JSON", "INVALID_KEY",
  "INVALID_LIMIT", "INVALID_ORIGIN", "INVALID_QUERY", "INVALID_REQUEST", "INVALID_REVISION", "INVALID_RICH_TEXT", "INVALID_ROLE",
  "INVALID_SORT", "INVALID_UPSTREAM_RESPONSE", "INVALID_WEBHOOK_PAYLOAD", "INVALID_WEBHOOK_SIGNATURE", "MEMBERSHIP_REQUIRED",
  "METHOD_NOT_ALLOWED", "MISSING_ASSET", "MISSING_AVATAR", "MISSING_ENTITY", "MISSING_PRECONDITION", "NOT_FOUND", "NOT_INITIALIZED",
  "OPERATION_REUSED", "OWNER_REQUIRED", "PAYLOAD_LIMIT", "PROPOSAL_CONFLICT", "PROTOCOL_ERROR", "PROTOCOL_MISMATCH", "PRO_REQUIRED",
  "RATE_LIMIT", "READ_ONLY", "RESPONSE_LIMIT", "RETENTION_AUTHORITY_RESPONSE", "RETENTION_BATCH_LIMIT", "RETENTION_CONFIGURATION",
  "RETENTION_OBJECT_SCOPE", "RETENTION_ROOM_FAILED", "RETENTION_UNAVAILABLE", "REVISION_MISMATCH", "ROOM_LIMIT", "SCHEMA_MISMATCH",
  "SHARE_LOCKED", "TITLE_UNAVAILABLE", "UNSUPPORTED_AVATAR", "UPSTREAM_REDIRECT", "VERSION_UNAVAILABLE", "VOUCHER_MISMATCH",
]);

/** zod's issue codes (v4, and the v3 names). */
export const REFUSAL_ISSUE_CODES: ReadonlySet<string> = new Set([
  "custom", "invalid_type", "too_big", "too_small", "invalid_format", "not_multiple_of", "unrecognized_keys", "invalid_union",
  "invalid_key", "invalid_element", "invalid_value", "invalid_literal", "invalid_enum_value", "invalid_union_discriminator",
  "invalid_arguments", "invalid_return_type", "invalid_date", "invalid_string", "invalid_intersection_types",
]);

/** Error names the server may name: the built-in ones and the error classes of the public sources it runs. */
export const REFUSAL_ERROR_NAMES: ReadonlySet<string> = new Set([
  "Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "ZodError", "SigmaValidationError",
  "ProposalMergeReplayError", "ProposalMergeValidationError", "ProposalReplayRepeatedIdError",
]);

const VALIDATION_CODES: ReadonlySet<string> = new Set(SIGMA_VALIDATION_CODES);

/**
 * Field names a path may show: every fixed field of the document schema and the AI edit schema. The server
 * shows a curated part of these (its `PATH_FIELDS`, each a fixed field of the same schemas), so a name it
 * sends is always here while both run the same schemas. `refusal-reason.test.ts` keeps this list equal to
 * the schemas' fields: when a schema gains a field, the test fails until the name is added.
 */
export const REFUSAL_PATH_FIELDS: ReadonlySet<string> = new Set([
  "agent", "align", "altText", "anchor", "answer", "answerBook", "areaLayout", "assets", "authorId", "authorName",
  "background", "backgroundColor", "baseBodyWidthPx", "baselineShiftPx", "bindingColor", "bindingStrokeOpacity",
  "bindingWidthPx", "bindingXPx", "blockId", "blockIds", "blocks", "blurPx", "body", "bodyAlign", "bodyColor",
  "bodyFontFamily", "bodyFontSizePx", "bodyLineHeight", "borderColor", "borderPx", "borderRadiusPx", "borderStyle",
  "borderWidthPx", "bottom", "bounds", "boxedPaddingY", "boxedRoundness", "boxedTone", "boxedVariant", "break",
  "children", "color", "columnCount", "columnGapMm", "columnRule", "columnSpan", "columnStartIds", "columnWidths",
  "comments", "content", "continuations", "cornerStyle", "createdAt", "custom", "decorations", "depth", "display",
  "docId", "emoji", "enabled", "end", "environment", "expected", "flow", "fontFamily", "fontKerning", "fontSize",
  "fontWeight", "footer", "format", "frame", "frameHeightPx", "frameLeftPx", "frameStrokeOpacity",
  "fullwidthSingleDigit", "gapPx", "guideColor", "h", "header", "headingNumbering", "height", "heightMm", "heightPx",
  "hidden", "hiddenPages", "hints", "id", "importedAt", "includeAnswers", "includeComments", "indentEm", "index",
  "insertedBlock", "items", "kind", "language", "layout", "layoutMode", "lead", "left", "letterSpacingPx", "level",
  "libraries", "lineColor", "lineGapPx", "lineHeight", "lineOffsetPx", "lineWidthPx", "listType", "marginBottomPx",
  "marginTopPx", "marginsMm", "markerStyle", "marks", "mathFractionSizing", "mathInlineId", "mathInlineIds", "mathTex",
  "mentionUserId", "messages", "metadata", "minHeightMm", "minHeightPx", "mode", "model", "mutationOperations",
  "nested", "numbering", "offset", "offsetMm", "offsetPx", "offsetXPx", "offsetYPx", "onlySolutions", "operation",
  "operationOrder", "operations", "order", "orientation", "originalFileName", "outlineOffsetPx", "outlineWidthPx",
  "outputProfiles", "overlay", "overlayShape", "overlaySnapshot", "packages", "paddingPx", "page", "pageColumnRules",
  "pageContents", "pageLayout", "pageNumberStart", "pageSize", "pagination", "patch", "plan", "position", "preamble",
  "preset", "printFlowContent", "prompt", "quote", "radiusPx", "reactions", "reference", "replacementBlock", "resolved",
  "right", "rightOverhangPx", "ringColor", "ringCount", "ringGapPx", "ringHeightPx", "ringLeftOverhangPx",
  "ringStrokePx", "ringTopPx", "ringWidthPx", "rule", "ruleColor", "ruleWidthPx", "sectionId", "semanticRole",
  "shapeId", "shapeIds", "shapes", "showHints", "showOnFirstPage", "showOnLaterPages", "showSolutions", "shownPages",
  "sizePx", "slice", "slideCount", "solution", "source", "spaceAfterPx", "spreadPx", "start", "student", "style",
  "styleId", "styleUnits", "subtitle", "subtitleAlign", "subtitleBackgroundColor", "subtitleColor", "subtitleShare",
  "summary", "svg", "tableShape", "tags", "targetId", "teacher", "tex", "texPreamble", "text", "textAlign",
  "textOffsetXPx", "textOffsetYPx", "theme", "tikz", "tikzEnvironment", "title", "titleAlign", "titleBackgroundColor",
  "titleColor", "titleFontFamily", "titleFontSizePx", "titleFontWeight", "titleLineHeight", "titlePosition",
  "titleVisible", "top", "type", "underlineStyle", "unwrap", "updatedAt", "value", "vendor", "version", "w", "warnings",
  "width", "widthMm", "widthPx", "x", "y"
]);

const ISSUE = /^(\*|[a-z_]{1,40})@((?:#|\*|[A-Za-z]{1,80})(?:\.(?:#|\*|[A-Za-z]{1,80})){0,11})?$/;
const ERROR_NAME = /^([A-Za-z]{1,80})(?:\(([A-Za-z]{1,80})\))?$/;
/** The server cuts a reason at 300 characters, so the last word of a long one can be cut short. */
const CUT_AT = 280;

/**
 * The reason to show and log, rebuilt from listed words only, or nothing when `value` is not a reason the
 * server writes. Reading a reason it returned gives the same reason again.
 */
export function readRefusalReason(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^[\x20-\x7E]{1,300}$/.test(value)) return undefined;
  // Function names follow " in ": they are never kept, so nothing after them is read.
  const head = value.split(" in ", 1)[0];
  if (REFUSAL_REASON_CODES.has(head)) return head;
  const named = ERROR_NAME.exec(head);
  if (named) {
    if (!REFUSAL_ERROR_NAMES.has(named[1])) return undefined;
    return named[2] && VALIDATION_CODES.has(named[2]) ? `${named[1]}(${named[2]})` : named[1];
  }
  const words = head.split(" ");
  if (words.length > 3) return undefined;
  const issues: string[] = [];
  for (const [index, word] of words.entries()) {
    const issue = ISSUE.exec(word);
    if (!issue) {
      if (index > 0 && index === words.length - 1 && value.length >= CUT_AT) break;
      return undefined;
    }
    const code = REFUSAL_ISSUE_CODES.has(issue[1]) ? issue[1] : "*";
    const path = (issue[2] ?? "").split(".").filter(Boolean)
      .map((key) => key === "#" || key === "*" || REFUSAL_PATH_FIELDS.has(key) ? key : "*");
    issues.push(`${code}@${path.join(".")}`);
  }
  return issues.join(" ");
}
