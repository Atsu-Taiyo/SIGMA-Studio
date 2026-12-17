import { access, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  AgentCliError,
  AgentClient,
  loadAgentToken,
  type AgentIdentity,
  type AgentSecretRedactor,
} from "./agent-client";
import {
  inspectChromium,
  verifyChromiumExecutable,
  type ChromiumInspection,
  type ChromiumSearchOptions,
} from "./chromium";
import { loadPrintAssets } from "./print-assets";
import { describeFailure, type CliFailure } from "./server-failure";
import { SharedLibrary } from "./shared-library";
import { discoverWorkspaceSkills, listBundledSkills, type CliSkillSummary } from "./skill";
import { inspectStorage, STORAGE_FULL_CODE, type StorageInspection } from "./storage";

export interface PreflightProfileDefinition {
  name: string;
  description: string;
  requiresWrite: boolean;
  requiredSkills: readonly string[];
  recommendedSkills: readonly string[];
}

export const PREFLIGHT_PROFILES: Readonly<Record<string, PreflightProfileDefinition>> = {
  default: {
    name: "default",
    description: "共有教材の読み書きと PDF 出力の基本確認",
    requiresWrite: false,
    requiredSkills: ["sigma"],
    recommendedSkills: ["sigma-body-authoring", "sigma-page-layout"],
  },
  "juku-math": {
    name: "juku-math",
    description: "塾向け高校数学プリントの無人作成・検算・組版・PDF 検品",
    requiresWrite: true,
    requiredSkills: [
      "sigma",
      "sigma-hs-math-answers",
      "sigma-problem-authoring",
      "sigma-table-editing",
      "sigma-graph-editing",
      "sigma-page-layout",
      "sigma-svg-figure",
    ],
    recommendedSkills: ["juku-layout-rules"],
  },
  math: {
    name: "math",
    description: "高校数学教材の作成・増減表・グラフ・段組み・PDF 検品",
    requiresWrite: true,
    requiredSkills: [
      "sigma",
      "sigma-hs-math-answers",
      "sigma-table-editing",
      "sigma-graph-editing",
      "sigma-page-layout",
      "sigma-svg-figure",
    ],
    recommendedSkills: ["sigma-problem-authoring"],
  },
  "print-layout": {
    name: "print-layout",
    description: "印刷向け紙面組版（全幅・2段組・図表配置）と PDF 検品",
    requiresWrite: true,
    requiredSkills: [
      "sigma",
      "sigma-page-layout",
      "sigma-body-authoring",
      "sigma-table-editing",
      "sigma-graph-editing",
      "sigma-svg-figure",
    ],
    recommendedSkills: ["sigma-shape-editing"],
  },
  "read-only": {
    name: "read-only",
    description: "共有教材の閲覧・検索・PDF 書き出しのみ",
    requiresWrite: false,
    requiredSkills: ["sigma"],
    recommendedSkills: [],
  },
};

export interface BundledFontInspection {
  available: boolean;
  woff2Count: number;
  families: string[];
  japaneseBundled: boolean;
  mathBundled: boolean;
}

export interface PrintAssetsInspection {
  available: boolean;
  fileCount: number;
  hasPrintRoute: boolean;
  fonts: BundledFontInspection;
  error?: string;
}

export interface AuthConfigInspection {
  tokenConfigured: boolean;
  tokenSource: "env" | "file" | "none";
  serverUrlConfigured: boolean;
  serverRevisionConfigured: boolean;
}

export interface DoctorResult {
  ok: boolean;
  version: string;
  runtime: {
    ok: boolean;
    nodeVersion: string;
    major: number;
    requiredMajor: number;
    platform: NodeJS.Platform;
    arch: string;
  };
  chromium: ChromiumInspection & {
    verified?: { ok: boolean; product?: string; userAgent?: string; error?: string };
  };
  pdfAssets?: PrintAssetsInspection;
  skills?: {
    version: string;
    bundledCount: number;
    names: string[];
  };
  authConfig?: AuthConfigInspection;
  missing: Array<{ code: string; message: string; nextAction: string; retryable?: boolean; details?: Record<string, unknown> }>;
  warnings: string[];
  nextActions: string[];
  error?: CliFailure;
}

