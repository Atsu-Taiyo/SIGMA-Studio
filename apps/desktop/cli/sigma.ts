import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { AiEditSessionDraftSchema } from "@/lib/ai/sigma-doc-edit-schema";
import { setAppLocale } from "@/lib/i18n";
import { isWriteCapableMcpToolName } from "../electron/ai-edit-shared";
import { resolveDesktopPromptLocale } from "../electron/desktop-settings";
import { buildSigmaStudioMcpContextEnv, SIGMA_STUDIO_EXTERNAL_AGENT_ENV } from "../electron/sigma-studio-mcp-launch";
import { createSigmaDocMcpServer } from "../mcp/sigma-doc-mcp-server-core";
import desktopPackage from "../package.json";
import {
  AgentCliError,
  AgentClient,
  checkServer,
  loadAgentToken,
  readAgentTokenFromStdin,
  saveAgentToken,
  type AgentSecretRedactor,
} from "./agent-client";
import { runBatchAction } from "./batch-apply";
import { planBatch } from "./batch-plan";
import { runCatalogAction } from "./catalog-actions";
import { installChromium } from "./chromium";
import { applyCliDraftToDocument, loadCliDraftFile, saveCliDraftFile, SIGMA_CLI_DRAFT_FORMAT } from "./draft";
import { endProcessAfterInterruptedRuns } from "./interruption";
import { localHelp, runLocal } from "./local";
import { reviewNotebook } from "./notebook-review";
import { assertCreationAllowed, createShared, registerCreationTools } from "./create-shared";
import { registerRecoveryTools } from "./recovery-tools";
import { renderDocumentPreview, type PrintOutputProfile } from "./pdf-export";
import { previewClips } from "./local-layout";
import { nextReviewRound, reviewBaseline, saveReviewRound } from "./review";
import { buildPrintInspection, parseOverlapPair, readToolDocumentTarget, type PrintInspection } from "./print-inspection";
import {
  isKnownPreflightProfile,
  looksLikeStateDirectory,
  PREFLIGHT_PROFILES,
  runDoctor,
  runPreflight,
} from "./preflight";
import { AccountCommandError, runAccountDelete } from "./account";
import { describeFailure } from "./server-failure";
import { SharedLibrary } from "./shared-library";
import { listSharedFolder, searchShared } from "./shared-search";
import { checkSharedPdfRevision } from "./shared-pdf-revision";
import { sharedPdfExport, sharedTools } from "./shared-tools";
import { exportAllSkills, exportNamedSkill, exportSkill, listBundledSkills, readBundledSkill, readSkill } from "./skill";
import { runTemplateCommand, templateHelp } from "./templates";

const BATCH_SYNTAX = "batch plan <input.json> <dir> | batch apply|resume|undo|status <manifest.json> [--document <fileId>] [--yes]";

const NOTEBOOK_REVIEW = "notebook-review <base.sigma> <current.sigma> <fileId|returned.sigma> <new.sigma>";
const commands = [
  "create <title> [--parent <nodeId>] [--from <file.sigma>] [--operation-id <uuid>]",
  "create-folder <title> --parent <nodeId> [--operation-id <uuid>]",
  "organize <rename|move|copy|delete> <nodeId> [--name <name>] [--parent <nodeId>] [--dry-run] [--yes --plan <planId> --operation-id <uuid>]",
  "create-workspace <name> [--organization <id>] [--dry-run] [--yes --plan <planId> --operation-id <uuid>]",
  "batch plan <input.json> <dir>",
  "batch apply|resume|undo|status <manifest.json> [--document <fileId>] [--yes]",
  localHelp.usage,
  "local histogram <file.sigma> --revision <revision> (--input <json> | --input-file <bins.json>) [--dry-run]",
  "doctor [--chromium-only] [--verify-chromium]",
  "setup-chromium [--with-deps | --without-deps] [--force] [--dry-run] [--verify]",
  "preflight [--profile <name> | --task-profile <name>] [--document <fileId>] [--json] [--non-interactive] [--skill-dir <dir>] [--skills-read <ids>] [--require-skill <ids>] [--strict-skills-read] [--require-write] [--offline]",
  "skill list",
  "skill show <id> [--json]",
  "skill print",
  "skill export <directory> [--skill <id> | --all]",
  templateHelp.usage,
  "login < token-from-stdin",
  "account delete [--yes] [--delete-shared-materials] [--cancel-subscription]",
  "check-server",
  "status",
  "list [--workspace <id>] [--folder <id> [--recursive]]",
  "search <query> [--workspace <id>] [--folder <id>] [--recursive] [--scope all|problems] [--limit <n>] [--cursor <nextCursor>] [--exclude-file-id <fileId>] [--progress]",
  "read <fileId> [--full]",
  "tools [name]",
  "call <tool> [--input <json> | --input-file <path>] [--dry-run] [--draft-out <file>] [--yes] [--inspect] [--ignore-overlap <id1,id2>]",
  "operations [id]",
  "resume <id> --yes",
  "preview <draft.json|fileId> [--review <dir>] [--pdf <output.pdf>] [--png-dir <dir>] [--output-profile teacher|student|answerBook] [--no-clobber | --overwrite] [--allow-stale] [--inspect] [--ignore-overlap <id1,id2>] [--confirm-revision <confirmation>]",
  "pdf <fileId> <output.pdf> [--output-profile teacher|student|answerBook] [--no-clobber | --overwrite] [--confirm-revision <confirmation>]",
  "mcp [--yes]",
  NOTEBOOK_REVIEW,
];

interface CommandHelpEntry {
  usage: string;
  summary: string;
  examples: string[];
}

