import { createHash } from "node:crypto";
import { lstat, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { pruneUnusedDocumentOverlayAssets, type SigmaDocument } from "@/features/document";
import { isNewerSigmaDocVersion } from "@/features/document/model/version";
import { scanLocalDirectory, type LocalDirectoryScan, type LocalSkippedEntry } from "./local-files";
import { organizeLocal } from "./local-organize";
import { createLocalDocument } from "./local-create";
import { resolveTemplateForLocalCreate } from "./templates";
import { fitDocument, formulaWarnings, inspectDocument, insertImage, localMaterial, previewClips } from "./local-layout";
import { planTypography } from "./local-typography";
import { wholeDocumentFingerprint } from "@/lib/whole-document-equivalence";
import { AiEditSessionDraftSchema } from "@/lib/ai/sigma-doc-edit-schema";
import { hasUnknownFigures } from "@/lib/figure-compatibility";
import { createTranslator } from "@/lib/i18n";
import { describeSigmaDocumentSchemaFailures, getDocumentIssues, getWriteIssues, parseSigmaDocument, recoverSigmaDocument } from "@/lib/sigma-doc-schema";
import { searchSigmaDocLibrary, type LibrarySearchScope } from "@/lib/ai/sigma-doc-library-search";
import { isWriteCapableMcpToolName } from "../electron/ai-edit-shared";
import { LocalSigmaDocStore, type LocalDocumentMetadata } from "../electron/local-sigma-doc-store";
import { PortableDocumentConflict, publishPortableDocument } from "../electron/portable-document";
import { PortableAttributeError } from "../electron/portable-attributes";
import { buildSigmaStudioMcpContextEnv, SIGMA_STUDIO_EXTERNAL_AGENT_ENV } from "../electron/sigma-studio-mcp-launch";
import { createSigmaDocMcpServer } from "../mcp/sigma-doc-mcp-server-core";
import { PROPOSAL_GUIDANCE } from "../mcp/sigma-doc-mcp-app-tools";
import { toolFailure, withToolErrorHandling } from "../mcp/sigma-doc-mcp-response";
import { AgentCliError } from "./agent-client";
import { consistencyRules, inspectConsistency, type ConsistencyIssue } from "./consistency";
import { assertNothingLost, lostFields } from "./document-loss";
import { applyCliDraftToDocument } from "./draft";
import { interruptible } from "./interruption";
import { localCreationTime, stampNewLocalDocument } from "./local-created-at";
import { checkHistograms, editHistogram, hasHistograms, reconcileHistograms } from "./local-histogram";
import { planMathLabels } from "./local-math-labels";
import { renderSvgPng } from "./render-svg";
import { nextReviewRound, reviewBaseline, saveReviewRound } from "./review";
import { exportPdf, renderDocumentPreview, type PrintOutputProfile } from "./pdf-export";
import { describeFailure } from "./server-failure";
import { isPublicDocumentTool, readFormattingNote } from "./shared-tools";

export const localHelp = {
  usage: "local actions <file.sigma> <id> [id ...] | local create|read|call|image|fit|check|pdf|preview <file.sigma> [--allow-loss] | local typography <file.sigma> textbook|juku-print|tex-print (--dry-run [--paper] | --revision <n>) | local math-labels <file.sigma> [--input <json> | --input-file <path>] (--dry-run [--paper] | --revision <n>) | local tools [name] | local list <directory> [--recursive] | local search <directory> <query> [--recursive] [--scope all|problems] | local lint <file.sigma|directory> [--recursive] [--input-file rules.json] | local organize <root> mkdir|rename|move|copy|delete <source> [destination] [--dry-run] [--yes]",
  summary: "手元の .sigma を開きます。ログインは不要です。local list と local search は指定したディレクトリの .sigma だけを読み、リンクをたどりません。search は題名・本文・問題を検索し、--scope problems で問題だけに絞れます。local organize は指定したフォルダの中で .sigma の整理（mkdir・rename・move・copy・delete）を行います。source と destination はフォルダからの相対パスで、リンクはたどりません。move と copy は既存の項目を上書きせず、delete は --yes を付けるまで削除しません。--dry-run は変更内容と衝突だけを確認します。local lint は .sigma または指定したディレクトリの .sigma を読み取り専用で検査し、ログインも書き込みも行いません。--input-file で consistencyRules 形式のルールを指定でき、既定のルール要約・例外・各ファイルの識別子と相対パス・問題とブロックの ID・期待値と実際値・変わらない revision・検査を飛ばしたファイルを返します。編集には read の revision を expectedRevision に指定します。typography は本文・見出し・番号・図中文字・表の書体を分け、数式と個別指定は残します。--dry-run --paper で保存前に紙面も検査できます。紙面の preview は切れ（clip）があれば指定の出力を残して終了コード 1 を返します。その他の検査には check --paper を使います。check の issues はエラーです。warnings（通常の文字で書かれた式の候補）や check --paper の missingGlyphs（□のまま残った文字）だけなら終了コードは 0 です。--allow-loss は create・call・image・fit で使い、この CLI が扱えない項目を落としてよいと利用者が確かめたときだけ付けます。",
  create: "local create <file.sigma> [--title 教材名] [--paper-size A3|A4|A5|B4|B5|幅x高さ（mm）] [--template <id|key|name|classroom-thirds|classroom-columns>] [--templates-dir <dir>] または --input-file <source.json>",
  examples: [
    "node sigma.cjs local create a.sigma --title 二次関数",
    "node sigma.cjs local create b.sigma --input-file document.json",
    "node sigma.cjs local create small.sigma --paper-size A5",
    "node sigma.cjs local create custom.sigma --paper-size 182.5x257",
    "node sigma.cjs local create lesson.sigma --paper-size B5 --template classroom-thirds",
    "node sigma.cjs local create answers.sigma --template classroom-columns",
    "node sigma.cjs local create exam.sigma --template todai --title 数学演習",
    "node sigma.cjs local list lessons --recursive",
    'node sigma.cjs local search lessons "二次関数" --recursive --scope problems',
    "node sigma.cjs local lint a.sigma",
    "node sigma.cjs local lint lessons --recursive --input-file rules.json",
    "node sigma.cjs local read a.sigma --full",
    "node sigma.cjs local actions a.sigma shape1 shape2",
    "node sigma.cjs local tools insert_content",
    "node sigma.cjs local tools insert_chemical_structure",
    "node sigma.cjs local call a.sigma search_chemical_structures --input '{\"query\":\"石炭酸\"}'",
    "node sigma.cjs local call a.sigma insert_content --input-file input.json --dry-run",
    "node sigma.cjs local image a.sigma photo.png --revision 123 --input '{\"targetId\":\"p1\",\"w\":160}'",
    "node sigma.cjs local histogram a.sigma --revision 123 --input-file bins.json --dry-run",
    "node sigma.cjs local fit a.sigma --revision 123",
    "node sigma.cjs local typography a.sigma textbook --revision 123",
    "node sigma.cjs local typography a.sigma juku-print --dry-run --paper",
    "node sigma.cjs local typography a.sigma juku-print --revision 123",
    "node sigma.cjs local typography a.sigma tex-print --input '{\"roles\":[\"body\"],\"replace\":\"bundled\"}' --dry-run",
    "node sigma.cjs local check a.sigma --paper",
    "node sigma.cjs local preview a.sigma --png-dir next --compare-dir pages",
    "node sigma.cjs local math-labels a.sigma --dry-run --paper",
    "node sigma.cjs local math-labels a.sigma --input '{\"styles\":{\"vertex\":\"roman\",\"axis\":\"italic\",\"variable\":\"italic\"}}' --dry-run",
    "node sigma.cjs local math-labels a.sigma --input-file labels.json --revision 123",
    "node sigma.cjs local preview a.sigma --review review",
    "node sigma.cjs local preview a.sigma --review review",
    "node sigma.cjs local preview after.sigma --compare-with before.sigma --png-dir diff",
    "node sigma.cjs local preview a.sigma --png-dir mobile --flow-width 360",
    "node sigma.cjs local organize lessons mkdir 数学",
    "node sigma.cjs local organize lessons copy 教材.sigma 数学/教材.sigma --dry-run",
    "node sigma.cjs local organize lessons delete 数学/教材.sigma --yes",
    "node sigma.cjs local preview a.sigma --png-dir student-mobile --flow-width 360 --output-profile student",
    "node sigma.cjs local pdf a.sigma a.pdf",
    "node sigma.cjs local pdf a.sigma student.pdf --output-profile student --no-clobber",
    "node sigma.cjs local preview a.sigma --png-dir pages --output-profile student",
  ],
};

interface Options {
  from?: string;
  parent?: string;
  "operation-id"?: string;
  revision?: string;
  paper?: boolean;
  "flow-width"?: string;
  "compare-dir"?: string;
  "compare-with"?: string;
  input?: string;
  "input-file"?: string;
  title?: string;
  "paper-size"?: string[];
  template?: string[];
  "templates-dir"?: string;
  yes?: boolean;
  "allow-loss"?: boolean;
  "dry-run"?: boolean;
  "draft-out"?: string;
  pdf?: string;
  "no-clobber"?: boolean;
  "png-dir"?: string;
  review?: string;
  recursive?: boolean;
  scope?: string;
}
type Result = { output: unknown; exitCode?: number };
type RunClient = (server: ReturnType<typeof createSigmaDocMcpServer>, verb: string, args: string[], fileId?: string) => Promise<Result>;

const help = "node sigma.cjs help local で使い方を確認してください。";
const reread = "教材を開いたウィンドウを閉じ、local read で最新の revision と本文を読み直してください。";
const allowLoss = "すでに最新なら、error.details.problems に並ぶ項目がすべて無くなってよいか利用者に確かめ、よければ --allow-loss を付けて実行し直してください。";
const issueResult = (issues: unknown[], context: object = {}, nextAction = "data.issues の箇所を確認し、修正後に同じ検査を実行してください。"): Result => ({
  exitCode: 1, output: { ok: false, error: describeFailure(new AgentCliError("DOCUMENT_INVALID",
    "教材に問題があります。", nextAction)), data: { ...context, issueCount: issues.length, issues } },
});

function metadata(file: string, document: SigmaDocument): LocalDocumentMetadata {
  const time = document.updatedAt ?? new Date(0).toISOString();
  // MCP accepts positive safe integers. Include the path to reject inputs prepared for a different copy.
  const key = createHash("sha256").update(file).digest("hex");
  const hash = createHash("sha256").update(key).update(wholeDocumentFingerprint(document)).digest();
  return {
    fileId: `file_${key.slice(0, 32)}`, workspaceId: "local", folderId: null, title: document.metadata.title,
    docId: document.docId, revision: hash.readUIntBE(0, 6) + 1, ...localCreationTime(document.docId), updatedAt: time,
  };
}

function skippedCounts(skipped: LocalSkippedEntry[]) {
  const count = (reason: LocalSkippedEntry["reason"]) => skipped.filter(entry => entry.reason === reason).length;
  return {
    skipped: skipped.length,
    outsideLinks: count("outside-link"),
    links: count("link"),
    unreadable: count("unreadable"),
    unsupported: count("unsupported"),
  };
}

async function scanLocalInput(name: string, recursive: boolean) {
  if (!name?.trim()) throw new AgentCliError("INVALID_INPUT", localHelp.usage, help);
  const resolved = path.resolve(name);
  let info;
  try {
    info = await lstat(resolved);
  } catch {
    throw new AgentCliError("INVALID_INPUT", "指定したディレクトリを読み取れません。", help);
  }
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new AgentCliError("INVALID_INPUT", "通常のディレクトリを指定してください。リンクはたどりません。", help);
  }
  try {
    return await scanLocalDirectory(resolved, { recursive });
  } catch {
    throw new AgentCliError("INVALID_INPUT", "指定したディレクトリを読み取れません。", help);
  }
}

