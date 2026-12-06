import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const bundle = path.join(desktop, "dist-electron", "sigma-cli.cjs");
const require = createRequire(import.meta.url);
if (!existsSync(bundle)) {
  // Keep build diagnostics off stdout, including build-on-first-use for JSON commands.
  const { spawnSync } = await import("node:child_process");
  const result = spawnSync(process.execPath, [path.join(desktop, "scripts", "build-electron.mjs")], {
    stdio: ["ignore", 2, 2],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
delete process.env.SIGMA_STUDIO_CLI_ELECTRON;
delete process.env.SIGMA_STUDIO_CLI_LAUNCHER;
process.env.SIGMA_STUDIO_CLI_DEV_APP = desktop;
require(bundle);
