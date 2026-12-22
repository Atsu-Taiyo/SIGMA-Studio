import { readFile, writeFile } from "node:fs/promises";
import type { SigmaDocument } from "@/features/document";
import { mergeEntity3 } from "@/features/document/application/three-way-merge";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { settleNotebookEdit } from "@/lib/notebook";
import { AgentCliError } from "./agent-client";
import { assertNothingLost } from "./document-loss";
import type { SharedLibrary } from "./shared-library";

const input = (message: string) => new AgentCliError("INVALID_INPUT",message,
  "共有した時点のコピー、編集中のノート、共有先と、新しい出力ファイルを確認してください。");

async function readNote(path:string) {
  if (!/\.sigma$/i.test(path)) throw input(".sigma ファイルを指定してください。");
  const source = JSON.parse(await readFile(path,"utf8"));
  const doc = parseSigmaDocument(source);
  assertNothingLost(source,doc);
  return doc;
}

/** Read-only on both sides. No automatic write-back, including for an unambiguous result. */
export async function reviewNotebook(basePath:string, localPath:string, returned:string, out:string,
  library?:Pick<SharedLibrary,"snapshot"|"readImageSource">) {
  if (!/\.sigma$/i.test(out)) throw input("出力先には新しい .sigma 名を指定してください。");
  const base = await readNote(basePath);
  const local = await readNote(localPath);
  if (base.docId !== local.docId) throw input("共有時点と現在のノートのIDが異なります。");
  let remote:SigmaDocument;
  let revision:number|undefined;
  if (library) {
    const snapshot = await library.snapshot(returned);
    remote = structuredClone(snapshot.document);
    revision = snapshot.revision;
    const assets = remote.pageLayout?.overlay?.overlaySnapshot?.assets ?? {};
    for (const asset of Object.values(assets)) {
      if (!asset.props.src.startsWith("sigma-doc-storage://")) continue;
      const src = await library.readImageSource(returned,asset.props.src);
      if (!src) throw input("共有画像を取得できませんでした。");
      asset.props.src=src;
      delete asset.props.storage;
    }
  } else remote = await readNote(returned);
  if (base.docId !== remote.docId) throw input("別の文書の変更を取り込むことはできません。");
  const mergeable=(doc:SigmaDocument)=>{const copy={...doc};delete copy.updatedAt;return copy;};
  const {value,report}=mergeEntity3(mergeable(base),mergeable(local),mergeable(remote));
  if (report.duplicateIds.length) throw input("IDが重複するため統合できません。");
  const merged=parseSigmaDocument(settleNotebookEdit({...value,updatedAt:new Date().toISOString()},local));
  assertNothingLost(value,merged);
  const conflict=report.overlaps.length>0 || report.capped || report.editBeatsDelete.length>0;
  await writeFile(out,JSON.stringify(merged),{flag:"wx",mode:0o600});
  return {out,revision,reviewRequired:conflict,report,sourceFilesChanged:false};
}
