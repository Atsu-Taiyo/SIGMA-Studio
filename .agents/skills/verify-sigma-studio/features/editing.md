# 本文・数式・図形の編集とコピー&ペースト

利用者は本文に文字を打ち、数式を挿入し、図形を描き、それらをコピー&ペーストする。編集はすぐ画面に出て自動保存され、囲み枠 (box) の中でコピーしたものを box の中に貼ると、中身だけが貼られる (#328)。

## Sub-features

- `body-type` 本文に文字を入力すると、その段落に保存される。
- `math-insert` 「数式」で入れた式は、TeX のまま本文の中の数式として保存され、組版されて表示される。
- `shape-draw` 「図形」から選んだ図形を紙面にドラッグで描くと、図形として保存される。
- `shape-copy` 選んだ図形をコピー&ペーストすると、同じ図形が1つ増える。
- `box-insert` 「その他のブロック」→「囲み枠（fancybox）」で box が入り、題名欄と本文欄に書ける。
- `box-copy-inside` box の本文の文字を選んでコピーし、box の中に貼ると、文字だけが貼られる (box は増えない)。
- `undo` 「元に戻す」(⌘Z / Ctrl+Z) で直前の編集が戻り、保存データも戻る。

## How to get to it (user POV)

- 本文: 紙面の本文をクリックして入力する。
- 数式: ツールバーの「数式」ボタン、メニュー「挿入」→「数式 ⌘⇧M」、ショートカット ⌘⇧M / Ctrl+Shift+M。
- 図形: ツールバーの「図形」ボタン (メニューから種類を選ぶ)、メニュー「挿入」→「図形」。線はツールバーの「線」。
- box: ツールバーの「その他のブロック」→「囲み枠（fancybox）」。box の設定は box の「box操作」ボタン。
- コピー&ペースト: ⌘C / ⌘V (Windows は Ctrl+C / Ctrl+V)、右クリックのメニュー。
- 元に戻す: ツールバーの「元に戻す」、⌘Z / Ctrl+Z、アプリのメニューバーの編集メニュー (OS のメニューは sigma-verify では押せない。キー操作で確かめる)。

## Driving it with sigma-verify

Preconditions:

- `sv launch --run editing --fresh` のあと `sv doctor --run editing` が `HEALTHY`。`export SIGMA_VERIFY_RUN=editing`。
- 「新規教材」で空の教材を作り、ダイアログを閉じてある (`sv click --role button --name 新規教材 --exact`、`sv press --key Escape`)。

- **本文 (`body-type`)。** `sv click --selector ".page-flow .ProseMirror" --nth 0`、`sv type --text "式: "`。`sv saved` の `text` に「式:」が入る。
- **数式 (`math-insert`)。** `sv click --role button --name 数式 --exact`。数式の入力欄 (snapshot では `textbox "math input field…"`) が開く。`sv type --text "x^2+1"`、`sv press --key Escape`。紙面に組版された x²+1 が出て、`sv saved` の `text` が `式: $x^2+1$` になる (保存データでは `mathInline` の `tex: "x^2+1"`)。`sv screenshot --out editing/01-math.png`。
- **図形 (`shape-draw`)。** `sv click --role button --name 図形 --exact`、`sv click --role menuitem --name 四角形 --exact`。描画面が出るのを `sv wait --selector ".overlay-canvas-editor.inserting"` で待ち、`sv drag --selector ".overlay-canvas-editor.inserting" --nth 0 --from 200,300 --to 360,400`。`sv read --selector ".overlay-shape-geo"` の `count` が 1、`sv saved` の `overlayShapes` が 1。
- **図形のコピー (`shape-copy`)。** 描いた直後は図形が選ばれている。`sv press --key ControlOrMeta+c`、`sv press --key ControlOrMeta+v`。`.overlay-shape-geo` が 2、`sv saved` の `overlayShapes` が 2。`sv screenshot --out editing/02-shapes.png`。
- **box (`box-insert`)。** 本文をクリックしてから `sv click --role button --name その他のブロック`、`sv click --role menuitem --name "囲み枠（fancybox）"`。カーソルは box の題名欄にある。`sv type --text "題名"`、`sv press --key Enter` で本文欄へ移り、`sv type --text "箱の本文"`。`sv saved --file <fileId> --json` で `boxBlock` の `title` が「題名」、`blocks` の段落が「箱の本文」。
- **box の中のコピー (`box-copy-inside`)。** 文字の選択はマウスで行う。`sv run` で次の操作を流す: box の本文の段落を3回クリックして選び (`locator('.page-flow [data-sigma-doc-id^="box_"] p').filter({ hasText: "箱の本文" }).click({ clickCount: 3 })`)、選択が「箱の本文」であることを `window.getSelection().toString()` で確かめ、⌘C、同じ段落をクリック、End、Enter、⌘V。保存データの box は1つのままで、`blocks` が「箱の本文」「箱の本文」の2段落になる。`sv screenshot --out editing/03-box-copy.png`。
- **元に戻す (`undo`)。** `sv press --key ControlOrMeta+z`。直前の貼り付けが消え、`sv saved` も戻る。
- **再起動後も残る。** `sv restart` のあと `sv saved` と画面で、数式・図形・box がそのまま。

## Gotchas

- コピー&ペーストは OS の本物のクリップボードを使う。確認中は手元のクリップボードが上書きされる。
- box の題名欄や本文の先頭で Shift+Home を押すと、文字ではなく box 全体が選ばれることがある (選択の文字列に「⋯」が入る)。#328 の確認は、マウスで本文の文字を選んで行う。
- 2026-12-07 の観察 (未報告の候補): fancybox を入れて題名欄に「題名A」と打ち、Shift+Home → ⌘C → End → Enter → ⌘V とすると、題名も中身も空の box がもう1つ増えた。box 全体をコピーしたのなら題名も一緒に貼られるはずなので、調べる価値がある。
- 図形の描画は、ツールを選んだあとに出る `.overlay-canvas-editor.inserting` の上でドラッグする。`.page-canvas` の上では描けない。
- 数式の入力欄は MathLive の欄で、名前は毎回変わる (`math input field: <mark …>`)。名前では指さず、開いたら `sv type` で打つ。
- OS のメニューバーの項目は Playwright で押せない。⌘Z などのキーがメニューに奪われず本文に届くかは `tests/electron/undo-menu.spec.ts` が見ている。
- 自動化された回帰の検査: `tests/electron/clipboard-routing.spec.ts` (#328 itembox の中のコピー)、`tests/e2e/boxed-math-clipboard.spec.ts`、`tests/e2e/text-and-shapes-clipboard.spec.ts`、`tests/e2e/overlay-canvas.spec.ts`、`tests/electron/math-*.spec.ts`。
