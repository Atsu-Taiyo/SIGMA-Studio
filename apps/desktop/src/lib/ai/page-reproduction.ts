/**
 * 「この紙面を再現して」と頼まれた依頼かを、利用者の指示から見る。当たった依頼にだけ、
 * 元のページの寸法と再現の手順を渡す (要約や採点のように、紙面を作らない依頼には要らない)。
 * 日本語・英語とも、その言語で実際に打たれる語を並べる。
 */
const PAGE_REPRODUCTION_PATTERN = /再現|復元|模写|そのまま|そっくり|同じ(?:よう|レイアウト|見た目|形|紙面|もの|感じ)|レイアウト|紙面|書き?写|写して|写し取|転記|文字起こし|トレース|clone|replicat|reproduc|recreat|re-create|same layout|as[- ]is|look(?:s)? (?:exactly )?(?:like|the same)|layout|transcrib/i;

export function asksToReproducePage(instruction: string): boolean {
  return PAGE_REPRODUCTION_PATTERN.test(instruction);
}
