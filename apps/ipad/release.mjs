// Release build of the iPad app with the shared service switched on: node apps/ipad/release.mjs <xcodebuild arguments>
// The public client settings come from the environment (the same ones as the desktop release), never from a file here:
//   envrun -f <reference file> -- node apps/ipad/release.mjs -destination 'generic/platform=iOS' -archivePath <path> archive
// Without them, or with a key that is not public, nothing is built.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createPublicKey } from "node:crypto";
import { releaseExtensionDefaults } from "../desktop/scripts/extension-build-config.mjs";
import path from "node:path";
import { releaseCollaborationDefaults } from "../desktop/scripts/collaboration-build-config.mjs";

const here = import.meta.dirname;
const settings = releaseCollaborationDefaults({ ...process.env, SIGMA_STUDIO_REQUIRE_COLLABORATION_CONFIG: "true" });
// The gateway of the shipped desktop app has one place: its own source.
const gateway = readFileSync(path.join(here, "../desktop/electron/dsh-harness-client.ts"), "utf8")
  .match(/^const PACKAGED_GATEWAY_URL = "(https:\/\/[^"]+\/v1)";$/m)?.[1];
if (!gateway) throw new Error("PACKAGED_GATEWAY_URL is not in dsh-harness-client.ts");
settings.SIGMA_AI_GATEWAY_URL = gateway;

// Only public settings. Compare minAppVersion to the desktop host built from this same source.
const fonts = releaseExtensionDefaults();
if (fonts) {
  settings.SIGMA_EXTENSIONS_CATALOG_URL = fonts.catalogUrl;
  const { x } = createPublicKey(fonts.publicKey).export({ format: "jwk" });
  settings.SIGMA_FONT_PUBLIC_KEY = Buffer.from(x, "base64url").toString("base64");
  settings.SIGMA_FONT_COMPATIBILITY = JSON.parse(readFileSync(path.join(here, "../desktop/package.json"), "utf8")).version;
}

const args = process.argv.slice(2);
const { status } = spawnSync("xcodebuild", ["-quiet", "-project", path.join(here, "SigmaNotebook.xcodeproj"), "-scheme", "SigmaNotebook",
  "-configuration", "Release", "-derivedDataPath", path.join(here, "DerivedData"), ...args,
  ...Object.entries(settings).map(([key, value]) => `${key}=${value}`)], { stdio: "inherit" });
if (status) process.exit(status);

const archive = args[args.indexOf("-archivePath") + 1];
if (args.includes("archive") && args.includes("-archivePath")) {
  const plist = JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", path.join(archive, "Products/Applications/SigmaNotebook.app/Info.plist")], { encoding: "utf8" }));
  const names = { SIGMA_COLLABORATION_URL: "SigmaCollaborationURL", SIGMA_SUPABASE_URL: "SigmaSupabaseURL", SIGMA_SUPABASE_ANON_KEY: "SigmaSupabaseAnonKey", SIGMA_AI_GATEWAY_URL: "SigmaAIGatewayURL" };
  if (fonts) Object.assign(names, { SIGMA_EXTENSIONS_CATALOG_URL: "SigmaFontCatalog", SIGMA_FONT_PUBLIC_KEY: "SigmaFontPublicKey", SIGMA_FONT_COMPATIBILITY: "SigmaFontCompatibility" });
  for (const key of Object.keys(names)) {
    if (plist[names[key]] !== settings[key]) throw new Error(`${key} did not reach the archive`);
  }
  console.log(`${plist.CFBundleShortVersionString} (${plist.CFBundleVersion}) with the shared service and SIGMA AI`);
}
