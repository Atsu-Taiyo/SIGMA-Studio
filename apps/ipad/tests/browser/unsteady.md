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

いまはありません。

## 直した

| 試験 | 原因 | 直し |
|---|---|---|
| `sections.spec.ts` the cutting changes nothing on the paper (1) と the cutting changes nothing on the paper (2) | アプリの不具合。開いた直後の、まだ決まっていない行に図形を付けていた | 字体とページ割りが決まるのを待つ（#1107 と #1128） |
| `view.spec.ts` the buttons keep the middle of the screen | アプリの不具合。「拡大」を続けて押すと、見ていた所がずれた | 動いている途中の紙の場所から計らず、止まる所から計る |
| `shared-ink.spec.ts` 箱を書いている間は、変換の途中に相手の線が届いても、つなぎ直しても、相手が取り消しても、そのまま書き続けられる | アプリの不具合。忙しいときに、置いた箱を書く画面が先に消えた | 置いた箱を書き終えるまで、書く画面を残す |
| `text-boxes.spec.ts` テキストの道具の間、本文は押した所の文字のほかは書き込めない（Scribble も箱にだけ入る） | 同上 | 同上 |
| `page-figures.spec.ts` 前のページに行を足しても、足したページの物は動かない | アプリの不具合。本文を押してからカーソルが入るまでに打つと、消えた | 押したその場でカーソルを入れる（#1138） |
| `page-figures.spec.ts` 足したページの空の段落は、ページの数も、本文・手書き・図形の位置も変えない | 試験。落ち着く前の絵を読んだ | 続けて同じになってから読む（`atRest`） |
| `pages.spec.ts` 本文が次のページへ続く紙は、どのページを引いてもまとめて動き、間には何も入らない | 試験。描き直している途中の一覧を読んだ | 同上（`listPlaces`） |
| `insert.spec.ts` 拡大した紙でセルがずれず、キーボードの上で変換を続けられる | 試験。紙と編集画面の場所を、別の瞬間に読んだ | 同じ瞬間に読む |
| `hover.spec.ts` なげなわと図形の道具では、押すと選ばれる図形に印が付き、押すとそれが選ばれる | 試験。道具が替わる前に1回だけペンを近づけた | 印が付くまでペンを近づける |
| `same-selection.spec.ts` a figure which is dragged shows the guides of the editor of the material | 試験。引いている途中の線を読んだ | 引き終わりの絵になってから読む |
| `replace.spec.ts` すべて置き換えると、箱は文字に合った大きさになり、一度で元に戻せる | 試験。測り直している途中の、箱の高さを読んだ | 測り直されるのを待つ（#1128） |
| `files.spec.ts` テキストでコピーした教材を貼ると、写真ごと同じ教材になる。消した写真は入らない | 試験。開いたダイアログが最初のコマで焦点を移す前に、欄へ貼った | 焦点が移ってから貼る（`opened`） |

置いた箱や押した本文に打つ試験は `writeAt` を使います。カーソルが押した所に入ってから打ちます。
