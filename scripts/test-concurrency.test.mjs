import assert from "node:assert/strict";
import test from "node:test";

import { resolveVitestMaxWorkers, resolveVitestTestTimeout } from "./test-concurrency.mjs";

test("explicit env override takes precedence over load and CI", () => {
  assert.equal(
    resolveVitestMaxWorkers({
      defaultMax: 4,
      busyMax: 2,
      overloadedMax: 1,
      env: { SIGMA_TEST_MAX_WORKERS: "3", CI: "true" },
      load1m: 100,
      cpuCount: 18,
    }),
    3,
  );
  assert.equal(
    resolveVitestMaxWorkers({
      defaultMax: 4,
      env: { VITEST_MAX_WORKERS: "6" },
      load1m: 100,
      cpuCount: 18,
    }),
    6,
  );
  assert.equal(
    resolveVitestMaxWorkers({
      defaultMax: 4,
      env: { SIGMA_TEST_MAX_WORKERS: "0" },
      load1m: 1,
      cpuCount: 18,
    }),
    4,
  );
});

test("CI uses defaultMax regardless of host load", () => {
  assert.equal(
    resolveVitestMaxWorkers({
      defaultMax: 4,
      busyMax: 2,
      overloadedMax: 1,
      env: { CI: "true" },
      load1m: 90,
      cpuCount: 18,
    }),
    4,
  );
});

test("local runs step down workers as load average climbs", () => {
  assert.equal(
    resolveVitestMaxWorkers({
      defaultMax: 4,
      busyMax: 2,
      overloadedMax: 1,
      env: {},
      load1m: 4,
      cpuCount: 18,
    }),
    4,
  );
  assert.equal(
    resolveVitestMaxWorkers({
      defaultMax: 4,
      busyMax: 2,
      overloadedMax: 1,
      env: {},
      load1m: 14,
      cpuCount: 18,
    }),
    2,
  );
  assert.equal(
    resolveVitestMaxWorkers({
      defaultMax: 4,
      busyMax: 2,
      overloadedMax: 1,
      env: {},
      load1m: 30,
      cpuCount: 18,
    }),
    1,
  );
  // Windows returns loadavg [0, 0, 0] and falls back cleanly to defaultMax.
  assert.equal(
    resolveVitestMaxWorkers({
      defaultMax: 2,
      busyMax: 1,
      overloadedMax: 1,
      env: {},
      load1m: 0,
      cpuCount: 8,
    }),
    2,
  );
});

test("resolveVitestTestTimeout defaults to 30s and honors SIGMA_TEST_TIMEOUT", () => {
  assert.equal(resolveVitestTestTimeout({ env: {} }), 30_000);
  assert.equal(resolveVitestTestTimeout({ defaultMs: 20_000, env: {} }), 20_000);
  assert.equal(resolveVitestTestTimeout({ env: { SIGMA_TEST_TIMEOUT: "45000" } }), 45_000);
  assert.equal(resolveVitestTestTimeout({ env: { SIGMA_TEST_TIMEOUT: "500" } }), 30_000);
});
