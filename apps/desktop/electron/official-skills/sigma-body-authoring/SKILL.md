---
name: sigma-body-authoring
description: "見出し・段落・箇条書き・数式・囲み枠・コードなど、教材の本文を新しく書く、または既存の文章を最小の差分で直すときに使う。書式（フォント・文字サイズ・囲み）の変更や本文の並べ替えも含む。"
---

# 本文・数式・囲み枠を書く

本文は SigmaDoc の `content`（本文フロー）に入れる。入口は3つ。図・表・グラフは本文ではなく紙面上の別レイヤーなので、それぞれ `insert_svg_image` / `insert_table` / `insert_graph` を使う。

| したいこと | tool |
| --- | --- |
| 新しい本文を足す | `insert_content` |
| 既存の文章を直す・書式を変える | `edit_text` |
| ブロックを動かす・消す | `organize_blocks` |

問題（問題文・解答・解説）は `edit_problem`（sigma-problem-authoring）で作る。

## 書き始める前に

- `get_edit_context` で revision・対象・前後の文脈を1回で取る。ユーザーが「選択部分だけ」と言うときは `context.selection` の全参照・全ブロックが対象。選択は編集位置の手がかりであって、編集をその1ブロックに閉じ込める制約ではない。
- 対象が分からないときは `get_document_outline` → `search_document`（文言・TeXで検索）→ `get_blocks`（複数を軽量に読む）の順。教材全体を読む（`read_local_document` の full）のは、全体の比較や広い範囲の変更が要るときだけ。
- 大きな作業は、先に対象を列挙して1件ずつ処理する。

## 新しい本文（insert_content）

- `targetId` はそのブロックの後ろに入る。文書の末尾は `END_OF_DOCUMENT`。問題の中の段落の直後なら、その段落IDを `targetId` にして `area` は付けない。問題エリアの末尾へ足すときだけ `area`（lead / prompt / solution / hints）を指定する。ホワイトボードでは使えない（文字は `insert_shape` の kind を text にする）。
- **白紙・TeX教材では自動で TeX 明朝（本文 10.5pt・題 15pt・節 12pt）が適用される**（`blocks`・`markdown` のどちらも）。書体やサイズを毎回手動指定する必要はなく、上書きしたい箇所だけ指定すればよい。
- 教材全体の組み上げ・囲み枠・余白（`spaceAfterPx`）・改ページ・別行中央数式には **blocks**（`content.format` が blocks）を使う。平易な段落・小問リスト・インライン数式の追加には **markdown**（`content.format` が markdown。`$...$` / `$$...$$`、ドル記号は `\$`、行頭の `(1) ` `① ` は番号リスト化）も使える。Googleドキュメント風の見出し（`#`/`##`/`###`）連打は避け、節見出しは2〜3個までに絞る。
  - 段落 `{"type":"paragraph","runs":["式 ",{"type":"math","tex":"x^2+1"},"を考える。"]}`（`align` `lineHeight` `fontFamily` `fontSize` も指定できる）
  - 新しく作るブロックや数式のIDはアプリが付ける（`id` を書いても使われない）。作ったものを後で指すときは、結果の `toolResult.changedIds` にあるIDを使う。
  - 見出し `{"type":"heading","level":2,"text":"…"}`（level は 1〜3）
  - リスト `{"type":"list","listType":"ordered","markerStyle":"paren","items":["…","…"]}`（`markerStyle` は decimal・paren `(1)`・parenLowerAlpha `(a)`・parenLowerRoman `(i)`・circled `①`（51 以降は丸の無い数字）など。入れ子は項目の `nested`、項目内の続きは `continuations`）
  - 囲み枠 `{"type":"boxBlock","styleId":"itembox","title":"ポイント","blocks":[…]}`
  - コード `{"type":"codeBlock","language":"python","text":"…"}`
  - 改ページ `pagination:{"break":true}`（文書全体の段組みでは改段。独立した複数段の layoutSection は sigma-page-layout を参照）
