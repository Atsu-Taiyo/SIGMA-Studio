import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { CollaborationHttpError } from "@/features/collaboration/client/transport";
import { readRefusalReason, type RefusalReasonCode } from "@/features/collaboration/model/refusal-reason";
import { toolFailure } from "../mcp/sigma-doc-mcp-response";
import { AgentCliError, failedRequest, type ServerFailure, type ServerRequest } from "./agent-client";
import { STORAGE_FULL_CODE, STORAGE_WRITE_UNAVAILABLE_CODE, StorageWriteError, storageWriteFailure } from "./storage";
import {
  CHROMIUM_ENV,
  CHROMIUM_INSTALL_COMMAND,
  CHROMIUM_INSTALL_DEPS_COMMAND,
  CHROMIUM_INSTALL_SHELL_COMMAND,
} from "./chromium";

export interface CliFailure {
  code: string;
  message: string;
  retryable: boolean;
  nextAction: string;
  details?: Record<string, unknown>;
}

/**
 * What a refusal tells the agent. `retryable`: the agent can get through by itself, by waiting, reading
 * again or redoing its edit as `nextAction` says. Otherwise the user, the server or the CLI has to change.
 */
export interface RefusalMeaning {
  message: string;
  retryable: boolean;
  nextAction: string;
}

/** One meaning at every request, or one by the request refused (`other`: the requests not named). */
type ReasonEntry = RefusalMeaning | (Partial<Record<ServerRequest, RefusalMeaning>> & { other: RefusalMeaning });

/** Codes the server makes at run time when its own database call fails (Internal `auth.ts` `providerJson`). */
type DatabaseCode = "ACCESS_DENIED" | "AUTH_PROVIDER_PAYLOAD_LIMIT" | "AUTH_PROVIDER_REDIRECT" | "AUTH_PROVIDER_UNAVAILABLE";

const ASK_AGAIN_LATER = "時間をおいて同じ引数で再試行してください。続く場合は利用者に伝えてください。";

const TOKEN_REJECTED: RefusalMeaning = {
  message: "トークンが失効したか、期限が切れたか、取り消された可能性があります。",
  retryable: false,
  nextAction: "同じトークンで再試行しても通りません。利用者にアプリでエージェント用トークンの状態を確かめてもらい、必要なら発行し直したトークンを SIGMA_AGENT_TOKEN に設定してください。",
};

const READ_ONLY_TOKEN: RefusalMeaning = {
  message: "このトークンは読み取り専用で、書き込みは許されていません。",
  retryable: false,
  nextAction: "同じトークンでは書き込めません。読み取りだけで済ませるか、利用者に書き込みのできるトークンを発行してもらってください。",
};

const DATABASE_UNREACHABLE: RefusalMeaning = {
  message: "共同編集サーバーが、トークンと権限を確かめるデータベースから答えを得られませんでした。",
  retryable: true,
  nextAction: ASK_AGAIN_LATER,
};

const UNLISTED_MATERIAL: RefusalMeaning = {
  message: "共有教材の一覧に、この教材の項目が見つかりません。削除されたか、一覧から外れた可能性があります。",
  retryable: false,
  nextAction: "sigma list で教材を確かめ直してください。",
};

/** A refusal that no request of this CLI should get: the CLI and the server it reached do not match. */
const mismatch = (what: string): RefusalMeaning => ({
  message: `${what}。この CLI と接続先サーバーの版が合っていない可能性があります。`,
  retryable: false,
  nextAction: "再試行しても通りません。error.code と error.details を利用者に伝え、CLI とサーバーの版を確かめてもらってください。",
});

/** A refusal from a part of the server this CLI never calls. */
const notSent = (part: string): RefusalMeaning => ({
  message: `この理由はサーバーの${part}で使われるもので、CLI の要求には返らないはずです。`,
  retryable: false,
  nextAction: "想定外の応答なので、同じ要求を繰り返さず、error.code と接続先のサーバーを利用者に伝えてください。",
});

/** The server found something wrong on its side. */
const serverFault = (what: string): RefusalMeaning => ({
  message: `${what}。`,
  retryable: false,
  nextAction: "再試行しても通りません。サーバー側の問題として、error.code を利用者に伝えてください。",
});

/** The edited document cannot be kept in the shared form, though this CLI checked it with the same schema. */
const unstorable = (what: string): RefusalMeaning => ({
  message: `編集後の教材を、サーバーが共有の形式に直せませんでした（${what}）。`,
  retryable: false,
  nextAction: "同じ編集は通りません。error.code と error.details.reason を利用者に伝えてください。",
});

const IMAGE_NOT_SENT = "利用者に、画像を入れた端末のアプリでこの教材を開き、画像の送信を終えてもらってください。";

