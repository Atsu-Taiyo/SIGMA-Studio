---
name: sigma
description: sigma、シグマ、SIGMA Studio、教材について頼まれたときに使う。手元の .sigma と共有教材を読み、編集・検査して PDF とページ画像を作る。
---

# SIGMA Studio の教材を扱う

## まず 1 問と解答を PDF にする

Linux / macOS で Node.js 24 と配布版 `sigma.cjs` を使う。`node sigma.cjs doctor --chromium-only` で確認し、Chromium が無ければ利用者の許可を得て `node sigma.cjs setup-chromium` を実行する。

**作問前に** `node sigma.cjs skill show sigma-problem-authoring`、高校数学なら `sigma-hs-math-answers` も読む。問題は `edit_problem` の枠に入れ、小問は番号つきリスト、式は文中でも `runs` の `math` にする。化学式や反応式は `{"type":"math","tex":"\\ce{2H2 + O2 -> 2H2O}"}` のように書く。解答は「解法」などの見出しで分ける。段組みは `sigma-page-layout` を読んで `update_column_layout` を使う。

**必要な図表を入れる。** 関数は `sigma-graph-editing` → `insert_graph`、表は `sigma-table-editing` → `insert_table`、模式図は `sigma-svg-figure` → `insert_svg_image`。図表の `targetId` は直前の段落の ID にする。問題 ID や `area`、`x`、`y` は指定しない。その段落の下に `spaceAfterPx` で図表とラベルの高さ分を空ける（最大400px）。空行で調整しない。`local fit` → `local check --paper` を実行し、全ページの画像を見る。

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

**必ず全ページの画像を自分の目で見る。** 問題枠・小問番号・解法の見出し・数式・図表の切れや重なりを確かめる。重なりの `additionalSpacePx` は下余白に足す量の目安。修正後に最新の版で `local fit` → `local check --paper` → 再出力して見直す。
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

1. 新規は `local create a.sigma --title 教材名`。完成した SigmaDoc JSON を使うなら `local create a.sigma --input-file document.json`。既存ファイルは置き換えない。
2. `local read a.sigma --full`（入力の runs は保存後に children になる）と `local tools insert_content` で本文と入力形式を読む。共有用と同じ公開ツールに、直前の data.file.revision を expectedRevision として渡す。fileId は省略できる。本文を足すときは `insert_content` に `"content":{"format":"blocks","blocks":[…]}` を渡す。
3. `local call a.sigma insert_content --input-file input.json --dry-run` で変更を確かめ、反映するときだけ --dry-run を外す。削除には利用者の許可と --yes が必要。競合時は再読込して編集内容から見直す。`DOCUMENT_UNSUPPORTED` で止まったら、先に新しい `sigma.cjs` に替える。それでも止まるときだけ、`error.details.problems` に並ぶ項目（全件）がすべて無くなってよいか利用者に確かめ、`--allow-loss` を付ける。
4. 画像は `local image a.sigma photo.png --revision 123 --input '{"targetId":"段落ID","w":160}'` を使う。
   増減表は行見出しも確認する。A4 全幅で 8 列なら `"w":502,"defaultCellStyle":{"fontSize":12,"paddingX":3}` を目安にする。狭い段に収まらなければ表を段の外に置く。
5. 修正後は `local preview a.sigma --compare-dir pages --png-dir changed` が変化したページだけを保存する。流し表示には `local preview a.sigma --flow-width 360 --png-dir mobile` を使う。出力先は空か新規のフォルダを使う。

新規作成時の先頭の空段落も 1 行分の高さがある。左右を揃えるには先頭の段落を使うか、段組みの範囲から外す。全幅の帯の下だけを 2 段にするには、帯の次から連続する本文の ID を `update_column_layout` の `scope:"blocks"`、`columnCount:2`、`blockIds` に渡す。保存後は `local read --full` で `layout.columnStartIds` が左右の先頭 ID になったか確かめる。直すときは `sigma-page-layout` を読む。問題の中には `boxBlock` を置けない。解答を隠す必要があるときは、通常本文に分けず `solution` の中で見出しと段組みを使う。

本文の囲みは `insert_content` の `boxBlock` で作る。タイトルなしの囲みは `"frame":{"titleVisible":false}` を指定し、紙面に「タイトルを入力」が残っていないか見る。

## 共有教材

