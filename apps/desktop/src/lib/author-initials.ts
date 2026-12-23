export function getAuthorInitial(name: string): string {
  const trimmed = name.trim();
  return (trimmed[0] ?? "G").toUpperCase();
}

/**
 * アイコンの頭文字。英字の名前は姓名の頭文字 2 つ (Atsushi Kim → AK)、メールアドレスは
 * `.` や `_` で区切った名前の部分から取る (hanako.sato@… → HS)。漢字・かなは 1 文字 (佐藤 花子 → 佐)。
 */
export function getAuthorInitials(name: string): string {
  const trimmed = name.trim();
  const local = trimmed.includes("@") ? trimmed.slice(0, trimmed.indexOf("@")) : trimmed;
  const words = local.split(/[\s._\-+]+/u).filter(Boolean);
  if (words.length >= 2 && words.slice(0, 2).every((word) => /^[A-Za-z]/.test(word))) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  return getAuthorInitial(words[0] ?? trimmed);
}
