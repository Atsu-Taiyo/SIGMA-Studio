# 画面

## Sub-features

教材一覧 (行・フォルダ・検索・ブックマーク・空の状態)、編集画面 (ツールバー・メニュー・文書タブ・右サイドバー)、設定 (アプリ・ショートカット・AI)、ダイアログ (囲み枠の設定・PDF プレビュー・テンプレートギャラリー・アカウント)、開けなかった教材の案内、起動画面。

## How to get to it (user POV)

利用者がメニュー・ボタン・右クリックで開く順に、場面のスクリプトが同じ操作で開く (`session.shot(...)` / `take(...)` の時点を測る)。

## Driving it with Playwright

`pnpm run layout:audit -- --run <名前> --only screens [--groups settings,boxes]`。場面ごとに `screens/<名前>.png` と指摘が出る。

## Gotchas

- 窓は 1600×968、表示は日本語、スクロールバーは重ねる表示に揃える。
- 場面が開けなかったら検出結果ではなく `failures` に出る。場面を直すのは docs-shots / figma-capture の側。
- 画面の文言と部品は別の PR (#978 と後続) で直している途中なので、`control-height`・`button-height`・`font-size-scale` は回ごとに変わりうる。