const COMMAND_HELP: Readonly<Record<string, CommandHelpEntry>> = {
  "notebook-review": {
    usage: NOTEBOOK_REVIEW,
    summary: "共有した時点のコピー・現在のノート・dotsなどの編集結果を照合し、新しい確認用ファイルに保存します。元ファイルは変更しません。",
    examples: ["node sigma.cjs notebook-review base.sigma current.sigma <fileId> review.sigma",
      "node sigma.cjs notebook-review base.sigma current.sigma returned.sigma review.sigma"],
  },
  create: {
    usage: commands[0],
    summary: "新規作成を許可したトークンで共有教材を作ります。同じ引数で再開できます。同名の別の教材には新しい --operation-id を指定してください。",
    examples: ["node sigma.cjs create 二次関数", "node sigma.cjs create 二次関数 --parent <nodeId> --from lesson.sigma"],
  },
  "create-folder": {
    usage: commands[1], summary: "共有フォルダかワークスペースの中にフォルダを作ります。",
    examples: ["node sigma.cjs create-folder 数学 --parent <nodeId>"],
  },
  organize: {
    usage: "node sigma.cjs organize <rename|move|copy|delete> <nodeId> [--name <name>] [--parent <nodeId>] [--dry-run] [--yes --plan <planId> --operation-id <uuid>]",
    summary: "共有ライブラリのフォルダや教材の名前を変え、移動・複製・削除します。rename は --name、move は --parent、copy は --parent または --name が必要です。既定は計画のプレビューで、--yes で --plan と --operation-id を指定したときだけ反映します。対応サーバーが必要で、機能が有効になる前は使えません。",
    examples: [
      "node sigma.cjs organize rename <nodeId> --name 新しい名前 --dry-run",
      "node sigma.cjs organize move <nodeId> --parent <parentId> --dry-run",
      "node sigma.cjs organize copy <nodeId> --parent <parentId> --name 控え",
      "node sigma.cjs organize delete <nodeId> --dry-run",
      "node sigma.cjs organize delete <nodeId> --yes --plan <planId> --operation-id <uuid>",
    ],
  },
  "create-workspace": {
    usage: "node sigma.cjs create-workspace <name> [--organization <id>] [--dry-run] [--yes --plan <planId> --operation-id <uuid>]",
    summary: "共有ライブラリに新しいワークスペースを作ります。名前は位置引数で指定します。既定は計画のプレビューで、--yes で --plan と --operation-id を指定したときだけ反映します。対応サーバーが必要で、機能が有効になる前は使えません。",
    examples: [
      "node sigma.cjs create-workspace 数学 --dry-run",
      "node sigma.cjs create-workspace 数学 --organization <organizationId> --dry-run",
      "node sigma.cjs create-workspace 数学 --yes --plan <planId> --operation-id <uuid>",
    ],
  },
  batch: {
    usage: `node sigma.cjs ${BATCH_SYNTAX}`,
    summary: "共有教材の一括変更を計画し、計画ファイルの単位で反映・再開・取り消し・状態確認を行います。batch plan は共有教材を変更せず、入力 JSON から計画・下書き・計画ファイルを指定ディレクトリに作ります。batch status は読み取り専用です。反映前に data.targets・data.diff と各 draftFile の preview 結果を利用者に示して承認を得てから --yes を付け、--document <fileId> で1教材だけを対象にできます。batch apply・resume・undo と batch status は対応サーバーが必要で、apply・resume・undo は --yes を付けたときだけ書き込みます（--dry-run は使えません）。未対応のサーバーでは BATCH_UNSUPPORTED で止まり、書き込みません。一部失敗時は終了コード 1 で data.results に教材ごとの state と error を返すので、反映有無が不明なものは再送せず batch status で確認してください。計画ファイルと下書きには教材の内容が入るため、適切に保護してください。 図中文字の既存数式だけを変えるには、対象ID・元のTeX・版を指定してedit_overlay_mathを使い、同じ教材の計画に他の操作を混ぜないでください。update_shapeのtexは図中文字全体の置き換えです。",
    examples: [
      "node sigma.cjs batch plan batch-input.json ./batch-plan",
      "node sigma.cjs preview ./batch-plan/draft-<operationId>.json --pdf preview.pdf --png-dir ./pages",
      "node sigma.cjs batch status ./batch-plan/plan-<planId>.json",
      "node sigma.cjs batch apply ./batch-plan/plan-<planId>.json --yes",
      "node sigma.cjs batch apply ./batch-plan/plan-<planId>.json --document <fileId> --yes",
    ],
  },
  local: localHelp,
  template: templateHelp,
  doctor: {
    usage: "node sigma.cjs doctor [--chromium-only] [--verify-chromium]",
    summary: "Node.js 24、Chromium、PDF 表示部品、同梱フォント、同梱スキル、認証設定の有無をローカルで確認します。",
    examples: ["node sigma.cjs doctor", "node sigma.cjs doctor --chromium-only", "node sigma.cjs doctor --verify-chromium"],
  },
  "setup-chromium": {
    usage: "node sigma.cjs setup-chromium [--with-deps | --without-deps] [--force] [--dry-run] [--verify]",
    summary: "PDF 書き出しに使う Playwright の Chromium ヘッドレスシェルを導入・確認します。Linux では root 実行時または --with-deps 明示時のみ OS ライブラリも導入し、非 root の既定では sudo を使いません。配置済みの Chromium が起動できないときは、--with-deps 明示時のみ OS ライブラリを入れて起動を確かめ直します（進捗ログは stderr、結果は stdout に JSON）。",
    examples: [
      "node sigma.cjs setup-chromium",
      "node sigma.cjs setup-chromium --with-deps",
      "node sigma.cjs setup-chromium --dry-run",
    ],
  },
  preflight: {
    usage: "node sigma.cjs preflight [--profile <name> | --task-profile <name>] [--document <fileId>] [--json] [--non-interactive] [--skill-dir <dir>] [--skills-read <ids>] [--require-skill <ids>] [--strict-skills-read] [--require-write] [--offline]",
    summary: `書き込み前にスキル・権限・PDF レンダラー・同梱日本語フォント・保存先の空き容量を非対話で構造化確認します。--document <fileId> を指定するとその教材の編集可否まで確認し、未指定時はトークンの権限（writeCheckScope: "token_only"）のみ確認します。プロファイル: ${Object.keys(PREFLIGHT_PROFILES).join(", ")}。--offline --json でも checks.storage を確認でき、cleanupCandidates は既知の再生成可能なキャッシュだけの手動整理候補（cleanupCandidate: true）、それ以外は protected: true / protectedBytes の保護対象で、自動削除は行いません。書き込みが ENOSPC・EDQUOT で失敗すると STORAGE_FULL（error.details.errno）を返します。error.details.remoteOutcome が not-attempted / not-applied なら空き容量を確保して再実行し、unknown なら再実行せず operations [id] で共有側の状態を確認して、未反映と確定したときだけ resume <id> --yes で再開してください。`,
    examples: [
      "node sigma.cjs preflight --profile juku-math --document <fileId> --json --non-interactive",
      "node sigma.cjs preflight --profile juku-math --json --non-interactive",
      "node sigma.cjs preflight --task-profile math --offline --json --non-interactive",
    ],
  },
  skill: {
    usage: "node sigma.cjs skill <list | show <id> [--json] | print | export <directory> [--skill <id> | --all]>",
    summary: "CLI 同梱の公式スキル一覧・本文表示・書き出しを行います。トークン不要でオフライン実行できます。",
    examples: [
      "node sigma.cjs skill list",
      "node sigma.cjs skill show sigma-table-editing",
      "node sigma.cjs skill show sigma-hs-math-answers --json",
      "node sigma.cjs skill export ./skills --all",
    ],
  },
  login: {
    usage: "node sigma.cjs login < token-from-stdin",
    summary: "標準入力からエージェント用トークンを受け取り、接続確認のうえ所有者専用の権限で保存します。",
    examples: ["printf '%s' \"$SIGMA_AGENT_TOKEN\" | node sigma.cjs login"],
  },
  account: {
    usage: "node sigma.cjs account delete [--yes] [--delete-shared-materials] [--cancel-subscription]",
    summary: "アプリのアカウントメニューの「アカウントを削除」と同じ操作です。エージェント用トークンでは使えず、毎回ブラウザで Google にサインインします（サインインは保存しません）。--yes がなければ、削除されるもの・残るもの・ほかの人がいる共有教材・支払い中の購読を表示するだけで、何も削除しません。ほかの人がいる共有教材があるときは --delete-shared-materials、支払い中の購読があるときは --cancel-subscription も必要です。購読はすぐに解約し、返金しません。この端末の中だけにある教材は消えません。途中で止まったときは、同じコマンドをもう一度実行すると続きから終わります。",
    examples: [
      "node sigma.cjs account delete",
      "node sigma.cjs account delete --yes",
      "node sigma.cjs account delete --yes --delete-shared-materials --cancel-subscription",
    ],
  },
  "check-server": {
    usage: "node sigma.cjs check-server",
    summary: "この CLI と接続先サーバーに互換があるかを、公開の /health と /contract を読むだけで確かめます。トークンは不要で、送りません。",
    examples: ["node sigma.cjs check-server"],
  },
  status: {
    usage: "node sigma.cjs status",
    summary: "接続先サーバー、トークンのラベル・権限・共有範囲・有効期限・サーバー revision を確認します。",
    examples: ["node sigma.cjs status"],
  },
  list: {
    usage: "node sigma.cjs list [--workspace <id>] [--folder <id> [--recursive]]",
    summary: "トークンの共有範囲にあるワークスペース・フォルダ・教材を一覧します。--folder で直下の教材、--recursive を足すと配下の教材も表示します。",
    examples: ["node sigma.cjs list", "node sigma.cjs list --folder <folderId> --recursive"],
  },
  search: {
    usage: "node sigma.cjs search <query> [--workspace <id>] [--folder <folderId>] [--recursive] [--scope all|problems] [--limit <1-20>] [--cursor <nextCursor>] [--exclude-file-id <fileId>] [--progress]",
    summary: "共有教材の題名・本文を横断検索します。既定は全体、--scope problems で問題だけ、--folder でフォルダ直下、--recursive でサブフォルダも対象にします（--recursive は --folder と一緒に使います）。--limit は 1〜20（既定 8）、--exclude-file-id で指定教材を除外します。結果が多いときは data.nextCursor を --cursor に渡して続きを検索します。--progress は進捗を stderr にだけ書き出します。",
    examples: [
      'node sigma.cjs search "二次関数"',
      'node sigma.cjs search "頂点" --scope problems --folder <folderId> --recursive',
      'node sigma.cjs search "二次関数" --limit 20 --cursor <nextCursor> --progress',
    ],
  },
  read: {
    usage: "node sigma.cjs read <fileId> [--full]",
    summary: "共有教材の最新 revision と概要（--full で完全な SigmaDoc JSON）を読みます。",
    examples: ["node sigma.cjs read <fileId>", "node sigma.cjs read <fileId> --full"],
  },
  tools: {
    usage: "node sigma.cjs tools [name]",
    summary: "利用できる MCP ツールの一覧、または指定ツールの説明と inputSchema を返します。",
    examples: ["node sigma.cjs tools", "node sigma.cjs tools insert_table"],
  },
  call: {
    usage: "node sigma.cjs call <tool> [--input <json> | --input-file <path>] [--dry-run] [--draft-out <file>] [--yes] [--inspect] [--ignore-overlap <id1,id2>]",
    summary: "MCP ツールを実行します。--dry-run --draft-out <file> で共有先に書き込まずプレビュー用下書きを保存できます。共有教材の get_document_outline / get_edit_context では --inspect で実測の印刷検査を追加できます（この2つの読み取り専用ツールだけで、他では拒否します）。",
    examples: [
      "node sigma.cjs call get_document_outline --input '{\"fileId\":\"...\"}'",
      "node sigma.cjs call get_document_outline --input '{\"fileId\":\"...\"}' --inspect",
      "node sigma.cjs call get_edit_context --input '{\"fileId\":\"...\",\"runId\":\"...\"}' --inspect --ignore-overlap shape_a,shape_b",
      "node sigma.cjs call insert_table --input-file table.json --dry-run --draft-out draft.json",
    ],
  },
  operations: {
    usage: "node sigma.cjs operations [id]",
    summary: "保存された共有教材の編集操作の状態と再開手順を一覧、または操作IDで表示します。リクエスト本文は表示しません。",
    examples: ["node sigma.cjs operations", "node sigma.cjs operations <operationId>"],
  },
  resume: {
    usage: "node sigma.cjs resume <id> --yes",
    summary: "未反映と確認済みの編集操作を、元の教材の同じ epoch・revision のときだけ明示的に再開します。反映有無が不明・競合の操作は再送しません。",
    examples: ["node sigma.cjs operations <operationId>", "node sigma.cjs resume <operationId> --yes"],
  },
  preview: {
    usage: "node sigma.cjs preview <draft.json|fileId> [--review <dir>] [--pdf <output.pdf>] [--png-dir <dir>] [--output-profile teacher|student|answerBook] [--no-clobber | --overwrite] [--allow-stale] [--inspect] [--ignore-overlap <id1,id2>] [--confirm-revision <confirmation>]",
    summary: "call --dry-run --draft-out で保存した下書きを、共有先へ書き込まず SIGMA の実レンダラーで PDF / ページ PNG に出力します。--review <dir> は下書きの代わりに共有教材の fileId も受け取り、実行するたびに前の回との違いとデザインの検査を返します。--inspect は出力先なしで単独実行でき、ページ基準 CSS px の実測矩形・段組・図形のアンカー・検査結果を返します。--ignore-overlap は承認済みの1組だけ重なり指摘から除外します。見た目は必ず目視で確認してください。PDF の版確認は --allow-stale では省けません。SIGINT・SIGTERM で止めると、その実行の出力を片付けて INTERRUPTED（終了コード 130・143）で終わり、同じコマンドで実行し直せます。",
    examples: [
      "node sigma.cjs preview <fileId> --review ./review",
      "node sigma.cjs preview draft.json --review ./review",
      "node sigma.cjs preview draft.json --compare-with base --png-dir ./diff",
      "node sigma.cjs preview draft.json --pdf preview.pdf --png-dir ./pages",
      "node sigma.cjs preview draft.json --inspect",
      "node sigma.cjs preview draft.json --inspect --ignore-overlap shape_a,shape_b",
    ],
  },
  pdf: {
    usage: "node sigma.cjs pdf <fileId> <output.pdf> [--output-profile teacher|student|answerBook] [--no-clobber | --overwrite] [--confirm-revision <confirmation>]",
    summary: "共有教材をアプリの「出力する」の PDF と同じ紙面で PDF ファイルへ書き出します。--no-clobber は同名のファイルを保護します。既定は上書きです。別アカウントの変更や履歴不明で停止したら、利用者が確認した版だけ error.details.confirmation を --confirm-revision に渡します。SIGINT・SIGTERM で止めると、元のファイルを残して INTERRUPTED（終了コード 130・143）で終わり、同じコマンドで実行し直せます。",
    examples: ["node sigma.cjs pdf <fileId> ./教材.pdf"],
  },
  mcp: {
    usage: "node sigma.cjs mcp [--yes]",
    summary: "共有教材ツールを stdio MCP サーバーとして提供します（stdout は JSON-RPC 専用）。",
    examples: ["node sigma.cjs mcp"],
  },
};

