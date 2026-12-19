import fs from "node:fs";
import path from "node:path";

/**
 * 画面や子プロセス (GPU・utility など) が落ちた理由を、利用者の手元に残す。
 *
 * 配布版は端末を持たないので、console に出しても誰にも見えない。Windows で窓が消える報告を
 * 調べるには「何が・どんな理由で・どの終了コードで落ちたか」が要るので、データフォルダの
 * `logs/process-gone.jsonl` に 1 行ずつ足す。外へは送らない。大きくなりすぎたら古い分を捨てる。
 */
const MAX_LOG_BYTES = 256 * 1024;

export function appendProcessGoneLog(
  logsDir: string,
  kind: "renderer" | "child",
  details: object,
  now: Date = new Date(),
): void {
  try {
    fs.mkdirSync(logsDir, { recursive: true });
    const file = path.join(logsDir, "process-gone.jsonl");
    try {
      if (fs.statSync(file).size > MAX_LOG_BYTES) fs.renameSync(file, `${file}.old`);
    } catch {
      // まだ無い。
    }
    fs.appendFileSync(file, `${JSON.stringify({ at: now.toISOString(), kind, ...details })}\n`, "utf8");
  } catch {
    // 記録できなくてもアプリは続ける。
  }
}
