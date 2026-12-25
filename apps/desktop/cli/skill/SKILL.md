---
name: sigma
description: sigma、シグマ、SIGMA Studio、教材について頼まれたときに使う。手元の .sigma と共有教材を読み、編集・検査して PDF とページ画像を作る。
---

# SIGMA Studio の教材を扱う

<!-- material-design -->

## 見ながら直す

作る・見る・直すを、次の順に回す。手元の教材の例で、共有教材は「共有教材」の節。

1. 紙面を先に決める。`local call a.sigma update_page_layout --input '{"expectedRevision":123,"marginsMm":{"top":20,"right":22,"bottom":20,"left":22},"footer":{"enabled":true,"text":"{page}","align":"center"}}'`。
2. 内容を入れ終えたら `local typography a.sigma textbook --revision 123`。「よい紙面」の書体と大きさを、指定のない文字と数式・表・柱にまとめて付ける。だから fontFamily と fontSize は自分で付けない。文字を足したら、もう一度かける。
3. `local fit` のあとに `local preview a.sigma --review review`。`data.review.sheet` の一覧1枚で余白と読み順を、`page-N.png` の原寸で文字・数式・図を見る。余白の赤い番号は `data.review.marks` のブロック ID なので、直す所をそのまま `blockId` に渡せる。
4. `data.design.notes` は、書体・大きさ・色・枠の数、空きの種類、空きすぎたページ、孤立した見出しのうち、上の目安を外れたもの。数えただけなので、直すかは画像を見て決める。
5. 直したら同じコマンドをもう一度。前の回と比べ、変わったページの `page-N.png` と、前後を左右に並べた `diff-N.png` だけが次の `round-N` に出る。前の回の指摘は `data.design.previousNotes`。

直す所がなくなるまで 3〜5 を繰り返し、最後に全ページを原寸で見る。

## まず 1 問と解答を PDF にする

