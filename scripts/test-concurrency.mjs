import os from "node:os";

/**
 * Resolve Vitest `maxWorkers` so concurrent local worktree agents do not
 * oversubscribe the host while CI and explicit overrides remain deterministic.
 *
 * Precedence:
 * 1. Explicit env var `SIGMA_TEST_MAX_WORKERS` or `VITEST_MAX_WORKERS`
 * 2. CI (`process.env.CI` truthy) -> `defaultMax` (CLI `--maxWorkers` still overrides)
 * 3. Local host load-aware cap based on 1-minute load average vs logical CPUs
 */
export function resolveVitestMaxWorkers({
  defaultMax = 4,
  busyMax = Math.min(2, defaultMax),
  overloadedMax = 1,
  env = process.env,
  load1m = os.loadavg()[0],
  cpuCount = typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length,
} = {}) {
  const rawOverride = env.SIGMA_TEST_MAX_WORKERS ?? env.VITEST_MAX_WORKERS;
  if (rawOverride !== undefined && rawOverride.trim() !== "") {
    const parsed = Number.parseInt(rawOverride, 10);
    if (Number.isInteger(parsed) && parsed >= 1) {
      return parsed;
    }
  }

  if (env.CI && env.CI !== "0" && env.CI !== "false") {
    return defaultMax;
  }

  const cores = Math.max(1, cpuCount || 1);
  if (Number.isFinite(load1m) && load1m > 0) {
    if (load1m >= cores * 1.5) {
      return Math.max(1, Math.min(overloadedMax, defaultMax));
    }
    if (load1m >= Math.max(4, cores * 0.75)) {
      return Math.max(1, Math.min(busyMax, defaultMax));
    }
  }

  return defaultMax;
}

/**
 * Resolve Vitest `testTimeout` (ms) so local runs on a busy multi-agent Mac do
 * not flake on Vitest's 5s default while CI CLI `--testTimeout` and explicit
 * `SIGMA_TEST_TIMEOUT` overrides continue to take precedence.
 */
export function resolveVitestTestTimeout({
  defaultMs = 30_000,
  env = process.env,
} = {}) {
  const rawOverride = env.SIGMA_TEST_TIMEOUT;
  if (rawOverride !== undefined && rawOverride.trim() !== "") {
    const parsed = Number.parseInt(rawOverride, 10);
    if (Number.isInteger(parsed) && parsed >= 1_000) {
      return parsed;
    }
  }
  return defaultMs;
}