type ConsistencyRules = z.output<typeof consistencyRules>;

async function loadConsistencyRules(inputFile: string | undefined): Promise<ConsistencyRules> {
  if (inputFile === undefined) return consistencyRules.parse({});
  if (!inputFile.trim()) throw new AgentCliError("INVALID_INPUT", "--input-file にルールファイルを指定してください。", help);
  let candidate: unknown;
  try {
    candidate = JSON.parse(await readFile(path.resolve(inputFile), "utf8"));
  } catch {
    throw new AgentCliError("INVALID_INPUT", "ルールファイルを読み込めませんでした。", "JSON ファイルのパスと内容を確認してください。");
  }
  try {
    return consistencyRules.parse(candidate);
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new AgentCliError(
        "INVALID_INPUT",
        `ルールファイルの形式が正しくありません: ${error.issues.map(issue => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ")}`,
        "local lint のルールは consistencyRules の形式で記述してください。",
      );
    }
    throw new AgentCliError("INVALID_INPUT", "ルールファイルを読み込めませんでした。", "JSON ファイルのパスと内容を確認してください。");
  }
}

function consistencyRuleSummary(rules: ConsistencyRules) {
  return {
    terms: rules.terms.length,
    notation: rules.notation.length,
    headingFrames: rules.headingFrames.enabled,
    problemFramePadding: rules.problemFramePadding.enabled,
    mathTypeface: rules.mathTypeface.enabled,
    policyPlacement: rules.policyPlacement.enabled,
    whitespaceReferences: rules.whitespaceReferences,
    ironRuleLinks: rules.ironRuleLinks.enabled,
    solutionEndMarker: rules.endMarker.enabled,
    exceptions: rules.exceptions.length,
  };
}

