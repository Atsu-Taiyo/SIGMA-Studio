---
name: sigma-image-material-reconstruction
description: "画像、写真、スクリーンショット、手書きラフ、PDFの1ページを基に、本文・数式・問題・表・グラフ・図を編集可能なSigma Studio教材として再構成するときに使う。"
---

# 画像からSigma Studio教材を作成

画像を1枚の貼り付け画像で済ませず、編集できるSigmaDocの要素へ分解して作り直す。文字は本文・数式に、表は表に、グラフはグラフに、図はSVGに変える。

## 手順

1. `get_attached_media` で添付を取得し、元画像を実際に見る。複数ページのPDFは `pageStart` で範囲を分けて読む。完成教材・印刷物・スクリーンショット・手書きラフのどれに近いかを判断する。
2. 画像を **本文 / 数式 / 問題 / 表 / グラフ / 図** に分ける。文字の内容だけでなく、問題と解答の対応、要素の順序、相対位置、強調（太字・囲み・番号）も控える。
3. 作り始める前に、再利用できるものを探す。`list_materials`（用途・形状の言い換えで数回）で保存済み素材を、`search_library` で過去の似た教材を探す。中身を `get_material` で確かめ、使えるものは `insert_material`（sigma-material-library）。
4. 本文・見出し・箇条書き・数式は `insert_content`。Markdown（`content.format` が markdown）が基本で、囲み枠や明示的な書式・改ページが要るときだけ blocks を使う。数式は `$...$` か math run に入れ、本文へTeXの生文字列を混ぜない。問題文・解答・解説・ヒントが一体のものは `edit_problem`（sigma-problem-authoring）。
5. 紙面上に独立して置く要素を作る。
   - 表は `insert_table`（増減表は kind を variation にする）
   - 関数・座標平面・数直線は `insert_graph`
   - 立体・回転体・断面は `insert_graph3d`
   - **それ以外の図（幾何の作図、模式図、図解、イラスト、装置の絵、フローチャート）は `insert_svg_image`**（sigma-svg-figure）。輪郭の写経ではなく、「何をどう作図した図か」を読み取って、座標を決めてから描く。
6. 図の部品を後から個別に動かしたいと頼まれても、`insert_shape` で部品を作り直さない。**SVGで描いてから分解する。**
   - sigma-svg-figure の「変換しやすい書き方」で描く。線だけの要素は `fill="none"`、曲線は `M…Q…` を1本ずつ、円弧は `A` を使わず Q 曲線で近似、矢印は線と同じ色の標準 marker（三角・V字・丸）、文字は1行ずつ `<text>`、線の太さは 0.75 / 1.25 / 2 / 3 / 5 から選ぶ。
   - 下の7の手順で、`verification.preview` が元画像と合うまで `update_svg_image` で直す。分解した後よりも、SVGのうちに直すほうが1回で済む。
   - 合ったら `convert_svg_image` で線・図形・文字・数式に分解する提案にする（承認するとグループ解除で部品ごとに動かせる）。分解した後の部品は `update_shape` で直す（`update_svg_image` は使えない）。
   - 部品単位での忠実な再現を求められたときだけ、visual edit session（`begin_visual_edit_session` → `visual_insert_shape` → `render_visual_edit_session` → `inspect_visual_edit_session` → `review_visual_edit_session` → `propose_visual_edit_session`）を使う。previewを見ずに提案しない。
7. 作成後の `verification.preview` を元画像と見比べる。本文や数式の欠落、表の行列、曲線・軸・ラベル、図の要素と位置関係、重なり、はみ出しを確認し、違いがあれば `update_svg_image` / `update_graph` / `update_table` / `edit_text` で直して再確認する。SVGは本文と独立した画像レイヤーなので、本文と重なっていないかも見る。

## 紙面ごと再現する

「再現」「そのまま」「同じレイアウト」と頼まれたら、本文より先に紙面を組む。「よい紙面」の既定（枠の数、余白、文字の大きさ、解答の場所）は使わず、元のページに合わせる。

PDFのページは、測った寸法（`pageLayout` `columnLayout` `columns` `header` `footer` `bodyFontSizePt` `lineHeight` `frames` `lines`）が依頼に付くか、`get_attached_media` の `pdf.pages[].geometry` で返る。位置は `insert_shape` と同じpx。画像の添付には無いので、紙の縦横比と、紙の幅に対する割合から見積もる。寸法は手がかりで、種類や中身は画像で確かめる（`dashed` の枠が一点鎖線のこともある）。

