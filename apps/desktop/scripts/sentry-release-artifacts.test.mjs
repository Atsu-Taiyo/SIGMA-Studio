import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";

import { removeSourceMaps, sentryUploadConfig } from "./sentry-release-artifacts.mjs";

test("skips the upload without a token, and asks for the org and project with one", () => {
  expect(sentryUploadConfig({})).toBeNull();
  expect(sentryUploadConfig({ SENTRY_AUTH_TOKEN: "  " })).toBeNull();
  expect(() => sentryUploadConfig({ SENTRY_AUTH_TOKEN: "t" })).toThrow(/SENTRY_ORG and SENTRY_PROJECT/u);
  expect(sentryUploadConfig({ SENTRY_AUTH_TOKEN: "t", SENTRY_ORG: "o", SENTRY_PROJECT: "p" })).toEqual({ org: "o", project: "p" });
});

test("removes every source map from the build output", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sentry-maps-"));
  try {
    mkdirSync(path.join(dir, "_next", "static"), { recursive: true });
    writeFileSync(path.join(dir, "main.cjs"), "");
    writeFileSync(path.join(dir, "main.cjs.map"), "");
    writeFileSync(path.join(dir, "_next", "static", "a.js.map"), "");
    expect(removeSourceMaps(dir)).toBe(2);
    expect(readdirSync(dir).sort()).toEqual(["_next", "main.cjs"]);
    expect(removeSourceMaps(path.join(dir, "missing"))).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