1. macOS または Linux（x64 / arm64）にユーザーが指定した `sigma.cjs` を配置し、Node.js 24 を使う。`install-sigma.sh` は SHA-256 検証のあとに Chromium の有無も確かめ、不足していればヘッドレスシェルを導入する（Linux では root 実行時のみ `--with-deps` で OS ライブラリも入れ、非 root では `sudo` を使わずヘッドレスシェルのみ入れて不足時用の `install-deps` コマンドを案内する。非 root で `sudo` を使って OS ライブラリまで入れたい場合は `--with-deps` を明示する）。エージェント用トークンは secret から `SIGMA_AGENT_TOKEN` に設定する。会話やコマンドの引数には書かない。まず `node sigma.cjs status` で権限、対象範囲、有効期限を確認する。`AGENT_TOKENS_UNSUPPORTED` が返ったら、接続先のサーバーがまだエージェント用トークンに対応していないと利用者に伝えて止める。
2. 書き込みや無人処理を始める前に、`node sigma.cjs doctor`（ローカルの Node.js 24・Chromium・PDF 表示部品・同梱フォント確認）または `preflight --profile juku-math --document <fileId> --json --non-interactive`（必須スキル・対象教材の編集権限・PDF レンダラーの事前確認。`--document` 省略時はトークン権限のみ確認）を実行する。Chromium が無ければ、利用者の確認を取ってから `setup-chromium`（ヘッドレスシェル、約 200MB。非 root Linux では `sudo` を使わない。OS ライブラリまで入れるときは利用者の確認の上で `setup-chromium --with-deps` または `install-deps` を実行する）または `error.nextAction` のコマンドで導入する。

   `preflight --offline --json` でも `checks.storage` を確認できる。`cleanupCandidates` は既知の再生成可能なキャッシュだけの手動整理候補で、それ以外は保護対象（`protectedBytes`）であり、自動削除は行わない。書き込みが `ENOSPC`・`EDQUOT` で失敗したときは `remoteOutcome` が `not-attempted` / `not-applied` なら空き容量を確保して再実行し、`unknown` なら再実行せず `operations [id]` で共有側の状態を確認して、未反映と確定したときだけ `resume <id> --yes` で再開する。
3. 教材を作る前に `node sigma.cjs skill list` で同梱の公式スキル一覧を確認し、作業に合うスキルを `skill show <id>` で読んでツールの使い分けを守る（ファイルが存在するだけでは読込済みにならない）。主な使い分け:
   - 高校数学の答案・用語・記号・不等号の厳密さ: `sigma-hs-math-answers`
   - 表・増減表（文章や array で代用しない）: `sigma-table-editing`（`insert_table` / `update_table`）
   - 関数グラフ・座標平面・数直線・不等式領域図: `sigma-graph-editing`（`insert_graph` / `update_graph`）
   - 立体・回転体・空間図形: `sigma-graph3d-editing`（`insert_graph3d` / `update_graph3d`）
   - 図解・模式図・イラスト・挿絵: `sigma-svg-figure`（`insert_svg_image` / `convert_svg_image`）
   - 用紙・余白・全幅＋局所2段組・改段: `sigma-page-layout`（`update_page_layout` / `update_column_layout`）
   - 問題・解答・解説の構造化: `sigma-problem-authoring`（`edit_problem`）