function countIssuesByRule(issues: ConsistencyIssue[]) {
  const totals: Record<string, number> = {};
  for (const issue of issues) totals[issue.rule] = (totals[issue.rule] ?? 0) + 1;
  return totals;
}

function lintFile(relativePath: string, readPath: string, document: SigmaDocument, rules: ConsistencyRules) {
  const info = metadata(readPath, document);
  const issues: ConsistencyIssue[] = inspectConsistency(document, rules);
  return {
    relativePath,
    readPath,
    ...info,
    file: info,
    revisionBefore: info.revision,
    revisionAfter: info.revision,
    unchanged: true as const,
    issueCount: issues.length,
    issuesByRule: countIssuesByRule(issues),
    issues,
  };
}

function lintLocalScan(scan: LocalDirectoryScan, rules: ConsistencyRules): Result {
  const files = scan.files.map(({ relativePath, readPath, document }) => lintFile(relativePath, readPath, document, rules));
  const issueCount = files.reduce((total, file) => total + file.issueCount, 0);
  const issuesByRule = files.reduce<Record<string, number>>((totals, file) => {
    for (const [rule, count] of Object.entries(file.issuesByRule)) totals[rule] = (totals[rule] ?? 0) + count;
    return totals;
  }, {});
  return {
    output: { ok: true, data: {
      directory: scan.directory,
      recursive: scan.recursive,
      rules,
      ruleSummary: consistencyRuleSummary(rules),
      exceptions: rules.exceptions,
      count: files.length,
      issueCount,
      issuesByRule,
      files,
      counts: {
        files: files.length,
        issues: issueCount,
        filesWithIssues: files.filter(file => file.issueCount > 0).length,
        ...skippedCounts(scan.skipped),
      },
      skipped: scan.skipped,
    } },
  };
}

async function listLocalFiles(name: string, recursive: boolean): Promise<Result> {
  const scan = await scanLocalInput(name, recursive);
  const files = scan.files.map(({ relativePath, readPath, document }) => ({
    relativePath,
    readPath,
    ...metadata(readPath, document),
  }));
  return {
    output: { ok: true, data: {
      directory: scan.directory,
      recursive: scan.recursive,
      count: files.length,
      files,
      counts: { files: files.length, ...skippedCounts(scan.skipped) },
      skipped: scan.skipped,
    } },
  };
}

async function searchLocalFiles(name: string, query: string, recursive: boolean, scope: LibrarySearchScope): Promise<Result> {
  const scan = await scanLocalInput(name, recursive);
  const documents = [];
  for (const file of scan.files) {
    const info = metadata(file.readPath, file.document);
    const result = searchSigmaDocLibrary([{
      fileId: info.fileId, title: info.title, updatedAt: info.updatedAt, document: file.document,
    }], query, { scope, limit: 1 });
    for (const document of result.documents) {
      documents.push({
        ...document,
        relativePath: file.relativePath,
        readPath: file.readPath,
        revision: info.revision,
      });
    }
  }
  documents.sort((a, b) =>
    b.score - a.score ||
    Date.parse(b.updatedAt) - Date.parse(a.updatedAt) ||
    (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0),
  );
  return {
    output: { ok: true, data: {
      directory: scan.directory,
      recursive: scan.recursive,
      query,
      scope,
      count: documents.length,
      totalMatchingDocuments: documents.length,
      truncated: false,
      documents,
      counts: { files: scan.files.length, matched: documents.length, ...skippedCounts(scan.skipped) },
      skipped: scan.skipped,
    } },
  };
}