const ENV_VARS = {
  SIGMA_AGENT_TOKEN: "エージェント用トークン（ファイル保存より優先。引数やログには書かない）",
  SIGMA_COLLABORATION_URL: "共同編集サーバーの HTTPS オリジン（ビルド時設定を上書き）",
  SIGMA_COLLABORATION_REVISION: "開発と検査用。指定すると、サーバーの revision との一致だけで互換を判断する（サーバーの配備ごとに変わるので、ふだんは指定しない）",
  SIGMA_CHROMIUM: "PDF 書き出しに使う Chromium / Chrome 実行ファイルの明示パス",
  SIGMA_PDF_LOAD_TIMEOUT_MS: "Chromium の起動と PDF の表示部品の読み込みにそれぞれ適用する期限。既定は 180000 ミリ秒、指定範囲は 60000〜900000。",
  PLAYWRIGHT_BROWSERS_PATH: "Playwright の Chromium キャッシュ保存先",
};

interface CliResult {
  output: unknown;
  exitCode?: number;
}

function ok(data: Record<string, unknown>): CliResult {
  return { output: { ok: true, ...data } };
}

function failed(
  code: string,
  message: string,
  options?: {
    retryable?: boolean;
    nextAction?: string;
    details?: Record<string, unknown>;
    data?: Record<string, unknown>;
  },
): CliResult {
  const base = describeFailure(new AgentCliError(code, message));
  return {
    exitCode: 1,
    output: {
      ok: false,
      error: {
        code,
        message,
        retryable: options?.retryable ?? base.retryable,
        nextAction: options?.nextAction ?? base.nextAction,
        ...(options?.details ? { details: options.details } : {}),
      },
      ...(options?.data ? { data: options.data } : {}),
    },
  };
}

function splitCsvValues(values: readonly string[] | undefined): string[] {
  if (!values?.length) return [];
  return values.flatMap((entry) => entry.split(",")).map((item) => item.trim()).filter(Boolean);
}

function parseOutputProfile(value: string | undefined): PrintOutputProfile | null {
  if (value === undefined) return "teacher";
  if (value === "teacher" || value === "student" || value === "answerBook") return value;
  return null;
}

async function listTools(client: Client): Promise<Tool[]> {
  const tools: Tool[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools({ cursor });
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  return tools;
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<CliResult> {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 300_000 });
  const content = Array.isArray(result.content) ? result.content : [];
  if (!result.structuredContent) {
    return { output: { ok: !result.isError, content }, exitCode: result.isError ? 1 : 0 };
  }
  // The first text block mirrors structuredContent. Other blocks include preview images.
  const attachments = content.slice(1);
  return {
    output: attachments.length ? { ...result.structuredContent, content: attachments } : result.structuredContent,
    exitCode: result.isError ? 1 : 0,
  };
}

function helpResponse(version: string, topic?: string): CliResult {
  if (topic) {
    const entry = COMMAND_HELP[topic];
    if (!entry) {
      return failed("NOT_FOUND", `不明なコマンドです: ${topic}`, {
        nextAction: "`node sigma.cjs --help` で利用できるコマンド一覧を確認してください。",
      });
    }
    return ok({ version, command: topic, ...entry, env: ENV_VARS });
  }
  return ok({
    version,
    usage: "node sigma.cjs [--profile <stateDir> | --state-dir <dir>] <command>",
    commands,
    preflightProfiles: Object.fromEntries(
      Object.entries(PREFLIGHT_PROFILES).map(([name, def]) => [name, def.description]),
    ),
    env: ENV_VARS,
    tip: "`node sigma.cjs help <command>` でコマンド別の詳細と実行例を確認できます。",
  });
}

