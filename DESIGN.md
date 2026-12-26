---
version: alpha
name: Sigma Studio
description: 理系教材エディタ Sigma Studio のデスクトップUI。白・黒・グレーの静かな面に教材を置き、青は状態を示すときだけ使う。
colors:
  primary: "#1F5EFF"
  primary-50: "#EDF2FF"
  primary-100: "#E0E8FF"
  primary-200: "#D2DFFF"
  background: "#FFFFFF"
  surface: "#FAFAFA"
  surface-soft: "#F7F7F7"
  surface-muted: "#F1F1F1"
  surface-strong: "#E9E9E9"
  border-subtle: "#E5E5E5"
  border: "#DADADA"
  border-strong: "#BDBDBD"
  text-primary: "#111111"
  text-secondary: "#555555"
  tab-inactive: "#676767"
  text-muted: "#8A8A8A"
  text-disabled: "#B0B0B0"
  danger: "#B42318"
  danger-soft: "#FFF1F0"
  success: "#247A3D"
  warning: "#9A6700"
  tooltip-surface: "#202020"
  pro: "#FACC15"
  pro-soft: "#FEF6C7"
  pro-ink: "#854D0E"
  pointer-light: "#FF1C1C"
  pointer-core: "#FFFAF8"
typography:
  title-lg:
    fontFamily: &ui-font 'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "Hiragino Sans", "Yu Gothic", Meiryo, sans-serif'
    fontSize: 18px
    fontWeight: 650
    lineHeight: 1.35
  title-md:
    fontFamily: *ui-font
    fontSize: 14px
    fontWeight: 650
    lineHeight: 1.4
  title-sm:
    fontFamily: *ui-font
    fontSize: 13px
    fontWeight: 650
    lineHeight: 1.4
  body-md:
    fontFamily: *ui-font
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.5
  body-sm:
    fontFamily: *ui-font
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.55
  label-md:
    fontFamily: *ui-font
    fontSize: 12px
    fontWeight: 650
    lineHeight: 1
  label-sm:
    fontFamily: *ui-font
    fontSize: 11px
    fontWeight: 650
    lineHeight: 1.3
  label-xs:
    fontFamily: *ui-font
    fontSize: 10px
    fontWeight: 650
    lineHeight: 1.2
  document-title:
    fontFamily: *ui-font
    fontSize: 20px
    fontWeight: 450
    lineHeight: 1.4
  document-body:
    fontFamily: '"M PLUS 1p", "Noto Sans Symbols", "STIX Two Math", sans-serif'
    fontSize: 16px
    fontWeight: 400
rounded:
  control: 10px
  panel: 16px
  dialog: 20px
  round: 999px
  tool: 7px
  tool-sm: 6px
  inner: 4px
spacing:
  none: 0px
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 24px
  2xl: 32px
  3xl: 48px
  4xl: 64px
  content-width-sm: 480px
  content-width-md: 640px
  content-width-lg: 840px
  content-width-xl: 1040px
components:
  button-primary:
    backgroundColor: "{colors.text-primary}"
    textColor: "{colors.background}"
    typography: "{typography.label-md}"
    rounded: "{rounded.control}"
    height: 34px
    padding: 12px
  button-primary-hover:
    backgroundColor: "#2E2E2E"
    textColor: "{colors.background}"
  button-secondary:
    backgroundColor: "{colors.background}"
    textColor: "{colors.text-primary}"
    typography: "{typography.label-md}"
    rounded: "{rounded.control}"
    height: 34px
    padding: 12px
  button-secondary-hover:
    backgroundColor: "{colors.surface-muted}"
    textColor: "{colors.text-primary}"
  button-ghost:
    textColor: "{colors.text-secondary}"
    rounded: "{rounded.control}"
  button-danger-hover:
    backgroundColor: "{colors.danger-soft}"
    textColor: "{colors.danger}"
  button-danger-solid:
    backgroundColor: "{colors.danger}"
    textColor: "{colors.background}"
    typography: "{typography.label-md}"
    rounded: "{rounded.control}"
    height: 34px
    padding: 12px
  icon-button:
    textColor: "{colors.text-secondary}"
    rounded: "{rounded.round}"
    size: 34px
  icon-button-xs:
    textColor: "{colors.text-secondary}"
    rounded: "{rounded.round}"
    size: 24px
  tool-button:
    textColor: "{colors.text-secondary}"
    rounded: "{rounded.tool}"
    size: 34px
  tool-button-disabled:
    textColor: "{colors.text-disabled}"
  tool-button-hover:
    backgroundColor: "{colors.surface-muted}"
    textColor: "{colors.text-primary}"
  tool-button-active:
    backgroundColor: "{colors.primary-100}"
    textColor: "{colors.text-primary}"
  tool-button-active-hover:
    backgroundColor: "{colors.primary-200}"
    textColor: "{colors.text-primary}"
  toolbar-group:
    backgroundColor: "{colors.surface}"
    rounded: 8px
    padding: 3px
  toolbar-splitter:
    backgroundColor: "{colors.border-subtle}"
    width: 1px
    height: 28px
  text-field:
    backgroundColor: "{colors.background}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.control}"
    height: 34px
    padding: 12px
  text-field-sm:
    backgroundColor: "{colors.background}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.control}"
    height: 30px
    padding: 8px
  checkbox:
    backgroundColor: "{colors.background}"
    rounded: "{rounded.inner}"
    size: 16px
  checkbox-checked:
    backgroundColor: "{colors.text-primary}"
    textColor: "{colors.background}"
  radio:
    backgroundColor: "{colors.background}"
    rounded: "{rounded.round}"
    size: 16px
  slider-track:
    backgroundColor: "{colors.surface-strong}"
    rounded: "{rounded.round}"
    height: 4px
  slider-thumb:
    backgroundColor: "{colors.text-primary}"
    rounded: "{rounded.round}"
    size: 14px
  segmented:
    backgroundColor: "{colors.surface-muted}"
    textColor: "{colors.text-secondary}"
    rounded: "{rounded.control}"
    padding: 2px
  segmented-selected:
    backgroundColor: "{colors.background}"
    textColor: "{colors.text-primary}"
    height: 28px
  search-field:
    backgroundColor: "{colors.surface-muted}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.round}"
    height: 36px
  search-field-focus:
    backgroundColor: "{colors.background}"
    textColor: "{colors.text-primary}"
  dialog:
    backgroundColor: "{colors.background}"
    textColor: "{colors.text-primary}"
    typography: "{typography.title-lg}"
    rounded: "{rounded.dialog}"
    width: "{spacing.content-width-md}"
    padding: "{spacing.xl}"
  dialog-description:
    textColor: "{colors.text-muted}"
    typography: "{typography.body-sm}"
  tooltip:
    backgroundColor: "{colors.tooltip-surface}"
    textColor: "{colors.background}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.tool}"
  new-button:
    backgroundColor: "{colors.background}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.panel}"
    height: 48px
  new-button-hover:
    backgroundColor: "{colors.surface-soft}"
    textColor: "{colors.text-primary}"
  skeleton:
    backgroundColor: "{colors.surface-muted}"
    rounded: "{rounded.inner}"
  list-row:
    backgroundColor: "{colors.background}"
    textColor: "{colors.text-primary}"
    typography: "{typography.body-md}"
    height: 44px
  list-row-hover:
    backgroundColor: "{colors.surface-muted}"
    textColor: "{colors.text-primary}"
  list-row-selected:
    backgroundColor: "{colors.surface-muted}"
    textColor: "{colors.text-primary}"
  document-tab:
    textColor: "{colors.tab-inactive}"
    height: 28px
  document-tab-active:
    textColor: "{colors.text-primary}"
  save-dot-saved:
    backgroundColor: "{colors.success}"
    rounded: "{rounded.round}"
    size: 7px
  save-dot-saving:
    backgroundColor: "{colors.warning}"
    rounded: "{rounded.round}"
    size: 7px
  save-dot-error:
    backgroundColor: "{colors.danger}"
    rounded: "{rounded.round}"
    size: 7px
  toast:
    backgroundColor: "{colors.text-primary}"
    textColor: "{colors.background}"
    rounded: "{rounded.control}"
  account-ring-pro:
    backgroundColor: "{colors.pro}"
    rounded: "{rounded.round}"
  pro-badge:
    backgroundColor: "{colors.pro-soft}"
    textColor: "{colors.pro-ink}"
    rounded: "{rounded.round}"
---

# Sigma Studio Design System