Linux / macOS で Node.js 24 と、[公式 Releases](https://github.com/Atsu-Taiyo/SIGMA-Studio/releases/latest) の Assets にある配布版 `sigma.cjs` を使う。導入・更新時は同じ Assets の SHA-256 と照合してから実行する。この作業環境で `node --version` と `node sigma.cjs --version` を確認し、別の端末や前の実行時の版を前提にしない。`node sigma.cjs doctor --verify-chromium` で確認し、使える Chromium がなければ利用者の許可を得て `node sigma.cjs setup-chromium` を実行する。

**作問前に** `node sigma.cjs skill show sigma-problem-authoring`、高校数学なら `sigma-hs-math-answers` も読む（解答の置き場所だけは「よい紙面」を優先する）。問題は `edit_problem` の枠に入れ、式は文中でも `runs` の `math` にする。化学式や反応式は `{"type":"math","tex":"\\ce{2H2 + O2 -> 2H2O}"}` のように書く。段組みは `sigma-page-layout` を読んで `update_column_layout` を使う。

**鉄則などの①②は実際のリストにする。** `format:"blocks"` で `{"type":"list","listType":"ordered","markerStyle":"circled","items":[{"runs":["係数を確認する。"]},{"runs":["頂点を求める。"]}]}` を渡す。途中番号から続けるなら `start` を使い、飛び番号は別リストにする。項目の文字に丸数字を重ねない。一方、式番号や「① より」という参照は `type:"paragraph"` の `runs` で書く。新旧どちらの CLI でも Markdown の行頭解釈に任せず、`read --full` でリストの構造と、PDF で番号の見え方を別々に確認する。

**必要な図表を入れる。** 関数は `sigma-graph-editing` → `insert_graph`、表は `sigma-table-editing` → `insert_table`、模式図は `sigma-svg-figure` → `insert_svg_image`。図表の `targetId` は直前の段落の ID にする。問題 ID や `area`、`x`、`y` は指定しない。その段落の下に `spaceAfterPx` で図表とラベルの高さ分を空ける（最大400px）。空行で調整しない。`local fit` → `local check --paper` を実行する。

手元で作る例（ログイン不要）。空の作業先で sh スクリプトとして実行する。

```sh
set -e
node sigma.cjs local create lesson.sigma --title 方程式
node <<'JS'
const run = (verb,...args) => JSON.parse(require('node:child_process').execFileSync(process.execPath,['sigma.cjs','local',verb,'lesson.sigma',...args],{encoding:'utf8'})).data
const read = () => run('read','--full')
const call = (tool,args) => run('call',tool,'--input',JSON.stringify({expectedRevision:read().file.revision,...args}))
call('edit_problem',{"edit":{
  "action":"create","targetId":"END_OF_DOCUMENT","frame":{"enabled":true},"lead":"一次方程式",
  "prompt":[{"type":"list","listType":"ordered","markerStyle":"paren","items":[
    {"runs":["方程式 ",{"type":"math","tex":"x+2=5"}," を解け。"]},
    {"runs":["その解について ",{"type":"math","tex":"x^2"}," を求めよ。"]}]}],
  "solution":[{"type":"heading","level":2,"text":"解法"},
    {"type":"list","listType":"ordered","markerStyle":"paren","items":[
      {"runs":["両辺から ",{"type":"math","tex":"2"}," を引くと，",{"type":"math","tex":"x=5-2=3"},"。"]},
      {"runs":["得られた値を代入すると，",{"type":"math","tex":"x^2=3^2=9"},"。"]}]},
    {"type":"paragraph","text":"答のまとめ"}]}})
const targetId = read().document.content.find(b=>b.type==='problem').solution.at(-1).id
call('insert_table',{targetId,kind:'plain',w:200,h:64,cells:[[{tex:'x'},{tex:'x^2'}],[{tex:'3'},{tex:'9'}]]})
call('edit_text',{edit:{action:'update',blockId:targetId,spaceAfterPx:84}})
run('fit','--revision',String(read().file.revision))
JS
node sigma.cjs local check lesson.sigma --paper
node sigma.cjs local preview lesson.sigma --pdf lesson.pdf --png-dir pages
```

**必ず全ページの画像を自分の目で見る。** 紙面の `local preview` は切れ（`clip`）を検出すると PDF・PNG を確認用に残し、終了コード 1 と `data.issues` を返す。重なりなどの検査には引き続き同じ出力プロファイルで `local check --paper` を使う。重なりの `additionalSpacePx` は下余白に足す量の目安。修正後に最新の版で `local fit` → `local check --paper` → 再出力して見直す。
PDF と画像を出したときの `data.warnings` は、教材のとおりに出ていない図を文章で知らせる。`data.missingGlyphs` は□のまま残った文字で、`page` と `id` の場所に `count` 個ある。別の文字か画像に替えて出し直す。`data.fontFallbacks` は同梱の書体で補えた書体なので、直さなくてよい。

形式や用語の統一は `node sigma.cjs local lint lesson.sigma`（ディレクトリは `--recursive`）で読み取り専用に検査する。ログインも書き込みもせず revision は変わらない。既定は用語6組・記号2組、見出し枠、問題枠の余白2〜16px、数式書体、方針の位置、空白参照、鉄則リンク、解答末尾の「■」を検査する。`--input-file rules.json` で `consistencyRules` 形式（例: `{"exceptions":[{"rule":"terms","problemId":"問題ID"}],"endMarker":{"marker":"■"}}`）を渡すと上書きでき、`exceptions` は `problemId`/`blockId` で個別に除外する（`rule:"*"` 可）。件数は `data.counts`（`files`・`issues`・`filesWithIssues`・`skipped` 内訳）と `data.ruleSummary`（`exceptions` を含む）で確認する。

共有する場合は作成を許可したトークンを SIGMA_AGENT_TOKEN に設定するか `node sigma.cjs login < token-file` で保存し、`node sigma.cjs create 方程式 --parent <共有フォルダのID>` で作る。手元の教材を共有する場合は `--from lesson.sigma` を足す。応答を失ったら引数・トークン・状態ディレクトリを変えずに再実行する。返った data.fileId で `node sigma.cjs read <fileId>` → `call edit_problem --input-file input.json`（入力に fileId と expectedRevision を含める）→ `call validate_local_document --input '{"fileId":"取得したID"}'` → `pdf <fileId> lesson.pdf` と進め、PDFも画像にして見る。

## 手元の .sigma

`node sigma.cjs help local` で使い方を見る。以下は `node sigma.cjs` を省略する。

ディレクトリ内の教材を探すときは `local list <directory> [--recursive]`、内容を探すときは `local search <directory> <query> [--recursive] [--scope all|problems]` を使う。どちらもログイン不要で `.sigma` だけを読み、リンクはたどらない。結果の `relativePath` は指定ディレクトリからの相対パス、`readPath` は `local read` にそのまま渡せるパス。`skipped` には読まなかった項目と理由（`outside-link`・`link`・`unreadable`・`unsupported`）が入る。

整理するときは `local organize <root> mkdir|rename|move|copy|delete <source> [destination] [--dry-run] [--yes]` を使う。`source` と `destination` は `<root>` からの相対パスで、`destination` は完全なパス。対象はディレクトリか `.sigma` だけで、リンクや `.sigma` 以外が混ざったディレクトリは拒否する。`--dry-run` は `data.entries` に変更前後のパスを返し、`data.counts` と `data.collisions` は `data` の別項目として返す。`data.applied` は false。`--yes` を付けても `--dry-run` は上書きされない。`delete` を実行するときは、`--dry-run` で対象を確認して利用者の許可を得てから `--yes` を付ける。題名とバイト列はそのまま保つ。

```sh
node sigma.cjs local organize lessons mkdir units --dry-run
node sigma.cjs local organize lessons move units/関数.sigma archive/関数.sigma
node sigma.cjs local organize lessons delete units --dry-run
```

1. 新規は `local create a.sigma --title 教材名`。用紙は `--paper-size B5`（A3・A4・A5・B4・B5 または幅x高さ mm）。上中下の3枠は `--template classroom-thirds`（A4縦）、左右3段は `--template classroom-columns`（B4横）、公式9種や登録済みデザインテンプレは `--template guided_examples`・`--template todai`・`--template <ID>` で選べる（`template list` で一覧確認。公式・ユーザーテンプレは自身の用紙設計を使うため `--paper-size` は付けない）。各問題の見出しは lead、本文は prompt。1枚の指定なら出力後の data.pageCount も確かめる。完成した SigmaDoc JSON を使うなら `local create a.sigma --input-file document.json`。既存ファイルは置き換えない。
2. `local read a.sigma --full`（入力の runs は保存後に children になる）と `local tools insert_content` で本文と入力形式を読む。共有用と同じ公開ツールに、直前の data.file.revision を expectedRevision として渡す。fileId は省略できる。本文を足すときは `insert_content` に `"content":{"format":"blocks","blocks":[…]}` を渡す。
3. `local call a.sigma insert_content --input-file input.json --dry-run` で変更を確かめ、反映するときだけ --dry-run を外す。削除には利用者の許可と --yes が必要。競合時は再読込して編集内容から見直す。`DOCUMENT_UNSUPPORTED` で止まったら、先に新しい `sigma.cjs` に替える。それでも止まるときだけ、`error.details.problems` に並ぶ項目（全件）がすべて無くなってよいか利用者に確かめ、`--allow-loss` を付ける。
4. 画像は `local image a.sigma photo.png --revision 123 --input '{"targetId":"段落ID","w":160}'` を使う。
   増減表は行見出しも確認する。A4 全幅で 8 列なら `"w":502,"defaultCellStyle":{"fontSize":12,"paddingX":3}` を目安にする。狭い段に収まらなければ表を段の外に置く。
5. 流し表示には `local preview a.sigma --flow-width 360 --png-dir mobile` を使う。生徒用は `--output-profile student --png-dir mobile-student` に替え、講師用と同じ版（data.file.revision）で問題図と解答の出し分けを見る。紙面 PDF は別に出す。出力先は空か新規のフォルダを使う。
6. 別のファイルや決まった版と比べるときは `local preview after.sigma --compare-with before.sigma --png-dir diff`。共有は `call --dry-run --draft-out` で作った下書きに `preview draft.json --compare-with base --png-dir diff`。手元は `data.comparison`、共有は `comparison` の `warnings`・`pages` を読み、左右の比較画像と変更領域の `targetIds` を確認する。比較画像は校正用。配布する版も通常のプレビューで全ページを確認する。

新規作成時の先頭と、`edit_problem` で作った問題の後ろには空段落が1つずつ入り、どれも 1 行分の高さがある。要らなければ `organize_blocks` の delete で消す。左右を揃えるには先頭の段落を使うか、段組みの範囲から外す。全幅の帯の下だけを 2 段にするには、帯の次から連続する本文の ID を `update_column_layout` の `scope:"blocks"`、`columnCount:2`、`blockIds` に渡す。保存後は `local read --full` で `layout.columnStartIds` が左右の先頭 ID になったか確かめる。直すときは `sigma-page-layout` を読む。問題内の `boxBlock` は `edit_problem` の `solution` にだけ置ける。解答を隠すときは通常本文に出さない。更新時は既存のブロックを ID ごと含めて `solution` 全体を渡す。

図中の頂点名をそろえるときは `local math-labels a.sigma --dry-run` で `data.mathLabels.entries` を見る。既定は頂点だけ立体にする。軸・変数も斜体にする例は `--input '{"styles":{"vertex":"roman","axis":"italic","variable":"italic"}}'`。対象を限定するには `targets` に `shapeId`（立体は `annotationId` も）と、確認した `role` を指定する。`review` は未変更。同じ設定で `--dry-run --paper` → `--revision 直前の版` → 再読込し、PDF で添字・ギリシャ文字・位置を確かめる。

題のない囲み枠は `"frame":{"titleVisible":false}` を指定し、紙面に「タイトルを入力」が残っていないか見る。

`local typography` は、すでにある書体と大きさの指定を残す。今ある教材では `--dry-run --paper` で変更箇所を見てから使う。大きさを変えずに書体だけそろえるなら `juku-print`（本文が明朝、図表はゴシック）か `tex-print`。

### デザインテンプレートの参照と登録

ログイン不要で、公式9種・ユーザー登録・CLI 組込2種のデザインテンプレートを調べて参考にし、手元教材のひな形登録まで行える。

1. **調べて参考にする**: `template list` で一覧を確認し、`template show <id|key|name>` で用紙・余白・段組・柱（揃え・文字サイズ含む）・書体・色・問題枠・囲み枠（`data.design`）と代表ブロック JSON（`data.sampleBlocks`）を読む。紙面の見た目も確認したいときは `--png-dir <dir>` を付ける（既定は公式が `teacher`、ユーザー・CLI 組込は `student`）。
2. **教材に適用する**: 手元教材なら `local create lesson.sigma --template <id|key|name> [--title 教材名]` で始め、共有教材や既存教材のスタイルを合わせたいときは `data.usage.pageLayoutPatch` を `update_page_layout` に渡す（`preset:"custom"` の用紙寸法は `pageSize` ではなく `customSizeMm` を使う）。段組みは `update_column_layout`、本文は `data.sampleBlocks` を参考に `edit_problem`・`insert_content` で組む。
3. **画像・PDF・既存教材からテンプレートを作って登録する**:
   - 画像はそのまま視覚確認し、PDF で直接読めない環境なら `pdftoppm -png -r 150 input.pdf page` 等でページ画像に書き出す。
   - `skill show official-image-material` の分解ルール（本文・数式・問題・表・グラフ・SVG の切り分け）と、既存の近い `template show` の組み方を参考に、`local create` と `local call` で編集可能な `.sigma` を組み立てる。
   - `local check --paper` と `local preview --review review` で元画像と見比べて調整し、再利用しやすい汎用プレースホルダへ整える。
   - `template save template.sigma --name テンプレート名 --dry-run` で検証してから `--dry-run` を外して登録する（更新は `--update <templateId>`、名前変更は `template rename <id> --name 新名称`、削除は確認後に `template delete <id> --yes`）。デスクトップ版がある端末ではアプリのテンプレートギャラリーと共有され、Linux VM 等では `~/.config/sigma/data/templates.json` に保存される。サムネイルは `templates.json` に保存せず、アプリ側で自動描画される。

```sh
node sigma.cjs template list
node sigma.cjs template show guided_examples --png-dir ./tpl-preview
node sigma.cjs local create lesson.sigma --template todai --title 演習問題
node sigma.cjs template save lesson.sigma --name 演習用B5 --dry-run
node sigma.cjs template save lesson.sigma --name 演習用B5
```

### ヒストグラム（ローカル専用）

1. 問題文の段落に図の分の下余白（標準の図なら `spaceAfterPx:260` が目安）を取り、`local read a.sigma --full` でその段落 ID と revision を確認する。
2. 次の例の `targetId` を実際の段落 ID に替えて `bins.json` に保存。`local histogram a.sigma --revision 123 --input-file bins.json --dry-run` の `data.histogram.bars` で幅・高さ・面積を確かめ、同じ版で `--dry-run` を外して保存する。

```json
{"targetId":"段落ID","mode":"density","bins":[{"lower":0,"upper":10,"frequency":4},{"lower":10,"upper":30,"frequency":8}]}
```

階級は昇順で重なりなく連続した 1〜7 個。度数は 0 以上の整数で、空の階級も 0 で残す。`density`（度数密度）は高さが度数÷階級幅。例の高さはどちらも 0.4、面積は 4 と 8。等幅なら `frequency`（度数）も選べる。大きさは `w`・`h`（px）で調整できる。

再編集は `local read a.sigma --full` の `data.document.pageLayout.overlay.overlaySnapshot.extensions["sigma.histograms"]` を読む。`targetId` は外し、保存済みの `shapeId`、`mode`、全階級の `bins` を同じコマンドに渡す。通常の `update_graph` やラベルの直接編集はしない。保存後に `local fit` → `local check --paper` → `local preview` で、階級の境界・高さ・縦軸名が白黒でも読めるか確認する。

## 共有教材

1. macOS または Linux（x64 / arm64）にユーザーが指定した `sigma.cjs` を配置し、Node.js 24 を使う。`install-sigma.sh` は SHA-256 検証のあとに Chromium の有無も確かめ、不足していればヘッドレスシェルを導入する（Linux では root 実行時のみ `--with-deps` で OS ライブラリも入れ、非 root では `sudo` を使わずヘッドレスシェルのみ入れて不足時用の `install-deps` コマンドを案内する。非 root で `sudo` を使って OS ライブラリまで入れたい場合は `--with-deps` を明示する）。エージェント用トークンは secret から `SIGMA_AGENT_TOKEN` に設定する。会話やコマンドの引数には書かない。トークン不要の `check-server` で接続先との互換を確認してから、`node sigma.cjs status` で権限、対象範囲、有効期限を確認する。`AGENT_TOKENS_UNSUPPORTED` が返ったら、接続先のサーバーがまだエージェント用トークンに対応していないと利用者に伝えて止める。
2. 書き込みや無人処理を始める前に、`node sigma.cjs doctor`（ローカルの Node.js 24・Chromium・PDF 表示部品・同梱フォント確認）または `preflight --profile juku-math --document <fileId> --json --non-interactive`（必須スキル・対象教材の編集権限・PDF レンダラーの事前確認。`--document` 省略時はトークン権限のみ確認）を実行する。Chromium が無ければ、利用者の確認を取ってから `setup-chromium`（ヘッドレスシェル、約 200MB。非 root Linux では `sudo` を使わない。OS ライブラリまで入れるときは利用者の確認の上で `setup-chromium --with-deps` または `install-deps` を実行する）または `error.nextAction` のコマンドで導入する。

   対応する版では `preflight --offline --json` の `checks.storage` から空き容量の診断を確認できる（v0.555.0 の配布版には未収録）。`cleanupCandidates` は既知の再生成可能なキャッシュだけの手動整理候補で、それ以外は保護対象（`protectedBytes`）であり、自動削除は行わない。書き込みが `ENOSPC`・`EDQUOT` で失敗したときは `remoteOutcome` が `not-attempted` / `not-applied` なら空き容量を確保して再実行し、`unknown` なら再実行せず `operations [id]` で共有側の状態を確認して、未反映と確定したときだけ `resume <id> --yes` で再開する。
3. 教材を作る前に `node sigma.cjs skill list` で同梱の公式スキル一覧を確認し、作業に合うスキルを `skill show <id>` で読んでツールの使い分けを守る（ファイルが存在するだけでは読込済みにならない）。無人運用では書き込み前に `preflight` の `--strict-skills-read` で未読を検出し、`checks.skills.items[].readCommand` で実際に本文を読んだものだけを `--skills-read` に渡す。`--offline` では共有権限を確認できない。主な使い分け:
   - 高校数学の答案・用語・記号・不等号の厳密さ: `sigma-hs-math-answers`
   - 表・増減表（文章や array で代用しない）: `sigma-table-editing`（`insert_table` / `update_table`）
   - 関数グラフ・座標平面・数直線・不等式領域図: `sigma-graph-editing`（`insert_graph` / `update_graph`）
   - 立体・回転体・空間図形: `sigma-graph3d-editing`（`insert_graph3d` / `update_graph3d`）
   - 図解・模式図・イラスト・挿絵: `sigma-svg-figure`（`insert_svg_image` / `convert_svg_image`）
   - 用紙・余白・ヘッダー／フッター・ページ番号・全幅＋局所2段組・改段: `sigma-page-layout`（`update_page_layout` / `update_column_layout`）
   - 問題・解答・解説の構造化: `sigma-problem-authoring`（`edit_problem`）
4. `node sigma.cjs list` または `node sigma.cjs search "二次関数"` で共有教材を探し、`node sigma.cjs read <fileId>` で概要と最新の revision を読む。`list` の `data.overview.overview` にある `folders[].parentFolderId` と `files[].folderId` で階層をたどり、`files[].fileId` を使う。v0.557.0 以降は `list` に `--folder <folderId>`（`--recursive` で子孫も）を付けると、本文を取得せずにフォルダ内を一覧できる（v0.556.0 以前の `list` では `--folder` を使えない）。一覧の `revision:0` を編集に使わない。`search` は `--scope problems` で問題だけを対象にする。例えば `node sigma.cjs search "頂点" --scope problems --limit 20` のように実行する。`--folder <folderId>` でフォルダ直下、`--recursive`（`--folder` と一緒に使う）でサブフォルダも検索する。`data.documents[]` には `workspaceId`・`folderId`・`fileId` と `matches[]`（`areaPath`・`excerpt` など）が入り、`fileId` を `read` に渡せる。続きは `data.nextCursor` を `--cursor <nextCursor>` に渡す。`--limit` は既定 8・最大 20、`--exclude-file-id` で除外、`--progress` は進捗を stderr にだけ出す。扱える教材は、ユーザーが共有しておりトークンの範囲内にあるものに限る。
5. `node sigma.cjs tools` でツールを探し、`node sigma.cjs tools read_local_document` のように指定して説明と `inputSchema` を読む。呼び出しは `node sigma.cjs call read_local_document --input-file input.json` の形式を使う。
6. 教材の編集は共同編集サーバーにそのまま反映され、アプリにも同期される。紙面を先に検品したいときは `--dry-run --draft-out draft.json` で下書きを保存し、`preview draft.json --pdf preview.pdf --png-dir ./pages` で共有教材を変更せずに SIGMA の実レンダラーで PDF とページ画像を書き出して確認する。見ながら直すときは、手元と同じく `preview draft.json --review review`、今の版は `preview <fileId> --review review`。位置・重なりは `preview draft.json --inspect`、現在版は `call get_document_outline --input '{"fileId":"<fileId>"}' --inspect` または `call get_edit_context --input '{"fileId":"<fileId>","runId":"<runId>"}' --inspect` で実測する（`--inspect` は `preview` とこの2つだけ）。`--ignore-overlap <id1>,<id2>` は `--inspect` と一緒に、意図した1組の重なりだけに使う。実測は `blocks`/`shapes` の CSS px 矩形と `issues`・`anchor` で、紙面の見た目は未確認なので、画像も見る。修正は同じ revision の下書きで直して再レンダーし、`preview` の `baseRevision` と `currentRevision` が一致（`revisionMatches: true`）してから反映する。`revisionMatches: false` や `REVISION_MISMATCH` の下書きは使わず、読み直して作り直す。反映後は `read` で新しい revision を確かめ、`pdf <fileId> final.pdf` の最終 PDF を承認済みの preview と全ページ見比べる。教材本文には問題・答案・解説・出典だけを入れ、作業者名・操作テストの追記・確認報告は残さない。文字から別の教材へのリンク（アプリの `@`）は `edit_text` の `format_inline` の `style.reference` で付け外しする（書き方は `skill show sigma-body-authoring`）。`--yes` が必要な削除を実行するのはユーザーが明示した場合だけ。
7. 書き込みはトークンと教材の組み合わせごとに UTC の各分30件まで。まとめられる変更は1回の編集ツール呼び出しにまとめる。`AGENT_APPROVAL_LIMIT` が返ったら、`error.details.retryAt` まで待ち、必要な場合に同じ引数で再試行する。応答を失ったときや失敗したときは、同じ引数で再実行せず、操作の状態を確認する。状態と手順は `node sigma.cjs operations`（特定の操作 ID は `operations` の後ろに付けて確認できる。MCP では `list_edit_operations` / `get_edit_operation`）で確かめ、未反映と確定した操作だけ、元の教材の同じ epoch・revision で `resume` に操作 ID と `--yes` を付けて明示的に再開する（MCP では `resume_edit_operation` に `confirmNotApplied: true`）。反映有無が不明・競合の操作は再送しない。`data.receiptVerified: false` のときは内容の一致だけを確認した状態で、この操作が受理されたとは伝えない。`operations <data.statusOperationId>` で確認し、再送しない。`EDIT_FIELD_CONFLICT` は同じ項目に別の値が指定され、この呼び出しでは何も反映していない。`error.details.conflicts` を示し、`read <fileId> --full` で最新の内容を読み、どちらの値を使うか利用者に確認する。古い入力の版だけ変えず、必要な差分だけを新しい版から作る。ほかの失敗では `error.code` がサーバーまたは CLI の理由になり、`error.message` と `error.nextAction` がその意味と次にすることを示す。`error.retryable` が true なら `error.nextAction` のとおり待つか読み直して再試行し、false なら再試行せず `error.nextAction` に従って利用者に伝える（たとえば `AGENT_TOKEN_INVALID` はトークンの確認、`NOT_INITIALIZED` は共有したアプリでの同期を待つ）。
8. 戻したいと頼まれたら、利用者にアプリの「過去の版」を案内する。初回のエージェント編集や、人間の変更後の最初のエージェント編集の直前の版は、保護版として一覧に残る。
9. 共有 PDF の前に、確認した版以降に他の人が編集した可能性があれば利用者に版を確認する。確認済みの PDF を上書きせず、未使用の名前に `node sigma.cjs pdf <fileId> 教材.pdf` で書き出す。`data.revision` が確認した `read` の `data.file.revision` と違えば渡さず、変更点を確かめ直す。一致すれば紙面を検品し、`data.file`（手元の `local pdf` は `data.pdf`）にある PDF 自体を渡す。アプリの「出力する」の PDF（解答つき）と同じ紙面になり、教材は変わらない。`CHROMIUM_NOT_FOUND` が返ったら、`error.nextAction` のコマンド（`setup-chromium` または Playwright の Chromium ヘッドレスシェル導入、約 200MB）を入れてよいか利用者に確かめてから入れ、同じコマンドを再実行する。Linux で非 root の場合、`setup-chromium` は `sudo` を使わずヘッドレスシェルだけを入れる。OS の共有ライブラリ不足で起動できない場合だけ、利用者に `install-deps` コマンドまたは `setup-chromium --with-deps` の実行を確認する。
10. 共有教材の `pdf`・`preview --pdf`・`export_pdf` で `PDF_REVISION_CONFIRMATION_REQUIRED` または `PDF_REVISION_CHANGED` が出たら、自動再試行しない。別のアカウントの変更、復元、履歴不明、出力中の変更を区別して伝える。`read <fileId> --full` で内容と `error.details.currentRevision` が同じ版かを確認し、利用者にその版で出してよいか聞く。了承された版だけ `error.details.confirmation` を `--confirm-revision`（MCP・`call export_pdf` は入力の `confirmRevision`）に渡す。版が変わったら再確認する。`--yes`・`--allow-stale` では代用しない。

### B5 の全幅問題＋局所2段の編集例

公式スキル `sigma-page-layout`・`sigma-problem-authoring`・`sigma-body-authoring`・`sigma-table-editing`・`sigma-graph-editing` を使う。各 `call` には `fileId` と直前の `expectedRevision` を付ける。

1. `update_page_layout` で B5 縦にする: `{"preset":"B5","orientation":"portrait"}`。
2. `edit_problem` で全幅の問題とタイトルを作る: `edit` は `{"action":"create","targetId":"END_OF_DOCUMENT","frame":{"enabled":true},"lead":"放物線と領域","prompt":[{"type":"paragraph","runs":["放物線 ",{"type":"math","tex":"y=x^2-4x+3"}," と ",{"type":"math","tex":"x"}," 軸で囲まれた部分を図示せよ。"]}]}`。`solution` は入れない。問題の中の解答・解説は全幅のままになり、局所2段にできない。数式の答えを問題に持たせる場合は `answerText` に ASCII で書かず、数式の `answerTex`（例: `"answerTex":"1\\le x\\le 3,\\quad x^2-4x+3\\le y\\le 0"`）を使う。
3. 問題の後ろに `insert_content` で「解法」の見出しと解説の段落を、連続したトップレベルの本文ブロックとして追加する（`solution` ではなく本文に置く）。その連続する解法ブロックだけを `update_column_layout` の `{"scope":"blocks","columnCount":2,"blockIds":["<解法見出しID>","<解説段落ID>"]}` で局所2段にする。問題は含めない。保存後は `read --full` で `layout.columnStartIds` を確かめる。
4. その後に答と出典をトップレベルの本文ブロックとして置く（同じ2段に含めるなら、連続するトップレベルブロックの `blockIds` に追加する）。KEY は `insert_content` の `boxBlock`（`styleId:"itembox"`、`title:"KEY"`）、出典は段落で、`boxBlock` は問題の中に置けない。例: `{"targetId":"<直前のブロックID>","content":{"format":"blocks","blocks":[{"type":"boxBlock","styleId":"itembox","title":"KEY","blocks":[{"type":"paragraph","runs":["頂点を求め、x 軸との交点ではさんだ範囲で答える。"]}]},{"type":"paragraph","text":"出典: 例題"}]}}`。本文の答えを段落で書くときは `runs` に `{"type":"math","tex":"..."}` を入れる。
5. `sigma-table-editing` に従い、増減表は `insert_table` の `kind:"variation"` を、増減の段落の ID を `targetId` にしてその直下に置く: `{"kind":"variation","leftEndpoint":"-\\infty","rightEndpoint":"\\infty","criticalPoints":["2"],"intervalSigns":["-","+"],"trends":["down","up"],"criticalValues":["-1"],"endpointValues":["\\infty","\\infty"]}`。
6. `sigma-graph-editing` に従い、領域図は `insert_graph` を、答や解説の段落（図の直前になる段落）の ID を `targetId` にしてその直下に置く。B5 の局所2段の段幅に収まるよう、幅は `w` を下限の 240 にする（もっと狭くするなら、入れたあとに `update_graph` で縮める）: `{"kind":"cartesian","w":240,"h":180,"viewBox":{"xMin":"0","xMax":"4","yMin":"-2","yMax":"4"},"axes":{"grid":false,"showX":true,"showY":true,"showTicks":false,"xLabel":"x","yLabel":"y"},"curves":[{"id":"ai_curve_1","expr":"x^2 - 4*x + 3","mode":"yOfX"}],"points":[{"id":"ai_point_1","x":"1","y":"0","label":"1","labelPlacement":"s"},{"id":"ai_point_2","x":"3","y":"0","label":"3","labelPlacement":"s"}],"fills":[{"id":"ai_fill_1","x":"2","y":"-0.5"}]}`。
7. 図表の余白は、図表の `targetId` にした直前の段落自身の `spaceAfterPx` で、その段落の下に確保する（図表の後ろの段落ではない）。`edit_text` の `edit:{"action":"update","blockId":"<段落ID>","spaceAfterPx":220}` を使う（最大400px）。`preview draft.json --inspect` または `call get_edit_context`・`get_document_outline` の `--inspect` で実測を見て、図の固定先がずれたり `shapes[].anchor` が null だったりしたら、図を消して作り直さず `update_shape` に `shapeId` と `x`・`y`（ページ左上基準の絶対座標）だけを渡して動かす（ID・軸ラベル・固定先の段落は保たれる）。

### 共有ライブラリの整理とワークスペース作成

`organize <rename|move|copy|delete> <nodeId> ...` と `create-workspace <name> [--organization <id>] ...` は、共有ライブラリのフォルダや教材を整理し、新しいワークスペースを作る。**対応サーバーが必要で、サーバーで機能が有効になる前は使えない。** 未対応なら `CATALOG_ACTIONS_UNSUPPORTED`、読み取り専用トークンなら `CATALOG_ACTION_FORBIDDEN` で止まる。書き込み権限のあるトークンを使う。サーバーが計画を `allowed: false` と `reason` で拒否した場合（現在は複製に `COPY_UNSUPPORTED`、組織へのワークスペース作成に `ORGANIZATION_UNSUPPORTED`）、CLI は何も変更せずに `CATALOG_ACTION_NOT_ALLOWED`（`error.details.reason`）で止まる。

既定は変更しない計画のプレビュー（`data.planId`・`data.operationId` を返す）。反映するときだけ、プレビューで確認した `planId` と `operationId` を付けて `--yes --plan <planId> --operation-id <uuid>` を指定する。`delete` は特に `--dry-run` で対象を確認して利用者の許可を得てから `--yes` を付ける。`--dry-run` は `--yes` より優先され、変更しない。`rename` は `--name`、`move` は `--parent`、`copy` は `--parent` か `--name`、`create-workspace` は位置引数の名前と任意の `--organization` を使う。`--name` は organize と template（save・rename）、`--organization` は create-workspace、`--plan` は organize/create-workspace だけに使い、ほかのコマンドには付けない。

```sh
node sigma.cjs organize rename <nodeId> --name 新しい名前 --dry-run
node sigma.cjs organize move <nodeId> --parent <parentId> --dry-run
node sigma.cjs organize delete <nodeId> --dry-run
node sigma.cjs organize delete <nodeId> --yes --plan <planId> --operation-id <uuid>
node sigma.cjs create-workspace 数学 --dry-run
```

### 共有教材を一括で変更する（対応サーバーが必要）

`batch plan <input.json> <dir>` は共有教材を変更せず、入力 JSON から計画・下書き・計画ファイルを `dir` に作る。入力は `{"documents":[{"fileId":"<fileId>","expectedRevision":12,"operations":[{"tool":"edit_text","input":{"edit":{"action":"update","targetId":"<blockId>","text":"新しい本文"}}}]}]}`（`expectedRevision` は省略可。指定して現在の revision と違えば `STALE_REVISION` で除外される）。結果の `data.planId`・`data.manifestFile`・`data.targets[].draftFile`・`data.diff`・`data.excluded`・`data.status` を利用者に示し、`preview <draftFile> --pdf preview.pdf --png-dir ./pages` で下書きの紙面を確認して承認を得てから反映する。計画ディレクトリと下書きには教材の内容が入るため、共有先や公開リポジトリに置かず、権限を絞った場所で扱う。

図表の固定先だけを直すときは、図を消さずに `{"tool":"place_figure_after","input":{"shapeId":"<shapeId>","targetId":"<段落ID>","spaceAfterPx":220,"overlay":false}}` を使う（`spaceAfterPx` と `overlay` は省略可）。増減表と2Dグラフだけが対象で、`shapeId` と段落 ID は保たれる。`overlay:true` は自動の余白確保をせず、既定の `overlay:false` は必要な `spaceAfterPx` を確保する。

`batch status <manifest.json>` は読み取り専用で、`batch apply|resume|undo <manifest.json> --yes` は共有教材を変更する。**変更操作と status は対応サーバーが必要で、未対応なら `BATCH_UNSUPPORTED` で止まり書き込まない。** `--yes` を付けたときだけ書き込み、`--dry-run` は使わない。`--document <fileId>`（または `operationId`）で1教材だけを対象にできる。結果の `data.results[]` には教材ごとの `state` と `error` が入り、一部失敗時は終了コード 1 になる。`state` が `unknown` や `BATCH_OUTCOME_UNKNOWN` のときは再送せず、まず `batch status` で反映有無を確認し、未反映と確定したものだけ `batch resume <manifest.json> --yes` で再開する。

```sh
node sigma.cjs batch plan batch-input.json ./batch-plan
node sigma.cjs preview ./batch-plan/draft-<operationId>.json --pdf preview.pdf --png-dir ./pages
node sigma.cjs batch status ./batch-plan/plan-<planId>.json
node sigma.cjs batch apply ./batch-plan/plan-<planId>.json --yes
node sigma.cjs batch undo ./batch-plan/plan-<planId>.json --document <fileId> --yes
```

## Meta Muse

この `SKILL.md` をそのまま Muse に渡し、「sigma CLI をカスタムコネクタとして使う」と頼む。利用者にはチャットにトークンを貼らず、Muse の安全な入力（Secure Credentials Store）を使い、コネクタに `SIGMA_AGENT_TOKEN` として渡すよう案内する。CLI には代替の値を渡す。

Sentinel が共同編集サーバーのドメインへの通信を確認したら、利用者は「常に許可」が提示された場合に選ぶ。CLI 実行時の通信先はそのドメインだけで、導入時のダウンロード先は別に扱う。Muse VM に Node.js 24 がなければ導入し、`node sigma.cjs status` で接続を確認する。Muse での Node.js の標準搭載、資格情報の受け渡し、実行は未確認。
