import path from "node:path";
import type { NextConfig } from "next";

const isDesktopBuild = process.env.NEXT_PUBLIC_TARGET === "desktop";
// The verification tool (.agents/skills/verify-sigma-studio) runs the browser version's next dev with its own
// output folder and tsconfig, kept under that run's folder, so next dev writes nothing other runs share.
// The value is that folder, relative to this one. Unset, nothing here changes.
const verifyRunDir = process.env.SIGMA_VERIFY_NEXT_DIR;

const nextConfig: NextConfig = {
  reactStrictMode: true,
  agentRules: false,
  allowedDevOrigins: ["127.0.0.1"],
  output: process.env.SIGMA_STUDIO_DEV_SESSION ? undefined : "export",
  distDir: verifyRunDir ? `${verifyRunDir}/dist` : process.env.SIGMA_STUDIO_DEV_SESSION ? ".next-electron" : ".next",
  ...(verifyRunDir ? { typescript: { tsconfigPath: `${verifyRunDir}/tsconfig.json` } } : {}),
  ...(process.env.SIGMA_STUDIO_DEV_SESSION ? {
    async headers() {
      return [{ source: "/:path*", headers: [{ key: "x-sigma-dev-session", value: process.env.SIGMA_STUDIO_DEV_SESSION! }] }];
    },
  } : {}),
  assetPrefix: isDesktopBuild ? "./" : undefined,
  // 配布の手順で Sentry へ送るときだけ作る (scripts/sentry-release-artifacts.mjs が送ってから消す)。
  productionBrowserSourceMaps: process.env.SIGMA_STUDIO_RENDERER_SOURCEMAP === "true",
  images: {
    unoptimized: true,
  },
  // The PowerPoint converter's SSR import can reach the native Node canvas.
  serverExternalPackages: ["@napi-rs/canvas"],
  // emf-converter reads these raster diagnostic offsets without a browser guard.
  env: { HDX: "0", HDY: "0" },
  turbopack: {
    // このアプリは `apps/desktop` にあるが、pnpm の lockfile はリポジトリ直下。
    root: path.join(__dirname, "../.."),
  },
};

export default nextConfig;