この文書は Sigma Studio のデスクトップUIがいまどう見え、どう振る舞うかを書いたデザインの仕様である。形式は [DESIGN.md](https://github.com/google-labs-code/design.md) に従い、冒頭のYAMLにトークンを、本文にその使い方を書く。

- 値は CSS で定義している。色・余白・角丸・影・重なりは `apps/desktop/src/app/styles/controls.css` の `:root`、青の濃淡は `apps/desktop/src/app/palette.css` にある。冒頭のトークン名は CSS カスタムプロパティに合わせてあり、`colors.surface-muted` は `var(--surface-muted)`、`spacing.md` は `var(--space-md)`、`rounded.control` は `var(--radius-control)` を指す。CSS とこの文書が食い違ったら、CSS に合わせてこの文書を直す
- 共通部品は `apps/desktop/src/components/ui/` にあり、部品ごとの受け持ちは同じ場所の `README.md` に書く
- 画面ごとの配置と編集操作の決まり (編集画面、教材一覧、数式、図形、ヘッダーとフッターなど) は [docs/design-rules.md](docs/design-rules.md) に書く。この文書はどの画面にも共通する見た目と部品を扱う
- 決まりのうち機械で確かめられるもの (色・余白・角丸・文字の大きさ・影・重なり順の直書きと、共通部品で組むべきUIの自作) は ESLint の `design-system/*` 規則で検査する。手順と例外の書き方は [Checks](#checks) に書く
- 書式は `pnpm dlx @google/design.md lint DESIGN.md` で確かめる

## Overview

Sigma Studio は数式・図・グラフを含む理系教材を作るエディタである。画面の主役は教材で、UIはそのまわりで目立たないようにする。長い時間使う道具なので、目を引くことより、迷わず操作できて疲れないことを選ぶ。迷ったら、凝った見た目より分かりやすい操作を取る。

1. **直感的でシンプル**
   - 画面の要素を増やしすぎず、操作の流れを短くする
   - 同じ操作はどこでも同じ位置・同じ見た目・同じ挙動にする
   - 説明が要るUIは、説明文を足す前に配置・アイコン・ラベル・状態表示を見直す
2. **教材が主役**
   - 装飾は最小限にし、余白・線・文字・アイコンで階層を作る
   - 1画面の主役は1つに絞る。編集画面では本文キャンバスをいちばん強く、補助パネルは薄い背景と細い境界線、小さな文字で控えめに見せる
3. **状態が分かる**
   - 読み込み中・保存中・同期中・エラー・未保存・選択中を、作業の邪魔にならない位置と強さで示す
   - 状態が変わったら、該当箇所の近くで変化を見せる
   - アイコン・ラベル・面・動きを組み合わせる。閉じられるタブの選択は、[Selection](#selection) のとおり明度差で示す
4. **白・黒・グレーが基調**
   - グレーは面・境界・階層・状態を表す主な手段として使う
   - 青 (`primary`) は選択・フォーカス・挿入位置などの状態にだけ使い、広い面には塗らない
5. **アイコンで操作する**
   - 保存、元に戻す、削除、整列、太字、数式、図形などの主要な操作はアイコンボタンで表す
   - アイコンだけでは結果が曖昧な操作には Tooltip を付ける
   - 破壊的な操作はアイコンだけで即実行せず、確認するか取り消せるようにする
6. **必要なときに見せる**
   - 補助情報・詳細・追加操作はホバー、メニュー、ポップオーバー、ダイアログで段階的に出す
   - 主要な操作と重要な状態は、ホバーしないと存在が分からない作りにしない
   - 開示しても周囲のレイアウトを動かさない
7. **静かで整った面**
   - 同じ種類のカード・行・ボタンは余白、アイコンの位置、文字の位置、境界線、角丸を揃える
   - 影は浮いている面だけに使い、面の階層は薄い背景差と1pxの境界線で表す

## Colors

基調は無彩色の12段で、白の背景に `#111111` の文字を置く。値は `controls.css` の `:root` にある。

| トークン | 値 | 役割 |
| --- | --- | --- |
| `background` | `#FFFFFF` | 画面、ダイアログ、入力欄 |
| `surface` | `#FAFAFA` | パネル、ツールバーのグループ |
| `surface-soft` | `#F7F7F7` | ごく薄い下地、見本やプレビューの面 |
| `surface-muted` | `#F1F1F1` | ホバー、選択中のナビゲーション項目、検索欄、読み込み中の骨組み |
| `surface-strong` | `#E9E9E9` | いちばん濃い面。プレビューの線やタブのまとまりの下地など、面の上でさらに一段沈めるところ |
| `border-subtle` | `#E5E5E5` | 区切り線、カード・ダイアログ・表の罫 |
| `border` | `#DADADA` | 入力欄と secondary ボタンの枠、ホバーしたツールボタンの枠 |
| `border-strong` | `#BDBDBD` | 押し込まれたボタンの枠 |
| `text-primary` | `#111111` | 本文、見出し、primary ボタンの面 |
| `text-secondary` | `#555555` | 補助的な文字、通常時のアイコン |
| `text-muted` | `#8A8A8A` | メタ情報、プレースホルダー、説明文 |
| `text-disabled` | `#B0B0B0` | 無効な操作 |

`text-muted` は白の上でコントラスト比が約3.4:1なので、操作できる要素の主ラベルには使わず、通常は `text-secondary` 以上にする。未選択のタブ名とアイコン、通常の × には `palette.css` の `tab-inactive` (約 `#676767`) を使う。分割時の下地 `surface-strong` でも 4.5:1 以上を保つ。

### Accent

青は `primary` (`#1F5EFF`、CSS では `--primary-500` と別名の `--accent`) の1色で、濃淡は `palette.css` で白と混ぜて作る。

| トークン | 値 | 役割 |
| --- | --- | --- |
| `primary` | `#1F5EFF` | フォーカスリング、挿入線とドロップ先の線、並び替え中の列の印、共同編集者のキャレット |
| `primary-50` | `#EDF2FF` | 情報パネルやドロップ先の薄い下地 (`--accent-soft`)。選択中の印には使わない |
| `primary-100` | `#E0E8FF` | ツールバーのトグルがONであることを示す面 |
| `primary-200` | `#D2DFFF` | ONのトグルにホバーしたときの面 |

- トグルのONは面の色だけで示し、アイコンと文字は青くしない。青い文字はリンクや別の状態に見える
- 新しい濃さが要るときは、部品の CSS に `color-mix()` を直書きせず `palette.css` に段階を足す。トークンどうしを `color-mix()` で混ぜて透明度を付けるのはよいが、`black`・`#000` のような直書きの色を混ぜない
- 本文の選択範囲は `rgb(59 130 246 / 32%)` の固定色にする。OSのハイライト色は環境ごとの差が大きいので使わない

### Semantic

| トークン | 値 | 役割 |
| --- | --- | --- |
| `danger` / `danger-soft` | `#B42318` / `#FFF1F0` | エラー、削除。メニューの中の削除ははじめから赤く、ボタンは触れたときに赤くなる |
| `success` | `#247A3D` | 保存済み (文書タブの点)、成功 |
| `warning` | `#9A6700` | 保存中 (文書タブの点)、警告 |

### Exceptions

無彩色と青から外れてよいのは次だけ。

- Proプランのアカウント表示。アバターに `pro` (`#FACC15`) の単色のリングを付け、下端に `pro-soft` の面と `pro-ink` の文字のバッジを重ねる (バッジの枠は `--pro-line`)。光沢やグラデーションは付けず、黄色をほかのUIへ広げない
- 色そのものを選ぶ面 (彩度×明度の面、色相の帯、色見本)
- AIプロバイダのロゴ、ユーザーのアイコン画像
- 添付画像に付けるコメントの印。AIへ送る画像に描き込む印 (`AI_IMAGE_ANNOTATION_COLOR`、`#2563EB`) と同じ青にし、どんな画像の上でも見えるよう白い縁を付ける
- 教材の中身。本文・図・枠の色はユーザーが決める
- 赤シート。紙に重ねるシートの色はユーザーが選び、出ている間は帯のアイコンの中のシートにも、その色を薄くして付ける
- 赤のポインタの光。`pointer-light` (`#FF1C1C`) で光り、明るい芯は `pointer-core` (`#FFFAF8`) にする。使うのは紙の上の光、道具の絵の中の光、PC でその道具を持つ間のマウスの印だけ。エラーと削除の `danger` とは別の赤で、文字・ボタン・面・線には使わない
- Tooltip (`tooltip-surface`、`#202020`) と教材一覧のトースト (`text-primary`) は、暗い面に白い文字で出す

色はすべて `controls.css` と `palette.css` の `:root` にトークンとして置き、部品の CSS と `style={{…}}` では `var(--…)` で読む (`design-system/color-token`)。色を選ぶ面や教材の中身のように、上の例外にあたる1か所だけは、理由を添えて検査を止める ([Checks](#checks))。別の青 (`#2563eb` など) や青みのある灰色は使わない。数式パレットの見出しのような区切りは、色の帯ではなく `text-secondary` の小さな見出し (11px / 650) にする。

## Typography

UIの文字は OS のシステムフォントで組む (`--app-ui-font-family`)。教材の本文は別で、`"M PLUS 1p"` を先頭にした `--editor-body-font-family` を既定にし、ユーザーが教材ごとに変えられる。

UIの文字は小さく、12px と 11px と 13px でほとんどを占める。太さは 400 と 650 の2つだけで、ボタン・ラベル・見出しの強調に 650、本文に 400 を使う (`design-system/font-weight-scale`)。例外は教材名の 450。見出しを太さだけで目立たせず、字間は標準のままにする。

| トークン | サイズ / 太さ | 使いどころ |
| --- | --- | --- |
| `title-lg` | 18px / 650 | ダイアログの見出し |
| `title-md` | 14px / 650 | 設定のセクション見出し |
| `title-sm` | 13px / 650 | 設定行の名前、パネルの見出し |
| `body-md` | 13px / 400 | 一覧、表、メニュー項目、ツールバーの選択欄 |
| `body-sm` | 12px / 400 | 説明文、補足 (`text-muted`、行間 1.55) |
| `label-md` | 12px / 650 | ボタン、フォームのラベル |
| `label-sm` | 11px / 650 | 表の列見出し、Tooltip、リボンのグループ名、ヒント |
| `label-xs` | 10px / 650 | ショートカットのキー表示、バッジ |
| `document-title` | 20px / 450 | 編集画面の教材タイトル |
| `document-body` | 12pt (16px) | 教材本文の既定 |

- ラベルは短くする。説明文を足すより、配置とアイコンで意味を伝える
- 階層はサイズ・太さ・グレーの濃さ (`text-primary` → `text-secondary` → `text-muted`) の順に差を付けて作る
- 16px 以上の文字はダイアログの見出し、教材一覧の「Sigma Studio」(16px)、Backstage の見出し (22px)、料金の金額のような、その面に1つの見出しに限る
- 文字の大きさは px で、10・11・12・13・14px と見出しの 16・18・20・22px から選ぶ。11.5px のような中間の値、`em`・`rem`・`pt`、`small` などのキーワードは使わない (`design-system/font-size-scale`)。親に合わせる `1em`・`100%`・`inherit` と、教材の本文の文字サイズのような `var(--…)` はよい
- 教材本文の文字サイズ・行の高さ・数式の扱いは [docs/design-rules.md](docs/design-rules.md) に書く

### Overflow

長いラベルはまず折り返し、ボタンやパネルからはみ出させない。1行に保つ箇所では、場所によって端の見せ方を分ける。

- **端を薄れさせる (Overflow Fade)**: 文書タブのタイトル、タブ列の横スクロール、コメントの発言者、追加フォントのタイル名、ポケットのカードのように、見出しとして常に見えている文字。CSS の `mask-image` で末尾の短い範囲だけを透明にし、背景色に依存させない。はみ出しているときだけ薄れさせ、横スクロールでは内容が隠れている側の端だけに掛ける
- **「…」で切る**: 教材一覧の行、パンくず、メニュー、サイドバーの項目名、教材タイトルの入力欄など、一覧として並ぶ名前。プロダクトの大半はこちら
- どちらの場合も全文のデータとアクセシブルな名前は保ち、ホバーかキーボードフォーカスで全文を確かめられるようにする
- 入力欄の背景・枠、アイコン、操作ボタン、フォーカスリングは薄れさせない。入力中の値とキャレットは常に読めるようにする
- 教材本文と印刷・PDF出力には、どちらも使わない

## Layout

### Spacing Scale

余白・パディング・要素の間隔は `--space-*` の9段で決める。

| トークン | 値 | 主な用途 |
| --- | ---: | --- |
| `none` | `0px` | 余白なし |
| `xs` | `4px` | 隣り合うアイコンボタン、密接した要素 |
| `sm` | `8px` | アイコンとラベル、標準の要素間隔、ボタンの上下 |
| `md` | `12px` | フォームの項目間、ボタンと入力欄の左右 |
| `lg` | `16px` | カード・パネルの内側 |
| `xl` | `24px` | ダイアログの内側、セクション間 |
| `2xl` | `32px` | 主要な領域の間、集中画面の左右 |
| `3xl` | `48px` | 空状態や集中画面の大きな余白 |
| `4xl` | `64px` | 特別に広い導入画面 |

- `margin`・`padding`・`gap` には、このトークンを使う
- 間隔は子要素の `margin` ではなく、親の `gap` で作る
- `1px` は境界線、`2px` はアイコンや文字の光学補正に使う
- 負の余白はキャンバスの座標処理やヒット領域など必要な箇所に限り、理由をコードコメントに残す
- 幅に応じて余白を変えるときも中間値を作らず、ブレークポイントでトークンを切り替える
- オーバーレイの座標、図形の寸法、印刷の寸法、ユーザーが指定する値は、このスケールの対象にしない

`margin`・`padding`・`gap` に `1px`・`2px`・`0` 以外の長さを直書きすると `design-system/spacing-token` が止める (`%` のようにレイアウトに相対的な単位はよい)。ツールバー・メニュー・タブのような密なクロームには `6px` と `10px` の直値が多く残っているが、これは記録済みの違反で、画面ごとに置き換える PR で減らす。無関係な画面まで一括で書き換えない。

### Layout Primitives

配置と余白は `apps/desktop/src/components/ui/layout/` の部品で組む。どれもスペーシングのトークン名を型付きの props で受け取り、任意の px は受け取らない。

| 部品 | 受け持ち |
| --- | --- |
| `Stack` | 縦に並べ、`gap` を持つ |
| `Inline` | 横に並べ、`gap`・折り返し・垂直位置を持つ |
| `Inset` | カードやパネルの内側の `padding` を持つ |
| `Center` | 最大幅 (`content-width-*`) と左右の中央寄せ、画面端のガターを持つ |
| `Grid` | 同じ種類の項目の列数 (1〜4) と `gap` を持つ |

- 部品は配置だけを受け持ち、色・境界線・影・業務ロジックを持たせない
- 兄弟要素との間隔は `Stack`・`Inline`・`Grid` に、内側の余白は `Inset` に持たせ、外側の余白と混ぜない
- 単純な縦横の配置のために、`div` と生の `margin`・`padding`・`gap` を増やさない

### App Frame

画面は2つある。寸法は CSS の実測値。

```text
教材一覧 (/workspace)
  ヘッダー 64px : ロゴ / 中央の検索 / 操作とアカウント
  左サイドバー 256px (畳むと 64px のアイコン列)
  本体 : パンくず / フォルダと教材の表 (行の高さ 44px)

編集画面
  クローム 116px (74px + 42px) : タイトル行・メニュー・文書タブ (高さ 28px)・ツールバー。Word風はリボン
  ポケット : 閉じると 0px、開くと 88px
  本文キャンバス
  ステータスバー 26px (Word風だけ)
  右サイドバー : ウィンドウの上端から下端まで。幅は既定 400px (320〜720px)
```

- ダイアログと集中画面の幅は `content-width-sm` (480px)・`md` (640px)・`lg` (840px)・`xl` (1040px) から選ぶ
- 本文キャンバスの高さは `--editor-chrome-height`・`--editor-pocket-height`・`--editor-statusbar-height` を引いて求め、`calc(100vh - …)` に生の px を書かない
- それぞれの画面の配置の決まりは [docs/design-rules.md](docs/design-rules.md) に書く

### Density

- ツールバー、一覧、アウトライン、設定の行は、目で追いやすい密度に詰める。ツールバーのボタンは 34px、一覧の行は 44px
- 本文キャンバスには十分な余白を取り、教材の読みやすさを優先する
- 初期画面、空状態、ダイアログ、AIの入力開始画面には編集画面の密度を持ち込まない。中央寄せの最大幅 (`content-width-*`) を決め、主役を囲む余白を広く取る

## Elevation & Depth

面は平らに置き、階層は薄い背景差と1pxの境界線で表す。影を付けるのは浮いている面だけにする。

| 階層 | 表し方 |
| --- | --- |
| 地の面 | `background`。影も枠も付けない |
| パネル、カード、表 | `surface` 系の面と `border-subtle` の1px |
| メニュー、ポップオーバー、浮かぶカード、浮いた道具 | `--shadow-floating` と `border-subtle` の1px。角丸は `control` (10px) |
| ダイアログ | `--shadow-floating`、角丸は `dialog` (20px)、背面は `rgb(17 17 17 / 32%)`。入れ子のダイアログの背面は20% |

- `--shadow-floating` は `0 24px 64px -32px rgb(17 17 17 / 45%), 0 4px 16px rgb(17 17 17 / 8%)`。広く柔らかく、ほとんど意識されない強さにしてある
- 入力欄のフォーカスで枠の外に足す薄い輪は `--shadow-focus-ring` (`0 0 0 2px`、`primary` を22%に薄めた色)。影ではないが `box-shadow` で描くのでここに置く
- `box-shadow` は `none` と `--shadow-*` だけを使う (`design-system/shadow-token`)
- 影は `--shadow-floating` の1種類だけ。その面の角丸は `control`・`dialog` か、丸い印の `round` にする (`design-system/floating-radius`)
- カードやタイル、つまみ、押し込まれたボタンに影や持ち上がりを付けない。カードの中にカードを入れない
- 編集結果をその場で見せるための面 (グラフの設定パネル、色のパレット) は、背面を暗くしない
- 重なりの順は `--z-page-floating` (246)・`--z-modal` (5000)・`--z-modal-nested` (5100)・`--z-tooltip` (5200) で決め、画面ごとに `z-index` を上書きしない。`--z-page-floating` は紙面に残して浮かべるカード (AI の実行中カード、ヘッダー・フッターの設定カード) の段で、後から開いたダイアログを覆わないようにダイアログより下に置く。部品の中で兄弟どうしの前後を決める `-1`〜`10` だけは直書きでよい (`design-system/z-index-token`)
- 教材一覧の「新規」ボタンだけは常に小さな影を持つ。画面でいちばん大事な操作を示すための例外

## Shapes

角丸は面の大きさで決める。

| トークン | 値 | 使いどころ |
| --- | ---: | --- |
| `control` | `10px` | 文字を含むボタン、入力欄、選択カード、メニュー、ポップオーバー、浮いた道具 |
| `panel` | `16px` | 画面に置いたカード (浮かないもの) |
| `dialog` | `20px` | ダイアログ |
| `round` | `999px` | アイコンだけのボタン、検索欄、チップ、バッジ、状態の点、アバター |
| `tool` | `7px` | ツールバーに並ぶツールボタン (34px)、Tooltip、メニューの項目 |
| `tool-sm` | `6px` | 小さいツールボタン (28px) |
| `inner` | `4px` | 部品の内側の小さな面 (キーの表示、コード片、読み込み中の骨組み) |

- 角丸は `--radius-*` だけを使う (`design-system/radius-token`)。円にするときも `50%` ではなく `--radius-round` を使う。入れ子の面を外側に合わせる `calc(var(--radius-control) - 2px)` のような、トークンから求めた値はよい
- アイコンだけのボタン (`IconButton`) は幅と高さを揃えた真円にする。AIチャットの送信ボタンが基準
- ツールバーの中に並ぶツールボタンは別で、34px 四方に `tool` の角丸を使う。小さいもの (28px) は `tool-sm`
- 完全なピル形はチップ・バッジ・検索欄・短いステータスに限る
- 境界線は1px。選択を枠の太さで示さない (太くすると要素が動く)
- アイコンは [Lucide](https://lucide.dev/) の線画を、3段階の大きさで使う (`design-system/icon-scale`)。線の太さは既定の 2 のままにし、`strokeWidth` を渡さない
  - `14px`: 小さい操作。ボタンの文字の左、行の操作、閉じる ×、開閉の矢印、チップの中
  - `16px`: ふつう。メニューの項目、文字を選んだときの道具
  - `18px`: 道具の行。ツールバーとサイドバーの開閉
  - 例外は空の画面の印 (24px) だけで、`EmptyState` が持つ
- 同じ操作・同じ物には、どの画面でも同じアイコンを使う。操作とアイコンの対応は `components/ui/icons.ts` の1つの表が持ち、`<Icon name="duplicate" />` のように操作の名前で出す。表に無い操作は、絵を選ぶ前に表へ足す。コピー・複製・編集・拡大などの言葉に別の絵を付けると、`components/ui/icons.test.ts` が落ちる (見る操作は、そこの `NAMED`)。Lucide に無い絵は、同じ描き方 (24 の枠・太さ 2・丸い端) で表のファイルに描く。iPad の画面 (`components/editor/notebook`・`apps/ipad`) は `lucide-react` を直接読み込まない (`apps/ipad/tests/unit/icons.test.ts`)
- ラベルの左に置くアイコンは、文字と視覚的な中心を合わせる

## Motion & Micro-interaction

動きは状態の変化を伝えるためだけに使い、短く、控えめにする。

| 種類 | 値 | 使いどころ |
| --- | --- | --- |
| 状態の変化 | `120ms ease` | ホバー、押下、選択の色の変化。共通の `Button` と `SearchField` は 140ms |
| 面が出る | `170ms cubic-bezier(0.2, 0.85, 0.25, 1)` | ダイアログの面。背面は 140ms でフェードする |
| 読み込み | `1.4s`〜`1.8s ease-in-out` の繰り返し | Shimmer の明滅 (1.4s) と骨組みの光の帯 (1.8s) |

- 開閉や展開は 180〜280ms (検索欄が広がる動きが 180ms、ポケットの開閉が 280ms)。開いても周囲のレイアウトを動かさない
- 読み込みの動きは遅く弱くする。強い点滅や派手なグラデーションにしない
- `prefers-reduced-motion` では動きを止め、状態を一瞬で切り替える。起動時のスプラッシュも動きを減らす設定ではロゴを直接出す
- 動きの最中の値は保存しない。ドラッグやスライダーは、離したときに1回だけ確定する

## Voice & Content Strategy

UIの文言は日本語を正とし、英語は `apps/desktop/src/lib/i18n/dictionaries/` の辞書で対応させる。

- ラベルは操作の名前を短く書く。Tooltip は「数式を挿入」のように結果を一言で示し、「ここをクリックすると文書内に新しい数式を追加できます」のような説明文にしない
- ダイアログを開くメニュー項目は「グラフの設定…」「出力する…」のように末尾に「…」を付ける
- ボタンは、押すと何が起きるかを書く (「作成して開く」「作成のみ」「キャンセル」)
- 説明文は常時表示しない。補助は Tooltip、プレースホルダー、空状態、一時的な案内で出す
- 「保存しました」「教材を開きました」のような成功や経過の報告は、編集画面には出さない。読み上げ用の非表示の領域には残す
- うまくいかなかったときは、押しても何も起きない状態にせず、その場所の近くに理由を言葉で出す
- 時刻は「今」「5分前」のように経過で書き、正確な日時は Tooltip に出す
- プランで許されない操作は、その操作をした時点で理由を伝える。操作する前から Pro 限定の案内を常設しない
- ショートカットは既定値を直書きせず、ユーザーが変更したあとの現在の割り当てを表示する

### 言い方の表

同じ物と同じ操作は、どの画面でも同じ言葉で呼ぶ。外れた言い方は `dictionaries/wording.test.ts` が止める。コマンド名、保存される ID、API の名前 (`boxBlock` など) は変えない。

| 使う言い方 | 使わない言い方 | 補足 |
| --- | --- | --- |
| キャンセル | 取消 | 操作をやめるボタン。前の操作を戻すことは「元に戻す」「取り消し」と書く |
| ポケットに戻す、変更を戻す、削除したノートを戻す | 「元に戻す」「取り消す」だけ | 直前の操作を戻せるお知らせや一覧のボタン。何が、どこへ戻るかを書く。⌘Z と同じ「元に戻す」のアイコンとコマンドは別 |
| 囲み枠 | box、ボックス、箱、枠囲み | 本文に入れる飾りの枠。問題に付ける枠は「問題枠」(設定の欄は「問題の枠線」)、文字を囲む書式は「囲み文字」と書き分ける |
| 取り込む | インポート、読み込み | ほかのファイルやテキストを、開いている教材か新しい教材に入れる操作。教材を開いて読むことは「読み込む」のまま |
| 出力する | エクスポート、書き出す | 教材や図を、ファイル・印刷・クリップボードに出す操作 |
| もう一度読み込む、もう一度保存、もう一度開く | 再試行、再読み込み、再確認 | 「もう一度」の後ろに、やり直す動作を書く。ブラウザのページの「再読み込み」は別 |
| 保存しました | 保存しました。 | 1文だけのお知らせとボタンには「。」を付けない。2文以上の文と説明文には付ける |
| 保存中… | 保存中... | 省略は「…」で書く |

検索の別名 (`command.keywords` など) には、利用者が打つ古い言葉を残す。

## Components

共通部品は `apps/desktop/src/components/ui/` にある。部品を置いただけで仕上げを終わりにせず、閉じた状態のボタンや入力欄から開いたメニューまでを一体として整える。ブラウザやOSの既定の見た目は残さない。

作りたいものと使う部品の対応は次のとおり。右の列の規則が、部品を使わずに組んだ箇所を止める。部品ごとの受け持ちは `components/ui/README.md` に書く。

| 作りたいもの | 使う部品 | 検査 |
| --- | --- | --- |
| 文字のボタン | `Button` (tone: `primary`・`secondary`・`ghost`・`danger`・`danger-solid`) | `use-button` (旧来の `.button` クラス)、`cancel-tone`、`delete-tone` |
| アイコンだけのボタン | `IconButton` (`label` 必須)。ツールバーのツールボタンは `.icon-button` クラス | `use-icon-button` |
| 操作や物のアイコン | `Icon` (`name` は `components/ui/icons.ts` の表の名前) | `icon-scale` |
| 背面を隔離するダイアログ | `ModalFrame`・`ModalHeader`・`ModalBody` | `use-modal-frame` (`aria-modal`・`alertdialog`・`<dialog>`)、`plain-modal-title` |
| 操作や排他の選択のメニュー | `Menu` (`MenuItem`・`MenuRadioGroup`・サブメニュー) | `use-menu` (`role="menu"`) |
| 右クリックなどで座標に出すメニュー | `ContextMenu` (`ContextMenuItem`・`ContextMenuSub`・`ContextMenuRadioGroup`) | `use-menu` (`role="menu"`) |
| 選択肢から値を選ぶ欄 | `Select` (設定フォームでは `variant="field"`) | `no-os-picker` (`<select>`) |
| 少数の排他の選択で、形が意味を持つもの | `ChoiceGroup` | |
| 検索欄 | `SearchField` (`size`: `sm`・`md`・`lg`) | `use-search-field` (`<input type="search">`) |
| 文字や数の入力欄 | `TextField`・`TextArea`。増減ボタン付きの数は `SettingsNumberField` | |
| 「− 値 ＋」で1つずつ動かす値 | `Stepper` (`size`: `sm`・`md`)。打ち込める数は、これに入力欄を入れた `SettingsNumberField` | |
| 複数選び・同意、言葉の排他の選択、連続した値 | `Checkbox`・`Radio`・`Slider` | `use-form-control` |
| 2〜4択の切り替え | `Segmented` | |
| 色の入力 | `ColorPalette`・色作成パネル | `no-os-picker` (`<input type="color">`) |
| 二値の設定、設定のタブ、設定の行 | `Switch`・`SwitchField`・`Tabs`・`SettingsSection`・`SettingsRow`・`SettingsField` | |
| 補助設定の開閉 | `Disclosure` | |
| 結果が曖昧なアイコン操作の説明 | `Tooltip` | |
| 何も無いとき、読み込めなかったとき | `EmptyState` | |
| 画面の左下に浮かべるお知らせ | `Toast` (kind: `progress`・`success`・`info`・`warning`・`error`) | `use-toast` |
| 待ち時間 | `Shimmer`・`.shimmer-line`・`.shimmer-block` | |
| どこまで進んだか、どれだけ使ったかの棒 | `ProgressBar` (tone: `neutral`・`warning`・`danger`) | |
| 縦横の配置と余白 | `Stack`・`Inline`・`Inset`・`Center`・`Grid` | `spacing-token` |

### Buttons

`Button` と `IconButton` (`components/ui/Button.tsx`) を使う。重要度は tone で分ける。

| tone | 見た目 | 使いどころ |
| --- | --- | --- |
| `primary` | `text-primary` の黒い面に白い文字 | その面の主要な操作。1つに絞る |
| `secondary` (既定) | 白い面に `border` の枠 | 通常の操作。「キャンセル」「取り消し」はいつもこれ |
| `ghost` | 面も枠もなく `text-secondary` の文字 | 画面の上の行、ツールバー、インスペクタ、ブロックの操作 |
| `tab-close` | 背景は常に透明。ホバーで × だけを濃くする | 閉じられるタブの `TabCloseButton` 専用 |
| `danger` | 通常は secondary と同じ無彩色。ホバーで `danger-soft` の面と `danger` の文字 | 削除などの破壊的な操作 |
| `danger-solid` | はじめから `danger` の赤い面に白い文字。ホバーで面が暗くなる | 削除などの破壊的な操作を確かめるダイアログの実行ボタンだけ |

- 高さは `sm` 30px・`md` 34px・`lg` 40px。文字は 12px / 650 (`lg` は 13px)、角丸は `control`
- アイコンだけのボタンには `xs` (24px) もある。カードの見出し・一覧の行・タブ・画像に重ねる操作のような密な場所で、行の高さを変えずに置くときに使う。20・26・28px のような中間の大きさは作らず、24px か 30px にそろえる。文字のボタンは `sm` 以上にする
- 24px より小さくしてよいのは、文中のチップの × のように文字の行の高さに収める操作だけ (WCAG 2.5.8 の inline の例外)。理由を書いて検査を止める ([Checks](#checks))
- 通常のボタンのホバーは `surface-muted` の面、押し込んだ状態 (`aria-pressed`) は `surface-muted` の面と `border-strong` の枠、無効は不透明度 0.45
- フォーカスは `--outline-focus` を2px離して出す ([Focus](#focus))
- アイコンだけの操作は `IconButton` を使い、`label` を必ず渡す。形は真円で、画面ごとの CSS で角丸へ戻さない
- 削除の赤は3段階。メニューの中の削除は、はじめから文字とアイコンを赤くする (`MenuItem` の `danger`)。画面に出ているボタンとアイコンは、触れたときに赤くする (`danger`)。最後に確かめるダイアログの実行ボタンは、赤い面にする (`danger-solid`)。確かめる前の、ダイアログを開くボタンは `danger` のままにする
- 画面の上の行 (編集画面のタイトル行、教材一覧の見出しの行) では、主な1つ (編集画面は「共有」) だけを `primary` にし、ほかは全部 `ghost` にする。高さはどれも `sm` (30px)。狭いときはボタンをつぶさず、題を「…」で削る
- ツールバーでは文字のボタンよりアイコンのボタンを優先し、文字を添えるのはユーザーが迷いやすい主要なコマンドに限る

編集画面のツールバーに並ぶツールボタンは形が違い、34px 四方に `7px` の角丸を持つ (`.icon-button` クラス)。ホバーで `border` の枠と `surface-muted` の面が出て、トグルがONのときは `primary-100` の面になる。関連するボタンは `surface` の面と `border-subtle` の枠を持つグループ (`.toolbar-group`) にまとめ、グループの間は高さ 28px の1pxの線で区切る。

閉じる操作は次のように置く。

- ダイアログとポップオーバーを閉じるだけの操作は、右上の `X` のアイコンボタンにする。フッターや本文に「閉じる」「キャンセル」だけの文字ボタンを重ねて置かない
- 取り消しと保存のように、ユーザーがどちらかを選ぶ必要があるときだけ、文脈に合う文字ボタンを置く
- 取り込みの結果のように、結果を知らせるだけのダイアログでは、主ボタンとして「閉じる」を置いている
- 対象の3点ボタンから開く小さな操作メニュー (囲み枠の操作、コードブロックの設定) には、タイトルも閉じるボタンも置かない。外側を押すか `Esc` で閉じる。中で選択メニューを開いている間は、最初の `Esc` で選択メニューだけを閉じる

### Inputs

入力欄は何を入れる欄かが画面の上で分かるようにする。

- 横並びの入力欄、座標、範囲、サイズ、余白のように、順序だけでは意味を読み違えやすい項目には `x:` / `y:` のような小さなラベルを付ける。ラベルは入力欄のすぐ近くに置く
- プレースホルダー、`aria-label`、Tooltip だけを、値の意味を示す唯一の手段にしない
- インスペクタやツールバーでは、密度を保ったまま読み違いを防ぐ。広い余白や長い説明文で解決しない
- 数値欄にOS標準のスピナーを見せない。増減が要るときは、直接入力と併用できる `−` / `＋` のボタンを持つ `SettingsNumberField` (`components/editor/SettingsNumberField.tsx`) を使う
- `−` と `＋` で動かす値は、値とボタンを1つの箱に収めた `Stepper` (`components/ui/Stepper.tsx`) で出し、ボタンや値を別々の枠で囲まない。押すと1つ、押し続けると続けて動き、端では押せなくなる。道具列のポップオーバーと狭いパネルは `sm` (30px)、ダイアログと設定は `md` (34px)。iPad では `apps/ipad/tablet.css` の `--number-field-step` が、どこでもボタンと箱を指で押せる 44px にする
- 角丸のように連続して見た目を調整する値には、数値欄と同期するスライダーを併用する
- 数値の単位・最小値・最大値・刻みを揃え、空欄や小数の入力途中を妨げない。確定したときに範囲内の値へ整え、上限と下限では増減ボタンを無効にする
- 1行の欄は `TextField`、複数行は `TextArea` (`components/ui/TextField.tsx`) を使う。ダイアログと設定は `md` (34px・13px)、道具列と狭いパネルは `sm` (30px・12px)。面は `background`、枠は `border`、角丸は `control`。画面の CSS には幅と配置だけを書く
- フォーカスしたら、枠を `primary` にして薄いリング (`--shadow-focus-ring`) を足す。別のアウトラインを重ねない。増減ボタンや単位と一緒に枠で囲む欄は、囲みのほうに同じ見た目を付ける
- この枠の色と輪は、`--border-field-focus` と `--shadow-field-focus` から取る。iPad では書いている場所がカーソルとキーボードで分かるので、`apps/ipad/tablet.css` がこの2つだけを替え、枠を `border-strong` にして輪を出さない。欄ごとに iPad 用の枠を書かない
- 選んだ所の横に浮かべるコメントの欄と、iPad で書き足すコメントの欄は、欄の枠だけを出し、まわりをカードで囲まない (`.comment-compose-card.bare`)

### Checks And Sliders

OS の形のチェック・ラジオ・スライダーは使わず、黒でそろえた共通部品を使う (`use-form-control`)。

| 使いどころ | 部品 | 形 |
| --- | --- | --- |
| すぐ効く1つだけの入り切り | `SwitchField` (名前を隣に見せる)、`Switch` (設定の行) | 34×20px。入で黒い面 |
| 同意、並んだ項目からの複数選び | `Checkbox` | 16px の四角 (角丸 `inner`)。選ぶと黒い面に白いチェック |
| 言葉で並べた排他の選択 | `Radio` | 16px の円。選ぶと黒い面に 6px の白い点 |
| 連続した値 | `Slider` | 高さ 20px の中に 4px の帯と 14px の黒いつまみ。つまみまでの帯も黒 |

- 名前は `<label>` で囲んで結び、文字を押しても切り替わるようにする。押した時に効かない入り切り (送信して初めて効くもの) にスイッチを使わない
- 色相と不透明度の帯は、編集する色そのものを見せるので例外 ([Color](#color))

### Search Fields

検索欄は共通の `SearchField` (`components/ui/SearchField.tsx`) を使い、独自の `<input>` を組まない。

- 見た目は `round` の角丸と `surface-muted` の面に虫眼鏡。フォーカスすると白い面と `border-subtle` の枠に変わる
- 消去の `X` は文字が入っているときだけ出す。ブラウザ標準の検索クリアボタンは出さない
- 高さは置き場所で選ぶ。ページ上部とコマンドパレットは `lg` (42px)、ダイアログの道具列は `md` (36px、既定)、メニュー・ポップオーバー・サイドバーは `sm` (34px)
- 画面側の CSS には幅と余白だけを書き、面・角丸・フォーカスの見た目は足さない

幅に余裕のないサイドバーの道具列 (右サイドバーのファイル一覧) では、虫眼鏡のアイコンボタンを1つ置き、押すと空いている幅へ広がって入力欄になる形にしている。

- 広がる動きは 180ms で、周囲のボタンと行の高さを動かさない。`prefers-reduced-motion` では動かさない
- 開いた直後は入力欄へ焦点を渡す。文字が入っている間は開いたままにして絞り込みを保つ
- 空のまま焦点が外れたとき、または `Esc` を押したときは虫眼鏡へ畳み、`Esc` では虫眼鏡へ焦点を戻す。文字があるときの最初の `Esc` は文字だけを消す
- 開いている間は、入力欄の中の `X` が閉じる操作を兼ねる (`alwaysShowClear`)

### Selects And Pickers

選択肢から値を選ぶUIは、すべてアプリ内のメニューで表示する。OSが描くドロップダウン、カラーパネル、日付ピッカーは、見た目も操作もプラットフォームごとに変わるので使わない。

- ネイティブの `<select>` は使わず、共通の `Select` (`components/ui/Select.tsx`) を使う。中身は Radix UI の Select (shadcn/ui や Orca と同じ土台) で、キー操作・文字での移動・画面端での反転は Radix に任せ、見た目だけをトークンで付ける
- トリガーの高さ・枠・面・文字サイズは、その画面のCSS (`className`、または `.custom-command-panel .ui-select` のような規則) が持つ。画面にCSSが無い設定フォームでは `variant="field"` を渡し、枠・面・高さ 34px の選択欄 (PageSettingsDialog の選択欄と同じ見た目) にする。どちらも無い `Select` は置かない (OS標準のボタンの面が出る)
- `Select` は、閉じているときは現在値と `ChevronDown` だけを見せ、開くとアンカー付きのポップオーバーで選択肢を出す。選択中の項目にはチェックを付ける
- キーボードだけで完結させる。`Enter` / `Space` / `↑` / `↓` で開き、`↑` `↓` で移動、`Home` / `End` で端へ移り、文字を打って項目へ移ることもできる。`Enter` で決定し、`Esc` で取り消して呼び出し元へ焦点を戻す
- ダイアログの中で選択メニューが開いている間は、最初の `Esc` でメニューだけを閉じる。親のダイアログまで同時に閉じない
- 線種や文字の太さのように、見本で違いが分かる選択肢にはメニューの中に見本を添える
- ツールバーの選択欄は、通常は枠も面も持たず、ホバーと開いている間だけ `border` の枠と `surface-muted` の面を出す
- サイドバー、ツールバー、リボンのような密なクロームに、現在値と `ChevronDown` を横幅いっぱいの枠付きの箱に入れた「ドロップボタン」を置かない。入力欄のような箱はダイアログやインスペクタの設定フォームで値を選ぶ項目にだけ使う
- クロームで対象 (フォルダ、ページ、表示モードなど) を切り替えるときは、枠と面のない見出し風のトリガー (名前と小さな `ChevronDown`) にする。トリガーは内容の幅にし、ホバーの面を行いっぱいに広げない。長い名前は「…」で切り、隣のアイコンボタンを押し出さない
- 選択肢が数個で、選ぶ対象の形そのものが情報になる排他の選択 (グラフの種類、検索エンジンなど) は、メニューに隠さず `ChoiceGroup` (アイコン付きのカード) で並べる。名前で選ぶ一覧 (出力の形式など) は `layout="rows"` で1行に1つずつ並べる。選択中のカードは `surface-muted` の面と `border-subtle` の枠で示し、枠を太くしない。長いラベルは折り返す
- `<input type="color">` と、`date`・`time` などOSのピッカーを開く入力型は使わない
- 例外はOSでなければ実現できないものだけ。ファイルの選択と保存先の選択 (`<input type="file">`、`dialog.showOpenDialog` / `dialog.showSaveDialog`) がこれにあたる

### Color

色は見本から選ぶことを基本にし、任意の色は「カスタム」段の `+` から開く色作成パネル (`ColorPalette.tsx`・`ColorPickerDialog.tsx`) で作る。

- 色作成パネルは彩度×明度の面、色相のスライダー、HEX と R/G/B の数値欄を持つ。パレットのポップオーバーの中に出る幅 280px の面で、背面を暗くしない。下に「キャンセル」と「OK」を置く
- 不透明度を編集する呼び出しでは、市松模様の上に色を敷いた不透明度のスライダーとA欄を加える。パレット本体にも同じスライダーを置き、色作成パネルを開かなくても決められるようにする
- 透明を表す市松模様は `--checkerboard` (`controls.css`) だけを使い、面ごとに描き直さない。1ます 4px で、灰色は使う要素の `color` で決める。色の不透明度の見本とスライダー、消しゴムの丸が同じ模様になる
- スライダーの操作中は履歴に残さないプレビューを見せ、離したときに1回だけ確定する。パレットは閉じない
- 図形の塗りと枠線の不透明度は専用のボタンではなくそれぞれの色パレットで決める。図形まるごとの透明度ボタンは色を選べない図形 (画像、グラフなど) と、すでにその値を持つ図形にだけ出す
- 彩度×明度の面と色相の帯は編集対象そのものなので色を持つ。枠・文字・ボタン・面は無彩色のままにする
- 面のようにポインタでしか操作できない部品には、数値欄などキーボードで完結する別の経路を必ず用意する
- 保存する値は色 (`#rrggbb`) と不透明度 (0〜1) を分けて持つ。8桁の HEX は入力と表示のための表記で、保存には使わない
- 「塗りなし」と「不透明度0%の色」は別のものとして、内部の状態でも表示でも区別する
- 実行環境にない機能 (スポイトなど) のボタンは、無効にして置くのではなく描かない

### Dialogs

確認・入力・通知のダイアログはすべてアプリ内の部品で表示する。OSネイティブのダイアログは使わない。

- 新しいダイアログは `ModalFrame`・`ModalHeader`・`ModalBody` (`components/ui/Modal.tsx`) で組み、独自の背面を作らない。参考にする実装は `LinkConfirmationDialog`、`WorkspaceJoinDialog`、`PageSettingsDialog`
- 面は `background` に `border-subtle` の枠、角丸は `dialog`、影は `--shadow-floating`。幅は `sm` 480px・`md` 640px (既定)・`lg` 840px・`xl` 1040px から選び、高さは `min(88vh, 820px)` まで
- 紙面を見せる面 (「出力する」) は `size="paper"` にする。幅 1128px・高さ 900px まで広がり、窓との間を `xl` (24px) 空ける。高さは中身によらず決めておき、紙面は面の中で送る。開くときは縮めずに、下から 16px 上げて現れる (紙面を組む面に縮小が掛かると、測った寸法が縮んで紙面と PDF の組版がずれる)
- 印刷 (`window.print()`) で紙面をアプリの位置に流す面 (「出力する」) は `portal={false}` で、body へ移さず置いた場所に描く。body の末尾へ移すと、紙面がホストのページの要素 (アプリが占める高さを含む) の後ろに出て、先頭に白紙が入る。背面の隔離は、面から body までの各段で面を含まない兄弟を対象にする
- 題 (`ModalHeader` の `title`) は文字だけにし、アイコンを付けない
- 見出しは 18px / 650 (行の高さ 24px)、説明は 12px の `text-muted` (行の高さ 18px)。見出しの1行目・操作・× を同じ1行に並べ、折り返しても × は1行目に残す。ヘッダーの内側は上下 `md` (12px)・左 `xl` (24px)・右 `lg` (16px) で、高さは説明なしで 54px、1行の説明が付くと 72px。右の `lg` は、× の字の右端を本文の右端にそろえる幅
- 見出しと本文の間に線は引かない。本文の左右の端は、`padding` の値によらず見出しにそろえる。本文を送ったときと、余白を持たない本文 (`padding="none"`。区切った面・一覧・検索欄) の上だけに `border-subtle` の線が出る。線の1px分の場所はいつも取ってあり、出ても高さは変わらない。どれも `ModalHeader` と `ModalBody` が持つので、画面側で線・余白・見出しの大きさを上書きしない
- × の見た目は 30px のまま、押せる範囲は 44px 四方。`ModalHeader` が広げるので、画面側では何もしない。ヘッダーに置く操作は `size="sm"` (30px) にする
- 同じダイアログの中で前の面へ戻る操作は、`ModalHeader` の `back` で見出しの左に置く (× は右)。本文の中に「戻る」の行を作らない
- 閉じる操作は右上の `X`。`Esc` でも閉じ、閉じたら開いた元へ焦点を戻す。開いた元が先に閉じた面の中にあったときは、その面の戻り先をたどる (設定 → 表示言語 → 後ろに開いた「出力する」を全部閉じたら、開く前の本文へ戻る)。どこにも戻れないときは body に置き、文書で最初のボタンへは移さない (続けて押した `Space` が別の操作を実行するため)。開いている間は背面を `inert` で隔離し、フォーカスをダイアログの中で循環させる
- 開いたときの焦点は `data-modal-initial-focus` の要素 (無ければ最初の操作)。入力のダイアログは入力欄、消す前の確かめは「キャンセル」に置き、続けて押した `Enter` で消さない
- `Esc` は焦点がダイアログのどこにあっても閉じる。ただし、中の部品が自分で使う `Esc` はその部品が先に受け、ダイアログは閉じない。変換中の `Esc`、中で開いた選択メニュー・メニュー・ポップオーバー、`data-owns-escape` を付けた所 (名前の変更中の入力欄、検索語の入った検索欄、素材の編集の本文と図を編集する面 (道具のツールバーと紙面) など) が当たる。保存していない変更があるダイアログでは、`Esc` を「閉じる」「キャンセル」と同じ道にし、ボタンで破棄の確かめが出るなら `Esc` でも出す
- 右クリックのメニュー (`ContextMenu`) の項目がダイアログを開いたときは、ダイアログを閉じたらメニューを開く前の場所 (本文・一覧の行など) へ焦点を戻す
- 重なりの順は `layer` と共通トークンに任せ、画面側で `z-index` を上書きしない。`layer="nested"` の面は、後から開いた `base` の面 (出力の完了など) より手前に残り、焦点と `Esc` を持ち続ける。`base` の面は、手前の面を閉じてから操作できる。同じ段の面どうしは DOM で後ろにある面が手前に描かれ、焦点と `Esc` もその面が持つ。body へ移したダイアログ (設定など) は、後からアプリの中に開いた面 (「出力する」) より手前に残り、閉じると焦点はその面へ移る
- `window.alert`・`window.confirm`・`window.prompt` と、メインプロセスの `dialog.showMessageBox`・`dialog.showErrorBox` は使わない。ESLint (`no-alert`、`no-restricted-properties`) で止めている。メインプロセス起点の確認や通知は `menu:action` などでレンダラーへ転送し、アプリ内のUIで表示する
- 画面のプロセスが落ちた窓の案内も、アプリの画面 (`/recovery`) として同じ窓に出す。案内を描くプロセスも動かないときだけ、`electron/main.ts` の1か所で `dialog.showMessageBox` を使う
- `data:text/html` を読み込む即席の `BrowserWindow` を、ダイアログ代わりに作らない

### Menus And Popovers

詳細な選択肢は常時表示せず、メニュー、ポップオーバー、設定ダイアログに収める。

- メニューはアプリ内のポップオーバー (`role="menu"`) で開き、`Esc` で閉じて開いた元へ焦点を戻す
- メニューはどれも共通の `Menu` (`components/ui/Menu.tsx`、Radix UI の DropdownMenu) で組む。開くボタンを別の部品が持つときは `anchorRef` でそのボタンを渡す。矢印キー・文字での移動、サブメニュー (ホバーと `→` で開き `←` で戻る)、排他の選択 (`MenuRadioGroup`)、画面端での反転は `Menu` が持つ。既定は `modal={false}` で、外側を押すとメニューが閉じてその操作もそのまま効く。ダイアログの中で開いたメニューはそのダイアログの背面へ出し、最初の `Esc` ではメニューだけを閉じる (下にあるダイアログ・ポップオーバー・検索バーは閉じない)。メニューの中のキー操作は、選択中の図形や本文へ届かない
- 右クリックのメニューは共通の `ContextMenu` (`components/ui/ContextMenu.tsx`) で組む。開いた座標 (`point`) に出し、面・項目・サブメニュー・キー操作・ダイアログの中での置き場所は `Menu` と同じ。開くと焦点がメニューへ移り、`Esc` ではメニューだけを閉じて開く前に焦点のあった所 (本文・表のセルなど) へ戻す。紙面のブロックのつまみや「…」ボタン、外からの指示でも同じメニューを同じ座標に開くので、Radix の ContextMenu (右クリックした位置にしか出せない) ではなく、座標に置いた見えない基準点から DropdownMenu を開く。メニューの中の押下・キー・右クリックは紙面や図形へ届かない。項目にはアイコン (`icon`)、ショートカットの表記 (`shortcut`)、削除などの赤い項目 (`danger`) を付けられる
- 選ぶと閉じるのが既定。AIの選択のように続けて下の項目を選ぶ項目は、`onSelect` で `preventDefault()` して開いたままにする
- 面は `background` に `border-subtle` の枠と `--shadow-floating`。項目は左寄せで、角丸は `tool` (7px)、ホバーは `surface-muted` の面。アイコンは左 (`icon`)、ショートカットは右 (`shortcut`)
- 検索欄のある書体の一覧と、数値の欄のある行間だけは、入力欄がメニューの中に置けないのでポップオーバーで組む
- 候補の一覧 (「/」「@」、コマンドパレット、書体) は、今の行を `surface-muted` の灰色の面で、すでに決まっている値を右のチェックで示す。今の行は1つだけにする (マウスを重ねた行が今の行になる)
- 長い文字列はメニューの幅に収まるよう折り返し、項目が多いときは高さに上限を置いてメニューの中でスクロールさせる
- 項目ごとの3点メニューのトリガーには、対象の名前を含むアクセシブルな名前を付ける (「Noto Sans JPのその他の操作」)
- 編集結果をその場で確かめる設定パネルは、背面を暗くするモーダルにしない

### Tooltips

Tooltip (`components/ui/Tooltip.tsx`) は `tooltip-surface` の暗い面に白い 11px の文字で、420ms 待ってから出す。

- アイコンだけでは結果が曖昧な操作にだけ付ける。それ以外のアイコンボタンは標準の `title` で名前だけを出す (`IconButton` は `tooltip` を渡さないと `label` を `title` に入れる)
- 文言は「選択範囲を太字に」「図形を選んで挿入」のように、操作の結果を一行で示す
- 対応するショートカットがあれば、説明と分けて `kbd` で表示する。割り当てが解除されているときは、古い既定のキーを残さずキーの表示を省く

### Selection

「選ばれている」の表し方は部品の種類ごとに決まっている。どれも枠を太くしない。

| 対象 | 選択中の表し方 |
| --- | --- |
| ナビゲーションの項目、リボンのタブ、メニューの中の見本 | `surface-muted` の薄いグレーの面。文字は `text-primary` |
| カード (`ChoiceGroup`、枠線や囲みの見本) | `surface-muted` の面。もともと枠のあるカードは枠を `border-strong` にする |
| 2〜4択の切り替え | `Segmented`。`surface-muted` の溝の上で、選んだ1つが `background` の白い面になって浮く |
| ツールバーのトグル | `primary-100` の面。アイコンの色は変えない |
| 一覧の行 | `surface-muted` の面と、左端に2pxの `text-primary` の線 (ホバーの面と見分けるため) |
| 色見本 | 2px の `text-primary` の輪 |
| 閉じられるタブ (教材・AI編集・右サイドバー) | タイトルとアイコンを選択中だけ `text-primary`、ほかは `tab-inactive` にする |
| 本文のブロック、図形 | `primary` の選択枠とハンドル |

閉じられるタブには `data-closable-tab` を付け、`role="tab"` の `aria-selected` に合わせて濃淡だけを変える。上線・枠・下線・影・背景色・太字を選択の印にしない。閉じる操作は共通の `TabCloseButton` (細い ×、押せる範囲は24px四方) を使う。タブ名にも × にもホバーで背景を付けず、× に重ねたときだけ記号を濃くする。キーボードのフォーカス枠とドラッグの挿入線は残す。

項目やカードの選択に青い面・青い文字・青い枠は使わない。青は「いまさわっている所」(フォーカス、本文や図形の選択、挿入位置) に取っておく。

ほかの項目のホバーは `surface-muted` の面で示し、青は使わない。ドラッグの落とし先は `primary` の線か薄い面で示す。

### Cards And Lists

- カードは個別の教材ブロック、ダイアログ、一覧の項目に限って使う。ページ全体をカードの連続にしない
- カードの中にカードを入れない。影ではなく境界線と背景差で区切る
- 一覧の行は高さを揃える (教材一覧は 44px)。行ごとの操作ボタンはホバーとフォーカスで出し、出ていないときも場所は取っておく
- 表の列見出しは 11px / 650 の `text-secondary`、行の区切りは `border-subtle` の1px

追加したフォントのように、ユーザーが集めた同じ種類の項目を並べる面は、グリッドのタイルと3点ボタンで組む (`components/editor/extensions/` の `CustomFontsSection` と `ExtensionItemMenu`)。

- タイルには「どんなものか」が分かる見た目 (フォントならその書体で描いた見本) と短い名前だけを置く。タイルは「見本の面と名前の行」の1段にする
- ファイル名・パス・追加日・サイズのような、見分けるために毎回は要らない情報は、3点メニューの先頭に淡い文字で収める
- 削除や名前の変更などの項目ごとの操作も3点メニューへ収める。削除は文字付きの `danger` の項目にし、アイコンだけのゴミ箱を項目ごとに並べない
- 3点ボタンは常に見える位置に置く
- 名前は1行に保ち、はみ出すときは Overflow Fade で薄れさせる
- 列は `Grid` で揃え、狭い幅では1列へ戻す。空のときは `EmptyState` を出す

素材ライブラリと公式プラグインは、この形になっていない。素材のタイルは説明とタグ (3つまで) を常に見せ、3点ボタンはホバーとフォーカスで出す。公式プラグインは設定の行で、説明とインストール済みのバージョンを常に見せる。

### Loading

待ち時間は読み込んだあとの形に近い骨組みで示す。回るアイコンだけに頼らない。

- 本文、アウトライン、一覧、カードの骨組みは `.shimmer-line` / `.shimmer-block` で描く。`surface-muted` の面の上を、白い光の帯が 1.8 秒の周期で横切る。読み込んだあととほぼ同じ大きさにして、表示が切り替わるときのずれを抑える
- 文字や面をゆっくり明滅させるときは `Shimmer` (`components/ui/Shimmer.tsx`。`text`・`marker`・`surface`・`icon`) を使う。不透明度を 1.4 秒の周期で上下させる
- AIの実行、検索、履歴の読み込みのように、終わるまでユーザーが待つ画面でも Shimmer を使う。AIの実行では Thinking Orb (`AiThinkingOrb`) を状態のアイコンとして併用できる
- ボタンの中、文書タブ、トースト、コメントとブックマークの一覧の処理中には、回るアイコン (`Loader2`) を使っている
- 保存中と同期中は Shimmer ではなく、文書タブの点などの状態表示で伝える
- 画面全体をふさぐ読み込みは、初回の表示やファイルの切り替えなど必要な場面に限る
- iPad では、画面全体をふさぐ読み込みと、骨組みを描けるほど形が分かっていない所の読み込みに、起動画面と同じ動きで Σigma Note のロゴを出す (`apps/ipad/Loading.tsx`)。ロゴの右にあるペンが、その先で Σ を一筆で書き、定位置に収まる (`apps/ipad/PenReveal.tsx`)。∀ はアプリを起動したときの1回だけにする。1秒以内に終わる読み込みでは何も出さない。書き始めたら、書き終えたロゴを1秒見せてから退く。触れたらそれを待たずに退き、触れたその動きでは下の物が動かない。3.5秒を過ぎたら、何を待っているかと戻るボタンを添える

### Empty And Error States

空の状態とエラーの状態でも、説明を増やしすぎない。

- 一覧・パネル・ダイアログの空状態は共通の `EmptyState` (`components/ui/EmptyState.tsx`) で組む。枠も面も付けず、24px のアイコン、1行の説明、次にすることのボタンを縦に並べる。1行では足りないときだけ補足を1文足す。ボタンは次に取る操作があるときに1つ置く
- 読み込みに失敗したときも同じ形にし、`role="alert"` を付けて、もう一度読み込むボタンを置く
- メニューや候補リストの空状態は、1行の文だけでよい
- エラーは派手にせず、該当箇所の近くに出す。入力した値は消さない

```text
[image icon]
画像がありません
ドラッグして追加
```

### Status And Toasts

- 画面の左下に浮かべるお知らせは、共通の `Toast` (`components/ui/Toast.tsx`) で出す。教材一覧と、紙面の上に出す図の知らせで同じ部品を使う
- 開いているダイアログのボタンでできなかった理由は、`Toast` ではなく、そのボタンのすぐ上に `danger` の文字で出す (「出力する」「取り込む」)。お知らせがダイアログのボタンに重ならないようにする
- 面はいつも `text-primary` の黒に白い文字。失敗も赤い面にせず、三角のアイコンと「…できませんでした」の言葉で示す。成功はチェック、途中は回るアイコン
- 途中と成功は1行で、成功は自分で消える (教材一覧は約 2.6 秒、出力は 4 秒)。失敗は理由を最後まで折り返して見せ、次の操作か × まで残す。もう一度できる失敗には「再試行」を付ける
- 直前の操作を戻せるお知らせには、何が戻るかを書いたボタンを付ける (「言い方の表」)。「元に戻す」「取り消す」だけのボタンは置かない
- 図を描く途中の操作の案内 (`.overlay-drawing-hint`) はお知らせではないので、画面の下の中央に出す
- 編集画面では、右上の状態表示にエラーと警告だけを出す。保存中・保存済み・エラーは文書タブの点 (7px) の色で示す
- 読み上げが鳴り続ける場所 (ステータスバーなど) は `role="status"` にしない

### States And Accessibility

操作できる要素には、通常・ホバー・押下・選択・フォーカス・無効・処理中・エラーの状態を用意し、実際の画面で確かめる。

- 状態の違いを色だけに頼らない。面、境界線、アイコン、Tooltip、補助の文を組み合わせる
- アイコンボタンにはアクセシブルな名前を付ける
- 見た目を変えても、入力の意味、アクセシブルな名前、キーボード操作を失わない
- 破壊的な操作は確認するか取り消せるようにする

### Focus

焦点の見た目は3通りだけで、濃さと太さは1つのトークンから取る (`focus-ring`)。

| 対象 | 見た目 |
| --- | --- |
| ボタン、行、カード、チェックなど | `outline: var(--outline-focus)` (2px の `primary`)。2px 離して出し、はみ出すと切れる所では `-2px` で内側に出す。輪だけが手がかりで、選択中の灰色の面にも載るので薄めない |
| 入力欄と選択欄 | 枠を `primary` にし、`--shadow-focus-ring` (`primary` の22%、2px) を足す。書き込む欄は `--border-field-focus`・`--shadow-field-focus` から取る ([Inputs](#inputs)) |
| 検索欄 | 白い面と `border-subtle` の枠に変わる ([Search Fields](#search-fields)) |

画面の CSS が何も書いていないボタンや入力欄にも、`controls.css` が `--outline-focus` を付ける。ブラウザ任せの枠 (Mac の強調色) にはならない。

## Checks

決まりのうち機械で確かめられるものは、`pnpm lint` (ESLint) の `design-system/*` 規則が検査する。規則の中身は `apps/desktop/eslint/design-system.mjs`、どのファイルに掛けるかは `apps/desktop/eslint.config.mjs` と、iPad の画面の `apps/ipad/eslint.config.mjs` にある。

| 規則 | 止めるもの | 代わりに使うもの |
| --- | --- | --- |
| `color-token` | 16進・`rgb()` などの色の関数・色名 (`white` など)・システムカラー (`Canvas` など) の直書きと、色が来るプロパティで css-tree の文法データに無い関数。`var()` の代替値やカスタムプロパティの値も含む | `var(--text-primary)` などの色のトークン |
| `spacing-token` | `margin`・`padding`・`gap` で、下の「許す形」に無い値 (`3px` 以上や `em` の長さ、トークンを2倍・半分にする `calc()` など) | `var(--space-*)`、`Stack`・`Inline`・`Inset` |
| `radius-token` | 角丸で、下の「許す形」に無い値 (`50%`・`999px`、トークンに掛けたり足したりする `calc()` など) | `var(--radius-*)` |
| `font-size-scale` | 段階の外の文字の大きさと、`calc()`・`round()` などの関数。`font` の一括指定 (`font: 15px system-ui`) は仕様の並びで読み、大きさの位置を見る | 10・11・12・13・14px、見出しの 16・18・20・22px |
| `font-weight-scale` | 400 と 650 以外の太さ (`bold` や `font` の一括指定の太さも)。紙面の CSS (`document-surface.css`) には掛けない | 400・650 |
| `shadow-token` | 影の直書き | `var(--shadow-floating)`・`var(--shadow-focus-ring)` |
| `floating-radius` | `--shadow-floating` を持つルールの、`control`・`dialog`・`round` 以外の角丸 | `var(--radius-control)`、ダイアログは `var(--radius-dialog)` |
| `icon-scale` | Lucide のアイコンの 14・16・18 以外の `size` と、2 以外の `strokeWidth`。`Icon` も同じ | 14・16・18、空の画面は `EmptyState` |
| `focus-ring` | `:focus` の付いたセレクタで、`none`・`var(--outline-focus)` 以外の `outline` | `var(--outline-focus)`、入力欄は `TextField` |
| `closable-tab` | 閉じられるタブや × の CSS に付けた背景・枠線・下線・影 | [Selection](#selection) の共通色と `TabCloseButton` |
| `z-index-token` | `11` 以上の `z-index` の直書きと、下の「許す形」に無い式 (`calc(9 + 9)` など) | `var(--z-page-floating)`・`var(--z-modal)`・`var(--z-modal-nested)`・`var(--z-tooltip)` |
| `no-os-picker` | `<select>`、`<input type="color">`、日付・時刻の入力 | `Select`、`ColorPalette` |
| `use-modal-frame` | `aria-modal`・`role="alertdialog"`・`<dialog>` で自作したダイアログ | `ModalFrame` |
| `use-menu` | `role="menu"` で自作したメニュー | `Menu`・`ContextMenu` |
| `use-button` | 旧来の `.button` クラスのボタン | `Button` |
| `use-icon-button` | Lucide のアイコンか `Icon` だけを入れた素の `<button>` (`.icon-button` のツールボタンを除く) | `IconButton` |
| `use-search-field` | `<input type="search">` | `SearchField` |
| `use-form-control` | `<input>` の `checkbox`・`radio`・`range` | `Checkbox`・`Radio`・`Slider`・`SwitchField` |
| `use-toast` | `toast` の付くクラスで自作したお知らせ | `Toast` |
| `plain-modal-title` | `ModalHeader` の `title` に入れた Lucide のアイコンか `Icon` | 文字だけの `title` |
| `cancel-tone` | `secondary` 以外の「キャンセル」の `Button` (文言の鍵の最後が `cancel…`) | `tone` を省くか `secondary` |
| `delete-tone` | ごみ箱のアイコンを付けた、`danger` でない `MenuItem`・`Button`・`IconButton` | `danger`・`danger-solid` |
| `explained-exception` | 理由のない例外、仮の言葉 (`TODO` など) だけの理由、ファイルや範囲ごとの例外、規則名の無い `eslint-disable`、規則の設定を書き換えるコメント | 下の「例外」。理由の中身は PR のレビューで見る |

- 値の規則は CSS (`src/**/*.css`) と、`src` 以下の JS・TS のすべて (`.ts`・`.tsx`・`.js`・`.jsx`・`.mjs`・`.cjs`・`.mts`・`.cts`) に掛かる。JS・TS では JSX の `style={{…}}` と `CSS.registerProperty` の初期値を見る
- iPad の画面のコード (`apps/ipad`) にも、値の規則と部品の規則を PC と同じだけ掛ける。`pnpm lint` と `pnpm design:check` が PC のコードと一緒に検査する。掛けないのは試験 (`apps/ipad/tests`) とビルドの出力 (`apps/ipad/Web`) だけ
- 値の規則を外すのは、教材の中身 (紙面の色や組版) だけを描くと確かめたファイルだけ。`eslint.config.mjs` の `DOCUMENT_CONTENT_FILES` にファイルを1つずつ書き、理由を1行付ける。フォルダごとには外さないので、`features/rendering/` などに新しく足したファイルも検査される。一覧のファイルに操作の要素 (`<button>`・`<input>`・`onClick`・操作の `role`・`tabIndex` など) やアプリの文言 (`useT()`・i18n の import)・共通部品の import があると `pnpm test:scripts` が落ちる。教材の描画と操作の UI が混ざるファイルは一覧に入れずに検査し、操作の UI を足すなら別のコンポーネントのファイルに分ける
- CSS はルールのファイルを外さず、値の定義だけを外す。印刷・PDF・ビューア・編集画面で共有する紙面の CSS (`document-surface.css`) は検査し、紙面の値 (色・余白・角丸・文字の大きさ・影) は `document-surface-values.css` の `:root` に `--doc-*` (影は `--shadow-doc-*`) として定義して `var()` で読む。外すのは値の規則だけで、定義のファイルには `design-system/document-value` を掛ける。`:root` に `--doc-*` を定義する以外のもの (セレクタの付いたルール、at-rule、ほかの宣言) を書くと `pnpm lint` が落ちる。`--doc-*` を読めるのは `document-surface.css` だけで、アプリの画面の CSS や `style` から読むと `pnpm test:scripts` が落ちる。編集画面だけの見た目 (編集記号や操作の案内など、印刷で隠すもの) はエディタ側の CSS に置いてトークンを使う。印刷で隠すクラス (`.paged-render …` と `@media print` で `display: none`・`visibility: hidden` にするもの) を `document-surface.css` で使うと `pnpm test:scripts` が落ちる。要素ごとの教材の設定 (囲み枠の余白、問題番号の文字の位置など) から `max()` や倍数で求める値は、`:root` で `var()` を解くと要素ごとの値を読めないので、`document-surface.css` に残して理由つきの1行の例外にする
- テスト (`*.test.*`・`*.spec.*`) には値の規則も部品の規則も掛けない。期待値や入力として、直書きの値や素の要素を書くため。`no-os-picker` と `explained-exception` だけは、テストを含むすべての JS・TS に掛ける
- 値は CSS の構文として読み (css-tree の木)、CSS と `style={{…}}` に同じ検査をかける。どの値を通すかは下の「許す形」の一覧で決める
- 名前は、ブラウザと同じくエスケープを解いてから比べる (`col\or` は `color`、`\72 ed` は `red`)。プロパティ名は `-webkit-` などの接頭辞も外す
- 強制カラーモードの色の例外は、`@media` の条件を読み、どの場合も `forced-colors: active` を満たすときだけ。`forced-colors: none`、`not` で打ち消した条件、`or` や `,` で別の条件と並べたもの、条件の中のコメントは例外にならない
- `style={{…}}` で見るのは、そこに直接書いた文字列と数値の値だけ (`as const` などの型の注釈は外して読む)。変数や関数で組み立てた値と、`style={styles}` のように外で作ったオブジェクトはまだ見ない ([#579](https://github.com/Atsu-Taiyo/SIGMA-Studio/issues/579))
- トークンの値を書いてよいのは `controls.css` と `palette.css` の `:root` だけ。教材の紙面の値 (`--doc-*`) は `document-surface-values.css` の `:root` に書く
- 部品の規則 (`use-*`・`plain-modal-title`・`cancel-tone`・`delete-tone`) も `src` 以下の JS・TS のすべてに掛け、共通部品そのもの (`components/ui/`) には掛けない

### 許す形

値の規則は、値が次の一覧の形に丸ごと合うときだけ通す。どの形にも合わない値は違反になる。値まるごとが `inherit` などの CSS 全体のキーワードなら、どの規則も通す。

| 規則 | 値の分け方 | 許す形 |
| --- | --- | --- |
| `spacing-token` | 成分ごと (`padding: 0 var(--space-md)` は `0` と `var(--space-md)`) | `var(--…)`、`0`、`auto`、`normal`、`-2px〜2px` (境界線と光学補正)、`%・fr・vw・vh` などレイアウトに相対的な長さ、`calc(<項> + <項> - <項> …)` |
| `radius-token` | 成分ごと (`/` で横と縦を分けてよい) | `var(--…)`、`0`、`calc(var(--…) - Npx)` (N は 0〜2)、`calc(var(--…) - var(--…))` (どちらも入れ子の角丸を外側に合わせる形) |
| `font-size-scale` | 値まるごと。`font` の一括指定は大きさの位置だけ | `var(--…)`、`<段階>px` (10・11・12・13・14・16・18・20・22)、`1em`・`100%` (親と同じ) |
| `font-weight-scale` | 値まるごと。`font` の一括指定は前置きの太さだけ | `var(--…)`、`400・650` |
| `shadow-token` | カンマで区切った1つずつ | `none`、`var(--shadow-…)` |
| `z-index-token` | 値まるごと | `auto`、`-1〜10` (部品の中の前後)、`var(--…)`、`calc(var(--…) ± n)` (層のすぐ上下。n は 0〜10) |
| `color-token` | 値の中の色が来る位置ごと (css-tree の文法データで決める) | 色の位置には `var(--…)`・`transparent`・`currentColor`・`color-mix(in <色空間>, <色> <割合>, <色>)` (混ぜる色も同じ一覧で見る) だけを置く |

- 余白の `calc()` の項は、`var(--…)`、`-2px〜2px`、トークンを負にする `var(--…) * -1`・`-1 * var(--…)`、木の字下げの `<深さ> * var(--…)` だけ。深さは `var(--…)` か `(var(--…) + n)` で、n と深さの代替値は 0〜10 の整数
- 一覧に無い関数 (`calc()`・`min()`・`max()`・`clamp()`・`round()` など)、数の定数 (`pi`・`e`)、掛け算・割り算は、ひな形に書いたもの以外はすべて違反になる。トークンだけでできていても同じ (`calc(var(--space-md) * 2)`、`calc(var(--radius-control) * pi)`、`calc(9 + 9)` は落ちる)
- `var()` の代替値は、その `var()` が置かれた位置の一覧で見る (`padding: var(--space-panel, 13px)` の `13px` は余白の一覧に無いので落ちる)。トークンが無いときに出る値も直書きの値だから
- `font` の一括指定は、CSS Fonts 4 の並び (`[style・variant・weight・width] <size> [/ <line-height>] <family>`) どおりに読み、大きさの位置の値だけを `font-size-scale` の一覧で見る。`/` の後ろ (line-height)・前置き・書体名は文字の大きさとして見ない。`caption` などのシステムフォントは大きさを持たない
- `font` の中の `var()` は中身が分からないので、前置きと `var()` を飛ばした次の値で大きさの位置を決める。次が大きさならそれを、`/` ならその直前を見る。書体名か終わりに来たときは、`var()` が1つだけならその `var()` を大きさとして見る (代替値も一括指定として読む)。`var()` が2つ以上並んで決められないときは見ない (`font: var(--weight, 500) var(--font-ui, 13px) system-ui` は通る)。誤って落とすより、決められないものは見ない方を選ぶ
- 色は、値の中で `<color>` が来る位置を css-tree の文法データで決めて見る。16進と色の関数 (`rgb()`・`oklch()`・`light-dark()` など) はどこにあっても違反。色のキーワード (色名・システムカラー) は、値の一番上に `<color>` が来るプロパティ (構文に `<color>` を含むもの。一括指定の `border`・`text-emphasis` なども) と、引数に `<color>` が来る関数 (グラデーション・`image()`・`drop-shadow()`・`color-mix()` など) の中と、カスタムプロパティの値で違反。強制カラーモードの `@media` の中と、`controls.css`・`palette.css` の `:root` のトークン定義だけは例外
- 関数も文法データで分ける。引数に色が来ない関数 (`url()`・`image-set()`・`element()`・`attr()`・`calc()`・`blur()` など) は通し、その中で色が来る位置だけを見る (`image-set(linear-gradient(red, blue) 1x)` の `red` は落ちる)。`var()`・`env()`・`attr()` の代替値は、その関数が置かれた位置の値として見る。値のどこかに `<color>` が来るプロパティ (`background-image`・`list-style` なども) では、文法データに無い関数は何を返すか確かめられないので違反。接頭辞付きの関数 (`-webkit-image-set()`) は、外した名前でも探す
- カスタムプロパティの値は何に使われるか分からないので、色名のうち色以外のキーワードやプロパティ名を兼ねる語 (`menu`・`background` など。文法データから求める) は色とみなさない
- `@property` の `initial-value` と、JS の `CSS.registerProperty({ syntax, initialValue })` の初期値は、登録の `syntax` を文法として読んで見る。`<color>` を含む syntax (`<color>`・`<color> | none`・グラデーションで色が来る `<image>` など) なら、色を取るプロパティの値と同じく色のキーワードも違反 (`initial-value: red` は落ちる)。`*` はふつうのカスタムプロパティの値と同じに見る。`<length>` などほかの型は、余白・角丸・文字の大きさのどれに使うかが型から決まらないので、ふつうのカスタムプロパティの値 (`--gap: 13px`) と同じく今は見ない ([#579](https://github.com/Atsu-Taiyo/SIGMA-Studio/issues/579))。固定の色が要るときは、ほかと同じく理由つきの1行の例外で書く
- 色を取るプロパティ・関数の分け方・色のキーワードと色の関数・`font` の一括指定のキーワードは、手で並べずに css-tree の文法データ (`@eslint/css-tree` に入っている MDN の mdn/data) から取る。css-tree を上げれば、仕様に足されたプロパティや関数も検査に入る
- この一覧は `apps/desktop/eslint/design-system.mjs` の `VALUE_FORMS` と同じもので、検査はそこから読む。テストが、この表に同じ形が載っていることと、形ごとの例が通ることを確かめる。形を足すときは両方を直し、レビューで足す理由を書く

### 記録済みの違反

検査を入れた時点ですでにあった違反は、`apps/desktop/eslint-suppressions.json` にファイルと規則ごとの件数で記録してある (ESLint の bulk suppressions)。記録の分は落ちず、新しく増えた分だけが落ちる。

- 記録のあるファイルで件数が記録より増えると、そのファイルのその規則の違反がすべて表示されて落ちる。どれが自分の足した行かは `git diff` で探す
- 直して件数が減ったら、`pnpm design:prune` で記録を減らし、`eslint-suppressions.json` の変更も一緒にコミットする。減らし忘れると lint が「使われていない記録がある」で落ちる
- 記録は増やさない。`eslint --suppress-all` や `--suppress-rule` で新しい違反を記録に足すと、CI の「Keep the recorded design violations from growing」が base と比べて落とす (`pnpm design:check` で手元でも確かめられる)。新しいファイルは記録なしで始める
- 記録は件数だけなので、古い違反を1件直して別の違反を1件足すと、lint は通ってしまう。そこで同じ CI の手順は、変えたファイルの違反を記録を当てる前の診断で1件ずつ base と比べ、足した行と書き換えた行にある違反を、件数が記録の内でも落とす。違反の範囲 (CSS の宣言、JSX の開始タグ) のどこかを書き換えたら、その違反も直す
- 規則を足したり検査の範囲を広げたりして記録を増やすのが正しいとき、違反のあるコードをそのまま別のファイルへ移すときは、PR に `design-baseline-increase` ラベルを付けて再実行する。その PR で新しく足した規則の記録だけは、ラベルなしで増やせる
- 画面ごとの残りは `pnpm design:inventory` で表にする。多い画面から順に、共通部品とトークンへ置き換える

### 紙面の値の記録

教材の紙面の値 (`document-surface-values.css` の `--doc-*`・`--shadow-doc-*`) は値の規則を通らないので、名前と値を `apps/desktop/document-values.json` に記録してある。記録は、直書きの値の違反の記録 (`eslint-suppressions.json`) と同じに扱う。

- 定義のファイルに記録に無い名前を足す、記録と違う値に変える、と `pnpm lint` (`design-system/document-value`) が落ちる。直書きの値を1件足したのと同じに扱う。アプリの画面の見た目はトークンで書き、紙面の値に切り出さない
- 教材の紙面に要る値だけ、記録に名前と値を足す。記録が base より増えると CI の「Keep the recorded design violations from growing」(`pnpm design:check`) が、足した名前と値をログとジョブのまとめに出して落とす。紙面に要る値だと PR で説明して、`design-baseline-increase` ラベルを付けて再実行する
- 定義を消したら、`pnpm design:prune` で記録からも消す。消し忘れると lint が「記録にある紙面の値が定義されていない」で落ちる

### 例外

決まりの外の値や自作のUIがどうしても要る1か所だけは、理由を添えて規則を止める。

```css
.hue-strip {
  /* eslint-disable-next-line design-system/color-token -- 色相の帯は編集する色そのものを見せる (Colors > Exceptions) */
  background: linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00);
}
```

```tsx
{/* eslint-disable-next-line design-system/use-icon-button -- 文中のチップに入る16pxの×。WCAG 2.5.8 の inline の例外で、IconButton の最小 (24px) ではチップの高さが変わる */}
<button type="button" className="chip-remove" aria-label={removeLabel}><X size={12} /></button>
```

- 止めるのは `eslint-disable-next-line` か `eslint-disable-line` で1行ずつにし、`--` の後に理由を書く (`explained-exception`)。ファイルや範囲ごとの `eslint-disable` と、規則名を書かない `eslint-disable` は使わない
- 例外1つで止めてよいのは違反1件だけ。1行に別々の違反が2件あるとき (1行に書いた2つのセレクタの色など) は、行を分けて1件ずつ例外にするか、決まりに沿って直す
- 規則の設定を書き換えるコメント (`/* eslint design-system/color-token: off */`) と、`explained-exception` そのものを止めるコメントも使わない。規則名を引用符で囲んだりエスケープしたりしても同じ
- こうしたコメントは例外を確かめる検査ごと止めてしまうので、`pnpm lint` の後半 (`apps/desktop/eslint/inline-config-guard.mjs`) が同じファイルを、コメントを読まない設定と読む設定で2回検査して突き合わせる。コメントを読まないと出る違反は、コメントを読んでも報告されるか、1行ずつ理由つきの例外1つに1件だけ止められていなければ落ちる
- 理由には、この文書のどの例外にあたるか (色を選ぶ面、教材の中身、AIプロバイダのロゴなど)、またはなぜトークンや共通部品で表せないかを書く。直すのを先送りしたいときは、例外にせず直す
- 機械で確かめるのは「理由が空でない」「理由が `TODO`・`FIXME`・`あとで`・`暫定` のような仮の言葉だけではない」「例外1つで違反1件」まで。仮の言葉だけかは、URL・チケット番号 (`#123`・`ABC-123`)・規則名・数字・記号を除いて見るので、`TODO (#123)` も落ちる
- 理由の文が例外にあたるかは、機械では判定しない (言い回しを変えればいくらでも抜けるため)。CI の「Keep the recorded design violations from growing」(`pnpm design:check`) が、ESLint が例外のコメントで実際に止めた違反を base と比べ、その PR で新しく止めた違反を「ファイル・行・規則・理由」の一覧にして、ジョブのまとめとログに出す (一覧に出ても落ちない)。コメントの文字ではなく止めた違反で比べるので、足した例外・理由を書き換えた例外に加えて、ブロックコメントを外して初めて効いた例外や、前からある例外の下の行を書き換えて止めさせた別の違反も一覧に出る。PR のレビューで人と Reviewer がこの一覧を読み、「後ほど対応します」のような先送りや、トークン・共通部品で表せるものは差し戻す
- ファイルまるごとが決まりの外にあるとき (教材の紙面のスタイルなど) は、`apps/desktop/eslint.config.mjs` の `ignores` に理由のコメントと一緒に足す
- 同じ理由の例外が3か所を超えたら、トークンか共通部品が足りていない。止める代わりに `controls.css` / `palette.css` にトークンを、`components/ui/` に部品を足し、この文書の表を更新する
- 使われなくなった例外は lint が見つける (使われていない `eslint-disable` は警告になり、`--max-warnings=0` で落ちる)

## Do's and Don'ts

### Do

- 白・黒・グレーで面と階層と状態を作り、青は選択・フォーカス・挿入位置にだけ使う
- 教材と編集対象をいちばん目立たせる
- アイコンで操作を示し、曖昧なものにだけ Tooltip を付ける
- 余白は `--space-*`、配置は `Stack`・`Inline`・`Inset`・`Center`・`Grid` で組む
- 角丸・影・重なりは `--radius-*`・`--shadow-floating`・`--z-*` を使う
- 選択肢・確認・色の入力はアプリ内の `Select`・`ModalFrame`・`ColorPalette` で完結させる
- 状態が変わったら、その場所の近くで伝える
- 部品を変えたら、通常・ホバー・フォーカス・選択・無効の状態を Electron の実画面で確かめる
- 共通部品を足したら、公開 export の JSDoc と `components/ui/README.md` の一覧を一緒に更新する
- 新しい画面は `pnpm lint` の `design-system/*` を通す。直した違反は `pnpm design:prune` で記録から消す

### Don't

- 見た目の凝った表現を、操作の分かりやすさより優先しない
- 説明文を画面に並べない。成功の報告を編集画面に出さない
- 強い色、グラデーション、広い面の青を使わない
- カードやタイルに影を付けない。カードを入れ子にしない
- 選択を枠の太さで示さない
- 任意の `margin`・`padding`・`gap`、画面ごとの角丸・影・`z-index` を増やさない
- OSが描くUI (ネイティブの `<select>`、`window.confirm`、カラーパネル、日付ピッカー) を操作面にしない
- 密なクロームに、横幅いっぱいの枠付きドロップボタンを置かない
- アイコンだけで危険な操作を即実行しない
- 主要な操作と重要な状態を、ホバーしないと見えない場所に置かない
- 追加した項目の一覧に、ファイル名・日付・削除ボタンを行ごとに並べない
- 印刷とPDFの出力に、アプリのUIの見た目を持ち込まない
- 新しい違反を `eslint-suppressions.json` に足して検査を通さない。理由のない `eslint-disable` で規則を止めない