/**
 * Every reason the server names, by what it means when the server sends it to an agent token (Internal #40:
 * `apps/collaboration/src/{worker,agent-tokens,room,auth}.ts` and `agent_token_request` in its migrations).
 * A reason added to `REFUSAL_REASON_CODES` fails the type check until it has its entry here. The HTTP
 * status decides only for a code that is not listed (`statusMeaning`).
 */
const REFUSALS: Record<RefusalReasonCode | DatabaseCode, ReasonEntry> = {
  AGENT_CREATION_LIMIT: {
    message: "教材の作成回数が上限に達しました。", retryable: true,
    nextAction: "error.details.retryAt 以降に、同じ引数で作成を再開してください。",
  },
  CREATION_EXPIRED: {
    message: "教材の作成を再開できる期限を過ぎました。", retryable: true,
    nextAction: "同じコマンドで再試行してください。期限切れの予約だけを取り直します。",
  },
  FREE_DOCUMENT_LIMIT: {
    message: "無料で作れる共有教材の上限に達しました。", retryable: false,
    nextAction: "利用者に既存の共有教材と契約を確認してもらってください。",
  },
  PARTICIPANT_LIMIT: {
    message: "共有先の参加人数が上限に達しました。", retryable: false,
    nextAction: "所有者に共有先の参加者と契約を確認してもらってください。",
  },
  // The token, and the server's check of it.
  AGENT_TOKEN_INVALID: TOKEN_REJECTED,
  AUTH_REQUIRED: {
    message: "送ったトークンが、エージェント用トークンとして読める形ではありません。",
    retryable: false,
    nextAction: "アプリで発行したエージェント用トークン（sga_ で始まるもの）を SIGMA_AGENT_TOKEN に設定してください。",
  },
  AGENT_TOKEN_FORBIDDEN: {
    "asset-put": READ_ONLY_TOKEN,
    approve: READ_ONLY_TOKEN,
    other: mismatch("サーバーは、この要求をエージェント用トークンに許していません"),
  },
  AGENT_TOKEN_UNAVAILABLE: {
    message: "共同編集サーバーで、エージェント用トークンを確かめる仕組みが使えない状態です（サーバーの設定）。",
    retryable: false,
    nextAction: "再試行しても通りません。サーバーの設定の問題として利用者に伝えてください。",
  },
  AUTH_CONFIGURATION: {
    message: "共同編集サーバーの、データベースへの接続設定が正しくありません。",
    retryable: false,
    nextAction: "再試行しても通りません。サーバーの設定の問題として利用者に伝えてください。",
  },
  AUTH_PROVIDER_INVALID_RESPONSE: {
    message: "共同編集サーバーが、トークンと権限を確かめるデータベースから想定外の答えを受け取りました。",
    retryable: true,
    nextAction: ASK_AGAIN_LATER,
  },
  AUTH_PROVIDER_UNAVAILABLE: DATABASE_UNREACHABLE,
  AUTH_PROVIDER_REDIRECT: DATABASE_UNREACHABLE,
  AUTH_PROVIDER_PAYLOAD_LIMIT: {
    catalog: {
      message: "このトークンで見える共有教材の一覧が大きすぎて、サーバーが読み切れませんでした。",
      retryable: false,
      nextAction: "利用者に、共有範囲を狭めたトークンを発行してもらってください。",
    },
    other: serverFault("共同編集サーバーが、データベースの答えを大きすぎて読み切れませんでした"),
  },
  ACCESS_DENIED: serverFault("共同編集サーバーのデータベースが、この要求を断りました"),

  // The material, and what the user may do with it.
  MEMBERSHIP_REQUIRED: {
    message: "この教材は、このトークンで使える共有教材ではありません。教材が無いか、共有が止まった・削除された・持ち主の有料期間が切れて閉じられたか、利用者が参加者でないか、トークンの共有範囲の外にあります。",
    retryable: false,
    nextAction: "sigma list で使える教材を確かめてください。必要なら、利用者に教材の共有とトークンの共有範囲を確かめてもらってください。",
  },
  READ_ONLY: {
    message: "利用者はこの教材の閲覧者なので、書き込めません。",
    retryable: false,
    nextAction: "読み取りだけで済ませるか、利用者に教材の編集者にしてもらうよう伝えてください。",
  },
  AUTH_EXPIRED: {
    message: "教材の持ち主の有料期間（猶予期間を含む）が、この要求の途中で終わりました。",
    retryable: false,
    nextAction: "再試行しても通りません。利用者に、教材の持ち主のプランを確かめてもらってください。",
  },
  DOCUMENT_UNAVAILABLE: {
    message: "共同編集サーバーでは、この教材の内容がすでに消去されています。",
    retryable: false,
    nextAction: "この教材は読み書きできません。利用者に伝えてください。",
  },
  NOT_FOUND: {
    snapshot: UNLISTED_MATERIAL,
    "asset-get": UNLISTED_MATERIAL,
    "asset-put": UNLISTED_MATERIAL,
    approve: UNLISTED_MATERIAL,
    other: mismatch("接続先サーバーに、この要求を受ける経路がありません"),
  },
  NOT_INITIALIZED: {
    message: "この教材は共有教材の一覧に載っていますが、共同編集サーバーにはまだ内容がありません。共有したアプリが最初の内容を送り終えていない可能性があります。",
    retryable: false,
    nextAction: "いまは読み書きできません（revision もまだありません）。利用者に、教材を共有したアプリでこの教材を開いて同期を終えてもらい、その後で読み直してください。",
  },
  EPOCH_CHANGED: {
    approve: {
      message: "読んだ後に、教材が以前の版へ戻されました。",
      retryable: true,
      nextAction: "教材を読み直し、戻された内容を確かめてから編集を作り直してください。",
    },
    other: {
      message: "教材が以前の版へ戻されている途中で、サーバーの切り替えが終わっていません。",
      retryable: true,
      nextAction: "少し待ってから、同じ引数で読み直してください。",
    },
  },
  DOCUMENT_IDENTITY_CHANGED: serverFault("共同編集サーバーで、この教材の保存場所に別の教材の記録があります"),
  PROTOCOL_ERROR: serverFault("共同編集サーバーに保存された教材の見出し（教材 ID・版・プロトコル）が読めません"),
  CYCLIC_DOCUMENT: serverFault("共同編集サーバーに保存された教材のデータで、要素が自分自身を含む形になっています"),
  MISSING_ENTITY: serverFault("共同編集サーバーに保存された教材のデータで、参照先の要素が見つかりません"),
  SCHEMA_MISMATCH: mismatch("サーバーにある教材の形式の版が、この CLI の形式と合いません"),
  PROTOCOL_MISMATCH: mismatch("CLI が送った共同編集のプロトコルの版を、サーバーが受け付けませんでした"),

  // The edit an approval sends.
  PROPOSAL_CONFLICT: {
    message: "読んだ後に、編集が前提にした部分（読んだブロックや、挿入する要素の ID）が変わりました。",
    retryable: true,
    nextAction: "教材を読み直し、変わった内容を確かめてから編集を作り直してください。だれも編集していないのに続く場合は、この CLI が知らない新しい項目がその部分にある可能性があるので、新しい sigma.cjs に替えてください。",
  },
  MISSING_PRECONDITION: {
    message: "編集が変える既存のブロック（またはページ設定）を読んだ記録が、承認に入っていませんでした。",
    retryable: true,
    nextAction: "変える対象を読み取りツールで読み直してから、同じ編集をし直してください。続く場合は CLI の不具合として利用者に伝えてください。",
  },
  INVALID_APPROVAL: {
    message: "承認の中身がサーバーの検査を通りませんでした（形が崩れているか、1回の変更や下書きが多すぎます）。",
    retryable: false,
    nextAction: "同じ編集は通りません。error.code と error.details を利用者に伝えてください。",
  },
  OPERATION_REUSED: {
    message: "同じ操作 ID で、別の内容の承認がすでに保存されています。",
    retryable: false,
    nextAction: "同じ引数で繰り返さないでください。教材を読み直して前の編集が入っているか確かめ、利用者に伝えてください。",
  },
  DOCUMENT_LIMIT: {
    message: "編集後の教材が、共有できる大きさか深さの上限を超えます。",
    retryable: false,
    nextAction: "同じ編集は通りません。利用者に、教材を分けるか内容を減らすよう伝えてください。",
  },
  PAYLOAD_LIMIT: {
    "asset-put": {
      message: "送った画像が大きすぎます（1枚 20MB まで）。",
      retryable: true,
      nextAction: "画像を小さくしてから入れ直してください。",
    },
    approve: {
      message: "1回の編集で送る内容が大きすぎます。",
      retryable: true,
      nextAction: "編集をいくつかに分けて、1回ずつ送ってください。",
    },
    other: mismatch("要求の大きさがサーバーの上限を超えました"),
  },
  DUPLICATE_ID: {
    message: "編集後の教材で、同じ ID の要素が2つになります。",
    retryable: true,
    nextAction: "教材を読み直し、ID が重ならないように編集を作り直してください。",
  },
  UNDRAWABLE_FORMULA: {
    message: "編集後の教材に、共有サーバーで描画できない数式があります。",
    retryable: false,
    nextAction: "数式をアプリで表示できる形に直してから、編集を作り直してください。",
  },
  INVALID_DOCUMENT: unstorable("教材全体の形が崩れています"),
  INVALID_ENTITY_LIST: unstorable("ID を持つ要素の並びに、ID の無い要素が混じっています"),
  INVALID_FIELD: unstorable("使えない名前の項目があります"),
  INVALID_JSON: unstorable("JSON として表せない値があります"),
  INVALID_RICH_TEXT: unstorable("文章の書式の形が崩れています"),
  INVALID_INLINE_NODE: unstorable("文中の要素の形が崩れています"),
  INVALID_REQUEST: {
    approve: {
      message: "承認の中身か編集後の教材が、サーバーの検査を通りませんでした（どの検査かは error.details.reason）。",
      retryable: false,
      nextAction: "同じ編集は通りません。error.code と error.details.reason を利用者に伝えてください。",
    },
    other: mismatch("要求の形がサーバーの検査を通りませんでした"),
  },
  INVALID_ID: mismatch("要求の中の ID（教材の ID や操作の ID）を、サーバーが受け付けませんでした"),
  INVALID_REVISION: mismatch("一覧の要求の since の値を、サーバーが受け付けませんでした"),

  // Images.
  MISSING_ASSET: {
    approve: {
      message: "編集後の教材が参照する画像のうち、共同編集サーバーに無いものがあります（error.details.missingAssetIds）。教材にもともとある画像を、入れたアプリがまだ送り終えていない可能性があります。",
      retryable: false,
      nextAction: `同じ編集は通りません。${IMAGE_NOT_SENT}`,
    },
    other: {
      message: "教材が参照するこの画像は、共同編集サーバーに保存されていません。画像を入れたアプリがまだ送り終えていないか、送信に失敗した可能性があります。",
      retryable: false,
      nextAction: `この画像は読めませんが、画像以外の内容は読み書きできます。${IMAGE_NOT_SENT}`,
    },
  },
  INVALID_ASSET_REFERENCE: {
    message: "編集後の教材に、保存された画像を指していない画像の参照があります（error.details.invalidAssetReferences）。",
    retryable: false,
    nextAction: "編集で入れた画像なら、insert_svg_image などのツールで入れ直してください。教材にもともとある画像なら、利用者に伝えてください。",
  },
  INVALID_ASSET: {
    "asset-put": {
      message: "サーバーに届いた画像の大きさが、送ると知らせた大きさと合いませんでした（送信が途中で切れた可能性があります）。",
      retryable: true,
      nextAction: "同じ引数で再試行してください。",
    },
    other: {
      message: "教材が参照する画像の ID が、画像の ID の形ではありません。",
      retryable: false,
      nextAction: "この画像は読めませんが、画像以外の内容は読み書きできます。利用者に伝えてください。",
    },
  },
  ASSET_TYPE: {
    message: "画像の種類が使えないか、中身が種類と合わないか、SVG に使えない要素があります（使えるのは PNG・JPEG・WebP・GIF・SVG）。",
    retryable: true,
    nextAction: "SVG なら script・外部参照・イベント属性を外し、安全な要素だけで描き直してから入れ直してください。",
  },
  IMMUTABLE_ASSET: {
    message: "同じ ID で中身の違う画像が、すでに保存されています。",
    retryable: false,
    nextAction: "この画像は送れません。CLI の不具合の可能性があるので、利用者に伝えてください。",
  },

  // How often.
  RATE_LIMIT: {
    message: "この利用者からこの教材への書き込みが、短い時間に多すぎます（アプリとトークンを合わせて数えます）。",
    retryable: true,
    nextAction: "数秒待ってから、同じ引数で再試行してください。",
  },
  AGENT_APPROVAL_LIMIT: {
    message: "このトークンでのこの教材への承認が、1分あたりの上限（30件）に達しました。",
    retryable: true,
    nextAction: "次の分になるまで待ってから、同じ引数で再試行してください。まとめられる変更は1回の編集にまとめてください。",
  },
  VERSION_UNAVAILABLE: {
    message: "エージェントの最初の編集の前に残す版を保存できなかったため、編集は保存されていません。",
    retryable: true,
    nextAction: ASK_AGAIN_LATER,
  },
  CATALOG_COPY_UNSUPPORTED: {
    message: "手書きのある SigmaDoc 2.1 の教材は、まだ共有フォルダの中で複製できません。",
    retryable: false,
    nextAction: "利用者に、アプリで開いて別名で保存してから共有するよう伝えてください。",
  },
  INK_SET_PENDING: {
    message: "この共有教材の手書きがまだそろっていないため、版を保存できません。",
    retryable: true,
    nextAction: "数秒待ってから、同じ引数で再試行してください。",
  },
  INK_PIN_INVALID: {
    message: "手書きの線の置き場所が、この教材では使えません (枠の無い図形への固定、ホワイトボードでの文字への固定など)。",
    retryable: false,
    nextAction: "線の置き場所を変えずに編集し直すか、利用者に伝えてください。",
  },
  INK_CHUNK_REQUIRED: notSent("手書きのまとまりより先に届いた層の受け付け"),
  INK_CHUNK_LIMIT: notSent("手書きのまとまりの書き込み"),
  INK_SET_GONE: notSent("手書きの組の読み込み"),
  INK_LAYER_HAS_STROKES: {
    message: "手書きの線が残っているページや層は、CLI からは消せません。",
    retryable: false,
    nextAction: "手書きのあるページや層を消さずに編集し直すか、利用者にアプリで消してもらってください。",
  },
  INK_CHUNK_CHANGED: notSent("手書きのまとめた書き込み"),
  INK_CHUNK_UNPLACED: notSent("手書きのまとめた書き込み"),
  INK_COMMIT_LIMIT: notSent("手書きのまとめた書き込み"),
  INK_LAYER_DUPLICATE: notSent("手書きのまとめた書き込み"),
  INK_STROKE_ID_TAKEN: notSent("手書きのまとめた書き込み"),
  INK_UNPLACE_MISMATCH: notSent("手書きのまとめた書き込み"),
  OVERLAY_CONTAINER_CHANGED: {
    message: "2.1 の共有教材では、図形の入れ物 (pageLayout.overlay.overlaySnapshot.shapes) を作る・置き換える・消す編集は受け付けられません。何も保存されていません。",
    retryable: false,
    nextAction: "図形の一覧の中だけを変える編集にするか、利用者に伝えてください。",
  },
  MISSING_OVERLAY_SHAPE_LIST: {
    message: "2.1 の共有教材の最初の状態に、図形の入れ物 (pageLayout.overlay.overlaySnapshot.shapes) がありません。",
    retryable: false,
    nextAction: "アプリを新しくしてから、共有をやり直してください。",
  },
  EARLIER_UPDATE_MISSING: {
    message: "この更新より前の更新が、まだサーバーに届いていません。何も保存されていません。",
    retryable: true,
    nextAction: "教材を読み直してから、同じ編集をもう一度送ってください。",
  },
  INK_SET_INCOMPLETE: notSent("版の復元と 2.1 への移行"),
  ALREADY_UPGRADED: notSent("2.1 への移行"),
  UPGRADE_CHANGES_CONTENT: notSent("2.1 への移行"),
  VERSION_UPGRADE_REQUIRED: {
    message: "この共有教材は SigmaDoc 2.0 で、手書き・区間・罫線の紙など 2.1 の内容は書けません。",
    retryable: false,
    nextAction: "2.1 の内容を使わずに編集し直すか、利用者にアプリでこの共有教材を 2.1 にしてもらってください。",
  },

  // Parts of the server this CLI never calls.
  ADMIN_REQUIRED: notSent("参加者と招待の管理"),
  OWNER_REQUIRED: notSent("版の保存と持ち主の復旧"),
  EDITOR_REQUIRED: notSent("版の復元"),
  BACKUP_UNAVAILABLE: notSent("版の一覧と読み出し"),
  AGENT_TOKEN_LIMIT: notSent("エージェント用トークンの発行"),
  ALREADY_INITIALIZED: notSent("共有を始めるときの最初の内容の送信"),
  INITIALIZATION_REQUIRED: notSent("共有を始めるときの最初の内容の送信"),
  CATALOG_RESPONSE: notSent("階層の共有"),
  INVALID_INVITATION: notSent("招待"),
  INVALID_ROLE: notSent("招待"),
  SHARE_LOCKED: notSent("人の利用者の読み書き（エージェント用トークンでは MEMBERSHIP_REQUIRED になります）"),
  TITLE_UNAVAILABLE: notSent("人の利用者の題名の同期（エージェント用トークンでは NOT_FOUND になります）"),
  AUTH_IDENTITY_CHANGED: notSent("アプリの同時編集の接続"),
  INVALID_AWARENESS: notSent("アプリの同時編集の接続"),
  ROOM_LIMIT: notSent("アプリの同時編集の接続"),
  INVALID_BATCH: notSent("アプリの編集の送信"),
  INVALID_ORIGIN: notSent("アプリの編集の送信"),
  METHOD_NOT_ALLOWED: notSent("ほかの経路"),
  BILLING_ACCOUNT_MISMATCH: notSent("課金"),
  BILLING_CONFIGURATION: notSent("課金"),
  BILLING_PRICE_MISMATCH: notSent("課金"),
  BILLING_RECONCILIATION_REQUIRED: notSent("課金"),
  BILLING_UNAVAILABLE: notSent("課金"),
  INVALID_WEBHOOK_PAYLOAD: notSent("課金の通知の受け取り"),
  INVALID_WEBHOOK_SIGNATURE: notSent("課金の通知の受け取り"),
  FORBIDDEN: notSent("個人データとワークスペースの保存"),
  INVALID_KEY: notSent("個人データとワークスペースの保存"),
  PRO_REQUIRED: {
    message: "この操作には所有者の Pro 契約が必要です。", retryable: false,
    nextAction: "共有先の所有者に契約を確認してもらってください。",
  },
  REVISION_MISMATCH: notSent("個人データとワークスペースの保存"),
  VOUCHER_MISMATCH: notSent("個人データとワークスペースの保存"),
  INVALID_DISPLAY_NAME: notSent("プロフィール"),
  MISSING_AVATAR: notSent("プロフィール"),
  UNSUPPORTED_AVATAR: notSent("プロフィール"),
  INTEGRATION_NOT_CONFIGURED: notSent("外部の問題検索との連携"),
  INVALID_CATEGORY: notSent("外部の問題検索との連携"),
  INVALID_LIMIT: notSent("外部の問題検索との連携"),
  INVALID_QUERY: notSent("外部の問題検索との連携"),
  INVALID_SORT: notSent("外部の問題検索との連携"),
  INVALID_UPSTREAM_RESPONSE: notSent("外部の問題検索との連携"),
  RESPONSE_LIMIT: notSent("外部の問題検索との連携"),
  UPSTREAM_REDIRECT: notSent("外部の問題検索との連携"),
  RETENTION_AUTHORITY_RESPONSE: notSent("保存期間の整理"),
  RETENTION_BATCH_LIMIT: notSent("保存期間の整理"),
  RETENTION_CONFIGURATION: notSent("保存期間の整理"),
  RETENTION_OBJECT_SCOPE: notSent("保存期間の整理"),
  RETENTION_ROOM_FAILED: notSent("保存期間の整理"),
  RETENTION_UNAVAILABLE: notSent("保存期間の整理"),
};

