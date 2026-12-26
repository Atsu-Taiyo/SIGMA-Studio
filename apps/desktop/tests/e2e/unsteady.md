# まれに落ちる試験

CI の [Browser](../../../../.github/workflows/browser.yml) は、落ちた試験だけを、同じ実行の中で1回だけ流し直します。

- 2回とも落ちたら赤です。
- 1回目だけ落ちた試験は、名前と理由を「Browser tests」の要約に毎回出します（`scripts/ci-summarize-playwright.mjs`）。「まだ直していない」に無い名前には「not listed」と出るので、原因を調べて直します。直したのにまた落ちた試験も同じです。
- その PR で足した、または変えた試験ファイルが1回目に落ちたら、流し直しで通っても赤です。新しい試験の揺れは、入れる前に直します。
- 1回目に4件以上落ちた実行は、流し直しで通っても赤です。
- 原因の分からない試験は、main で20回続けて落ちなければ「まだ直していない」から外します。

手元では流し直しません。

**落ちた回の記録**: 流し直しで通っても、落ちた回の記録が、その実行に7日残ります。試験ごとのフォルダに、落ちたときの画面（`test-failed-1.png`）と、1回目の操作ごとの画面の状態・通信・コンソール（`trace.zip`）があります。1回目で全部通れば、何も残りません。

```sh
gh run download <実行の番号> --pattern 'browser-e2e-*' --dir tmp/browser-e2e
pnpm --filter @sigma-studio/desktop exec playwright show-trace "$PWD"/tmp/browser-e2e/<組>/<試験>/trace.zip
```

窓を開かずに読むときは、`show-trace` の代わりに `trace open` を使い、`trace actions` や `trace console` で見ます。終わったら `trace close` で片付けます。

**やめる条件**: 「まだ直していない」が空になり、main で20回続けて1回目で全部通ったら、`browser.yml` の流し直しと、この一覧を外します。直近の20回は次で見ます。

```sh
for run in $(gh run list --workflow browser.yml --branch main --status completed --limit 20 --json databaseId --jq '.[].databaseId'); do
  gh run download "$run" --pattern 'browser-report-*' --dir "tmp/browser/$run" && node scripts/ci-summarize-playwright.mjs --label "$run" tmp/browser/"$run"/*/browser-report.json
done
```

## まだ直していない

| 試験 | 原因 |
| --- | --- |
| `graph3d.spec.ts` resizes the placed viewport like a window without stretching its canvas | 分かっていない。図を入れた直後の Escape で、直接操作を抜けられなかった。CI で一度だけ |

## 直した

はじめの3つは CI で、最後の2つは手元で落ちました。ほかは、画面の更新をわざと40〜80ミリ秒遅らせたビルドで落ちたものです。

| 試験 | 原因 | 直し |
| --- | --- | --- |
| `split-block-anchors.spec.ts` an AI run on a continuation is badged on the lines it edits | 試験。入力欄の幕を閉じた直後に、下のしるしへ1回で飛んだ。その動きでは、しるしに「入った」合図が届かない | 人と同じに、少しずつ寄せる |
| `graph2d-video-export.spec.ts` saves a playable moving 2D video and keeps the source values through reload | 試験。録画は実時間で進み、混んだ機械では絵の数が減る。2か所だけ見ると、同じ絵だった | 1秒の録画を3秒に延ばし、6か所で見る |
| `list-marker-typography.spec.ts` follows a font family and size chosen from the toolbar | 試験。選んだことが道具の列へ届く前に大きさを打ち、欄が書き直された | 選択の札が出てから打つ |
| `page-spread-view.spec.ts` の、図形や段落を引く試験 | 試験。2列にして倍率が変わる途中の、紙と図形の場所を読んだ | 動かなくなってから読む |
| `partial-column-affordances.spec.ts` の、紙面全体をなめる試験 | 試験。ポインタが動いた後、つまみが描き直される前の場所を読んだ | 描き直した後にも残る違いだけを数える |
| `box-title-dialog.spec.ts` gives a box a title with math from the ⋯ menu, then hands the caret back to the box | 試験。ダイアログを閉じた後、カーソルが枠へ戻る前に打った | 戻ってから打つ |
| `box-block-focus.spec.ts` copies a box block from the box action menu and pastes it at the caret | 試験。作った枠の題へカーソルが移る前に、本文を押した | 移ってから押す |
| `mixed-clipboard-undo.spec.ts` の、貼った後に図形を引く試験 | 試験。貼った図形の札が、掴む所を覆っていた | 見えている所を掴む |
| `overlay-canvas.spec.ts` table placement creates a 2 by 2 grid and a second click re-enters editing | 同上 | 同上 |
| `ai-proposal-inline-bar.spec.ts` hiding the before state drops the hidden shape from the current selection | 試験。カードが図形の回転ハンドルを避けて動く途中で、そのボタンを押した | 動き終わってから押す |
| `graph3d.spec.ts` の、物の詳しい設定を開く試験 | 試験。ポインタの下に新しい札が描かれると設定が自分で開き、押すつもりの札を覆った | 開くまで、札にポインタを乗せる |
| `large-body-paste.spec.ts` 大量 plain text の最終行が整定完了まで可視域に留まる | 試験。行が描かれてから、紙面が付いて来るまでの間を読んだ | 1秒以内に付いて来ることを見る |
| `selection-direction.spec.ts` 選んだ後の操作: 問題をまたぐ | 試験。分かれた本文の最後の面へ、消した結果が届く前に読んだ | 本文が変わらなくなってから読む |
| `webmcp-challenge.spec.ts` a human addition and the agent's rewrite of the same paragraph are both kept on approval and after reload | 試験。「保存済み」の印が、まだ前の保存のことを言っている間に読み込み直した | 保存された教材に、直した文が入ってから読み込み直す（`waitForStoredText`） |
| `whiteboard-region.spec.ts` approves an AI insertion into an empty region without stale selection or synthetic body content | アプリの不具合。「サイドチャットで開く」を押した直後に書いた指示が、欄を空にするときに消えた | 空にするのは教材が替わったときだけにする（#1182） |
| `table-formula.spec.ts` keeps a formula showing its value while a range is dragged out from it | アプリの不具合。式の入ったマスを押してすぐに引くと、値ではなく式が見えた。試験も、表が編集に入る前に引き始めていた | 遅れて入るカーソルで式を開かない（#1182）。試験は、編集に入ってから引く |
| `graph2d.spec.ts` runs editor shortcuts while the settings panel is open | 試験。速い機械では、置いたグラフが教材に入る（250ミリ秒まとめる）前に関数を足し、2つが取り消し1回分になった | 教材に入ってから足す |
| `inline-math-input-keys.spec.ts` the math palette's fraction starts in the denominator as well | アプリの不具合。数式を書いている間に教材の描画が届くと、数式を選んでいないことになり、ポインタを乗せたままの数式パレットが閉じた | 教材を入れ直して動いた選択を、選び直しとして知らせない |
