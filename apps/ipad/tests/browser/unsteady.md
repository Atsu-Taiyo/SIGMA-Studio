# まれに落ちる試験

CI の [iPad](../../../../.github/workflows/ipad.yml) は、落ちた試験だけを、同じ実行の中で1回だけ流し直します。

- 2回とも落ちたら赤です。
- 1回目だけ落ちた試験は、名前と理由を「iPad tests」の要約に毎回出します（`falls.mjs`）。下の一覧に無い名前が出たら、原因を調べて足します。
- その PR で足した、または変えた試験ファイルは流し直しません。新しい試験の揺れは、入れる前に直します。
- 1回目に4件以上落ちた実行は、流し直しで通っても赤です。

手元では流し直しません。

**やめる条件**: 「まだ直していない」が空になり、20回続けて1回目で全部通ったら、流し直しと `falls.mjs` を外します。直近の20回は次で見ます。

```sh
for run in $(gh run list --workflow ipad.yml --status completed --limit 20 --json databaseId --jq '.[].databaseId'); do
  gh run download "$run" --pattern 'ipad-report-*' --dir "tmp/falls/$run" && node apps/ipad/tests/browser/falls.mjs "tmp/falls/$run"
done
```

## まだ直していない

`@unsteady` の付いた試験は落ちる回数が多いので、直るまで「not required」に分けています。

| 試験 | 原因 |
|---|---|
| `view.spec.ts` the buttons keep the middle of the screen | アプリの不具合。「拡大」を続けて押すと、見ていた所がずれる |
| `shared-ink.spec.ts` 箱を書いている間は、変換の途中に相手の線が届いても、つなぎ直しても、相手が取り消しても、そのまま書き続けられる（`@unsteady`） | アプリの不具合。忙しいときに、置いた箱を書く画面が先に消える |
| `pages.spec.ts` 本文が次のページへ続く紙は、どのページを引いてもまとめて動き、間には何も入らない | 試験。描き直している途中の一覧を読む |
| `insert.spec.ts` 拡大した紙でセルがずれず、キーボードの上で変換を続けられる | 試験。紙と編集画面の場所を、別の瞬間に読む |
| `hover.spec.ts` なげなわと図形の道具では、押すと選ばれる図形に印が付き、押すとそれが選ばれる | 試験。道具が替わる前に1回だけペンを近づける |

## 直した

| 試験 | 原因と直し方 |
|---|---|
| `sections.spec.ts` the cutting changes nothing on the paper (1) と the cutting changes nothing on the paper (2) | アプリの不具合。開いた直後の、まだ決まっていない行に図形を付けていた。字体とページ割りが決まるのを待つ（#1107 と #1128） |
| `page-figures.spec.ts` 前のページに行を足しても、足したページの物は動かない | 試験。カーソルが入るのを待ってから打つ（#1128） |
| `page-figures.spec.ts` 足したページの空の段落は、ページの数も、本文・手書き・図形の位置も変えない | 試験。紙が落ち着いてから絵を読む（#1128） |
| `replace.spec.ts` すべて置き換えると、箱は文字に合った大きさになり、一度で元に戻せる | 試験。箱の高さが測り直されるのを待つ（#1128） |
| `files.spec.ts` テキストでコピーした教材を貼ると、写真ごと同じ教材になる。消した写真は入らない | 試験。開いたダイアログが焦点を受け取る前に、欄へ入れていた |