export interface PreflightSkillStatus {
  id: string;
  name: string;
  title: string | null;
  required: boolean;
  version: string | null;
  source: "bundled" | "workspace" | "missing";
  /** ① CLI が同梱またはワークスペースで発見した。 */
  discovered: boolean;
  /** ② 今回のプロファイル／依頼で対象として選んだ。 */
  selected: true;
  /** ③ 外部エージェントの読込報告。ファイルがあるだけでは "reported_read" にしない。 */
  readStatus: "reported_read" | "unverified";
  readCommand?: string;
  filePath?: string;
}

export interface PreflightOptions {
  version: string;
  profileName: string;
  stateDir: string;
  documentId?: string;
  skillDirs?: readonly string[];
  skillsRead?: readonly string[];
  extraRequiredSkills?: readonly string[];
  strictSkillsRead?: boolean;
  requireWrite?: boolean;
  offline?: boolean;
  verifyChromium?: boolean;
  env?: Readonly<Record<string, string | undefined>>;
  chromiumOptions?: ChromiumSearchOptions;
  setOutputRedactor?: (redact: AgentSecretRedactor) => void;
}

export interface PreflightDocumentAccess {
  fileId: string;
  found: boolean;
  title?: string;
  role?: string;
  revision?: number;
  canRead: boolean;
  canEdit: boolean;
}

export interface PreflightResult {
  ok: boolean;
  version: string;
  profile: string;
  profileDescription: string;
  nonInteractive: true;
  checks: {
    runtime: DoctorResult["runtime"];
    skills: {
      ok: boolean;
      requiredCount: number;
      missingRequired: string[];
      unverifiedRequired: string[];
      items: PreflightSkillStatus[];
    };
    pdfRenderer: {
      ok: boolean;
      chromium: DoctorResult["chromium"];
      pdfAssets: PrintAssetsInspection;
      japaneseFontsReady: boolean;
      mathFontsReady: boolean;
    };
    storage: StorageInspection;
    auth: {
      ok: boolean;
      checked: boolean;
      skippedReason?: string;
      server?: string;
      access?: AgentIdentity["access"];
      tokenCanWrite?: boolean;
      writeCheckScope?: "token_only" | "document";
      canWrite?: boolean;
      requiresWrite: boolean;
      expiresAt?: string;
      label?: string;
      serverRevision?: string;
      accessibleDocumentCount?: number;
      accessibleWorkspaceCount?: number;
      documentAccess?: PreflightDocumentAccess;
      note?: string;
      error?: CliFailure;
    };
  };
  missing: Array<{ code: string; message: string; nextAction: string; retryable?: boolean; details?: Record<string, unknown> }>;
  warnings: string[];
  nextActions: string[];
  error?: CliFailure;
}

const BUNDLED_FONT_PATTERNS: ReadonlyArray<{ family: string; pattern: RegExp; category: "japanese" | "math" }> = [
  { family: "M PLUS 1p", pattern: /M\s*PLUS\s*1p/u, category: "japanese" },
  { family: "Noto Serif JP", pattern: /Noto\s*Serif\s*JP/u, category: "japanese" },
  { family: "STIX Two Math", pattern: /STIX\s*Two\s*Math/u, category: "math" },
  { family: "KaTeX", pattern: /KaTeX_/u, category: "math" },
];