async function save(file: string, document: SigmaDocument, signal: AbortSignal, previous?: Buffer) {
  try {
    await publishPortableDocument(file, JSON.stringify(document, null, 2) + "\n", previous, false, signal);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof PortableAttributeError) {
      throw new AgentCliError("INVALID_OUTPUT", "元の所有者、アクセス権、拡張属性を引き継げないため、保存を中止しました。", "元のファイルの権限と保存先の属性の対応状況を確認してください。");
    }
    if (error instanceof PortableDocumentConflict) {
      const message = error.message === "busy" ? "アプリまたは別の処理が教材を開いています。"
        : error.message === "linked" ? "通常のファイルを指定してください。リンクは編集できません。" : "読み取った後で教材が変わりました。";
      throw new AgentCliError("LOCAL_CONFLICT", message, error.message === "busy"
        ? reread + " 異常終了後も使用中と表示される場合は、別名の .sigma にコピーして編集し、元の教材は残してください。"
        : reread);
    }
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new AgentCliError("ALREADY_EXISTS", "同名のファイルがあります。", "別のファイル名を指定してください。");
    throw new AgentCliError("INVALID_OUTPUT", "教材を保存できませんでした。", "保存先と書き込み権限を確認してください。");
  }
  return metadata(file, document);
}

function flowPreviewWidth(verb: string, options: Options, profile: PrintOutputProfile) {
  const value = options["flow-width"];
  if (value === undefined) return;
  const width = Number(value);
  const example = "node sigma.cjs local preview a.sigma --flow-width 360 --output-profile " + profile + " --png-dir mobile";
  if (verb !== "preview" || options.pdf !== undefined || options["compare-dir"] !== undefined || !options["png-dir"]) {
    throw new AgentCliError("INVALID_INPUT",
      "--flow-width は local preview の --png-dir 専用です。紙面の --pdf や --compare-dir と一緒には使えません。",
      example + " の形で実行してください。紙面の PDF が必要なら --flow-width を外して --pdf a.pdf を指定してください。");
  }
  if (!Number.isInteger(width) || width < 240 || width > 4096) {
    throw new AgentCliError("INVALID_INPUT", "--flow-width に 240〜4096 の整数を指定してください。", example);
  }
  return width;
}