4. `node sigma.cjs list` または `node sigma.cjs search "二次関数"` で共有教材を探し、`node sigma.cjs read <fileId>` で概要と最新の revision を読む。`search` は `--scope problems` で問題だけ、`--folder <folderId>` でフォルダ直下、`--recursive`（`--folder` と一緒に使う）でサブフォルダも検索する。`data.documents[]` には `workspaceId`・`folderId`・`fileId` と `matches[]`（`areaPath`・`excerpt` など）が入り、`fileId` を `read` に渡せる。続きは `data.nextCursor` を `--cursor` に渡す（例: `node sigma.cjs search "頂点" --scope problems --folder <folderId> --recursive --limit 20 --cursor <nextCursor>`）。`--limit` は既定 8・最大 20、`--exclude-file-id` で除外、`--progress` は進捗を stderr にだけ出す。扱える教材は、ユーザーが共有しておりトークンの範囲内にあるものに限る。
5. `node sigma.cjs tools` でツールを探し、`node sigma.cjs tools read_local_document` のように指定して説明と `inputSchema` を読む。呼び出しは `node sigma.cjs call read_local_document --input-file input.json` の形式を使う。
6. 教材の編集は共同編集サーバーにそのまま反映され、アプリにも同期される。紙面を先に検品したいときは `--dry-run --draft-out draft.json` で下書きを保存し、`preview draft.json --pdf preview.pdf --png-dir ./pages` で共有教材を変更せずに SIGMA の実レンダラーで PDF とページ画像を書き出して確認する。全ページ縮小で余白・段の密度・読み順を、原寸で表セル切れ・数式はみ出し・図の軸とラベル・改段を確認し、構造検証 OK だけで「確認済み」にしない。教材本文には問題・答案・解説・出典だけを入れ、作業者名・操作テストの追記・確認報告は残さない。反映後は教材を読み直して結果を確かめる。文字から別の教材へのリンク（アプリの `@`）は `edit_text` の `format_inline` の `style.reference` で付け外しする（書き方は `skill show sigma-body-authoring`）。`--yes` が必要な削除を実行するのはユーザーが明示した場合だけ。
7. 書き込みはトークンと教材の組み合わせごとに UTC の各分30件まで。まとめられる変更は1回の編集ツール呼び出しにまとめる。`AGENT_APPROVAL_LIMIT` が返ったら、`error.details.retryAt` まで待ち、必要な場合に同じ引数で再試行する。応答を失ったときや失敗したときは、同じ引数で再実行するとサーバーの状態と照合し、反映済みなら再送しない。状態と手順は `node sigma.cjs operations [id]`（MCP では `list_edit_operations` / `get_edit_operation`）で確かめ、未反映と確定した操作だけ、元の教材の同じ epoch・revision で `node sigma.cjs resume <id> --yes`（MCP では `resume_edit_operation` に `confirmNotApplied: true`）で明示的に再開する。反映有無が不明・競合の操作は再送しない。ほかの失敗では `error.code` がサーバーまたは CLI の理由になり、`error.message` と `error.nextAction` がその意味と次にすることを示す。`error.retryable` が true なら `error.nextAction` のとおり待つか読み直して再試行し、false なら再試行せず `error.nextAction` に従って利用者に伝える（たとえば `AGENT_TOKEN_INVALID` はトークンの確認、`NOT_INITIALIZED` は共有したアプリでの同期を待つ）。
8. 戻したいと頼まれたら、利用者にアプリの「過去の版」を案内する。初回のエージェント編集や、人間の変更後の最初のエージェント編集の直前の版は、保護版として一覧に残る。
9. PDF にしたいと頼まれたら `node sigma.cjs pdf <fileId> 教材.pdf` で書き出す。アプリの「PDFを書き出し」（解答つき）と同じ紙面になり、教材は変わらない。`CHROMIUM_NOT_FOUND` が返ったら、`error.nextAction` のコマンド（`setup-chromium` または Playwright の Chromium ヘッドレスシェル導入、約 200MB）を入れてよいか利用者に確かめてから入れ、同じコマンドを再実行する。Linux で非 root の場合、`setup-chromium` は `sudo` を使わずヘッドレスシェルだけを入れる。OS の共有ライブラリ不足で起動できない場合だけ、利用者に `install-deps` コマンドまたは `setup-chromium --with-deps` の実行を確認する。

### 共有ライブラリの整理とワークスペース作成

`organize <rename|move|copy|delete> <nodeId> ...` と `create-workspace <name> [--organization <id>] ...` は、共有ライブラリのフォルダや教材を整理し、新しいワークスペースを作る。**対応サーバーが必要で、サーバーで機能が有効になる前は使えない。** 未対応なら `CATALOG_ACTIONS_UNSUPPORTED`、読み取り専用トークンなら `CATALOG_ACTION_FORBIDDEN` で止まる。書き込み権限のあるトークンを使う。

既定は変更しない計画のプレビュー（`data.planId`・`data.operationId` を返す）。反映するときだけ、プレビューで確認した `planId` と `operationId` を付けて `--yes --plan <planId> --operation-id <uuid>` を指定する。`delete` は特に `--dry-run` で対象を確認して利用者の許可を得てから `--yes` を付ける。`--dry-run` は `--yes` より優先され、変更しない。`rename` は `--name`、`move` は `--parent`、`copy` は `--parent` か `--name`、`create-workspace` は位置引数の名前と任意の `--organization` を使う。`--name` は organize、`--organization` は create-workspace、`--plan` は organize/create-workspace だけに使い、ほかのコマンドには付けない。

```sh
node sigma.cjs organize rename <nodeId> --name 新しい名前 --dry-run
node sigma.cjs organize move <nodeId> --parent <parentId> --dry-run
node sigma.cjs organize delete <nodeId> --dry-run
node sigma.cjs organize delete <nodeId> --yes --plan <planId> --operation-id <uuid>
node sigma.cjs create-workspace 数学 --dry-run
```

### 共有教材を一括で変更する（対応サーバーが必要）

`batch plan <input.json> <dir>` は共有教材を変更せず、入力 JSON から計画・下書き・計画ファイルを `dir` に作る。入力は `{"documents":[{"fileId":"<fileId>","expectedRevision":12,"operations":[{"tool":"edit_text","input":{"edit":{"action":"update","targetId":"<blockId>","text":"新しい本文"}}}]}]}`（`expectedRevision` は省略可）。結果の `data.planId`・`data.manifestFile`・`data.targets[].draftFile`・`data.diff`・`data.excluded`・`data.status` を利用者に示し、`preview <draftFile> --pdf preview.pdf --png-dir ./pages` で下書きの紙面を確認して承認を得てから反映する。計画ディレクトリと下書きには教材の内容が入るため、共有先や公開リポジトリに置かず、権限を絞った場所で扱う。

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
