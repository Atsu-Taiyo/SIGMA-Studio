# ボックス・問題枠・改ページ

## Sub-features

囲み枠 (12種、入れ子1段、タイトルあり)、問題 (枠あり・なし、解答欄の高さ)、手動改ページ (本文のブロックだけ。枠の中には付けない)、自動改ページ (頁の高さ 100〜257mm)、1段・2段組、分数、長い数式、長文、箇条書き・番号つきリスト、段落に付けた図 (場所は取らない)。

## How to get to it (user POV)

教材を開き (`openDocument`)、編集画面で組まれるのを待ち、ファイル → 書き出す → PDFを書き出す → PDF保存。保存ダイアログだけは OS の境目なので差し替える。

## Driving it with Playwright

`pnpm run layout:audit -- --run <名前> --only boxes --cases 30`。縮めた教材は `boxes/<id>.sigma` をアプリで開けば同じ形が出る。

## Gotchas

- 編集画面の取り込みは 100% 表示・96 DPI (`--force-device-scale-factor=1`) でないと止まる。
- 枠の切れ目の辺は描かない決まり (MISS.md)。切れ目にも線を閉じたいなら、それは決まりの変更で、検出器ではなく MISS.md から変える。
- 番号つきリストの PDF は約 2px 下に出る既知の差があり、その教材だけ `ORDERED_LIST_PARITY_THRESHOLDS` で見る。
