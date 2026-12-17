import { load } from "js-yaml";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const SEMVER = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;

export function isSemver(version) {
  return typeof version === "string" && SEMVER.test(version);
}

export async function readJson(relativePath) {
  return JSON.parse(
    await readFile(path.join(repositoryRoot, relativePath), "utf8"),
  );
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/**
 * Rewrite only the `specifier:` line of one workspace link in pnpm-lock.yaml.
 * Dumping the parsed YAML would reformat the whole lockfile; pnpm writes it,
 * so leave every other byte as pnpm left it.
 */
export function replaceLockSpecifier(text, name, link, version) {
  const quoted = `(?:${escapeRegExp(name)}|'${escapeRegExp(name)}'|"${escapeRegExp(name)}")`;
  const edge = new RegExp(`(\n {6}${quoted}:\n {8}specifier: )[^\n]*(\n {8}version: ${escapeRegExp(link)}\n)`, "gu");
  const found = text.match(edge)?.length ?? 0;
  if (found !== 1) {
    throw new Error(`pnpm-lock.yaml で ${name}（${link}）のリンクを1つに特定できません（${found}件）。`);
  }
  return text.replace(edge, (_, head, tail) => `${head}${version}${tail}`);
}

export async function writeJson(relativePath, value) {
  await writeFile(
    path.join(repositoryRoot, relativePath),
    `${JSON.stringify(value, null, 2)}\n`,
  );
}

/**
 * Sigma Studio本体（ルート = apps/desktop）のversionを正本として、
 * npmへ公開するpackageとその依存・pnpm-lockを揃える。
 */
export async function syncPublicPackageVersions({ checkOnly = false } = {}) {
  const rootPackage = await readJson("package.json");
  const desktopPackage = await readJson("apps/desktop/package.json");
  const publicVersion = rootPackage.version;

  if (!isSemver(publicVersion)) {
    throw new Error(`ルートpackage.jsonのversionがsemverではありません: ${String(publicVersion)}`);
  }
  if (desktopPackage.version !== publicVersion) {
    throw new Error([
      `Sigma Studio本体とルートのversionが一致していません: root=${publicVersion}, desktop=${desktopPackage.version}`,
      "個別に書き換えず `pnpm run version:set pr` で上げてください。",
    ].join("\n"));
  }

  const viewerPackage = await readJson("packages/viewer/package.json");
  const editorPackage = await readJson("packages/editor/package.json");
  const examplePackage = await readJson("tests/fixtures/editor-react18/package.json");
  const example19Package = await readJson("examples/editor-react19/package.json");
  let lockText = await readFile(path.join(repositoryRoot, "pnpm-lock.yaml"), "utf8");
  const packageLock = load(lockText);

  const expected = [
    {
      label: "packages/viewer/package.json version",
      current: viewerPackage.version,
      apply: () => {
        viewerPackage.version = publicVersion;
      },
    },
    {
      label: "packages/editor/package.json version",
      current: editorPackage.version,
      apply: () => {
        editorPackage.version = publicVersion;
      },
    },
    {
      label: "EditorからViewerへのdependency",
      current: editorPackage.dependencies?.["@sigma-studio/viewer"],
      apply: () => {
        editorPackage.dependencies["@sigma-studio/viewer"] = publicVersion;
      },
    },
    {
      label: "React 18 fixtureからEditorへのdependency",
      current: examplePackage.dependencies?.["@sigma-studio/editor"],
      apply: () => {
        examplePackage.dependencies["@sigma-studio/editor"] = publicVersion;
      },
    },
  ];

  expected.push({
    label: "React 19 exampleからEditorへのdependency",
    current: example19Package.dependencies?.["@sigma-studio/editor"],
    apply: () => { example19Package.dependencies["@sigma-studio/editor"] = publicVersion; },
  });

  for (const [location, name] of [
    ["packages/editor", "@sigma-studio/viewer"],
    ["tests/fixtures/editor-react18", "@sigma-studio/editor"],
    ["examples/editor-react19", "@sigma-studio/editor"],
  ]) {
    const edge = packageLock.importers?.[location]?.dependencies?.[name];
    if (!edge || !edge.version?.startsWith("link:")) {
      throw new Error(`Missing workspace link: ${location} -> ${name}`);
    }
    expected.push({
      label: `pnpm-lock ${location} -> ${name}`,
      current: edge.specifier,
      apply: () => { lockText = replaceLockSpecifier(lockText, name, edge.version, publicVersion); },
    });
  }

  const mismatches = expected.filter(({ current }) => current !== publicVersion);

  if (checkOnly) {
    if (mismatches.length > 0) {
      throw new Error([
        `公開packageのversionがSigma Studio ${publicVersion} と一致していません。`,
        ...mismatches.map(({ label, current }) => (
          `- ${label}: ${String(current)} -> ${publicVersion}`
        )),
        "`pnpm run version:sync` で揃えてからcommitしてください。",
      ].join("\n"));
    }
    return { publicVersion, changed: false, mismatches };
  }

  for (const item of mismatches) {
    item.apply();
  }

  if (mismatches.length > 0) {
    await Promise.all([
      writeJson("packages/viewer/package.json", viewerPackage),
      writeJson("packages/editor/package.json", editorPackage),
      writeJson("tests/fixtures/editor-react18/package.json", examplePackage),
      writeJson("examples/editor-react19/package.json", example19Package),
      writeFile(path.join(repositoryRoot, "pnpm-lock.yaml"), lockText),
    ]);
  }

  return { publicVersion, changed: mismatches.length > 0, mismatches };
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const checkOnly = process.argv.includes("--check");
  try {
    const { publicVersion, changed } = await syncPublicPackageVersions({ checkOnly });
    if (checkOnly) {
      console.log(`公開packageのversionはSigma Studio ${publicVersion} と一致しています。`);
    } else {
      console.log(
        changed
          ? `公開packageと依存versionをSigma Studio ${publicVersion} へ同期しました。`
          : `公開packageはすでにSigma Studio ${publicVersion} と一致しています。`,
      );
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