const SIGMA_CLI_OPTIONS = {
  revision: { type: "string" },
  "confirm-revision": { type: "string", multiple: true },
  paper: { type: "boolean" },
  "compare-dir": { type: "string" },
  "compare-with": { type: "string" },
  "flow-width": { type: "string" },
  title: { type: "string" },
  "paper-size": { type: "string", multiple: true },
  template: { type: "string", multiple: true },
  "templates-dir": { type: "string" },
  source: { type: "string" },
  query: { type: "string" },
  "sample-blocks": { type: "string" },
  update: { type: "string" },
  parent: { type: "string" },
  name: { type: "string" },
  organization: { type: "string" },
  plan: { type: "string" },
  from: { type: "string" },
  "operation-id": { type: "string" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  profile: { type: "string" },
  "state-dir": { type: "string" },
  "task-profile": { type: "string" },
  document: { type: "string" },
  workspace: { type: "string" },
  full: { type: "boolean" },
  input: { type: "string" },
  "input-file": { type: "string" },
  yes: { type: "boolean" },
  "delete-shared-materials": { type: "boolean" },
  "cancel-subscription": { type: "boolean" },
  "allow-loss": { type: "boolean" },
  "dry-run": { type: "boolean" },
  "draft-out": { type: "string" },
  pdf: { type: "string" },
  "png-dir": { type: "string" },
  recursive: { type: "boolean" },
  scope: { type: "string" },
  folder: { type: "string" },
  limit: { type: "string" },
  cursor: { type: "string" },
  "exclude-file-id": { type: "string" },
  progress: { type: "boolean" },
  "output-profile": { type: "string" },
  "allow-stale": { type: "boolean" },
  inspect: { type: "boolean" },
  review: { type: "string" },
  "ignore-overlap": { type: "string" },
  "no-clobber": { type: "boolean" },
  overwrite: { type: "boolean" },
  json: { type: "boolean" },
  "non-interactive": { type: "boolean" },
  "chromium-only": { type: "boolean" },
  "verify-chromium": { type: "boolean" },
  verify: { type: "boolean" },
  "with-deps": { type: "boolean" },
  "without-deps": { type: "boolean" },
  force: { type: "boolean" },
  "skill-dir": { type: "string", multiple: true },
  "skills-read": { type: "string", multiple: true },
  "require-skill": { type: "string", multiple: true },
  "strict-skills-read": { type: "boolean" },
  "require-write": { type: "boolean" },
  offline: { type: "boolean" },
  skill: { type: "string" },
  all: { type: "boolean" },
} as const;

const STRING_LONG_OPTIONS = new Set(
  Object.entries(SIGMA_CLI_OPTIONS)
    .filter(([, def]) => def.type === "string")
    .map(([name]) => `--${name}`),
);

const SEARCH_OPTION_NAMES = new Set([
  "help", "version", "profile", "state-dir", "workspace", "folder", "recursive",
  "scope", "limit", "cursor", "exclude-file-id", "progress",
]);
const LIST_FOLDER_OPTION_NAMES = new Set([
  "help", "version", "profile", "state-dir", "workspace", "folder", "recursive",
]);
const SEARCH_PAGING_OPTION_NAMES = ["folder", "limit", "cursor", "exclude-file-id", "progress"] as const;
const LOCAL_SEARCH_OPTION_NAMES = ["recursive", "scope"] as const;
const CATALOG_ONLY_OPTION_NAMES = ["organization", "plan"] as const;
const TEMPLATE_ONLY_OPTION_NAMES = ["source", "query", "sample-blocks", "update"] as const;
const TEMPLATE_SUBCOMMAND_OPTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  list: new Set(["help", "version", "source", "workspace", "query", "templates-dir", "json"]),
  show: new Set(["help", "version", "full", "sample-blocks", "png-dir", "output-profile", "templates-dir", "json"]),
  save: new Set(["help", "version", "name", "workspace", "update", "input-file", "dry-run", "allow-loss", "templates-dir", "json"]),
  rename: new Set(["help", "version", "name", "templates-dir", "json"]),
  delete: new Set(["help", "version", "dry-run", "yes", "templates-dir", "json"]),
};
const ORGANIZE_OPTION_NAMES = new Set([
  "help", "version", "profile", "state-dir", "parent", "name", "operation-id", "yes", "dry-run", "plan",
]);
const CREATE_WORKSPACE_OPTION_NAMES = new Set([
  "help", "version", "profile", "state-dir", "organization", "operation-id", "yes", "dry-run", "plan",
]);
const BATCH_ACTIONS = new Set(["apply", "resume", "undo", "status"]);
const BATCH_CORE_OPTION_NAMES = new Set(["help", "version", "profile", "state-dir"]);
const BATCH_ACTION_OPTION_NAMES = new Set([...BATCH_CORE_OPTION_NAMES, "document", "yes"]);

/**
 * Resolves whether `argv` invokes the `mcp` subcommand using the exact same option definitions
 * as `runSigma`, so MCP failures never leak non-JSON-RPC text onto stdout regardless of flag order.
 */
export function isMcpCommand(argv: readonly string[]): boolean {
  const args = argv[0] === "--" ? argv.slice(1) : [...argv];
  try {
    const parsed = parseArgs({ args, allowPositionals: true, options: SIGMA_CLI_OPTIONS });
    return parsed.positionals[0] === "mcp";
  } catch {
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i]!;
      if (arg === "--") return args[i + 1] === "mcp";
      if (STRING_LONG_OPTIONS.has(arg)) {
        i += 1;
        continue;
      }
      if (arg.startsWith("-")) continue;
      return arg === "mcp";
    }
    return false;
  }
}