- 囲み枠の `styleId`: `fancybox` `itembox` `tcolorbox` `tcolorbox-note` `doublebox` `shadebox` `leftbar` `dashedbox` `ruledbox` `screenbox` `ovalbox` `cornerbox`。新しい教材で使う種類と数は「よい紙面」の「枠」に従い、ほかの種類は指定されたときか、その教材がもう使っているときだけ選ぶ。単純な枠付き本文を図形で作らない。

## 数式

- 本文中の数式は必ず math（`mathInline`）。TeXに `$` `\(` を付けない（Markdownの `$...$` は変換の区切りであってTeXの一部ではない）。
- 複数行の式は `aligned` `cases` などのTeX環境。文中に置くか別行にするかは「よい紙面」の「数式」に従う。
- 式の途中の説明文を `\text{}` や `aligned` の1行に押し込まない。「よって、両辺を k 倍すると」のような文は左揃えの段落に分け、前後の式を別段落の math にする。
- 数式は保存前に検証される。未対応のコマンドや括弧の不一致は返値の `verification.validation` に出るので直す。

## 既存の文章を直す（edit_text）

- **局所修正は `edit.action` を patch にして、`replace_text` で差分だけ送る。** 段落を作り直さない。対象の指定は次のいずれか。
  - `{"type":"range","blockId","from","to","quote"}`（`quote` が古いと拒否される。`get_edit_context` の offset を使う）
  - `{"type":"text","blockId","text","occurrence"}`（完全一致。同じ文字列が複数あるときは `occurrence`）
  - `{"type":"activeSelection"}`（選択範囲）／`{"type":"block","blockId"}`（段落全体）
  元のフォント・ptサイズ・太字・色・囲みと、範囲外の内容は保たれる。
- 書式だけの変更は同じ patch の中で `format_inline`（`style` に `fontFamilyToken` の body / tex / mincho / sans / m-plus-1p、`fontSizePt`、`boxed`）。文字サイズは **pt** で、pxへ換算しない。`activeSelection` は本文の選択を優先し、無ければ選択中の text / callout 図形へ適用される。
- 文字から別の教材へリンクするときも `format_inline`。`{"op":"format_inline","target":{"type":"text","blockId","text":"鉄則1"},"style":{"reference":{"kind":"document","id":"教材のfileId"}}}` で、指定した文字だけに付く。外すときは `"reference":null`。文字とほかの書式は変わらない。
- 前の文と先頭から同じ文字、末尾から同じ文字の参照と書式は、書かなくても残る。その間の文字にあった参照は、新しい文字の `runs` に `reference` を書かなければ、示して止まる。残すなら書き、参照のない所だけを直すなら `replace_text` で範囲を絞り、外してよいなら `discardFormatting:true` を付けて送り直す。間の文字の書式では止まらず、返事の「消えた書式」に出る。同じ教材への参照を別の文字に付け替えたときは、「リンクを付け替えました」と出る。違っていれば付け直す。
- 段落のrun構造やページ指定を組み替えるなら `edit.action` を update。ID・type・見出しlevel・指定しない項目は保たれる。
- 専用の操作で扱えない構造変更（複数段の先頭 ID の変更など）に限り `replace_structure`。先に `get_blocks` か `get_edit_context` で完全な現在値を読み、同じ id / type と変えない項目を保って渡す。これは patch ではない。

## 並べ替え・削除（organize_blocks）

`edit.action` が move なら `blockIds` を `targetId` の前後へ（`position` は before / after。末尾は `END_OF_DOCUMENT` と after）。delete は `blockIds` の本文ブロックを消す。表・グラフ・図・SVGは本文ブロックではないので `delete_shapes` を使う。

## 確認

書き込み後は `data.verification.validation` のSigmaDocエラー、`verification.preview` の表示を確認する。提案は承認されるまで教材本体に反映されないので、「反映済み」と言わない。