/** The codes this CLI gives a meaning of their own. */
export const KNOWN_REFUSALS: readonly string[] = Object.keys(REFUSALS);

/** What a refusal means at `request`; undefined for a code this CLI does not know. */
export function refusalMeaning(code: string, request: ServerRequest | undefined): RefusalMeaning | undefined {
  if (!Object.hasOwn(REFUSALS, code)) return undefined;
  const entry = REFUSALS[code as keyof typeof REFUSALS];
  return "message" in entry ? entry : (request && entry[request]) ?? entry.other;
}

/** What the HTTP status alone says, for a code this CLI does not know (one of an older or newer server). */
export function statusMeaning(status: number): RefusalMeaning {
  const unknown = "この CLI の知らない理由なので、HTTP の状態から判断しています。";
  if (status === 401) return {
    message: `${unknown}認証が通りませんでした。`, retryable: false,
    nextAction: "利用者に、エージェント用トークンが使える状態か確かめてもらってください。",
  };
  if (status === 403) return {
    message: `${unknown}この操作は許されませんでした。`, retryable: false,
    nextAction: "利用者に、トークンの権限と教材の共有を確かめてもらってください。",
  };
  if (status === 404) return {
    message: `${unknown}要求した対象がサーバーにありません。`, retryable: false,
    nextAction: "sigma list で教材を確かめ、分からなければ利用者に伝えてください。",
  };
  if (status === 429) return {
    message: `${unknown}要求が多すぎます。`, retryable: true,
    nextAction: "error.details.retryAfterSeconds（無ければ1分）待ってから再試行してください。",
  };
  if (status >= 500) return {
    message: `${unknown}サーバーで問題が起きました。`, retryable: true,
    nextAction: "時間をおいて再試行してください。続く場合は error.code を利用者に伝えてください。",
  };
  return {
    message: `${unknown}サーバーが要求を受け付けませんでした。`, retryable: false,
    nextAction: "同じ要求を繰り返さず、error.code と error.details を利用者に伝えてください。",
  };
}

