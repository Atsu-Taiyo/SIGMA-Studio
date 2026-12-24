/**
 * 静的 export (`out/`) を配って playwright を回す実行系。
 *
 * 既定の e2e は `pnpm run dev` (= `next dev`) を叩くので、**Electron が実際に読む HTML では
 * ない** — meta の CSP も、静的 export 特有のインラインスクリプトも入っていない。CSP の
 * violation を測るにはビルド成果物そのものを配る必要がある。
 *
 * `SIGMA_STUDIO_E2E_BASE_URL` を設定すると playwright は webServer を起動しない
 * (`playwright.config.ts`)。ここではその仕組みに乗って、`out/` を静的に配りながら
 * playwright を子プロセスとして起動する。
 *
 *   pnpm run test:e2e:export tests/e2e/csp-violations.spec.ts
 *
 * `file://` オリジン固有の差 (`'self'` の解決) だけはこの方法では測れないので、Electron 実機の
 * スモークが別途要る。
 *
 * 描き直しや測り直しの回数を見る検査は、計測つきのビルドでしか数が出ない。全件を流すときは
 * `pnpm run perf:build` で作り、そのビルドだと分かって流す印に `--perf-build` を付ける。
 *
 *   pnpm run test:e2e:export --perf-build --workers=3
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { checkStaticExport, startStaticExportServer } from "./static-export-server.mjs";

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(desktopDir, "out");

const args = process.argv.slice(2);
const perfBuild = args.includes("--perf-build");

// 直前に perf 計測を回していると `out/` には計測用ビルドが残っている。頼まれていなければここで止める。
const problem = checkStaticExport(
  outDir,
  perfBuild ? "pnpm run perf:build" : "pnpm run electron:prepare",
  { expectPerfBuild: perfBuild },
);
if (problem) {
  console.error(problem);
  process.exit(2);
}

const { server, baseURL } = await startStaticExportServer(outDir);
const child = spawn(
  path.join(desktopDir, "..", "..", "node_modules", ".bin", "playwright"),
  ["test", ...args.filter((arg) => arg !== "--perf-build")],
  {
    cwd: desktopDir,
    env: { ...process.env, SIGMA_STUDIO_E2E_BASE_URL: baseURL },
    stdio: "inherit",
  },
);
child.on("error", (error) => {
  console.error(`playwright を起動できませんでした: ${error.message}`);
  server.close();
  process.exit(1);
});
child.on("close", (code) => {
  server.close();
  process.exit(code ?? 1);
});