export function inspectPrintAssets(): PrintAssetsInspection {
  try {
    const assets = loadPrintAssets();
    let woff2Count = 0;
    const cssParts: string[] = [];
    for (const [file, asset] of assets.entries()) {
      if (file.endsWith(".woff2")) woff2Count += 1;
      else if (file.endsWith(".css")) cssParts.push(asset.bytes.toString("utf8"));
    }
    const combinedCss = cssParts.join("\n");
    const families = BUNDLED_FONT_PATTERNS
      .filter(({ pattern }) => pattern.test(combinedCss))
      .map(({ family }) => family);
    const japaneseBundled = woff2Count > 0 && BUNDLED_FONT_PATTERNS
      .some(({ category, family }) => category === "japanese" && families.includes(family));
    const mathBundled = woff2Count > 0 && BUNDLED_FONT_PATTERNS
      .some(({ category, family }) => category === "math" && families.includes(family));
    return {
      available: assets.has("print.html"),
      fileCount: assets.size,
      hasPrintRoute: assets.has("print.html"),
      fonts: {
        available: woff2Count > 0,
        woff2Count,
        families,
        japaneseBundled,
        mathBundled,
      },
    };
  } catch (error) {
    return {
      available: false,
      fileCount: 0,
      hasPrintRoute: false,
      fonts: { available: false, woff2Count: 0, families: [], japaneseBundled: false, mathBundled: false },
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function inspectAuthConfig(env: Readonly<Record<string, string | undefined>>): Promise<AuthConfigInspection> {
  const envToken = env.SIGMA_AGENT_TOKEN?.trim();
  let tokenSource: "env" | "file" | "none" = envToken ? "env" : "none";
  if (tokenSource === "none") {
    const tokenPath = path.join(env.XDG_CONFIG_HOME || path.join(env.HOME || os.homedir(), ".config"), "sigma", "agent-token");
    const exists = await access(tokenPath).then(() => true, () => false);
    if (exists) tokenSource = "file";
  }
  return {
    tokenConfigured: tokenSource !== "none",
    tokenSource,
    serverUrlConfigured: Boolean(env.SIGMA_COLLABORATION_URL?.trim()),
    serverRevisionConfigured: Boolean(env.SIGMA_COLLABORATION_REVISION?.trim()),
  };
}

function inspectRuntime(platform: NodeJS.Platform, arch: string): DoctorResult["runtime"] {
  const major = Number(process.versions.node.split(".")[0]);
  return {
    ok: Number.isFinite(major) && major >= 24,
    nodeVersion: process.versions.node,
    major,
    requiredMajor: 24,
    platform,
    arch,
  };
}

export async function runDoctor(options: {
  version: string;
  chromiumOnly?: boolean;
  verifyChromium?: boolean;
  env?: Readonly<Record<string, string | undefined>>;
  chromiumOptions?: ChromiumSearchOptions;
}): Promise<{ result: DoctorResult; exitCode: number }> {
  const env = options.env ?? process.env;
  const platform = options.chromiumOptions?.platform ?? process.platform;
  const arch = options.chromiumOptions?.arch ?? process.arch;
  const runtime = inspectRuntime(platform, arch);
  const chromiumBase = inspectChromium(env, options.chromiumOptions);
  const chromium: DoctorResult["chromium"] = { ...chromiumBase };

  const missing: DoctorResult["missing"] = [];
  const warnings: string[] = [];

  if (!runtime.ok) {
    missing.push({
      code: "NODE_VERSION_UNSUPPORTED",
      message: `Node.js ${runtime.requiredMajor} 以上が必要です（現在: ${runtime.nodeVersion}）。`,
      nextAction: "Node.js 24 以上に切り替えてから再実行してください。",
    });
  }

  if (!chromium.available) {
    const depsHint = chromium.platform === "linux"
      ? `。Linux で OS の共有ライブラリが必要な場合は ${chromium.installDepsCommand} または node sigma.cjs setup-chromium --with-deps`
      : "";
    const nextAction = `node sigma.cjs setup-chromium（または ${chromium.installCommand}${depsHint}）を実行するか、SIGMA_CHROMIUM に実行ファイルを指定してください。`;
    missing.push({
      code: "CHROMIUM_NOT_FOUND",
      message: chromium.errorMessage ?? "PDF の書き出しに使う Chromium が見つかりません。",
      nextAction,
    });
  } else if (options.verifyChromium && chromium.executable) {
    try {
      const verified = await verifyChromiumExecutable(chromium.executable);
      chromium.verified = { ok: true, ...verified };
    } catch (error) {
      const failure = describeFailure(error);
      chromium.verified = { ok: false, error: failure.message };
      missing.push({
        code: failure.code,
        message: failure.message,
        nextAction: failure.nextAction,
      });
    }
  }

  let pdfAssets: PrintAssetsInspection | undefined;
  let skills: DoctorResult["skills"];
  let authConfig: AuthConfigInspection | undefined;

  if (!options.chromiumOnly) {
    pdfAssets = inspectPrintAssets();
    if (!pdfAssets.available) {
      missing.push({
        code: "PDF_ASSETS_MISSING",
        message: pdfAssets.error ?? "この sigma.cjs には PDF 用の表示部品が含まれていません。",
        nextAction: "NEXT_PUBLIC_TARGET=desktop でビルドしてから `pnpm run sigma:build -- --require-pdf` で作成した sigma.cjs を使ってください。",
      });
    } else if (!pdfAssets.fonts.japaneseBundled || !pdfAssets.fonts.mathBundled) {
      warnings.push("同梱フォント（日本語または数式）の一部が検出できませんでした。PDF の表示崩れに注意してください。");
    }

    const bundledSkills = await listBundledSkills(options.version);
    skills = {
      version: options.version,
      bundledCount: bundledSkills.length,
      names: bundledSkills.map((skill) => skill.name),
    };
    authConfig = await inspectAuthConfig(env);
    if (!authConfig.tokenConfigured) {
      warnings.push("エージェント用トークンが未設定です。共有教材へ接続する前に SIGMA_AGENT_TOKEN を設定するか `node sigma.cjs login` を実行してください。");
    }
  }

  const ok = missing.length === 0;
  const nextActions = [...new Set(missing.map((item) => item.nextAction))];
  const primary = missing[0];
  const result: DoctorResult = {
    ok,
    version: options.version,
    runtime,
    chromium,
    ...(pdfAssets ? { pdfAssets } : {}),
    ...(skills ? { skills } : {}),
    ...(authConfig ? { authConfig } : {}),
    missing,
    warnings,
    nextActions,
    ...(primary ? {
      error: {
        code: primary.code,
        message: primary.message,
        retryable: false,
        nextAction: primary.nextAction,
      },
    } : {}),
  };
  return { result, exitCode: ok ? 0 : 1 };
}

export function isKnownPreflightProfile(name: string): boolean {
  return Object.hasOwn(PREFLIGHT_PROFILES, name);
}

export async function looksLikeStateDirectory(value: string): Promise<boolean> {
  if (value.includes("/") || value.includes("\\") || value.startsWith(".")) return true;
  const info = await stat(value).catch(() => null);
  return Boolean(info?.isDirectory());
}

export async function runPreflight(options: PreflightOptions): Promise<{ result: PreflightResult; exitCode: number }> {
  const profile = PREFLIGHT_PROFILES[options.profileName];
  if (!profile) {
    throw new AgentCliError(
      "INVALID_INPUT",
      `不明な preflight プロファイルです: ${options.profileName}。利用できる値: ${Object.keys(PREFLIGHT_PROFILES).join(", ")}`,
    );
  }
  const env = options.env ?? process.env;
  const platform = options.chromiumOptions?.platform ?? process.platform;
  const arch = options.chromiumOptions?.arch ?? process.arch;
  const runtime = inspectRuntime(platform, arch);

  const missing: PreflightResult["missing"] = [];
  const warnings: string[] = [];
  const requiresWrite = Boolean(profile.requiresWrite || options.requireWrite);

  // ① Skills check first (Issue #616: verify required skills before touching materials).
  const bundledSkills = await listBundledSkills(options.version);
  const workspaceSkills = await discoverWorkspaceSkills(options.skillDirs ?? []);
  const byKey = new Map<string, CliSkillSummary>();
  for (const skill of [...bundledSkills, ...workspaceSkills]) {
    byKey.set(skill.id.toLowerCase(), skill);
    byKey.set(skill.name.toLowerCase(), skill);
  }
  const readSet = new Set((options.skillsRead ?? []).map((item) => item.trim().toLowerCase()).filter(Boolean));
  const requiredNames = [...new Set([...profile.requiredSkills, ...(options.extraRequiredSkills ?? [])])];
  const recommendedNames = profile.recommendedSkills.filter((name) => !requiredNames.includes(name));

  const skillItems: PreflightSkillStatus[] = [];
  const missingRequired: string[] = [];
  const unverifiedRequired: string[] = [];

  for (const [name, required] of [
    ...requiredNames.map((item) => [item, true] as const),
    ...recommendedNames.map((item) => [item, false] as const),
  ]) {
    const found = byKey.get(name.toLowerCase());
    const reportedRead = found
      ? readSet.has(found.id.toLowerCase()) || readSet.has(found.name.toLowerCase())
      : readSet.has(name.toLowerCase());
    const item: PreflightSkillStatus = found
      ? {
        id: found.id,
        name: found.name,
        title: found.title,
        required,
        version: found.version,
        source: found.source,
        discovered: true,
        selected: true,
        readStatus: reportedRead ? "reported_read" : "unverified",
        ...(found.source === "bundled" ? { readCommand: `node sigma.cjs skill show ${found.name}` } : {}),
        ...(found.filePath ? { filePath: found.filePath } : {}),
      }
      : {
        id: name,
        name,
        title: null,
        required,
        version: null,
        source: "missing",
        discovered: false,
        selected: true,
        readStatus: "unverified",
      };
    skillItems.push(item);

    if (!found) {
      if (required) {
        missingRequired.push(name);
      } else {
        warnings.push(`任意スキル ${name} が見つかりません（ワークスペースに配置する場合は --skill-dir で指定できます）。`);
      }
    } else if (required && item.readStatus === "unverified") {
      unverifiedRequired.push(found.name);
    }
  }

  const missingSkillDetails = () => ({
    missingSkills: skillItems
      .filter((item) => item.required && (!item.discovered || (options.strictSkillsRead && item.readStatus !== "reported_read")))
      .map((item) => ({
        id: item.id,
        name: item.name,
        requiredVersion: options.version,
        source: item.source,
        readStatus: item.readStatus,
        ...(item.readCommand ? { readCommand: item.readCommand } : {}),
      })),
  });

  if (missingRequired.length > 0) {
    missing.push({
      code: "SKILL_REQUIRED",
      message: `必須スキルが不足しています: ${missingRequired.join(", ")}`,
      nextAction: `不足しているスキル（${missingRequired.join(", ")}）を用意し、--skill-dir で指定するか ` +
        "`node sigma.cjs skill list` で同梱スキルを確認してから再実行してください。",
      retryable: false,
      details: missingSkillDetails(),
    });
  } else if (unverifiedRequired.length > 0) {
    const showHint = unverifiedRequired.map((name) => `node sigma.cjs skill show ${name}`).join(" && ");
    if (options.strictSkillsRead) {
      missing.push({
        code: "SKILL_REQUIRED",
        message: `必須スキルの読込報告がありません: ${unverifiedRequired.join(", ")}`,
        nextAction: `次のコマンドでスキル本文を読み込み、--skills-read ${unverifiedRequired.join(",")} を付けて preflight を再実行してください: ${showHint}`,
        retryable: false,
        details: missingSkillDetails(),
      });
    } else {
      warnings.push(
        `外部エージェントによる必須スキルの読込状態は未確認です（${unverifiedRequired.join(", ")}）。` +
        `本文を読むには \`${showHint}\` を実行し、確認後に \`--skills-read ${unverifiedRequired.join(",")}\` を渡せます。`,
      );
    }
  }

  // ② Runtime check
  if (!runtime.ok) {
    missing.push({
      code: "NODE_VERSION_UNSUPPORTED",
      message: `Node.js ${runtime.requiredMajor} 以上が必要です（現在: ${runtime.nodeVersion}）。`,
      nextAction: "Node.js 24 以上に切り替えてから再実行してください。",
    });
  }

  // ③ PDF renderer & bundled Japanese/math fonts check
  const chromiumBase = inspectChromium(env, options.chromiumOptions);
  const chromium: DoctorResult["chromium"] = { ...chromiumBase };
  if (!chromium.available) {
    const depsHint = chromium.platform === "linux"
      ? `。Linux で OS の共有ライブラリが必要な場合は ${chromium.installDepsCommand} または node sigma.cjs setup-chromium --with-deps`
      : "";
    missing.push({
      code: "CHROMIUM_NOT_FOUND",
      message: chromium.errorMessage ?? "PDF の書き出しに使う Chromium が見つかりません。",
      nextAction: `node sigma.cjs setup-chromium（または ${chromium.installCommand}${depsHint}）を実行するか、SIGMA_CHROMIUM に実行ファイルを指定してください。`,
    });
  } else if (options.verifyChromium && chromium.executable) {
    try {
      const verified = await verifyChromiumExecutable(chromium.executable);
      chromium.verified = { ok: true, ...verified };
    } catch (error) {
      const failure = describeFailure(error);
      chromium.verified = { ok: false, error: failure.message };
      missing.push({ code: failure.code, message: failure.message, nextAction: failure.nextAction });
    }
  }
  const pdfAssets = inspectPrintAssets();
  if (!pdfAssets.available) {
    missing.push({
      code: "PDF_ASSETS_MISSING",
      message: pdfAssets.error ?? "この sigma.cjs には PDF 用の表示部品が含まれていません。",
      nextAction: "PDF 用の表示部品を含めてビルドした sigma.cjs を用意してください。",
    });
  } else {
    if (!pdfAssets.fonts.japaneseBundled) {
      missing.push({
        code: "PDF_FONTS_MISSING",
        message: "PDF 用の同梱日本語フォントが見つかりません。",
        nextAction: "PDF 用の表示部品とフォントを含めてビルドした sigma.cjs を用意してください。",
      });
    }
    if (!pdfAssets.fonts.mathBundled) {
      warnings.push("PDF 用の同梱数式フォントの一部を CSS から確認できませんでした。");
    }
  }

  // ④ Local state storage capacity and regenerable cache candidates (offline too).
  const storage = await inspectStorage(options.stateDir);
  if (storage.level === "warning") {
    warnings.push("保存先の空き容量が少なくなっています。不要なキャッシュを整理するか、空き容量を確保してください。");
  } else if (storage.level === "unknown") {
    warnings.push("保存先の空き容量を確認できませんでした。書き込み前にディスクの空き容量を確認してください。");
  } else if (!storage.ok && requiresWrite) {
    missing.push({
      code: STORAGE_FULL_CODE,
      message: "保存先の空き容量が不足しています。",
      nextAction: "不要なキャッシュを整理するか、ディスクの空き容量を確保してから再実行してください。",
      retryable: true,
      details: {
        freeBytes: storage.freeBytes,
        minFreeBytes: storage.minFreeBytes,
        cleanupCandidateBytes: storage.cleanupCandidateBytes,
        incomplete: storage.incomplete,
      },
    });
  } else if (!storage.ok) {
    warnings.push("保存先の空き容量が不足しています。読み取りは続けられますが、PDF 書き出しなど一時ファイルを使う操作は失敗する可能性があります。");
  }
  if (storage.incomplete && storage.level !== "critical" && storage.level !== "unknown") {
    warnings.push("保存先の一部を確認できませんでした。");
  }

  // ⑤ Auth, permissions, and shared library / target document access check
  let authCheck: PreflightResult["checks"]["auth"];
  if (options.offline) {
    authCheck = { ok: true, checked: false, skippedReason: "offline", requiresWrite };
    if (options.documentId) {
      warnings.push(`--offline が指定されたため、対象教材（${options.documentId}）の編集権限確認は省略されました。`);
    }
  } else {
    try {
      const token = await loadAgentToken();
      const agent = new AgentClient(token);
      options.setOutputRedactor?.(agent.redactSecrets);
      const identity = await agent.whoami();
      const tokenCanWrite = identity.access === "write";
      let accessibleDocumentCount: number | undefined;
      let accessibleWorkspaceCount: number | undefined;
      let documentAccess: PreflightDocumentAccess | undefined;
      const library = new SharedLibrary(options.stateDir, agent);
      await library.run(async () => {
        const files = await library.store.listFiles();
        accessibleDocumentCount = files.length;
        const overview = await library.store.getWorkspaceOverview();
        accessibleWorkspaceCount = overview.state === "ready" ? overview.overview.workspaces.length : 0;
        if (options.documentId) {
          const node = await library.node(options.documentId);
          const snapshot = await library.snapshot(options.documentId);
          const canEdit = tokenCanWrite && node.capabilities.editDocument && snapshot.role !== "viewer";
          documentAccess = {
            fileId: options.documentId,
            found: true,
            title: snapshot.document.metadata.title ?? node.name,
            role: snapshot.role,
            revision: snapshot.revision,
            canRead: true,
            canEdit,
          };
        }
      });

      const writeCheckScope: "token_only" | "document" = documentAccess ? "document" : "token_only";
      const canWrite = documentAccess ? documentAccess.canEdit : tokenCanWrite;

      if (requiresWrite && !canWrite) {
        const failure: CliFailure = documentAccess && tokenCanWrite
          ? {
            code: "PERMISSION_DENIED",
            message: `共有教材「${documentAccess.title ?? documentAccess.fileId}」（${documentAccess.fileId}）には編集権限がありません（role: ${documentAccess.role ?? "unknown"}）。`,
            retryable: false,
            nextAction: "読み取りだけで済ませるか、利用者にこの教材の編集権限（editor）を付与してもらってください。",
          }
          : {
            code: "PERMISSION_DENIED",
            message: `プロファイル "${profile.name}" には書き込み権限が必要ですが、このトークンは読み取り専用（access: ${identity.access}）です。`,
            retryable: false,
            nextAction: "利用者に書き込み権限のあるエージェント用トークンを発行してもらうか、読み取り専用の確認には `--task-profile read-only` を使ってください。",
          };
        authCheck = {
          ok: false,
          checked: true,
          server: agent.origin,
          access: identity.access,
          tokenCanWrite,
          writeCheckScope,
          canWrite,
          requiresWrite,
          expiresAt: identity.expiresAt,
          label: identity.label,
          serverRevision: identity.serverRevision,
          accessibleDocumentCount,
          accessibleWorkspaceCount,
          ...(documentAccess ? { documentAccess } : {}),
          error: failure,
        };
        missing.push({ code: failure.code, message: failure.message, nextAction: failure.nextAction });
      } else {
        const tokenOnlyNote = writeCheckScope === "token_only"
          ? "トークンの権限（access）のみを確認しました。特定の共有教材への編集可否（閲覧者・共有範囲外など）は --document <fileId> を指定して確認してください。"
          : undefined;
        if (tokenOnlyNote && requiresWrite) {
          warnings.push(tokenOnlyNote);
        }
        authCheck = {
          ok: true,
          checked: true,
          server: agent.origin,
          access: identity.access,
          tokenCanWrite,
          writeCheckScope,
          canWrite,
          requiresWrite,
          expiresAt: identity.expiresAt,
          label: identity.label,
          serverRevision: identity.serverRevision,
          accessibleDocumentCount,
          accessibleWorkspaceCount,
          ...(documentAccess ? { documentAccess } : {}),
          ...(tokenOnlyNote ? { note: tokenOnlyNote } : {}),
        };
      }
    } catch (error) {
      const failure = describeFailure(error);
      authCheck = { ok: false, checked: true, requiresWrite, error: failure };
      missing.push({
        code: failure.code,
        message: failure.message,
        nextAction: failure.nextAction,
        retryable: failure.retryable,
        ...(failure.details ? { details: failure.details } : {}),
      });
    }
  }

  const skillsOk = missingRequired.length === 0 && (!options.strictSkillsRead || unverifiedRequired.length === 0);
  const pdfRendererOk = chromium.available && (!chromium.verified || chromium.verified.ok)
    && pdfAssets.available && pdfAssets.fonts.japaneseBundled;
  const ok = missing.length === 0;
  const nextActions = [...new Set(missing.map((item) => item.nextAction))];
  const primary = missing[0];

  const primaryError: CliFailure | undefined = primary
    ? {
      code: primary.code,
      message: primary.message,
      retryable: primary.retryable ?? false,
      nextAction: primary.nextAction,
      ...(primary.details ? { details: primary.details } : {}),
    }
    : undefined;

  const result: PreflightResult = {
    ok,
    version: options.version,
    profile: profile.name,
    profileDescription: profile.description,
    nonInteractive: true,
    checks: {
      runtime,
      skills: {
        ok: skillsOk,
        requiredCount: requiredNames.length,
        missingRequired,
        unverifiedRequired,
        items: skillItems,
      },
      pdfRenderer: {
        ok: pdfRendererOk,
        chromium,
        pdfAssets,
        japaneseFontsReady: pdfAssets.fonts.japaneseBundled,
        mathFontsReady: pdfAssets.fonts.mathBundled,
      },
      storage,
      auth: authCheck,
    },
    missing,
    warnings,
    nextActions,
    ...(primaryError ? { error: primaryError } : {}),
  };

  return { result, exitCode: ok ? 0 : 1 };
}