function refusal(error: CollaborationHttpError): CliFailure {
  // The server's code as the app reads it: a known code (whatever the status), else HTTP_<status>.
  const code = error.message;
  const reason = readRefusalReason(error.details.reason);
  const request = failedRequest(error) ?? error.details.action;
  // A check the server throws as a plain error is answered INVALID_REQUEST, with its code as the reason.
  const named = code === "INVALID_REQUEST" && reason && Object.hasOwn(REFUSALS, reason) ? reason : code;
  const retryAt = error.details.retryAt;
  const meaning = named === "FREE_DOCUMENT_LIMIT" && retryAt
    ? { message: "作成途中の教材で無料枠が埋まっています。", retryable: true, nextAction: "error.details.retryAt 以降に同じ引数で再試行してください。" }
    : refusalMeaning(named, failedRequest(error)) ?? statusMeaning(error.status);
  const { missingAssetIds, invalidAssetReferences } = error.details;
  return {
    code,
    message: `共同編集サーバーが要求を断りました: ${code}${reason && reason !== code ? `（${reason}）` : ""}。${meaning.message}`,
    retryable: meaning.retryable,
    nextAction: meaning.nextAction,
    details: {
      status: error.status,
      ...(retryAt !== undefined ? { retryAt } : {}),
      ...(reason && reason !== code ? { reason } : {}),
      ...(request ? { request } : {}),
      ...(error.retryAfterMs > 0 ? { retryAfterSeconds: Math.ceil(error.retryAfterMs / 1000) } : {}),
      ...(missingAssetIds ? { missingAssetIds } : {}),
      ...(invalidAssetReferences ? { invalidAssetReferences } : {}),
    },
  };
}

