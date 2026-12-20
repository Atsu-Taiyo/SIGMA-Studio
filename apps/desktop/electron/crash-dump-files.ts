import { copyFileSync, mkdirSync, readdirSync, rmSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * 「エラーの記録を送る」がオフの間に落ちた分の minidump を、Sentry が読むフォルダから手元用のフォルダへ移す。
 * Sentry は始まるときに、読むフォルダの minidump を落ちた時期を問わず全部送る。
 */

/** Crashpad が書き終えた minidump を置くフォルダ (macOS・Linux は completed と pending、Windows は reports)。 */
const FINISHED_DUMP_DIRS = ["completed", "pending", "reports"];
/** 手元用のフォルダの中で、移した minidump を置く場所。Crashpad 自身が使う名前を避ける。 */
const KEPT_DIR_NAME = "opted-out";
/** 移した分を残す数。Crashpad の古いものを消す処理は、ここには効かない。 */
const MAX_KEPT_DUMPS = 20;

function keptDirectory(localDirectory: string): string {
  const directory = path.join(localDirectory, KEPT_DIR_NAME);
  mkdirSync(directory, { recursive: true });
  return directory;
}

function pruneKeptDumps(directory: string): void {
  const dumps = readdirSync(directory)
    .filter(name => name.endsWith(".dmp"))
    .map(name => ({ file: path.join(directory, name), modified: statSync(path.join(directory, name)).mtimeMs }))
    .sort((a, b) => b.modified - a.modified);
  for (const { file } of dumps.slice(MAX_KEPT_DUMPS)) rmSync(file, { force: true });
}

/** Sentry が読み終えて消す minidump を、手元用のフォルダに書く。 */
export function keepCrashDump(localDirectory: string, fileName: string, data: string | Uint8Array): void {
  try {
    const directory = keptDirectory(localDirectory);
    writeFileSync(path.join(directory, path.basename(fileName)), data);
    pruneKeptDumps(directory);
  } catch (error) {
    console.error("[desktop] a crash dump could not be kept", error);
  }
}

/** Sentry が読むフォルダの minidump を手元用のフォルダへ移す。`since` を渡すと、その時刻より後に書かれた分だけを移す。 */
export function moveCrashDumps(sentryDirectory: string, localDirectory: string, since = 0): void {
  for (const name of FINISHED_DUMP_DIRS) {
    const directory = path.join(sentryDirectory, name);
    let files: string[];
    try {
      files = readdirSync(directory).filter(file => file.endsWith(".dmp"));
    } catch {
      continue; // フォルダが無い
    }
    for (const file of files) {
      const source = path.join(directory, file);
      try {
        if (statSync(source).mtimeMs < since) continue;
        const destination = path.join(keptDirectory(localDirectory), file);
        try {
          renameSync(source, destination);
        } catch {
          // Windows では、ほかのプログラムが開いている間は名前を変えられないことがある。
          copyFileSync(source, destination);
          rmSync(source);
        }
        pruneKeptDumps(path.dirname(destination));
      } catch (error) {
        console.error("[desktop] a crash dump could not be moved", error);
      }
    }
  }
}