export async function runSigma(argv: string[], setOutputRedactor?: (redact: AgentSecretRedactor) => void): Promise<CliResult | undefined> {
  let values: ReturnType<typeof parseArgs<{ options: typeof SIGMA_CLI_OPTIONS; allowPositionals: true }>>["values"];
  let positionals: string[];
  let optionNames: string[];
  try {
    const parsed = parseArgs({
      args: argv[0] === "--" ? argv.slice(1) : argv,
      allowPositionals: true,
      options: SIGMA_CLI_OPTIONS,
      tokens: true,
    });
    optionNames = parsed.tokens.flatMap((token) => token.kind === "option" ? [token.name] : []);
    values = parsed.values;
    positionals = parsed.positionals;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return failed("INVALID_INPUT", `引数が正しくありません: ${detail}`, {
      nextAction: "`node sigma.cjs --help` または `node sigma.cjs help <command>` で正しいオプションを確認してください。",
    });
  }

  const [command, argument, detail] = positionals;
  const sharedPdf = command === "pdf" || (command === "preview" && values.pdf !== undefined);
  if (values["confirm-revision"] && (!sharedPdf || values["confirm-revision"].length !== 1 || !values["confirm-revision"][0])) {
    return failed("INVALID_INPUT", "--confirm-revision は共有教材の pdf または preview --pdf に、確認した版の値を1つだけ指定してください。");
  }
  if (sharedPdf && values.revision !== undefined) {
    return failed("INVALID_INPUT", "共有教材の PDF では --revision ではなく、利用者が確認した版の --confirm-revision を指定してください。");
  }
  if (values.title !== undefined && !(command === "local" && argument === "create")) {
    return failed("INVALID_INPUT", "--title は local create で指定してください。");
  }
  if ((values["paper-size"] || values.template) && !(command === "local" && argument === "create")) {
    return failed("INVALID_INPUT", "--paper-size と --template は local create で指定してください。");
  }
  if (values["templates-dir"] !== undefined && command !== "template" && !(command === "local" && argument === "create")) {
    return failed("INVALID_INPUT", "--templates-dir は template または local create でのみ使えます。");
  }
  if (values["templates-dir"] !== undefined && !values["templates-dir"].trim()) {
    return failed("INVALID_INPUT", "--templates-dir に空でない保存先ディレクトリを指定してください。");
  }
  if (values["allow-loss"] && command !== "local" && !(command === "template" && argument === "save")) {
    return failed("INVALID_INPUT", "--allow-loss は手元の .sigma への書き込みまたは template save のみ使えます。共有教材には使えません。");
  }
  const version = desktopPackage.version;
  if (values.version) return ok({ version });
  if (command === "help") return helpResponse(version, argument);
  if (values.help || !command) return helpResponse(version, command);

  const folderList = command === "list" && (values.folder !== undefined || values.recursive === true);
  if (folderList) {
    const invalidList = (message: string) => failed("INVALID_INPUT", message, {
      nextAction: "`node sigma.cjs help list` で実行例とオプションを確認してください。",
    });
    if (positionals.length !== 1) return invalidList(`使い方: ${COMMAND_HELP.list.usage}`);
    const seen = new Set<string>();
    for (const name of optionNames) {
      if (!LIST_FOLDER_OPTION_NAMES.has(name)) return invalidList(`list では --${name} を使えません。`);
      if (seen.has(name)) return invalidList(`--${name} は一度だけ指定してください。`);
      seen.add(name);
    }
    if (values.folder === undefined) return invalidList("--recursive は --folder と一緒に指定してください。");
    if (!values.folder.trim()) return invalidList("--folder にフォルダ ID を指定してください。");
    if (values.workspace !== undefined && !values.workspace.trim()) {
      return invalidList("--workspace にワークスペース ID を指定してください。");
    }
  }

  if (values.inspect !== undefined && command !== "preview" && command !== "call") {
    return failed("INVALID_INPUT", "--inspect は preview または call でのみ使えます。");
  }
  if (values.inspect === true && command === "call" && !["get_document_outline", "get_edit_context"].includes(argument ?? "")) {
    return failed("INVALID_INPUT", "--inspect は共有教材の get_document_outline または get_edit_context でのみ使えます。", {
      nextAction: "`node sigma.cjs call get_document_outline --input '{\"fileId\":\"...\"}' --inspect` の形式で実行してください。",
    });
  }
  if (values.inspect === true && command === "call" && (values["dry-run"] || values["draft-out"] !== undefined)) {
    return failed("INVALID_INPUT", "--inspect は読み取り専用の確認なので --dry-run / --draft-out と併用できません。");
  }
  if (values["ignore-overlap"] !== undefined && values.inspect !== true) {
    return failed("INVALID_INPUT", "--ignore-overlap は --inspect と一緒に指定してください。");
  }
  if (values["ignore-overlap"] !== undefined && !parseOverlapPair(values["ignore-overlap"])) {
    return failed("INVALID_INPUT", "--ignore-overlap には重なりを承認した2つの異なるIDを `<id1>,<id2>` の形式で指定してください。");
  }

  const usage = (syntax: string, topic?: string) => failed("INVALID_INPUT", `使い方: node sigma.cjs ${syntax}`, {
    nextAction: topic
      ? `\`node sigma.cjs help ${topic}\` で実行例とオプションを確認してください。`
      : "`node sigma.cjs --help` で利用できるコマンド一覧を確認してください。",
  });

  if (command === "search") {
    if (positionals.length !== 2 || !argument) return usage(COMMAND_HELP.search.usage, "search");
    const unsupported = Object.entries(values)
      .filter(([name, value]) => value !== undefined && !SEARCH_OPTION_NAMES.has(name))
      .map(([name]) => `--${name}`);
    if (unsupported.length) {
      return failed("INVALID_INPUT", `search では ${unsupported.join("、")} を使えません。`, {
        nextAction: "`node sigma.cjs help search` で利用できるオプションを確認してください。",
      });
    }
    if (values.recursive && values.folder === undefined) {
      return failed("INVALID_INPUT", "--recursive は --folder と一緒に指定してください。", {
        nextAction: "`node sigma.cjs help search` で利用できるオプションを確認してください。",
      });
    }
  } else if (command !== "local" && !folderList) {
    for (const name of [...SEARCH_PAGING_OPTION_NAMES, ...LOCAL_SEARCH_OPTION_NAMES]) {
      if (values[name] !== undefined) {
        return failed("INVALID_INPUT", `--${name} は search でのみ使えます。`, {
          nextAction: "`node sigma.cjs --help` で利用できるコマンドとオプションを確認してください。",
        });
      }
    }
  }

  if (command === "batch") {
    if (argument !== "plan" && !BATCH_ACTIONS.has(argument ?? "")) return usage(BATCH_SYNTAX, "batch");
    if (argument === "plan" ? positionals.length !== 4 : positionals.length !== 3) return usage(BATCH_SYNTAX, "batch");
    const allowed = argument === "plan" ? BATCH_CORE_OPTION_NAMES : BATCH_ACTION_OPTION_NAMES;
    const unsupported = Object.entries(values)
      .filter(([name, value]) => value !== undefined && !allowed.has(name))
      .map(([name]) => `--${name}`);
    if (unsupported.length) {
      return failed("INVALID_INPUT", `batch では ${unsupported.join("、")} を使えません。`, {
        nextAction: "`node sigma.cjs help batch` で利用できるオプションを確認してください。変更操作は batch plan と batch status で確認し、--yes を付けたときだけ実行します（--dry-run は使いません）。",
      });
    }
  } else if (command === "organize" || command === "create-workspace") {
    const allowed = command === "organize" ? ORGANIZE_OPTION_NAMES : CREATE_WORKSPACE_OPTION_NAMES;
    const unsupported = Object.entries(values)
      .filter(([name, value]) => value !== undefined && !allowed.has(name))
      .map(([name]) => `--${name}`);
    if (unsupported.length) {
      return failed("INVALID_INPUT", `${command} では ${unsupported.join("、")} を使えません。`, {
        nextAction: `\`node sigma.cjs help ${command}\` で利用できるオプションを確認してください。`,
      });
    }
  } else {
    for (const name of CATALOG_ONLY_OPTION_NAMES) {
      if (values[name] !== undefined) {
        return failed("INVALID_INPUT", `--${name} は organize または create-workspace でのみ使えます。`, {
          nextAction: "`node sigma.cjs --help` で利用できるコマンドとオプションを確認してください。",
        });
      }
    }
    if (values.name !== undefined && command !== "template") {
      return failed("INVALID_INPUT", "--name は organize または template でのみ使えます。", {
        nextAction: "`node sigma.cjs --help` で利用できるコマンドとオプションを確認してください。",
      });
    }
  }
  if (command !== "template") {
    for (const name of TEMPLATE_ONLY_OPTION_NAMES) {
      if (values[name] !== undefined) {
        return failed("INVALID_INPUT", `--${name} は template でのみ使えます。`, {
          nextAction: "`node sigma.cjs help template` で利用できるオプションを確認してください。",
        });
      }
    }
  }

  if (values["no-clobber"] || values.overwrite) {
    if (values["no-clobber"] && values.overwrite) return failed("INVALID_INPUT", "--no-clobber と --overwrite は同時に指定できません。");
    const verb = command === "local" ? argument : command;
    const tool = command === "local" ? positionals[3] : argument;
    if (verb !== "pdf" && !(verb === "preview" && values.pdf) && !(verb === "call" && tool === "export_pdf")) {
      return failed("INVALID_INPUT", "--no-clobber と --overwrite は PDF の保存先を指定するときだけ使えます。");
    }
  }
  if (values.profile !== undefined && !values.profile.trim()) {
    return failed("INVALID_INPUT", "--profile に値を指定してください。");
  }
  if (values["state-dir"] !== undefined && !values["state-dir"].trim()) {
    return failed("INVALID_INPUT", "--state-dir に保存先を指定してください。");
  }
  if (values.document !== undefined && !values.document.trim()) {
    return failed("INVALID_INPUT", "--document に共有教材の fileId を指定してください。");
  }

  if (values.review !== undefined) {
    const others = ["pdf", "png-dir", "compare-with", "compare-dir", "flow-width", "inspect"] as const;
    if (!values.review.trim() || !((command === "local" && argument === "preview") || command === "preview") ||
        others.some(name => values[name] !== undefined)) {
      return failed("INVALID_INPUT", "--review は local preview と preview の確認用です。フォルダ名を1つ指定し、--pdf・--png-dir・--compare-with・--compare-dir・--flow-width・--inspect は外してください。", {
        nextAction: "local preview a.sigma --review review または preview <fileId> --review review を実行してください。",
      });
    }
  }
  const compareWith = values["compare-with"];
  if (compareWith !== undefined) {
    const valid = command === "local" && argument === "preview" ? /\.sigma$/i.test(compareWith)
      : command === "preview" && compareWith === "base";
    if (!valid || !values["png-dir"] || values["compare-dir"] !== undefined || values["flow-width"] !== undefined) {
      return failed("INVALID_INPUT", "--compare-with は紙面の preview 専用です。--png-dir を指定し、--compare-dir・--flow-width は外してください。", {
        nextAction: "local preview after.sigma --compare-with before.sigma --png-dir diff または preview draft.json --compare-with base --png-dir diff を実行してください。",
      });
    }
  }

  // Offline-capable local commands (no token required).
  if (command === "skill") {
    if (argument === "list" && positionals.length === 2) {
      const skills = await listBundledSkills(version);
      return ok({ version, count: skills.length, skills });
    }
    if (argument === "show" && detail && positionals.length === 3) {
      const found = await readBundledSkill(detail, version);
      if (!found) {
        return failed("NOT_FOUND", `公式スキルが見つかりません: ${detail}`, {
          nextAction: "`node sigma.cjs skill list` で利用できるスキル ID・名前を確認してください。",
        });
      }
      if (values.json) return ok({ skill: found });
      return { output: found.content };
    }
    if (argument === "print" && !detail && positionals.length === 2) {
      return { output: await readSkill() };
    }
    if (argument === "export" && detail && positionals.length === 3) {
      if (values.all && values.skill) {
        return usage("skill export <directory> [--skill <id> | --all]", "skill");
      }
      if (values.all) {
        return ok({ files: await exportAllSkills(detail, version) });
      }
      if (values.skill) {
        const exported = await exportNamedSkill(values.skill, detail, version);
        if (!exported) {
          return failed("NOT_FOUND", `公式スキルが見つかりません: ${values.skill}`, {
            nextAction: "`node sigma.cjs skill list` で利用できるスキル ID・名前を確認してください。",
          });
        }
        return ok(exported);
      }
      return ok({ file: await exportSkill(detail) });
    }
    return usage("skill list | show <id> [--json] | print | export <directory> [--skill <id> | --all]", "skill");
  }

  if (command === "template") {
    if (!argument || argument === "help") return helpResponse(version, "template");
    const allowed = TEMPLATE_SUBCOMMAND_OPTIONS[argument];
    if (!allowed) {
      return usage(templateHelp.usage, "template");
    }
    const unsupported = optionNames.filter((name) => !allowed.has(name));
    if (unsupported.length > 0) {
      return failed("INVALID_INPUT", `template ${argument} では ${[...new Set(unsupported)].map((name) => `--${name}`).join("、")} を使えません。`, {
        nextAction: "`node sigma.cjs help template` で利用できるオプションを確認してください。",
      });
    }
    return runTemplateCommand(positionals.slice(1), values);
  }

  if (command === "doctor") {
    if (positionals.length !== 1) return usage("doctor [--chromium-only] [--verify-chromium]", "doctor");
    const { result, exitCode } = await runDoctor({
      version,
      chromiumOnly: values["chromium-only"] === true,
      verifyChromium: values["verify-chromium"] === true,
    });
    return { output: result, exitCode };
  }

  if (command === "account") {
    if (argument !== "delete" || positionals.length !== 2) {
      return usage("account delete [--yes] [--delete-shared-materials] [--cancel-subscription]", "account");
    }
    const result = await runAccountDelete({
      yes: values.yes === true,
      deleteSharedMaterials: values["delete-shared-materials"] === true,
      cancelSubscription: values["cancel-subscription"] === true,
    }).catch((error: unknown) => {
      if (error instanceof AccountCommandError || error instanceof AgentCliError) return failed(error.code, error.message);
      if (error instanceof Error && /^AUTH_(CANCELLED|TIMEOUT|FAILED)$/.test(error.message)) {
        return failed(error.message, "Google のサインインが終わりませんでした。何も削除していません。", {
          retryable: true, nextAction: "同じコマンドをもう一度実行して、ブラウザでサインインしてください。",
        });
      }
      throw error;
    });
    if ("output" in result) return result;
    return result.ok ? ok(result.data) : failed(result.code, result.message, {
      retryable: result.retryable, nextAction: result.nextAction, ...(result.details ? { details: result.details } : {}),
    });
  }

  if (command === "check-server") {
    if (positionals.length !== 1) return usage("check-server", "check-server");
    return ok({ version, ...await checkServer() });
  }

  if (command === "setup-chromium") {
    if (positionals.length !== 1) return usage("setup-chromium [--with-deps | --without-deps] [--force] [--dry-run] [--verify]", "setup-chromium");
    if (values["with-deps"] && values["without-deps"]) {
      return failed("INVALID_INPUT", "--with-deps と --without-deps は同時に指定できません。");
    }
    const result = await installChromium({
      force: values.force === true,
      withDeps: values["with-deps"] === true,
      withoutDeps: values["without-deps"] === true,
      dryRun: values["dry-run"] === true,
      verify: values.verify === true,
    });
    return ok({ ...result });
  }

  const defaultStateDir = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), "sigma");

  if (command === "preflight") {
    if (positionals.length !== 1) return usage("preflight [--profile <name> | --task-profile <name>] [--json] [--non-interactive]", "preflight");
    let preflightProfile = values["task-profile"]?.trim();
    let stateDir = values["state-dir"]?.trim();
    if (!preflightProfile && values.profile) {
      if (isKnownPreflightProfile(values.profile)) {
        preflightProfile = values.profile;
      } else if (await looksLikeStateDirectory(values.profile)) {
        stateDir = stateDir ?? values.profile;
        preflightProfile = "default";
      } else {
        return failed(
          "INVALID_INPUT",
          `不明な preflight プロファイルです: ${values.profile}。利用できる値: ${Object.keys(PREFLIGHT_PROFILES).join(", ")}`,
          {
            nextAction: "有効なプロファイル名を指定するか、状態ディレクトリの指定には `--state-dir <dir>` を使ってください。",
          },
        );
      }
    } else if (values.profile && !stateDir) {
      stateDir = values.profile;
    }
    const { result, exitCode } = await runPreflight({
      version,
      profileName: preflightProfile || "default",
      stateDir: path.resolve(stateDir || defaultStateDir),
      documentId: values.document?.trim() || undefined,
      skillDirs: values["skill-dir"],
      skillsRead: splitCsvValues(values["skills-read"]),
      extraRequiredSkills: splitCsvValues(values["require-skill"]),
      strictSkillsRead: values["strict-skills-read"] === true,
      requireWrite: values["require-write"] === true,
      offline: values.offline === true,
      verifyChromium: values["verify-chromium"] === true,
      setOutputRedactor,
    });
    return { output: result, exitCode };
  }

  if (command === "local") {
    if (!argument || argument === "help") return helpResponse(version, "local");
    if (values.workspace !== undefined || SEARCH_PAGING_OPTION_NAMES.some((name) => values[name] !== undefined)) {
      throw new AgentCliError("INVALID_INPUT", localHelp.usage, "`node sigma.cjs help local` で使い方を確認してください。");
    }
    const profile = parseOutputProfile(values["output-profile"]);
    if (!profile) return usage(localHelp.usage, "local");
    return runLocal(positionals.slice(1), values, profile, (server, verb, args, fileId) =>
      runClient(server, verb, args, values, () => usage(localHelp.usage, "local"), undefined, "ja", fileId));
  }

  if (command === "notebook-review") {
    if (positionals.length !== 5 || optionNames.some(name=>!["state-dir","profile","json"].includes(name))) {
      return usage(NOTEBOOK_REVIEW,"notebook-review");
    }
    if (/\.sigma$/i.test(positionals[3])) {
      return ok({data:await reviewNotebook(argument,detail,positionals[3],positionals[4])});
    }
  }
  if (!["notebook-review", "login", "status", "list", "search", "read", "tools", "call", "operations", "resume", "preview", "pdf", "mcp", "create", "create-folder", "organize", "create-workspace", "batch"].includes(command)) {
    return usage("--help");
  }

  const login = command === "login";
  if (login && positionals.length !== 1) return usage("login < token-from-stdin", "login");
  const token = await (login ? readAgentTokenFromStdin() : loadAgentToken());
  const agent = new AgentClient(token);
  setOutputRedactor?.(agent.redactSecrets);
  const identity = await agent.whoami();
  if (login) {
    await saveAgentToken(token);
    return ok({ label: identity.label, access: identity.access, expiresAt: identity.expiresAt });
  }
  if (command === "status" && positionals.length === 1) return ok({ version, server: agent.origin, ...identity });

  const state = values["state-dir"] ?? values.profile ?? defaultStateDir;
  // The server's token ID stays stable when a credential broker changes its surrogate value.
  const namespace = createHash("sha256").update(JSON.stringify([agent.origin, identity.userId, identity.tokenId])).digest("hex");
  const userDataDir = path.resolve(state, namespace);
  await mkdir(userDataDir, { recursive: true, mode: 0o700 });
  const dataDir = path.join(userDataDir, "data");
  const locale = resolveDesktopPromptLocale(dataDir, new Intl.DateTimeFormat().resolvedOptions().locale);
  setAppLocale(locale);
  delete process.env.SIGMA_STUDIO_DATA_DIR;
  Object.assign(process.env, buildSigmaStudioMcpContextEnv({
    userDataDir,
    provider: "external",
    uiLocale: locale,
    renderBridgeFile: "",
    runContextFile: "",
  }));
  delete process.env[SIGMA_STUDIO_EXTERNAL_AGENT_ENV];

  const library = new SharedLibrary(userDataDir, agent);
  if (command === "notebook-review") {
    return ok({data:await reviewNotebook(argument,detail,positionals[3],positionals[4],library)});
  }
  if (command === "batch") {
    if (argument === "plan") {
      const inputFile = positionals[2];
      const outputDir = positionals[3];
      if (!inputFile || !outputDir || positionals.length !== 4) return usage(BATCH_SYNTAX, "batch");
      let raw: string;
      try {
        raw = await readFile(inputFile, "utf8");
      } catch {
        return failed("INVALID_INPUT", `バッチ計画の入力ファイルを読めません: ${inputFile}`, {
          nextAction: "入力 JSON ファイルのパスと読み取り権限を確認してください。",
        });
      }
      let input: unknown;
      try {
        input = JSON.parse(raw);
      } catch {
        return failed("INVALID_INPUT", `バッチ計画の入力ファイルが JSON ではありません: ${inputFile}`, {
          nextAction: "`node sigma.cjs help batch` の入力例を参考に、正しい JSON を指定してください。",
        });
      }
      return ok({ data: await planBatch(library, input, outputDir) });
    }
    const manifestFile = positionals[2];
    if (!argument || !BATCH_ACTIONS.has(argument) || !manifestFile || positionals.length !== 3) {
      return usage(BATCH_SYNTAX, "batch");
    }
    if (argument !== "status" && values.yes !== true) {
      return failed("CONFIRMATION_REQUIRED", `バッチ操作 ${argument} を実行するには --yes を指定してください。`, {
        nextAction: "`node sigma.cjs batch plan` の計画と下書きを確認し、利用者の承認を得てから同じコマンドに --yes を付けて実行してください。",
      });
    }
    const result = await runBatchAction(agent, identity, library, argument, manifestFile, {
      yes: values.yes === true && values["dry-run"] !== true,
      ...(values.document !== undefined ? { document: values.document.trim() } : {}),
    });
    if (!result.ok) {
      const failedCount = result.results.filter((item) => !item.ok).length;
      return failed("BATCH_FAILED", `バッチ操作に失敗した教材があります（${failedCount}/${result.results.length}件）。`, {
        retryable: false,
        data: result,
        nextAction: "data.results の教材ごとの state と error を確認し、反映有無が不明な教材は再送せず `node sigma.cjs batch status <manifest.json>` で確認してください。",
      });
    }
    return ok({ data: result });
  }
  if (folderList && values.folder !== undefined) {
    try {
      const overview = await listSharedFolder(library, values.folder, values.workspace, values.recursive === true);
      return ok({ data: { overview: { state: "ready", overview } } });
    } catch (error) {
      return { exitCode: 1, output: { ok: false, error: describeFailure(error) } };
    }
  }
  if (command === "search") {
    if (!argument) return usage(COMMAND_HELP.search.usage, "search");
    const progress = values.progress === true
      ? (scanned: number, total: number) => { process.stderr.write(`検索中: ${scanned}/${total}\n`); }
      : undefined;
    try {
      return ok({ data: await searchShared(library, argument, values, progress) });
    } catch (error) {
      return { exitCode: 1, output: { ok: false, error: describeFailure(error) } };
    }
  }
  if (command === "call" && ["create_shared_document", "create_shared_folder"].includes(argument)) assertCreationAllowed(identity);
  if (command === "create" || command === "create-folder") {
    const folder = command === "create-folder";
    if (!argument || positionals.length !== 2 || values["dry-run"] || values.input !== undefined || values["input-file"] !== undefined ||
        (folder && (values.from !== undefined || !values.parent))) return usage(COMMAND_HELP[command].usage, command);
    assertCreationAllowed(identity);
    let document: unknown;
    if (values.from !== undefined) {
      try { document = JSON.parse(await readFile(values.from, "utf8")); }
      catch { return failed("INVALID_INPUT", "元の教材を読めません。", { nextAction: "local check で .sigma を確認してください。" }); }
    }
    return ok({ data: await createShared(agent, identity, userDataDir, folder ? "folder" : "document", {
      title: argument, parentId: values.parent, operationId: values["operation-id"], ...(document !== undefined ? { document } : {}),
    }) });
  }

  if (command === "organize" || command === "create-workspace") {
    const expectedPositionals = command === "organize" ? 3 : 2;
    if (positionals.length !== expectedPositionals) {
      return usage(command === "organize"
        ? "organize <rename|move|copy|delete> <nodeId> [--name <name>] [--parent <nodeId>] [--dry-run] [--yes --plan <planId> --operation-id <uuid>]"
        : "create-workspace <name> [--organization <id>] [--dry-run] [--yes --plan <planId> --operation-id <uuid>]",
      command);
    }
    return ok({ data: await runCatalogAction(agent, identity, command, positionals.slice(1), values) });
  }

  if (command === "preview") {
    if (!argument || positionals.length !== 2) {
      return usage("preview <draft.json|fileId> [--review <dir>] [--pdf <output.pdf>] [--png-dir <dir>] [--output-profile teacher|student|answerBook] [--no-clobber | --overwrite] [--allow-stale] [--inspect] [--ignore-overlap <id1,id2>] [--confirm-revision <confirmation>]", "preview");
    }
    const outputProfile = parseOutputProfile(values["output-profile"]);
    if (!outputProfile) {
      return failed("INVALID_INPUT", `--output-profile には teacher / student / answerBook を指定してください（指定値: ${values["output-profile"]}）。`);
    }
    const inspect = values.inspect === true;
    if (values.review !== undefined) {
      const reviewDirectory = values.review;
      const record = /\.json$/iu.test(argument) ? await loadCliDraftFile(argument) : undefined;
      const fileId = record?.fileId ?? argument;
      const data = await library.run(async () => {
        const snapshot = await library.snapshot(fileId);
        if (record && snapshot.revision !== record.baseRevision && !values["allow-stale"]) {
          throw new AgentCliError("REVISION_MISMATCH", `下書きの基準 revision（${record.baseRevision}）と現在の共有教材 revision（${snapshot.revision}）が一致しません。`);
        }
        const document = record ? applyCliDraftToDocument(snapshot.document, record.draft) : snapshot.document;
        const round = await nextReviewRound(reviewDirectory, document.docId);
        const { inspection, ...result } = await renderDocumentPreview({
          inspect: true, timings: true, locale, profile: outputProfile,
          review: { directory: round.directory, baseline: reviewBaseline(round, snapshot.revision) },
          load: async () => ({ document, readImage: source => library.readImageSource(fileId, source) }),
        });
        if (!inspection) throw new AgentCliError("INSPECTION_FAILED", "印刷検査の結果を取得できませんでした。");
        await saveReviewRound(round, document, snapshot.revision);
        return { fileId, revision: snapshot.revision, draft: !!record, outputProfile, round: round.round,
          ...(round.previous ? { previousRound: round.previous.round } : {}), ...result, issues: previewClips(document, outputProfile, inspection) };
      });
      return data.issues.length
        ? failed("PDF_LAYOUT_FAILED", "紙面で切れている図や文字があります。", { data, nextAction: "data.issues の ID を直し、同じ --review をもう一度実行してください。" })
        : ok({ data });
    }
    if (!values.pdf && !values["png-dir"] && !inspect) {
      return failed("INVALID_INPUT", "preview には --pdf <output.pdf>・--png-dir <dir>・--inspect の少なくとも一方を指定してください。", {
        nextAction: "`node sigma.cjs preview draft.json --pdf preview.pdf --png-dir ./pages` または `node sigma.cjs preview draft.json --inspect` の形式で実行してください。",
      });
    }
    const ignoreOverlapPair = values["ignore-overlap"] === undefined ? undefined : parseOverlapPair(values["ignore-overlap"]) ?? undefined;
    const draftRecord = await loadCliDraftFile(argument);
    let currentRevision = 0;
    let revisionMatches = false;
    let printInspection: PrintInspection | undefined;
    const rendered = await library.run(async () => {
      const snapshot = await library.snapshot(draftRecord.fileId);
      currentRevision = snapshot.revision;
      revisionMatches = snapshot.revision === draftRecord.baseRevision;
      if (!revisionMatches && !values["allow-stale"]) {
        throw new AgentCliError(
          "REVISION_MISMATCH",
          `下書きの基準 revision（${draftRecord.baseRevision}）と現在の共有教材 revision（${snapshot.revision}）が一致しません。`,
        );
      }
      const nextDocument = applyCliDraftToDocument(snapshot.document, draftRecord.draft);
      const review = values.pdf
        ? await checkSharedPdfRevision(library, identity.userId, draftRecord.fileId, snapshot, values["confirm-revision"]?.[0])
        : undefined;
      const result = await renderDocumentPreview({
        inspect,
        pdfPath: values.pdf,
        noClobber: values["no-clobber"],
        pngDir: values["png-dir"],
        ...(compareWith ? { compareWith: {
          document: snapshot.document, revision: currentRevision, draftBaseRevision: draftRecord.baseRevision,
        } } : {}),
        locale,
        profile: outputProfile,
        load: async () => ({
          document: nextDocument,
          readImage: (source) => library.readImageSource(draftRecord.fileId, source),
          beforeCommit: review?.beforeCommit,
        }),
      });
      if (inspect) {
        if (!result.inspection) throw new AgentCliError("INSPECTION_FAILED", "印刷検査の結果を取得できませんでした。");
        printInspection = buildPrintInspection({
          document: nextDocument,
          inspection: result.inspection,
          revision: currentRevision,
          pageCount: result.pageCount,
          ignoreOverlap: ignoreOverlapPair,
        });
      }
      return { ...result, ...await review?.remember() };
    });
    const renderedOutput: Record<string, unknown> = { ...rendered };
    if (printInspection) renderedOutput.inspection = printInspection;
    return ok({
      previewGenerated: true,
      unchangedSharedRevision: true,
      fileId: draftRecord.fileId,
      tool: draftRecord.tool,
      baseRevision: draftRecord.baseRevision,
      currentRevision,
      revisionMatches,
      outputProfile,
      ...renderedOutput,
    });
  }

  const confirmDestructiveTools = () => values.yes === true || (command === "call" && values["dry-run"] === true);
  const server = createSigmaDocMcpServer({
    store: library.store,
    readSvgSource: (fileId, source) => library.readSvgSource(fileId, source),
    tools: sharedTools(library, identity, confirmDestructiveTools, command === "mcp" ? agent.redactSecrets : undefined),
    instructions: "Sigma Studio の共同編集サーバーにある共有教材を扱います。書き込みツールは変更を共同編集サーバーに反映します。",
    confirmDestructiveTools,
    warmProposalIndex: command === "mcp",
    sharedPdf: true,
    exportPdf: sharedPdfExport(library, locale, identity.userId, values["no-clobber"]),
  });
  registerCreationTools(server, agent, identity, userDataDir);
  registerRecoveryTools(server, {
    profile: library.profile,
    identity,
    library,
    ...(command === "mcp" ? { redact: agent.redactSecrets } : {}),
  });
  if (command === "mcp" && positionals.length === 1) {
    // A signal ends the server as before; an export in progress first takes back what it wrote.
    endProcessAfterInterruptedRuns();
    await server.connect(new StdioServerTransport());
    return;
  }
  return runClient(server, command, positionals.slice(1), values, usage, library, locale);
}

