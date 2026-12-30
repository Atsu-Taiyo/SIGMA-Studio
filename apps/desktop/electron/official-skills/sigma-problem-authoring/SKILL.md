---
name: sigma-problem-authoring
description: "問題文・導入文・解答・解説・ヒント（コメント）をSigmaDocの problem として作成・更新するときに使う。問題の追加、解説の書き足し、小問の構成、既存問題の一部修正が対象。"
---

# 問題・解答・解説を作成・更新する

演習として意味を持つ内容は、本文の段落ではなく `problem` に入れる。`edit_problem` が入口で、`action` は create（新規）と update（既存の一部だけ変更）。

## problem の構造

| エリア | 入るもの | 表示 |
| --- | --- | --- |
| `lead` | 導入文（1ブロックまで） | 問題番号の右隣 |
| `prompt` | 問題文 | 本文 |
| `answer` | 採点・解答表示用の短い正答（1つ） | 解答欄 |
| `solution` | 解答・解説 | 「解答」エリア |
| `hints` | ヒント（画面上の「コメント」） | 「コメント」エリア |

- `edit_problem` には段落・見出し・リストを渡す。`prompt` `solution` `hints` は複数ブロックにできる。`solution` のみ囲み枠も使える。例：`{"type":"boxBlock","styleId":"itembox","title":"要点","blocks":[{"type":"paragraph","text":"両辺の符号を確かめる。"}]}`。生徒版で隠す解説は本文の `insert_content` に出さない。
- 解説だけ2段にするには `solution` に見出しと段落を作り、保存後に段落の ID を調べる。見出しを除いた連続する段落を `update_column_layout` の `scope:"blocks"` と `blockIds` で指定する。段の切り替えは次の段の最初の段落に `pagination:{"break":true}` を付ける。
- 問題番号は本文順で自動的に付く。白紙・TeX教材では問題文・解説・番号とも自動で TeX 明朝 10.5pt になる。編集画面の「解答」などの区分名は印刷されない。解答を `solution` に入れるか、問題の後にまとめて本文に書くかは「よい紙面」の「解答の場所」に従う。`solution` に入れて紙面に出すときは、独立した見出し（heading）を置かず、本文段落の先頭に太字で `【解】`・`【解説】`・`【証明】` を書く（孤立見出しを防ぐ）。
- 新規作成では `edit.frame` に `{"enabled":true}` を指定すると `prompt` が枠で囲まれる。導入文の行の表示はアプリの問題設定で変更する。

## 新規作成（create）

1. `get_edit_context` で挿入位置とrevisionを確認する。位置は `targetId`（その後ろに入る）か `selectedId`。文書の末尾なら `END_OF_DOCUMENT`。
2. `edit` に `prompt` を必ず入れる。短い問題は文字列でよく、数式を含むときは runs にする。
   - `{"type":"paragraph","runs":["方程式 ", {"type":"math","tex":"x^2-4=0"}, " を解け。"]}`
   - 数式のTeXには `$` を付けない。改行が要る式は `aligned` などTeXの環境で書く。
3. **元の資料に解答・解説があるとき、またはユーザーが作成を明示したときだけ** `answerTex`（数式）/ `answerText`（文章）/ `solution` / `hints` を渡す。問題文だけの依頼や画像の再現で、解答を推測して足さない。
4. 小問は、`prompt` の中に番号つきリスト（`(1)` `(2)`。`list` の `markerStyle` は paren）で書く。小問ごとに別の problem を作らない。
5. 複数の問題を作るときは、1件ずつ順に作る。前の problem のID（アプリが付け、結果の `toolResult.changedIds` にある）を次の `targetId` にする。

## 既存問題の更新（update）

- `targetId` は problem のID、またはその内側のブロックID。指定した項目だけが変わり、指定しない項目と problem のIDは保たれる。
- `solution` `hints` `lead` は空配列で消せる。`answer` は null か空の `answerText` / `answerTex` で消せる。`answer` `answerText` `answerTex` は1つだけ指定する。
- 紙面だけ直す場合は本文を再送しない。例：`{"action":"update","targetId":"ai_problem_1","areaLayout":{"prompt":{"minHeightMm":35,"paddingPx":{"top":8,"right":12,"bottom":8,"left":12}}},"frame":{"enabled":true},"numbering":{"value":3}}` を `edit` に渡す。各領域の最小高さは本文込みの mm、内側余白は4辺セットの px。`numbering.value:null` で自動採番に戻す。下書きの差分と生徒版・講師版の紙面を確かめる。
- 解説を書き足すなら `solution` に**既存ブロック＋新ブロック**を渡す（渡した配列が丸ごと置き換わる）。先に `get_blocks` で現状を読み、残す段落・囲み枠・その中身は ID を保つ。図表のアンカーも確認する。
- 1か所の文言修正なら、`edit_text` の patch（`replace_text`）で差分だけ送る。problem 全体を作り直さない。
- 改ページ指定は `pagination:{break:true}`。解除は `pagination:null`。

## 書き方

- 問題文は条件・設問・答え方（「最も簡単な形で」「小数第2位まで」）が分かる形にする。条件は元資料のとおりに写し、変えない。
- 式の途中の説明文を数式の `\text{}` へ押し込まない。解説の順序と式の並べ方は「よい紙面」に従う。
- 解答欄に入れる `answer` は最終結果だけ。途中式は `solution` に置く。
- 記入欄は、広さだけなら `areaLayout.prompt.minHeightMm`、罫線が要るなら全角の「＿」を行いっぱいに並べた段落にする（空白に下線を引くと空欄として指摘される）。
- 図が要る問題は、problem を作ってから、`insert_svg_image`（図）/ `insert_graph`（グラフ）/ `insert_table`（表）を `targetId` に problem のID、`area` に置き先（prompt など）を指定して入れる。図は本文と独立した画像レイヤーなので、書き込み欄や本文と重ならない位置か確認する。
- 数学的な内容（計算結果、場合分け、答えの形）は、書いたあとにもう一度自分で検算する。

## 確認

書き込み後の `data.verification.validation` にSigmaDocのエラーが無いこと、`verification.preview` で番号・エリアの並び・数式の表示が想定どおりであることを確認する。承認前の提案は本体に反映されていないので、「反映済み」と報告しない。
