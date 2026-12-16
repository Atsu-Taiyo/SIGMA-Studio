// Packs the built Viewer and Editor, installs the tarballs into a fresh Next.js app outside the
// workspace and runs its production build, as an npm consumer would. Vite (the React 18/19
// fixtures) leaves an unresolved `new URL("./x", import.meta.url)` for runtime, but webpack and
// Turbopack fail the build on it, so this catches files the package loads but does not ship.
//
// Usage: node scripts/check-editor-nextjs-consumer.mjs [--keep]
// Run `pnpm run editor:build` first. The tarballs are packed without lifecycle scripts.
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const keep = process.argv.includes("--keep");

async function installedVersion(packageName) {
  const manifest = JSON.parse(await readFile(path.join(repositoryRoot, "node_modules", packageName, "package.json"), "utf8"));
  return manifest.version;
}

function run(command, args, cwd) {
  console.log(`$ ${command} ${args.join(" ")}`);
  execFileSync(command, args, { cwd, stdio: "inherit", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" } });
}

const root = await mkdtemp(path.join(process.env.RUNNER_TEMP || os.tmpdir(), "sigma-editor-nextjs-"));
try {
  const tarballs = path.join(root, "tarballs");
  const app = path.join(root, "app");
  await mkdir(tarballs);
  run("pnpm", ["--filter", "@sigma-studio/viewer", "--filter", "@sigma-studio/editor", "-r", "pack", "--config.ignore-scripts=true", "--pack-destination", tarballs], repositoryRoot);
  const packed = await readdir(tarballs);
  const tarball = (name) => {
    const file = packed.find((entry) => entry.startsWith(`sigma-studio-${name}-`) && entry.endsWith(".tgz"));
    if (!file) throw new Error(`@sigma-studio/${name} was not packed.`);
    return `file:${path.join(tarballs, file)}`;
  };
  const viewer = tarball("viewer");

  // Reuse the workspace's Next and React versions so CI resolves them from the pnpm store cache.
  await mkdir(path.join(app, "app"), { recursive: true });
  await writeFile(path.join(app, "package.json"), `${JSON.stringify({
    name: "sigma-editor-nextjs-consumer",
    private: true,
    type: "module",
    dependencies: {
      "@sigma-studio/editor": tarball("editor"),
      "@sigma-studio/viewer": viewer,
      next: await installedVersion("next"),
      react: await installedVersion("react"),
      "react-dom": await installedVersion("react-dom"),
    },
  }, null, 2)}\n`);
  // Editor depends on the exact Viewer version, which may not be on npm yet: use the tarball.
  await writeFile(path.join(app, "pnpm-workspace.yaml"), `overrides:\n  "@sigma-studio/viewer": "${viewer}"\n`);
  await writeFile(path.join(app, "next.config.mjs"), "export default {};\n");
  await writeFile(path.join(app, "app", "layout.jsx"), `export default function RootLayout({ children }) {
  return <html lang="ja"><body>{children}</body></html>;
}
`);
  // The editor touches the DOM on import, so consumers load it client-only, as here.
  await writeFile(path.join(app, "app", "editor.jsx"), `import { SigmaDocEditor, SigmaDocViewer, parseSigmaDocument } from "@sigma-studio/editor";
import "@sigma-studio/editor/styles.css";

export default function Editor() {
  return <main data-imports={[SigmaDocEditor, SigmaDocViewer, parseSigmaDocument].map((value) => typeof value).join(",")} />;
}
`);
  await writeFile(path.join(app, "app", "page.jsx"), `"use client";

import dynamic from "next/dynamic";

const Editor = dynamic(() => import("./editor"), { ssr: false });

export default function Page() {
  return <Editor />;
}
`);

  run("pnpm", ["install", "--config.strict-dep-builds=false", "--config.node-linker=isolated"], app);
  // choco-web builds with webpack; Next's default production bundler is Turbopack. Check both.
  run("pnpm", ["exec", "next", "build", "--webpack"], app);
  run("pnpm", ["exec", "next", "build"], app);
  console.log("Next.js consumer build passed with the packed Editor.");
} finally {
  if (keep) console.log(`Kept ${root}`);
  else await rm(root, { recursive: true, force: true });
}
