/** Mint persistent entities by their kind. Never infer identity from the prefix of an existing id. */
const mathPrefixes = new Set(["math", "mathInline", "overlay_math", "table_math", "ai_math", "ai_table_math"]);

export function createId(prefix = "node"): string {
  if (mathPrefixes.has(prefix)) prefix = "m_inline";
  const random =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

  return `${prefix}_${random}`;
}