export async function runLocal([verb, name, detail, ...rest]: string[], options: Options, profile: PrintOutputProfile, runClient: RunClient): Promise<Result> {
  const invalid = () => { throw new AgentCliError("INVALID_INPUT", localHelp.usage, help); };
  let lintRules: ConsistencyRules | undefined;
  if (verb === "lint") {
    if (!name?.trim() || detail !== undefined || rest.length ||
        Object.entries(options).some(([key, value]) => value !== undefined && key !== "recursive" && key !== "input-file")) return invalid();
    const resolved = path.resolve(name);
    let info;
    try {
      info = await lstat(resolved);
    } catch {
      throw new AgentCliError("INVALID_INPUT", "指定したファイルまたはディレクトリを読み取れません。", help);
    }
    if (info.isDirectory()) {
      lintRules = await loadConsistencyRules(options["input-file"]);
      const scan = await scanLocalInput(resolved, options.recursive === true);
      return lintLocalScan(scan, lintRules);
    }
    if (info.isSymbolicLink() || !info.isFile() || !/\.sigma$/i.test(name)) return invalid();
    lintRules = await loadConsistencyRules(options["input-file"]);
  }
  if (verb === "list" || verb === "search") {
    if (rest.length || options["draft-out"] !== undefined || options["dry-run"] === true ||
        options.from !== undefined || options.parent !== undefined || options["operation-id"] !== undefined ||
        options.pdf !== undefined || options["png-dir"] !== undefined || options.revision !== undefined ||
        options.title !== undefined || options["allow-loss"] === true || options.paper === true ||
        options["flow-width"] !== undefined || options["compare-dir"] !== undefined ||
        options.input !== undefined || options["input-file"] !== undefined || options.yes === true ||
        options["templates-dir"] !== undefined ||
        (verb !== "search" && options.scope !== undefined)) return invalid();
    if (verb === "list") {
      if (!name || detail !== undefined) return invalid();
      return listLocalFiles(name, options.recursive === true);
    }
    if (!name || !detail?.trim()) return invalid();
    const scope = options.scope ?? "all";
    if (scope !== "all" && scope !== "problems") {
      throw new AgentCliError("INVALID_INPUT", "--scope には all または problems を指定してください。", help);
    }
    return searchLocalFiles(name, detail, options.recursive === true, scope);
  }
  if (verb === "organize") {
    if (Object.entries(options).some(([key, value]) => value !== undefined && key !== "yes" && key !== "dry-run")) return invalid();
    if (!name || !detail || !rest[0] || rest.length > 2) return invalid();
    const data = await organizeLocal(name, detail, rest[0], rest[1], {
      yes: options.yes,
      "dry-run": options["dry-run"],
    });
    return { output: { ok: true, data } };
  }
  const flowWidth = flowPreviewWidth(verb, options, profile);
  const typography = verb === "typography";
  const mathLabels = verb === "math-labels";
  const planOnly = (typography || mathLabels) && options["dry-run"];
  if ((options.recursive && verb !== "lint") || options.scope !== undefined ||
      (verb !== "actions" && rest.length) || options["draft-out"] !== undefined || (!["call", "histogram"].includes(verb) && !typography && !mathLabels && options["dry-run"]) ||
      options.from !== undefined || options.parent !== undefined || options["operation-id"] !== undefined ||
      (verb !== "preview" && (options.pdf !== undefined || options["png-dir"] !== undefined)) ||
      (!["fit", "image", "typography", "histogram", "math-labels"].includes(verb) && options.revision !== undefined) ||
      (mathLabels && options.input !== undefined && options["input-file"] !== undefined) ||
      ((verb === "image" || typography) && options["input-file"] !== undefined) ||
      (verb !== "create" && (options.title !== undefined || options["paper-size"] || options.template || options["templates-dir"] !== undefined)) ||
      (options["allow-loss"] && !["create", "call", "fit", "image"].includes(verb)) ||
      (verb !== "check" && !planOnly && options.paper) || (verb !== "preview" && options["compare-dir"]) ||
      (!["call", "create", "image", "typography", "histogram", "math-labels"].includes(verb) && options.input !== undefined) ||
      (!["call", "create", "image", "lint", "histogram", "math-labels"].includes(verb) && options["input-file"] !== undefined)) return invalid();
  if (verb === "tools" && !detail) return withLocalServer(runClient, options, verb, name ? [name] : []);
  if (!name || !/\.sigma$/i.test(name) || !["actions", "read", "call", "create", "pdf", "preview", "check", "fit", "image", "lint", "typography", "histogram", "math-labels"].includes(verb)
      || Boolean(detail) !== ["actions", "call", "pdf", "image", "typography"].includes(verb)) return invalid();
  const file = path.resolve(name);
  const create = verb === "create";
  let bytes: Buffer | undefined;
  let candidate: unknown;
  let figureWarning: string | undefined;
  let document: SigmaDocument;
  try {
    if (create) {
      if (options.input !== undefined || (options.title !== undefined && options["input-file"] !== undefined)) return invalid();
      if ((options["paper-size"] || options.template || options["templates-dir"] !== undefined) && options["input-file"] !== undefined) {
        throw new AgentCliError("INVALID_INPUT", "--input-file に --paper-size や --template・--templates-dir は併用できません。", help);
      }
      if ((options["paper-size"]?.length ?? 0) > 1 || (options.template?.length ?? 0) > 1) {
        throw new AgentCliError("INVALID_INPUT", "--paper-size と --template は各1回だけ指定してください。", help);
      }
      const defaultTitle = path.basename(name, path.extname(name));
      candidate = options["input-file"] === undefined
        ? options.template?.[0] !== undefined
          ? await resolveTemplateForLocalCreate(options.template[0], {
            title: options.title,
            defaultTitle,
            paperSize: options["paper-size"]?.[0],
            templatesDir: options["templates-dir"],
          })
          : createLocalDocument(options.title ?? defaultTitle, options["paper-size"]?.[0])
        : JSON.parse(await readFile(options["input-file"], "utf8"));
    } else {
      if (!(await lstat(file)).isFile()) throw new AgentCliError("INVALID_INPUT", "通常の .sigma ファイルを指定してください。", help);
      bytes = await readFile(file);
      candidate = JSON.parse(bytes.toString("utf8"));
    }
    const version = typeof candidate === "object" && candidate !== null ? (candidate as { version?: unknown }).version : undefined;
    if (isNewerSigmaDocVersion(version)) {
      // A later app's material: not broken, and never written back by this CLI.
      throw new AgentCliError("DOCUMENT_UNSUPPORTED", createTranslator("ja", "error")("schemaRecovery.newerVersion", { version }));
    }
    if (hasUnknownFigures(candidate)) {
      figureWarning = createTranslator("ja", "error")("unsupportedFigures");
      if (create || typography || mathLabels || verb === "image" || verb === "fit" || verb === "histogram" || (verb === "call" && isWriteCapableMcpToolName(detail))) {
        return { exitCode: 1, output: { ok: false, error: describeFailure(new AgentCliError(
          "UNSUPPORTED_FIGURES", figureWarning, "この種類の図に対応した版に更新してください。",
        )) } };
      }
      const recovered = recoverSigmaDocument(candidate);
      if (!recovered.ok) return issueResult(recovered.failures ?? [], { warnings: [figureWarning] });
      document = recovered.document;
    } else {
      document = parseSigmaDocument(candidate);
    }
  } catch (error) {
    if (error instanceof z.ZodError) return issueResult(describeSigmaDocumentSchemaFailures(error.issues, candidate));
    if (error instanceof SyntaxError) return issueResult([{ code: "INVALID_JSON", message: error.message }]);
    if (error instanceof AgentCliError) throw error;
    throw new AgentCliError("INVALID_INPUT", "教材を読み込めませんでした。", "ファイル名と読み取り権限を確認してください。");
  }
  if (verb === "actions") {
    const { selectionActions } = await import("./selection-actions");
    const data = selectionActions(document, [detail, ...rest]);
    if (!data) throw new AgentCliError("INVALID_INPUT", "本文の段落・数式・図形・囲み枠の ID を指定してください。", help);
    return { output: { ok: true, data } };
  }
  // Writing back what this CLI could not read would strip the file, and `create --from` could not tell afterwards.
  // The app opens and saves such a material all the same, so the user may choose that here too, knowing what goes.
  let lost: string[] = [];
  const checkLoss = () => {
    if (options["allow-loss"]) lost = lostFields(candidate, document);
    else assertNothingLost(candidate, document, allowLoss);
  };
  const withLoss = (data: object) => !lost.length && !figureWarning ? data : {
    ...data,
    ...(lost.length ? { lostFields: lost } : {}),
    warnings: [
      ..."warnings" in data ? data.warnings as unknown[] : [],
      ...(figureWarning ? [figureWarning] : []),
      ...(lost.length ? ["この CLI が扱えない項目は、書き込むと教材から無くなります。場所は data.lostFields にあります。"] : []),
    ],
  };
  if (create || typography || mathLabels || verb === "fit" || verb === "image" || verb === "histogram") checkLoss();
  if (verb !== "read" && verb !== "lint") checkHistograms(document);
  const info = metadata(file, document);
  if (verb === "lint") {
    if (!lintRules) return invalid();
    const relativePath = path.basename(file);
    const entry = lintFile(relativePath, file, document, lintRules);
    const issues = entry.issues;
    const counts = {
      files: 1,
      issues: issues.length,
      filesWithIssues: issues.length ? 1 : 0,
      ...skippedCounts([]),
    };
    const data = withLoss({
      file: info,
      ...info,
      relativePath,
      readPath: file,
      rules: lintRules,
      ruleSummary: consistencyRuleSummary(lintRules),
      exceptions: lintRules.exceptions,
      count: 1,
      issueCount: issues.length,
      issuesByRule: entry.issuesByRule,
      revisionBefore: info.revision,
      revisionAfter: info.revision,
      unchanged: true,
      issues,
      files: [entry],
      counts,
      skipped: [],
    });
    return { output: { ok: true, data } };
  }
  if (typography || mathLabels || verb === "fit" || verb === "image" || verb === "histogram") {
    if ((!planOnly || options.revision !== undefined) && String(info.revision) !== options.revision) {
      throw new AgentCliError("REVISION_MISMATCH", "--revision に直前の版を指定してください。", reread);
    }
    return interruptible(async signal => {
      if (verb === "histogram" && (options.input === undefined) === (options["input-file"] === undefined)) return invalid();
      const chart = verb === "histogram" ? editHistogram(document, options.input ?? await readFile(options["input-file"]!, "utf8")
        .catch(() => { throw new AgentCliError("INVALID_INPUT", "ヒストグラムの入力ファイルを読み込めませんでした。"); })) : undefined;
      const input = mathLabels && options["input-file"] !== undefined
        ? await readFile(options["input-file"], "utf8").catch(() => {
            throw new AgentCliError("INVALID_INPUT", "ラベルの設定を読み込めませんでした。", "--input-file のファイル名と読み取り権限を確認してください。");
          }) : options.input;
      const plan = typography ? planTypography(document, detail, options.input) : undefined;
      const labels = mathLabels ? planMathLabels(document, input) : undefined;
      const next = plan?.document ?? labels?.document ?? chart?.document ?? (verb === "image" ? await insertImage(document, detail, options.input) : await fitDocument(document));
      signal.throwIfAborted();
      const checked = parseSigmaDocument(next);
      checkHistograms(checked);
      const { issues } = getWriteIssues(checked, [document]);
      if (issues.length) return issueResult(issues);
      const report = plan ? { typography: plan.typography } : labels ? { mathLabels: labels.mathLabels } : chart ? { histogram: chart.histogram } : {};
      if (options["dry-run"] && chart) {
        // A new graph receives a real ID only on commit.
        const { mode, bars } = chart.histogram;
        return { output: { ok: true, data: { file: info, changed: false, dryRun: true, histogram: { mode, bars } } } };
      }
      const changed = metadata(file, checked).revision !== info.revision;
      if (planOnly) {
        const inspection = options.paper ? await inspectDocument(checked, profile) : undefined;
        const data = { file: info, ...(mathLabels ? { dryRun: true } : {}), changed: false, wouldChange: changed, ...report, ...inspection };
        if (inspection?.issues.length) return issueResult(inspection.issues, data);
        return { output: { ok: true, data } };
      }
      if (!changed) return { output: { ok: true, data: { file: info, changed: false, ...report } } };
      const saved = await save(file, { ...checked, updatedAt: new Date().toISOString() }, signal, bytes);
      return { output: { ok: true, data: withLoss({ file: saved, changed: true, ...report }) } };
    });
  }
  if (verb === "check" && options.paper) {
    const result = await inspectDocument(document, profile);
    const data = withLoss({ file: info, ...result });
    const tableIds = new Set(document.pageLayout?.overlay?.overlaySnapshot?.shapes
      .filter(shape => shape.type === "tableShape").map(shape => shape.id));
    const action = result.issues.some(issue => issue.code === "overlap")
      ? `data.issues の id と otherId を確認してください。図表と本文が重なるときは、固定先の段落に edit_text で下余白 spaceAfterPx を設けてください。additionalSpacePx は足す量の目安です。local fit <file.sigma> --revision ${info.revision} で位置を合わせてください。編集後は新しい revision を使います。`
      : result.issues.some(issue => issue.code === "clip" && issue.id && tableIds.has(issue.id))
      ? "local preview で表の位置とセル内の数式を確認してください。行見出しや式が切れる場合は update_table で列幅・行の高さ・文字サイズを調整してください。"
      : result.issues.some(issue => issue.code === "blank")
      ? "local read <file.sigma> --full で該当 ID の本文を確認してください。空の囲み枠のタイトルには文字を入れるか、frame.titleVisible を false にしてください。空段落で図の場所を取るときは図の targetId にその段落の ID を指定してください。"
      : result.issues.some(issue => issue.code === "orphan-heading")
      ? "local preview で見出しと続く本文の位置を確認してください。見出しだけが段末・ページ末に残った場合は、改段・改ページを見出しの前に移すなどして本文と同じ段に収め、local check --paper を再実行してください。"
      : undefined;
    return result.issues.length ? issueResult(result.issues, data, action) : { output: { ok: true, data } };
  }
  if (create || verb === "check") {
    if (create && options["input-file"] === undefined) document = stampNewLocalDocument(document);
    const issues = getDocumentIssues(document);
    const warnings = create ? {} : { warnings: formulaWarnings(document) };
    if (issues.length) return issueResult(issues, withLoss(warnings));
    const saved = create ? await interruptible(signal => save(file, document, signal)).catch((error: unknown) => {
      if (!(error instanceof AgentCliError && error.code === "INTERRUPTED")) throw error;
      throw new AgentCliError("INTERRUPTED", `作成を中断しました。${file} に作成途中のファイルが残っていることがあります。開いて内容を確かめてから、不要な場合だけ削除してください。`,
        "保存先のファイルを開いて内容を確認してください。別の教材なら残し、別のファイル名で作成してください。");
    }) : info;
    return { output: { ok: true, data: withLoss({ file: saved, issues, ...warnings }) } };
  }
  if (verb === "pdf" || verb === "preview") {
    const pdfPath = verb === "pdf" ? detail : options.pdf;
    const pngDir = options["png-dir"];
    if (options.review !== undefined) {
      const round = await nextReviewRound(options.review, info.docId, info.title);
      const start = performance.now();
      const { inspection, ...result } = await renderDocumentPreview({
        inspect: true, timings: true, locale: "ja", profile, load: async () => localMaterial(document),
        review: { directory: round.directory, baseline: reviewBaseline(round, info.revision) },
      });
      if (!inspection) throw new AgentCliError("PDF_LAYOUT_FAILED", "紙面を測定できませんでした。");
      await saveReviewRound(round, document, info.revision, info.title);
      const issues = previewClips(document, profile, inspection);
      const data = withLoss({ file: info, outputProfile: profile, round: round.round, ...(round.previous ? { previousRound: round.previous.round } : {}),
        ...result, elapsedMs: Math.round(performance.now() - start) });
      return issues.length ? issueResult(issues, data, "切れている図や文字を直し、同じ --review をもう一度実行してください。") : { output: { ok: true, data } };
    }
    if (!pdfPath && !pngDir) return invalid();
    const compareDir = options["compare-dir"];
    if (compareDir && !pngDir) return invalid();
    const start = performance.now();
    const compareWith = options["compare-with"] ? await readBaseline(options["compare-with"], info.revision) : undefined;
    const inspect = verb === "preview" && flowWidth === undefined;
    const { inspection, ...result } = await renderDocumentPreview({
      inspect, timings: true, pdfPath, noClobber: options["no-clobber"], pngDir, locale: "ja", profile, compareDir, compareWith, flowWidth, load: async () => localMaterial(document),
    });
    const data = withLoss({ file: info, outputProfile: profile, ...result, flowWidth, elapsedMs: Math.round(performance.now() - start) });
    if (inspect) {
      if (!inspection) throw new AgentCliError("PDF_LAYOUT_FAILED", "紙面を測定できませんでした。");
      const issues = previewClips(document, profile, inspection);
      if (issues.length) return issueResult(issues, data,
        "指定の出力は確認用に保存しました。data.issues のページと ID を確認し、修正後に同じ出力プロファイルで local check --paper と local preview を実行してください。");
      return { output: { ok: true, data: { ...data, issues } } };
    }
    if (inspection?.issues.length) return issueResult(inspection.issues, data);
    return { output: { ok: true, data } };
  }
  const response = await withLocalServer(runClient, options, verb, [detail ?? info.fileId], { file, info, document, bytes: bytes!, checkLoss });
  const output = response.output as { ok?: boolean; data?: object };
  return (lost.length || figureWarning) && output.ok && output.data ? { ...response, output: { ...output, data: withLoss(output.data) } } : response;
}

