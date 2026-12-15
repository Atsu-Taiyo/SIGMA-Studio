/**
 * 公開サイトのリンク (`sigma-studio://open?url=…`) から取った教材を、このPCの新しい教材にする前の仕上げ。
 * Electron main が、保存と描画の前に通す (`electron/material-link.ts`)。renderer はこの中身を受け取らない。
 */
import {
  ensurePageLayout,
  repairDuplicateTopLevelIds,
  type DocumentBlockClock,
  type DocumentBlockIdFactory,
  type SigmaDocument,
} from "@/features/document";
import { createCurrentLocaleTranslator } from "@/lib/i18n";
import { classifyFigureIssues } from "@/lib/figure-compatibility";
import { recoverSigmaDocument, type SigmaDocumentRecoveryIssue } from "@/lib/sigma-doc-schema";

const te = createCurrentLocaleTranslator("error");

export interface LinkedMaterial {
  unsupportedSource?: string;
  document: SigmaDocument;
  /** 直して読んだ所と、外した画像。開いた後に、ほかの教材を開いたときと同じ形で知らせる。 */
  recoveryIssues: SigmaDocumentRecoveryIssue[];
}

/** 共有教材の画像の参照。実体は共有サーバーと、その共有教材のセッションの手元の写しにしか無い。 */
const SHARED_STORAGE_SOURCE = /^\s*sigma-doc-storage:/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSharedStorageImage(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && isRecord(value.props) && typeof value.props.src === "string" && SHARED_STORAGE_SOURCE.test(value.props.src);
}

/**
 * 共有ストレージの画像 (`sigma-doc-storage://…`) を、教材から外す。
 *
 * 外から来た教材は、教材に入った画像 (data URL) だけで描く。共有ストレージの参照を残すと、描くときに
 * アプリの `sigma-doc-storage:` の窓口が、利用者が開いている共有教材の手元の写しを読み、まだ無ければ
 * 利用者のアカウントで共有サーバーへ取りに行く。外した画像は、ファイルを開いたときの `file:` や外部の
 * URL の画像と同じ扱いになる: 画像の項目ごと落とし、図形は残る (画像だけ描かれない)。どれを外したかは
 * 復旧の知らせ (`overlayAsset`) で伝える。
 * 復旧 (`recoverSigmaDocument`) を通った後の画像は data URL か共有ストレージの参照だけなので、外した後に
 * 残るのは教材に入った画像だけになる。画像の項目はページ・ヘッダー・フッター以外の場所にもありうるので、
 * 文書全体をたどる。
 */
export function withoutSharedStorageImages(document: SigmaDocument): { document: SigmaDocument; issues: SigmaDocumentRecoveryIssue[] } {
  const issues: SigmaDocumentRecoveryIssue[] = [];
  const dropped = (image: Record<string, unknown>, path: Array<string | number>) => issues.push({
    kind: "overlayAsset",
    path,
    ...(typeof image.id === "string" ? { id: image.id } : {}),
    ...(typeof image.type === "string" ? { type: image.type } : {}),
    message: te("schemaRecovery.dropped.overlayAsset"),
  });
  const visit = (value: unknown, path: Array<string | number>): unknown => {
    if (Array.isArray(value)) {
      const next: unknown[] = [];
      let changed = false;
      value.forEach((child, index) => {
        if (isSharedStorageImage(child)) {
          dropped(child, [...path, index]);
          changed = true;
          return;
        }
        const visited = visit(child, [...path, index]);
        changed ||= visited !== child;
        next.push(visited);
      });
      return changed ? next : value;
    }
    if (!isRecord(value)) return value;
    let next: Record<string, unknown> | null = null;
    for (const [key, child] of Object.entries(value)) {
      if (isSharedStorageImage(child)) {
        next ??= { ...value };
        delete next[key];
        dropped(child, [...path, key]);
        continue;
      }
      const visited = visit(child, [...path, key]);
      if (visited !== child) (next ??= { ...value })[key] = visited;
    }
    return next ?? value;
  };
  return { document: visit(document, []) as SigmaDocument, issues };
}

/**
 * 取った中身を、このPCに作る新しい教材にする。SigmaDoc として読めなければ null。
 * 教材の id は新しくし (既存の教材を上書きしない)、題名は教材自身の題名にする (URL のファイル名は
 * `todai-2022-rikei-5.sigma` のような置き場所の名前で、題名が無いときだけ使う)。
 */
export function prepareLinkedMaterial(
  value: unknown,
  options: { fileName: string; ports: DocumentBlockClock & DocumentBlockIdFactory; createDocumentId(): string },
): LinkedMaterial | null {
  const recovered = recoverSigmaDocument(value);
  if (!recovered.ok) return null;
  const { document, issues } = withoutSharedStorageImages(recovered.document);
  const diagnosis = classifyFigureIssues(recovered.issues);
  const fileTitle = options.fileName.replace(/\.sigma$/i, "").trim();
  return {
    document: repairDuplicateTopLevelIds(ensurePageLayout({
      ...document,
      docId: options.createDocumentId(),
      metadata: { ...document.metadata, title: document.metadata.title.trim() || fileTitle || "material" },
      updatedAt: options.ports.now(),
    }), options.ports),
    ...(diagnosis.readOnlyReason ? { unsupportedSource: JSON.stringify(withoutSharedStorageImages(value as SigmaDocument).document) } : {}),
    recoveryIssues: [...diagnosis.recoveryIssues, ...issues],
  };
}
