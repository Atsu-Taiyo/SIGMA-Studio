---
name: audit-sigma-layout
description: SIGMA Studio のデスクトップ版 (Electron) で、画面のずれ (DESIGN.md の余白・文字・高さ・揃い・はみ出し・重なり) と、ボックス・問題枠・改ページの不具合 (枠の線、枠や頁からのはみ出し、重なり、編集画面と PDF のずれ) を自動で探し、JSON とスクリーンショット付き HTML にまとめる。「画面のずれを洗い出して」「枠や改ページの不具合を探して」「レイアウトの検出器を回して」と言われたときに使う。1つの不具合を実アプリで確かめるだけなら verify-sigma-studio を使う。
---

# SIGMA Studio のレイアウトの不具合を探す

利用者と同じ配布版の静的ビルドを使い捨てのデータで起動し、画面を巡回して DOM から測る (画面の検出器) か、fast-check で作った教材を開いて組版と PDF を測る (ボックスの検出器)。決まりの数字はリポジトリから読み、ここでは作らない。見つけるだけで、直さない。

道具は既存のものを使っている。

- 巡回: 使い方ガイドの場面 `apps/desktop/tests/docs-shots/scenes/` と Figma 記録の場面 `apps/desktop/tests/figma-capture/scenes.ts` (設定・ダイアログ・メニュー・ドック・テンプレート・アカウントを含む)。起動は `docs-shots/harness.ts` の `launch`。
- 改ページ: `apps/desktop/tests/e2e/pagination-audit.ts` (行が切れない・1回だけ見える・本文の外に出ない)。
- PDF: `apps/desktop/tests/electron/pdf-parity-*.ts` (編集画面の取り込み、PDF の読み取り、`PAGE_PARITY_THRESHOLDS`)。
- 生成と縮小: `fast-check` (devDependency)。

検出器の本体は `apps/desktop/tests/layout-audit/`、設定は `apps/desktop/playwright.layout-audit.config.ts`。CI では回さない (純粋な部分だけ `apps/desktop/tests/layout-audit.test.ts` が vitest で検査する)。

## Launch (起動)

```sh
pnpm --filter @sigma-studio/desktop run electron:prepare      # 初回とソースを変えたあと (2〜3分)
pnpm run layout:audit -- --run <名前>                          # 両方 (画面 約14分 + 教材 30件・縮小つき 30〜60分)
pnpm run layout:audit -- --run <名前> --only screens            # 画面だけ
pnpm run layout:audit -- --run <名前> --only boxes --cases 10 --shrink-ms 60000 --no-pdf
```

- 起動ごとに `tmp` の下の使い捨て profile を作り、終わると消す。共有・ログインの接続先は空。macOS では隠した状態で起動する。
- 準備完了の判定は各場面の `.startup-splash` が消えたこと (巡回)、`waitForEditorSettled` が頁数を返したこと (教材)。
- 引数: `--groups a,b` (巡回する場面のグループ)、`--seed N` (教材の生成の種。既定 20261221)、`--cases N` (既定 30)、`--shrink-ms N` (1種類の失敗を縮める時間。0 で縮めない)、`--no-pdf`、`--known <ids.json>` (前の回に出した id。`{"ids": [...]}`)。

## Doctor (動かしてよいかの点検)

`run.mjs` は最初に検出器の対照 (`control.audit.ts`) を Chromium で流す。決まりを守った見本で何も出ず、決まりを1つずつ破った見本でその破れだけが数字つきで出ることを確かめ、落ちたら何も測らずに止まる。ビルドが無ければ終了コード 2 で止まる。開けなかった場面・教材は `report.html` の先頭に出る (検出結果に混ぜない)。

## Drive (何を測るか)

画面の検出器 (`screen-measure.ts`)。教材の紙面・数式・図・縮小表示 (`material.ts`) は対象外。

| rule | 決まり | 重さ |
| --- | --- | --- |
| `text-clipped` / `text-spill` / `outside-window` / `overlap` | Overflow (薄れ・省略記号なしで切れない、面からはみ出さない)、面は画面に収める、同じ層で重ならない | high |
| `button-height` / `search-field-height` / `dialog-width` | 共通部品の `data-size` ごとの高さ・幅 | medium |
| `row-align` / `row-size-mismatch` | flex の行で中心・上端・下端が光学補正 2px を超えてずれない、同じ種類の操作は同じ高さ | medium |
| `font-size-scale` / `spacing-scale` / `radius-scale` / `icon-size` / `control-height` | 文字の段階、`--space-*`・`--radius-*` (`:root` の実値)、アイコン 14・16・18px (`icon-scale`)、DESIGN.md の高さ (`control-height` は、どの操作の高さより高い絵を載せたカード形の button を除く。共通 Button は除かない) | low |

余白と角丸は計算後の値しか見えないので、lint が許す `calc(<トークン> ± 2px)` の範囲は通す (`6px`・`10px` の記録済みの違反はここでは見えず、lint と `eslint-suppressions.json` が受け持つ)。

ボックスの検出器 (`box-case.ts` → `box-measure.ts` → `box-checks.ts`)。

