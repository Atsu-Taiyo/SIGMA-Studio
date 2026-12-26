import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { sha256Hex } from "./sha256";

describe("sha256", () => {
  it.each(["", "abc", "lead\0p_1", "あいう", "x".repeat(55), "x".repeat(56), "x".repeat(64), "y".repeat(1000)])("matches node for %j", (text) => {
    expect(sha256Hex(text)).toBe(createHash("sha256").update(text).digest("hex"));
  });
});