async function runClient(
  server: ReturnType<typeof createSigmaDocMcpServer>, command: string, args: string[],
  values: ReturnType<typeof parseArgs<{ options: typeof SIGMA_CLI_OPTIONS; allowPositionals: true }>>["values"],
  usage: (syntax: string, topic?: string) => CliResult,
  library?: SharedLibrary, locale: Parameters<typeof setAppLocale>[0] = "ja", localFileId?: string,
) {
  const [argument, detail] = args;
  const positionals = [command, ...args];
  const version = desktopPackage.version;
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "sigma-cli", version });
  await server.connect(serverTransport);
  try {
    await client.connect(clientTransport);
    if (command === "tools" && positionals.length <= 2) {
      const tools = await listTools(client);
      if (!argument) return ok({ tools: tools.map(({ name, title, annotations }) => ({ name, title, annotations })) });
      const tool = tools.find(({ name }) => name === argument);
      return tool ? ok({ tool }) : failed("NOT_FOUND", `ツールが見つかりません: ${argument}`);
    }
    if (command === "operations") {
      if (positionals.length === 1) return await call(client, "list_edit_operations", {});
      if (argument && positionals.length === 2) return await call(client, "get_edit_operation", { operationId: argument });
      return usage(COMMAND_HELP.operations.usage, "operations");
    }
    if (command === "resume") {
      if (!argument || positionals.length !== 2) return usage(COMMAND_HELP.resume.usage, "resume");
      if (values.yes !== true) {
        return failed("INVALID_INPUT", "操作を再開するには、未反映であることを確認して --yes を付けてください。", {
          nextAction: "`node sigma.cjs operations <id>` で状態を確認し、未反映であることが確かな場合だけ `node sigma.cjs resume <id> --yes` を実行してください。",
        });
      }
      return await call(client, "resume_edit_operation", { operationId: argument, confirmNotApplied: true });
    }
    if (command === "list" && positionals.length === 1) return await call(client, "list_local_documents", values.workspace ? { workspaceId: values.workspace } : {});
    if (command === "read" && argument && positionals.length === 2) return await call(client, "read_local_document", { fileId: argument, detail: values.full ? "full" : "summary" });
    if (command === "pdf" && !localFileId) {
      if (!argument || !detail || positionals.length !== 3) return usage("pdf <fileId> <output.pdf>", "pdf");
      const outputProfile = parseOutputProfile(values["output-profile"]);
      if (!outputProfile) {
        return failed("INVALID_INPUT", `--output-profile には teacher / student / answerBook を指定してください（指定値: ${values["output-profile"]}）。`);
      }
      return await call(client, "export_pdf", {
        fileId: argument, outputPath: detail, outputProfile, confirmRevision: values["confirm-revision"]?.[0],
      });
    }
    if (command === "call" && argument && positionals.length === 2) {
      if (values.input !== undefined && values["input-file"] !== undefined) {
        return usage("call <tool> [--input <json> | --input-file <path>]", "call");
      }
      if (values["draft-out"] !== undefined && !values["dry-run"]) {
        return failed("INVALID_INPUT", "--draft-out は --dry-run と一緒に指定してください。", {
          nextAction: "`node sigma.cjs call <tool> --input-file input.json --dry-run --draft-out draft.json` の形式で実行してください。",
        });
      }
      if (values.inspect === true) {
        if (!library) {
          return failed("INVALID_INPUT", "--inspect は共有教材の get_document_outline / get_edit_context でのみ使えます。");
        }
        if (argument !== "get_document_outline" && argument !== "get_edit_context") {
          return failed("INVALID_INPUT", "--inspect は get_document_outline または get_edit_context でのみ使えます。");
        }
        if (values["dry-run"] || values["draft-out"] !== undefined) {
          return failed("INVALID_INPUT", "--inspect は読み取り専用の確認なので --dry-run / --draft-out と併用できません。");
        }
      }
      const input = values["input-file"] === undefined ? values.input ?? "{}" : await readFile(values["input-file"], "utf8");
      let parsed: unknown;
      try {
        parsed = JSON.parse(input);
      } catch {
        return failed("INVALID_INPUT", "ツールの引数は JSON オブジェクトで指定してください。");
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return failed("INVALID_INPUT", "ツールの引数は JSON オブジェクトで指定してください。");
      }
      if (values["dry-run"] && !isWriteCapableMcpToolName(argument)) {
        return failed("INVALID_INPUT", "--dry-run は教材編集ツールに指定してください。");
      }
      const inputRecord: Record<string, unknown> = { ...(localFileId ? { fileId: localFileId } : {}), ...parsed };
      if (values.inspect === true) {
        const requestedFileId = typeof inputRecord.fileId === "string" ? inputRecord.fileId.trim() : "";
        if (!requestedFileId) {
          return failed("INVALID_INPUT", "--inspect を使う get_document_outline / get_edit_context には fileId を指定してください。");
        }
        const ignoreOverlapPair = values["ignore-overlap"] === undefined ? undefined : parseOverlapPair(values["ignore-overlap"]) ?? undefined;
        const inspected = await library!.run(async () => {
          const toolResult = await call(client, argument, inputRecord);
          if ((toolResult.exitCode ?? 0) !== 0) return { result: toolResult };
          const target = readToolDocumentTarget(toolResult.output);
          if (!target) {
            throw new AgentCliError("INVALID_RESPONSE", "結果から fileId と revision を確認できませんでした。");
          }
          if (target.fileId !== requestedFileId) {
            throw new AgentCliError("FILE_MISMATCH", `要求した fileId（${requestedFileId}）と結果の fileId（${target.fileId}）が一致しません。`);
          }
          const snapshot = await library!.snapshot(target.fileId);
          if (snapshot.revision !== target.revision) {
            throw new AgentCliError("REVISION_MISMATCH", `結果の revision（${target.revision}）と現在の共有教材 revision（${snapshot.revision}）が一致しません。`);
          }
          const rendered = await renderDocumentPreview({
            inspect: true,
            locale,
            load: async () => ({
              document: snapshot.document,
              readImage: (source) => library!.readImageSource(target.fileId, source),
            }),
          });
          if (!rendered.inspection) throw new AgentCliError("INSPECTION_FAILED", "印刷検査の結果を取得できませんでした。");
          const inspection = buildPrintInspection({
            document: snapshot.document,
            inspection: rendered.inspection,
            revision: snapshot.revision,
            pageCount: rendered.pageCount,
            ignoreOverlap: ignoreOverlapPair,
          });
          const output = toolResult.output && typeof toolResult.output === "object" && !Array.isArray(toolResult.output)
            ? { ...(toolResult.output as Record<string, unknown>), inspection }
            : { inspection };
          return { result: { ...toolResult, output } };
        });
        return inspected.result;
      }
      const result = await call(client, argument, { ...inputRecord, ...(values["dry-run"] ? { writeMode: "dryRun" } : {}) });
      if (values["draft-out"] && (result.exitCode ?? 0) === 0 && result.output && typeof result.output === "object") {
        const payload = result.output as { ok?: boolean; data?: { file?: { fileId?: string; revision?: number }; draft?: unknown } };
        const validatedDraft = AiEditSessionDraftSchema.safeParse(payload.data?.draft);
        const targetFileId = payload.data?.file?.fileId ?? (typeof inputRecord.fileId === "string" ? inputRecord.fileId : undefined);
        const baseRevision = payload.data?.file?.revision ?? (typeof inputRecord.expectedRevision === "number" ? inputRecord.expectedRevision : undefined);
        if (payload.ok && validatedDraft.success && targetFileId && typeof baseRevision === "number" && baseRevision > 0) {
          const draftFile = await saveCliDraftFile(values["draft-out"], {
            format: SIGMA_CLI_DRAFT_FORMAT,
            fileId: targetFileId,
            baseRevision,
            tool: argument,
            input: inputRecord,
            draft: validatedDraft.data,
            createdAt: new Date().toISOString(),
          });
          return {
            ...result,
            output: { ...payload, draftFile },
          };
        }
      }
      return result;
    }
    return usage("--help");
  } finally {
    await client.close();
    await server.close();
  }
}
