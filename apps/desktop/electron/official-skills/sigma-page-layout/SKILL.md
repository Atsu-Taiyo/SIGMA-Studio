---
name: sigma-page-layout
description: "教材の用紙サイズ・向き・余白・段組み・改ページ／改段・ヘッダー・フッター・ページ番号を変更するときに使う。A4からB5への変更、横向き、本文の途中だけ2段組み、表紙を除く柱とノンブルの指定が対象。"
---

# ページ設定・段組み・改ページを整える

紙面のかたちに関わる変更は、本文の文章ではなくページ設定・段組み・改ページ指定で行う。空段落や空白を並べて位置を作らない。

| したいこと | tool |
| --- | --- |
| 用紙サイズ・向き・余白・柱・ページ番号 | `update_page_layout` |
| 文書全体、または本文の一部の段組み | `update_column_layout` |
| このブロックから次のページ（段）へ送る | `pagination:{break:true}` を本文の書き込みで指定 |

## 先に現状を見る

`get_document_outline` か `read_local_document`（summary）で、現在の `pageLayout`・段組み・`layoutSection` のID・revision を確認してから変更する。ホワイトボードの教材には用紙・余白・段組みが無い。

## 用紙と余白（update_page_layout）

- 変更するフィールドだけを渡す。段組みと指定のない設定は保たれる。
- `preset` は A4 / A3 / B5 / B4 / custom、`orientation` は portrait（縦）/ landscape（横）。
- 任意の用紙は `preset:"custom"` と `customSizeMm:{widthMm,heightMm}` を**同時に**渡す。
- `marginsMm` は上下左右のmm。
- 旧版では帯の編集に対応していない。まず `update_page_layout` の入力に `header` / `footer` があるか確認する。無ければ対応版を案内し、本文の先頭・末尾に代用の文字を入れない。
- 柱・ノンブルは `header` / `footer` に `enabled`（表示）、`text`（共通文）、`align`（left/center/right）、`showOnFirstPage`（初頁の表示）、`offsetMm`（紙端からの距離）、`heightMm`（高さ）の必要な項目だけを渡す。`enabled:false` は内容を保持し、`text:""` は対象の文字だけを消す。表示する帯は距離＋高さが上・下余白に収まるようにする。
- 共通文を直す前に `read_local_document` の `detail:"full"` で対象の `pageLayout` を確認する。`blocks` が複数なら段落・見出しの `blockId`、`children` が複数なら変更する文字の `runIndex`（数式を含む配列の0始まり）を指定。ページ固有の文や図は変更しない。
- `{title}` は教材名、`{page}` は表示番号、`{total}` は最終ページの表示番号。表紙だけページ番号を省き、2枚目を1とするときは `pageNumberStart:0` と `footer:{enabled:true,showOnFirstPage:false,text:"{page}/{total}"}` を同時に渡す。
- 余白を広げすぎると本文領域がなくなる（上下は本文高さを30mm以上残す）。極端な値は避ける。

## 段組み（update_column_layout）

段数は 1〜4（新しく部分段組みを作るときは 2〜4）。`scope` で対象を選ぶ。

- `document`: 教材全体。`columnCount`（と任意の `columnGapMm`）を渡す。**revisionが完全一致していないと拒否される**ので、直前に取り直す。
- `blocks`: 連続した本文ブロック（`blockIds`）を、新しい段組みのまとまり（`layoutSection`）で囲む。「この部分だけ2段」に使う。問題の解答エリアや囲み枠の中の段落にも使える。
- `section`: 既存の `layoutSection`（`sectionId`）の段数・段間・段幅を変える。解除は `unwrap:true` だけを指定する（`columnCount:1` は「1段のまとまり」として残るだけで、解除ではない）。

左右を 3:7 に分けるなら、`scope:"blocks"` に `columnCount:2,columnWidths:[3000,7000]` を指定する。幅は段間を除いた領域の比率で、左から各段に正の数を1つずつ渡す。既存の段組みでは `scope:"section"` と `sectionId` に `columnWidths` だけを添えれば、各段の先頭ブロック・段間・罫線の設定を保って幅を変えられる。文書全体と解除時には指定できない。

新しい段組みの段間は未指定なら文書全体の設定に揃う。独立した複数段の `layoutSection` では `layout.columnStartIds` が各段の先頭を決める。保存した段組みを読み直し、段の始まりが意図した位置か確認する。直すには `edit_text` の `replace_structure` で、取得した同じ ID・種類の段組み全体を、各段の先頭にする子ブロック ID を左から順に指定して返す。子ブロックの内容と順序は保つ。ここでは `pagination.break` で段の所属は変わらない。

### 全幅の見出しの下で問題を左右に並べる

`{"scope":"blocks","columnCount":2,"columnGapMm":8,"blockIds":["左の問題ID","右の問題ID"]}` のように、本文直下の連続する問題を段数と同じ個数、文書順で指定する。見出しや後続の振り返り欄は含めない。左右を入れ替える操作ではない。問題間に本文がある場合は拒否される。

1 段に 1 問、左から順に番号が付く。各段の先頭 ID は問題を包む無枠の `boxBlock`。個々の問題の更新には、内側の元の問題 ID を `edit_problem` に渡す。作成時に問題の後ろへ補われた空段落は、前の問題と一緒に保持される。段組みを解除すると、手を加えていない無枠の囲み枠は外れる。解説・ヒントが講師用だけに残るか、続きページを含めて確認する。

## 改ページ・改段

- 改ページを入れたいブロックに `pagination:{break:true}` を付ける（`insert_content` の blocks、`edit_text` の update、`edit_problem`）。その位置で次のページ（文書全体の段組みでは次の段）へ送られる。解除は `pagination:null`。
- ページや段の先頭にあるブロックの指定は何も起こさない。文書の先頭に付けない。
- 囲み枠・引用・問題エリアの中のブロックにも効き、その位置で囲み枠が分割されて次のページへ続く。
- 自動の改ページは、収まらない行だけが次のページへ送られる。ブロックごと送りたいときだけ手動の `break` を使う。
- 昔の `keepTogether` / `keepWithNext` は廃止済みで、渡しても無視される。

## 確認

書き込み後の `verification.preview` と、必要なら `render_page`（`pageNumber` か `blockId`）で、用紙の向き・本文領域・段・改ページの位置を見る。ページをまたぐ図・表は本文と独立して置かれるので、段組みや余白を変えたあとに、図が本文に重なっていないかを確認し、必要なら `update_shape` などで動かす。