async function readBaseline(name: string, afterRevision: number) {
  const file = path.resolve(name);
  try {
    if (!(await lstat(file)).isFile()) throw new Error("not a file");
    const document = parseSigmaDocument(JSON.parse(await readFile(file, "utf8")));
    return { document, revision: metadata(file, document).revision, afterRevision };
  } catch {
    throw new AgentCliError("INVALID_INPUT", "比較の基準版を読み込めませんでした。", "--compare-with に指定した .sigma を local check で確認してください。");
  }
}

async function withLocalServer(runClient: RunClient, options: Options, verb: string, args: string[],
  snapshot?: { file: string; info: LocalDocumentMetadata; document: SigmaDocument; bytes: Buffer; checkLoss(): void }): Promise<Result> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "sigma-local-"));
  const env: Record<string, string | undefined> = {
    ...buildSigmaStudioMcpContextEnv({ userDataDir: directory, provider: "external", uiLocale: "ja", renderBridgeFile: "", runContextFile: "" }),
    SIGMA_STUDIO_DATA_DIR: undefined, [SIGMA_STUDIO_EXTERNAL_AGENT_ENV]: undefined,
  };
  const before = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  function assign(values: typeof env) {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  try {
    assign(env);
    const store = new LocalSigmaDocStore(directory);
    const files = snapshot ? [snapshot.info] : [];
    const current = (id: string) => {
      if (!snapshot || id !== snapshot.info.fileId) throw new AgentCliError("NOT_FOUND", "fileId が指定した教材と一致しません。", reread);
      return snapshot;
    };
    store.setLibraryAuthority({
      listFiles: async () => files,
      getWorkspaceOverview: async () => ({ state: "ready", overview: {
        activeWorkspaceId: "local", folders: [], files,
        workspaces: [{ id: "local", name: "手元の教材", createdAt: files[0]?.createdAt ?? "", updatedAt: files[0]?.updatedAt ?? "" }],
      } }),
    });
    store.setDocumentAuthority({
      read: async id => current(id).document,
      readWithMetadata: async id => ({ file: current(id).info, document: current(id).document }),
      save: async () => ({ ok: false, error: "LOCAL_DRAFT_REQUIRED" }),
    });
    // This server handles exactly one local command. MCP returns a draft in both cases.
    let saving = false;
    const server = createSigmaDocMcpServer({
      store, warmProposalIndex: false,
      savedDraftRenderer: () => saving ? renderSvgPng : undefined,
      confirmDestructiveTools: () => options.yes === true || options["dry-run"] === true,
      exportPdf: async ({ fileId, outputPath }) => {
        const { document, info } = current(fileId);
        const result = await exportPdf({ output: outputPath, noClobber: options["no-clobber"], locale: "ja", load: async () => localMaterial(document) });
        return withToolErrorHandling(async () => ({ ok: true, message: "PDF を書き出しました。", fileId, revision: info.revision, outputProfile: "teacher", ...result }));
      },
      tools: {
        isToolAvailable: name => isPublicDocumentTool(name, true),
        runTool: async (name, input, execute) => {
          try {
            if (typeof input.fileId === "string") current(input.fileId);
            if (!isWriteCapableMcpToolName(name)) return await execute();
            const { file, info, document, bytes, checkLoss } = current(String(input.fileId));
            if (input.expectedRevision !== info.revision) throw new AgentCliError("REVISION_MISMATCH", "教材の revision が一致しません。", reread);
            checkLoss();
            return await interruptible(async signal => {
              saving = input.writeMode !== "dryRun";
              const result = await execute({ ...input, runId: undefined, writeMode: "dryRun" });
              signal.throwIfAborted();
              if (result.isError || (!saving && !hasHistograms(document))) return result;
              if (saving && name === "organize_blocks" && (input.edit as { action?: string })?.action === "delete" && !options.yes) {
                throw new AgentCliError("INVALID_INPUT", "本文の削除には利用者の許可と --yes が必要です。", "許可を確認して --yes を付けてください。");
              }
              const data = result.structuredContent?.data as { draft?: unknown; documentSummary?: { changedIds?: string[] }; verification?: { preview3d?: { warnings: string[] } } };
              const draft = AiEditSessionDraftSchema.parse(data.draft);
              const next = parseSigmaDocument({ ...pruneUnusedDocumentOverlayAssets(applyCliDraftToDocument(document, draft)), updatedAt: new Date().toISOString() });
              reconcileHistograms(document, next);
              if (!saving) return result;
              const { issues } = getWriteIssues(next, [document]);
              if (issues.length) throw new AgentCliError("DOCUMENT_INVALID", issues.join("\n"), "入力を直し、--dry-run で確かめてください。");
              const saved = await save(file, next, signal, bytes);
              return withToolErrorHandling(async () => ({
                ok: true, message: ["教材を保存しました。", readFormattingNote(result)].filter(Boolean).join(" "), file: saved, revision: saved.revision, changedIds: data.documentSummary?.changedIds,
                ...(data.verification?.preview3d?.warnings.length ? { warnings: data.verification.preview3d.warnings } : {}),
              }));
            });
          } catch (error) {
            if (error instanceof AgentCliError) return toolFailure(describeFailure(error));
            return withToolErrorHandling(async () => { throw error; });
          }
        },
      },
    });
    const response = await runClient(server, verb, args, snapshot?.info.fileId);
    if (verb === "call" && response.exitCode && response.output && typeof response.output === "object" &&
        !("error" in response.output) && "content" in response.output && Array.isArray(response.output.content)) {
      // The MCP SDK rejects malformed arguments before the tool's error handler can run.
      const reason = response.output.content.find(item => item?.type === "text")?.text;
      const schema = typeof reason === "string" && reason.includes("-32602");
      const action = args[0] === "insert_graph" && schema
        ? "local tools insert_graph で入力を確認してください。curves の各要素には id と expr が必要です。"
        : `local tools ${args[0]} でツール名と入力を確認してください。`;
      Object.assign(response.output, { error: describeFailure(new AgentCliError(schema ? "INVALID_INPUT" : "TOOL_FAILED",
        typeof reason === "string" ? reason : "ツールを実行できませんでした。", action)) });
    }
    if (verb === "call" && args[0] === "edit_problem" && response.exitCode) {
      const { error } = response.output as { error?: { message?: string; nextAction?: string } };
      if (error?.message?.includes("boxBlock")) {
        error.nextAction = "解答の囲み枠は edit_problem の solution に styleId と blocks を指定します。ほかの問題エリアの帯は heading、本文の囲み枠は insert_content を使ってください。";
      }
    }
    if (verb === "tools" && response.output && typeof response.output === "object") {
      const output = response.output as { tool?: { description?: string; inputSchema?: { required?: string[]; properties?: Record<string, { description?: string }> } } };
      if (output.tool?.description) output.tool.description = output.tool.description.replace(PROPOSAL_GUIDANCE, "").trim();
      const schema = output.tool?.inputSchema;
      if (schema?.required) schema.required = schema.required.filter(key => key !== "fileId");
      const fields = schema?.properties;
      if (fields?.fileId) fields.fileId.description = "省略すると指定した .sigma の ID を使います。";
      if (fields?.writeMode) fields.writeMode.description = "既定は検証後に .sigma へ保存します。dryRun は保存しません。";
      if (fields?.runId) fields.runId.description = "手元のファイルでは指定不要です。";
      if (fields?.targetId && ["insert_table", "insert_graph", "insert_graph3d", "insert_svg_image", "insert_chemical_structure", "insert_apparatus"].includes(args[0])) {
        fields.targetId.description = "本文に置くときは、図表用の下余白 spaceAfterPx を設けた段落の ID を指定します。area、x、y を省いて挿入し、local fit で位置を合わせます。" + (fields.targetId.description ?? "");
      }
      if (!response.exitCode) Object.assign(output, { nextAction: "local call <file.sigma> <tool> --input-file input.json で実行します。fileId は省略できます。編集は local read の revision を expectedRevision に指定し、--dry-run で確かめてください。" });
    }
    return response;
  } finally {
    assign(before);
    await rm(directory, { recursive: true, force: true });
  }
}
