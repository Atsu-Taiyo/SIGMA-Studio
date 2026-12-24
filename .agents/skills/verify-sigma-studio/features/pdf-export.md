# PDF 出力

利用者は「ファイル」→「書き出す」→「PDFを書き出す」でプレビューを開き、「PDF保存」で保存先を選んで PDF を作る。追加したフォントを使う教材も、この PC に無いフォントを使う教材 (別の PC で作られた教材や、拡張機能のフォントを使う共同編集者の教材) も、保存ダイアログを閉じたあとにウィンドウへフォーカスが戻る場合 (Windows) も、PDF ができて「PDFを保存しました」と出る。失敗したときは、理由と「もう一度書き出す」がプレビューの上に出る。

## Sub-features

- `preview` PDF プレビューに全ページが組まれ、ページ数が出る。
- `save` 「PDF保存」で選んだ場所に PDF ができ、ページ数・用紙・文字がプレビューと一致する。
- `added-font` 「拡張機能」で追加したフォントを使う教材の PDF に、そのフォントが埋め込まれる。
- `missing-font` この PC に無いアプリ内フォントを使う教材でも、代わりの書体で PDF ができる (#528)。
- `focus-return` 保存ダイアログを閉じたときにウィンドウへフォーカスが戻っても、保存が止まらない (#549, #550)。
- `no-guides` 「タイトルを入力」などの入力の案内と「…」ボタンは、プレビューにも PDF にも出ない。
- `failure-notice` 保存できなかったときは、プレビューの上に理由と「もう一度書き出す」が出る。

## How to get to it (user POV)

- メニュー「ファイル」→「書き出す」→「PDFを書き出す」で「PDFプレビュー」を開き、「PDF保存」を押す。
- 追加フォント: メニュー「設定」→「拡張機能」→「フォントを追加」で ttf / otf / woff / woff2 / ttc を選ぶ。そのあとツールバーのフォントのメニューで選ぶ。
- 別の PC で作られた教材: `.sigma` を開く (Finder、または「ファイル」→「取り込む（.sigma / TeX）」)。

## Driving it with sigma-verify

Preconditions:

- `sv launch --run pdf --fresh` のあと `sv doctor --run pdf` が `HEALTHY`。`export SIGMA_VERIFY_RUN=pdf`。
- 本文に文字のある教材が開いている ([教材を作って保存し、開き直す](./create-save-reopen.md) の「作る」「題名を付ける」「本文を書く」まで)。

- **プレビュー (`preview`)。** `sv click --role button --name ファイル --exact`、`sv hover --role menuitem --name 書き出す`、`sv click --role menuitem --name PDFを書き出す`。`sv wait --selector '.paged-surface[data-paged-surface-state="ready"]' --timeout 60000`。`sv snapshot --within 'role=dialog[name="PDFプレビュー"]' --out pdf/01-preview.aria.yml` に「全1ページ」と本文が出る。`sv screenshot --out pdf/01-preview.png`。
- **保存 (`save`)。** 保存先を決める: `sv dialog --save evidence:pdf/export.pdf`。`sv click --role button --name PDF保存 --exact --within 'role=dialog[name="PDFプレビュー"]'`、`sv wait --role dialog --name PDFを保存しました --timeout 60000`。ダイアログに保存先のパスが出る。`sv dialog --calls` で、アプリが保存ダイアログに渡した既定の名前が「<教材名>.pdf」、拡張子が pdf。
- **PDF を読む。** `sv pdf --file pdf/export.pdf --render pdf/export`。`pageCount` がプレビューのページ数と同じ、`pages[].widthMm/heightMm` が教材の用紙 (A4 なら 210×297)、`pages[].text` に本文、`fonts` の全件が `embedded: true`。`pdf/export-p1.png` をプレビューのスクリーンショットと見比べる。
- **フォーカスが戻る保存 (`focus-return`)。** 追加フォントがある状態で (次の項目)、`sv dialog --save evidence:pdf/focus.pdf --focus-return` にしてから「PDF保存」。「PDFを保存しました」が出て、プレビューの上に `role=alert` が出ない (`sv assert --selector 'role=dialog[name="PDFプレビュー"] >> role=alert' --count 0`)。
- **追加フォント (`added-font`)。** 「PDFプレビュー」を閉じる。`sv click --role button --name 設定 --exact`、`sv click --role menuitem --name 拡張機能`。フォントのファイルを選ばせる: `sv dialog --open "$(node -p 'require("path").join(require("path").dirname(require.resolve("katex/package.json",{paths:["apps/desktop"]})),"dist/fonts/KaTeX_Main-Regular.ttf")')"`。`sv click --role button --name フォントを追加`。一覧「追加済みフォント」に「KaTeX Main Regular」、状態「フォントを追加しました。」。ダイアログを閉じ、本文の文字を選んでツールバーのフォントのメニューから追加したフォントを選び、上の「プレビュー」「保存」「PDF を読む」を繰り返す。`fonts` に追加したフォントが `embedded: true` で入る。
- **無いフォント (`missing-font`)。** 別の run で、別の PC で作られた教材を開いて起動する: `sv launch --run pdf-missing --fresh --open .agents/skills/verify-sigma-studio/fixtures/missing-application-font.sigma`。ファイル名がそのまま教材名になるので、タブ「missing-application-font」が開き、本文に「試験開始の鐘がなるまで」が出る。上と同じ手順で PDF を保存し (`--run pdf-missing`)、`sv pdf` で `pageCount` が 1、用紙が 182×257 (B5)、`text` に「試験開始の鐘がなるまで」、`fonts` は代わりの書体だけ (2026-12-07 の macOS では `AAAAAA+HiraKakuProN-W3` の Type3)。
- **案内が出ない (`no-guides`)。** 枠を挿入して題を空にした教材でプレビューを開き、`sv screenshot` に「タイトルを入力」も入力欄の枠も写らないこと、枠にマウスを乗せても「…」が出ないことを見る。保存した PDF の `pages[].text` に「入力」が無い。
- **確認が必要な図の知らせ (`figure-problems`)。** 細かすぎて描けない3D図がある教材では、プレビューの上に「確認が必要な図があります」(`data-testid=figure-problems`) が、ページ・どの図か (「1ページの3D図2（右上）」)・理由つきで出て、4件以上なら「N件すべてを見る」で全部開き、保存後の「PDFを保存しました」にも同じ知らせが出る。紙面と `pages[].text` には出ない。編集画面でその図を選んで絵が描き直されると、次のプレビューでは知らせが消える。
- **証拠。** `tmp/verify/pdf/evidence/pdf/` に PDF・ページ画像・プレビューのスクリーンショットと snapshot、`commands.log` に操作の順番が残る。

## Gotchas

- 保存ダイアログは OS のものなので `sv dialog` で差し替える。差し替えは `sv restart` で消えるので、再起動のあとはもう一度設定する。macOS の保存シートはフォーカスを奪わないので、`--focus-return` なしでは Windows の #549 の条件にならない。
- 「PDFを保存しました」を `Escape` で閉じても、「PDFプレビュー」は開いたまま。次の操作の前に `sv click --role button --name 閉じる --exact --within 'role=dialog[name="PDFプレビュー"]'` で閉じる。開いたままだと、ツールバーのボタンが押せずに止まる。
- Chromium が作る PDF では、和文の書体が Type3 (字形を PDF の中に描いたもの) になることがある。`sv pdf` は Type3 を `embedded: true` と数える。フォント名は Type3 の場合、PDF に書かれた名前 (例: `AAAAAA+HiraMinProN-W3`) をそのまま出す。
- `--render` の画像は pdf.js で描いたもの。アプリのプレビューとは描画の仕組みが違うので、1 画素単位の一致は求めない。文字の有無・改ページ・図の位置を見る。
- `.sigma` を開いて取り込んだ教材の名前は、ファイルの中の題名ではなくファイル名になる。
- 自動化された回帰の検査: `tests/electron/pdf-export-save-dialog-focus.spec.ts` (#549)、`tests/electron/pdf-export-failure-notice.spec.ts`、`tests/electron/pdf-missing-application-font.spec.ts` (#528)、`tests/electron/pdf-math-fonts.spec.ts`、`tests/electron/pdf-b4-columns.spec.ts`、`tests/electron/print-asset-ready.spec.ts`、`tests/electron/pdf-late-frames.spec.ts` (描画が遅れた紙面)、`tests/electron/pdf-editing-guides.spec.ts` (入力の案内)、`tests/electron/pdf-dense-graph3d.spec.ts` (上限を超える3D図と知らせ)。