const CLIENT_NEXT_ACTIONS: Record<string, { retryable: boolean; nextAction: string }> = {
  AGENT_TOKEN_REQUIRED: {
    retryable: false,
    nextAction: "SIGMA_AGENT_TOKEN を設定するか、`node sigma.cjs login < token-file` でトークンを保存してから再実行してください。",
  },
  AGENT_TOKEN_FILE_INVALID: {
    retryable: false,
    nextAction: "保存済みトークンファイルを所有者のみ読み取れる通常ファイル（chmod 600）にするか、SIGMA_AGENT_TOKEN を設定してください。",
  },
  TOKEN_STDIN_REQUIRED: {
    retryable: false,
    nextAction: "`printf '%s' \"$TOKEN\" | node sigma.cjs login` のように標準入力からトークンを渡してください。",
  },
  AGENT_TOKEN_INVALID: {
    retryable: false,
    nextAction: "改行や不正文字を含まないエージェント用トークン（sga_ で始まるもの）を SIGMA_AGENT_TOKEN に設定してください。",
  },
  SERVER_URL_REQUIRED: {
    retryable: false,
    nextAction: "SIGMA_COLLABORATION_URL に共同編集サーバーの HTTPS オリジンを指定してください。",
  },
  SERVER_URL_INVALID: {
    retryable: false,
    nextAction: "SIGMA_COLLABORATION_URL にパスやクエリを含まない HTTPS オリジンを指定してください（ローカルテストのみ http://127.0.0.1 可）。",
  },
  SERVER_REVISION_INVALID: {
    retryable: false,
    nextAction: "SIGMA_COLLABORATION_REVISION の指定を外してください。指定が無ければ、CLI がサーバーとの互換を内容で確かめます。",
  },
  SERVER_UNAVAILABLE: { retryable: true, nextAction: "接続を確かめ、同じ引数で再試行してください。" },
  AGENT_TOKENS_UNSUPPORTED: { retryable: false, nextAction: "接続先のサーバーが対応するまで使えないことを利用者に伝えてください。" },
  SERVER_REVISION_MISMATCH: {
    retryable: false,
    nextAction: "SIGMA_COLLABORATION_REVISION の指定を外してください。指定が無ければ、CLI がサーバーとの互換を内容で確かめます。",
  },
  SERVER_CONTRACT_UNAVAILABLE: { retryable: true, nextAction: "少し待ってから、同じ引数で再試行してください。続く場合は利用者に伝えてください。" },
  SERVER_CONTRACT_UNREADABLE: {
    retryable: false,
    nextAction: "再試行しても通りません。SIGMA_COLLABORATION_URL を指定しているなら接続先が正しいか確かめ、正しければサーバー側の問題として利用者に伝えてください。",
  },
  CLI_CONTRACT_MISSING: { retryable: false, nextAction: "`pnpm run sigma:build` で作った sigma.cjs か、配布されている sigma.cjs を使ってください。" },
  DOCUMENT_UNSUPPORTED: {
    retryable: false,
    nextAction: "新しい sigma.cjs に替えて読み直してください。すでに最新なら、error.code と error.details を利用者に伝えてください。",
  },
  CHROMIUM_NOT_FOUND: {
    retryable: false,
    nextAction: `node sigma.cjs setup-chromium（非 root Linux では sudo を使わずヘッドレスシェルのみ導入。OS ライブラリも一緒に入れる場合は --with-deps または ${CHROMIUM_INSTALL_COMMAND}、OS ライブラリ単体は ${CHROMIUM_INSTALL_DEPS_COMMAND}）で Chromium を入れるか、${CHROMIUM_ENV} に Chromium の実行ファイルを指定してから再試行してください。`,
  },
  CHROMIUM_LAUNCH_TIMEOUT: {
    retryable: true,
    nextAction: "実行環境の負荷を確認してください。必要なら SIGMA_PDF_LOAD_TIMEOUT_MS を最大 900000 まで増やして再試行してください。",
  },
  CHROMIUM_LAUNCH_FAILED: {
    retryable: false,
    nextAction: `必要な OS の共有ライブラリが足りないときは管理者権限で ${CHROMIUM_INSTALL_DEPS_COMMAND} を実行するか、明示的に node sigma.cjs setup-chromium --with-deps（または ${CHROMIUM_INSTALL_COMMAND}）で入れ直してから再試行してください。`,
  },
  CHROMIUM_INSTALL_FAILED: {
    retryable: false,
    nextAction: `ネットワーク接続と npx を確認して再試行するか、${CHROMIUM_INSTALL_SHELL_COMMAND}（Linux で OS ライブラリも必要な場合は ${CHROMIUM_INSTALL_DEPS_COMMAND}）を手動で実行し、または既存のブラウザを ${CHROMIUM_ENV} に指定してください。`,
  },
  PDF_ASSETS_MISSING: { retryable: false, nextAction: "PDF 用の表示部品を含めてビルドした sigma.cjs を利用者に用意してもらってください。" },
  PDF_FONTS_MISSING: { retryable: false, nextAction: "PDF 用の表示部品とフォントを含めてビルドした sigma.cjs を利用者に用意してもらってください。" },
  PDF_MATH_NEGATION_MISSING: { retryable: false, nextAction: "指定の数式の書体を標準に戻し、local check --paper で否定記号の欠落がないことを確かめてから出力してください。" },
  PDF_IMAGE_UNAVAILABLE: { retryable: false, nextAction: "読めない画像がある教材です。アプリで教材の画像が表示されるか確かめるよう利用者に伝えてください。" },
  PDF_LAYOUT_FAILED: { retryable: true, nextAction: "同じ引数で一度だけ再試行し、また失敗したら message を利用者に伝えてください。" },
  INVALID_OUTPUT: { retryable: false, nextAction: "書き込める場所の .pdf ファイルまたは出力先フォルダを指定し直してください。" },
  INTERRUPTED: {
    retryable: true,
    nextAction: "この実行で書き出したものは片付けてあります。同じコマンドで実行し直せます（利用者が止めたときは、実行し直す前に利用者に確かめてください）。",
  },
  INVALID_INPUT: { retryable: false, nextAction: "`node sigma.cjs --help` または `node sigma.cjs help <command>` で引数とオプションを確認してください。" },
  INVALID_DRAFT: { retryable: false, nextAction: "`node sigma.cjs call <tool> --dry-run --draft-out <file>` で作成した下書き JSON を指定してください。" },
  NOT_FOUND: { retryable: false, nextAction: "指定した対象が存在するか `list` / `tools` / `skill list` で確認してください。" },
  SKILL_REQUIRED: { retryable: false, nextAction: "`node sigma.cjs skill list` で同梱スキルを確認し、不足スキルを用意または読み込み直してから再実行してください。" },
  REVISION_MISMATCH: { retryable: true, nextAction: "`node sigma.cjs read <fileId>` で最新の revision を読み直してから再実行してください。" },
  PERMISSION_DENIED: { retryable: false, nextAction: "`node sigma.cjs status` でトークンの権限を確認し、必要なら利用者に書き込み権限のあるトークンを発行してもらってください。" },
  [STORAGE_FULL_CODE]: {
    retryable: true,
    nextAction: "不要なキャッシュを整理するか、ディスクの空き容量を確保してから再実行してください。",
  },
  [STORAGE_WRITE_UNAVAILABLE_CODE]: {
    retryable: false,
    nextAction: "保存先の書き込み権限と空き容量を確認してから再実行してください。",
  },
};

