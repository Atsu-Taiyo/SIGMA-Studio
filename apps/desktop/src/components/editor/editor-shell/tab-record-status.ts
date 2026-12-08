/**
 * タブの記録を出したあとに見せる状態の文。記録を受け付けてから書くまでにサインインしているアカウントが
 * 変わると、記録は書かれない (`ACCOUNT_CHANGED`)。そのときは成功の文の代わりに、記録していないことを出す。
 */
export function statusAfterTabRecord(recorded: unknown, success: string, t: (key: "status.tabsNotRecordedAccountChanged") => string): string {
  return (recorded as { error?: unknown } | null | undefined)?.error === "ACCOUNT_CHANGED" ? t("status.tabsNotRecordedAccountChanged") : success;
}