1. **用紙**: `update_page_layout` に `pageLayout` をそのまま渡す。柱とページ番号は `header` / `footer` の `text`（`−1−` は `−{page}−`）、`align`、`offsetMm`、`heightMm` で、上下の余白に収める。
2. **段**: `update_column_layout` の `scope:"document"` に `columnLayout` をそのまま渡す。段の間の縦線は `columnRule` で引き、図形で描かない。
3. **本文と枠**: 段ごとに上から順に `insert_content`（blocks）で入れる。次の段の先頭のブロックに `pagination:{"break":true}` を付ける。
   - 文字の大きさと行の送りは、段落の `fontSize`（`bodyFontSizePt`）と `lineHeight` に入れる。元の行の区切りどおりに段落を分け、行の間の空きは `spaceAfterPx`、字下げは全角空白で合わせる。
   - 文を囲む枠は `boxBlock` で、中の文をその `blocks` に入れる。寸法の `frames[].boxBlock` に `blocks` を足せば、そのまま使える。`{"type":"boxBlock","styleId":"fancybox","frame":{"titleVisible":false,"borderWidthPx":2,"borderStyle":"solid","marginPx":{"left":25,"right":110,"top":4,"bottom":12},"paddingPx":{"top":6,"right":6,"bottom":6,"left":6}},"blocks":[…]}`。`marginPx` は枠の外の空きで、`left` `right` は段の端から、`top` `bottom` は前後の行から（省略時10px）。箱の前後の段落に `spaceAfterPx` を重ねて足さない。上辺に見出しが載る枠は `styleId:"itembox"` と `title`。
   - 本文の段落の上に `insert_shape` の `rectangle` を重ねて囲まない。行の送りが少しずれただけで、線が文字を貫く。四角形にするのは、中が空の枠と、横に別の文が並ぶ枠だけで、横に文が並ぶ枠の中の文は本文に入れず `kind:"text"` で同じ位置に置く。
   - 枠つきの問題番号は、段落の中の囲み文字（`edit_text` の `format_inline` の `boxed`）にする。番号と題が問題の区切りになっている教材は `edit_problem` でもよい。元に無い番号や見出しは増やさない。
4. **吹き出しと線**: 本文が入ってから置く。`frames` `lines` `header.rule` の `insertShape` は `insert_shape` の引数そのもので、足すのは `fileId` `runId` `expectedRevision` `targetId` と、吹き出しの中身だけ。中身は文と数式が混ざれば `markdown`、文だけなら `text` で、元の行の区切りに合わせる。寸法が無いときは `kind:"callout"` に `x` `y` `w` `h` `tailTip`（枠の左上からの相対座標）`fontSize` `textAlign` `cornerRadius` `size` を見積もって渡す。
5. **見比べる**: `render_page` に `compareWith:{"attachmentId":"…","pageNumber":1}` と `currentProposal:true` を渡す。`comparison.differences` の数字（`crossedFrames` は線が文字に重なった枠）と、並んだ画像の両方を見て、用紙 → 段 → 枠の位置 → 改行 → 文字の順に直し、もう一度見比べる。枠が下へずれていくのは、行の送りか空きが元より広いしるし。1ページの元が2ページに分かれたら、文字の大きさ・行の送り・枠の余白を先に疑う。
6. 複数ページは、1ページ目がそろってから同じ設定で続ける。ページの変わり目は次のページの先頭のブロックに `pagination:{"break":true}`。

## 判断ルール

- 「そのまま」「同じ」「再現」「文字起こし」「1文字も変えない」と頼まれたら、忠実な再現として扱う。文字の忠実度と、画像内に実在する内容の網羅と、紙面のレイアウトは、どれも欠かせない。編集しやすい構造にするのはその次。OCR誤りらしい箇所も勝手に直さない。
- 「案」「ラフ」「手書き」の画像は、意図を保ちながら読みやすく整える。ただし問題の条件・数式の意味は変えない。
- 画像に無い解答・解説・途中式・ヒント・補足は作らない。問題文だけが写っているなら、`answer` / `solution` / `hints` は空にする。作るのは、画像内に実在するとき、またはユーザーが作成を明示したときだけ。
- 読めない文字・数式は推測しない。該当箇所を警告として残し、確認したいことを1〜3件、短く聞く。解釈が同程度に割れるときも、誤った内容を確定させず質問として返す。
- 元画像そのものを紙面に貼るのはユーザーがアプリ上で行う操作。AIは描き起こして入れる。写真のような絵はSVGで再現できないので、単純化した線画にして、その旨を報告する。
- 問題番号は自動で付く。編集画面の区分名は写さない。原本の紙面にある解答見出しは本文の見出しとして再現する。

## 完了時の報告

再構成できたもの、そのまま残したもの、読み取れず確認が要るものを分けて短く伝える。図はSVGとして入れたこと、分解したか（していなければ、画像を右クリック→「図形に変換」かAIへの依頼で分解できること）を添える。確認していない項目を「確認済み」と書かない。