| rule | 中身 | 許す差 |
| --- | --- | --- |
| `frame-edge` | 改ページで切れた枠は MISS.md のとおり片ごとに描き、切れ目の辺は描かない。最初の片に上の線、最後の片に下の線、どの片も左右の線が片の高さいっぱい。編集画面と PDF の両方の絵で見る (PDF は 3 倍の絵。等倍だと端数の位置の 1px の線が 2 行にぼけ、両側の色が違う薄い枠では線が無いのと見分けられない) | 線の位置 ±2px。線の画素は帯の外の紙の色 (両側の見本の明るい側 75%。二重線の枠ではもう一方の線に見本が乗るため) より輝度で 25 以上暗いもの。実線は辺の 90% (上辺はタイトルが載るので 55%)、破線と 1px の線は 30%。片の範囲は頁の本文域で切る |
| `content-overflow` | 行・数式・絵が枠の内側、段、頁の本文域に収まる。1つの数式が載る行 (段落の内側。段・枠より狭い) より広いものは `formula-wider-than-column` として low に分ける (アプリは数式を折り返さない既知の制限。決まりにするかはオーナーの判断待ち) | 1px |
| `content-overlap` | 行・数式・絵どうしが重ならない (図と行は見ない。本文は今は図の場所を空けないので、図は場所を取らない形で作る)。段の端などで横に切られて描かれない部分は数えない。行より広い数式の、行からはみ出した部分が隣の段の行に重なるものは、`content-overflow` と同じ `formula-wider-than-column` として low に分ける | 横 1px・縦 3px (隣の行の字面の接触) |
| `pagination` | `pagination-audit.ts` の検査 (切れる行・二重の行・本文の外の行・読む順)。数式は1つで1行 | 同ファイルのとおり |
| `pdf-parity` / `pdf-page-count` | 編集画面と PDF の頁数が同じ。文字位置・画素の差は `PAGE_PARITY_THRESHOLDS` (p95 1.5px・最大 2px、番号つきリストは既知の差で 2.5px)。上の広い数式が重なった行は PDF の字の並びに数式の字が挟まって照合できないので、字の数が足りている限り同じ low に分ける | 同左 |

最初に全件を1回ずつ測り、初めて出た種類 (`rule:kind`) ごとに、それを最初に出した教材を fast-check で縮める。縮めた教材は `boxes/<id>.sigma` (アプリで開ける) と `<id>.model.json` に残る。

## Evidence (証拠)

`tmp/layout-audit/<run>/` に残り、後片付けでも消さない。

- `report.html`: 指摘ごとに、決まりの出典、測った値・決まりの値・ずれ、対象 (CSS の形)、画面か頁の絵に赤枠。既知 (`--known`) は薄く表示し後ろへ回す。
- `report.json`: 同じ内容。`summary` に件数 (重さ別・rule 別)。
- `screens/<場面>.png`、`boxes/case-<n>-p<頁>-{editor,pdf}.png`、`boxes/<id>.sigma`。

id は `rule` と「対象の形」(画面は要素と祖先2段のクラス・役割・`data-size`、CSS module のハッシュは外す。教材は失敗の種類と縮めた教材の形) から作るので、同じ不具合は次の回も同じ id になる。位置・回の名前・文字の長さは含めない。前の回の `report.json` から `{"ids": [...]}` を作って `--known` に渡すと、二度目は既知として分かれる。

誤検知を減らすため、指摘には必ず「どの決まりに、どれだけ外れたか」が数字で付く。ずれが小さいもの、同じ形が多くの画面に出るもの、教材を表示する場所のものは、まず誤検知を疑って絵で確かめる。

## Cleanup (後片付け)

起動した Electron と profile は検査ごとに `close()` で閉じて消す (プロセス名では止めない)。残るのは証拠の `tmp/layout-audit/<run>/` だけ。要らなくなったら手で消す。

## 気をつけること

- 重い検査を同時に走らせない (Electron を何度も起動する)。画面は約14分、教材は1件 10〜30 秒、縮小は種類ごとに `--shrink-ms` まで。
- 教材の検出器が使う頁は 182mm 幅・余白 12mm・段間 8mm、高さは 100〜257mm (生成する)。
- 機能マップは [features/README.md](features/README.md)。
- 切れた片の見える範囲は `clip-path: inset(...)` で決まり、値に `max(0px, 100% - …)` のような式が入る。空白で割って数にすると式が NaN になり、片の隠れた部分まで数えて「二重の行」「切れた行」「線の欠け」を誤って出す。式は `box-measure.ts` と `pagination-audit.ts` の `insetOf` のようにブラウザに解かせる。`overflow: auto/scroll` の祖先 (編集画面のスクロールの枠) は紙面を切る枠ではない。
- PDF の横の切り口は、`overflow` は紙面の整数の画素に丸められ、`clip-path` は書いた位置のまま切れる。切り口にかかる字を数えるかは、字の墨がこの位置に届くかで決める (`pdf-parity-metrics.ts` の `inkLeft` / `inkRight`)。丸める前の端数で比べると、PDF と字の数が 1 字ずつ合わなくなる。