/** What the CLI reports for a failure: the server's own code and reason, and what to do next. */
export function describeFailure(error: unknown): CliFailure {
  if (error instanceof CollaborationHttpError) return refusal(error);
  if (error instanceof StorageWriteError) {
    const { code, message, retryable, nextAction, details } = error.failure;
    return { code, message, retryable, nextAction, details: { ...details } };
  }
  // A raw ENOSPC/EDQUOT can include a path or file content in its message. Replace it with fixed guidance.
  const storageFailure = storageWriteFailure(error);
  if (storageFailure) {
    const { code, message, retryable, nextAction, details } = storageFailure;
    return { code, message, retryable, nextAction, details: { ...details } };
  }
  if (error instanceof AgentCliError) {
    return {
      code: error.code,
      message: error.message,
      ...(CLIENT_NEXT_ACTIONS[error.code] ?? { retryable: false, nextAction: "メッセージを利用者に伝え、指示を待ってください。" }),
      ...(error.nextAction ? { nextAction: error.nextAction } : {}),
      ...(error.details ? { details: { ...error.details } } : {}),
    };
  }
  return {
    code: "CLI_FAILED",
    message: error instanceof Error ? error.message : String(error),
    retryable: false,
    nextAction: "メッセージを利用者に伝え、指示を待ってください。",
  };
}

export function serverFailureResult(failure: ServerFailure): CallToolResult {
  return toolFailure(describeFailure(failure));
}

function failureCode(result: CallToolResult): unknown {
  const error = (result.structuredContent as { error?: { code?: unknown } } | undefined)?.error;
  return error?.code;
}

/**
 * A tool call that failed after the server refused its last request fails for the server's reason. The
 * step in between only guesses (the shared approval reads any refusal as a failed sync), and its guess
 * would tell an agent to retry a revoked token. A result that already carries the server's code keeps
 * its own details (the approval limit's retry time).
 */
export function withServerFailure(result: CallToolResult, failure: ServerFailure | undefined): CallToolResult {
  if (!result.isError || !failure) return result;
  return failureCode(result) === describeFailure(failure).code ? result : serverFailureResult(failure);
}
