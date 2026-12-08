/**
 * Object-key-order-insensitive structural equality for persisted SigmaDoc values.
 * Arrays remain order-sensitive, and explicit `undefined` is treated like an
 * omitted property because JSON persistence does not preserve that distinction.
 */
export function areStructurallyEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true;
  }
  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left)
      && Array.isArray(right)
      && left.length === right.length
      && left.every((value, index) => areStructurallyEqual(value, right[index]));
  }

  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord).filter((key) => leftRecord[key] !== undefined);
  const rightKeys = Object.keys(rightRecord).filter((key) => rightRecord[key] !== undefined);
  if (leftKeys.length !== rightKeys.length) {
    return false;
  }
  return leftKeys.every((key) => (
    Object.prototype.hasOwnProperty.call(rightRecord, key)
    && areStructurallyEqual(leftRecord[key], rightRecord[key])
  ));
}

/**
 * The value `areStructurallyEqual` compares, in one fixed form: object keys sorted, keys whose value
 * is `undefined` dropped, array order kept. Values it calls equal stringify to the same JSON.
 */
export function canonicalizeStructuralValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeStructuralValue);
  }

  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => [key, canonicalizeStructuralValue(record[key])]),
  );
}
