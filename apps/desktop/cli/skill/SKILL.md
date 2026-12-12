---
name: sigma
description: sigma、シグマ、SIGMA Studio、教材について頼まれたときに使う。手元の .sigma と共有教材を読み、編集・検査して PDF とページ画像を作る。
---

# SIGMA Studio の教材を扱う

## まず 1 問と解答を PDF にする

Linux / macOS に Node.js 24 と配布用の `sigma.cjs` を用意する。紙面には Chromium が必要。`node sigma.cjs doctor --chromium-only` で確認する。不足時は利用者の許可を得て `node sigma.cjs setup-chromium` で導入する。

1. 手元なら `node sigma.cjs local create lesson.sigma --title 方程式` で始める。ログインは不要。共有先に作る場合だけ、作成を許可したトークンを SIGMA_AGENT_TOKEN に設定するか `node sigma.cjs login < token-file` で保存し、`node sigma.cjs create 方程式 --parent <共有フォルダのID>` で作る。返った data.fileId を使い `node sigma.cjs read <fileId>` で読む。
2. 作問前に `node sigma.cjs skill show sigma-problem-authoring`、高校数学なら `skill show sigma-hs-math-answers` も読む。以下、`skill show` の前は同じ。作成または読み取りの data.file.revision を下の 123 に入れて input.json に保存する。共有の場合だけ最上位に `"fileId":"取得したID"` も入れる。

**紙面の決まり**　問題は `edit_problem` の枠つきの prompt に入れる。小問は番号つきリストにする。式は文中でも `{"type":"math","tex":"x+2=5"}` を runs に入れる。解答を載せるときは solution を「解法」などの見出しで始める。編集画面の区分名は印刷されない。

```json
{"expectedRevision":123,"edit":{
  "action":"create","targetId":"END_OF_DOCUMENT","frame":{"enabled":true},
  "lead":"一次方程式",
  "prompt":[{"type":"list","listType":"ordered","markerStyle":"paren","items":[
    {"runs":["方程式 ",{"type":"math","tex":"x+2=5"}," を解け。"]},
    {"runs":["その解について ",{"type":"math","tex":"x^2"}," を求めよ。"]}
  ]}],
  "solution":[{"type":"heading","level":2,"text":"解法"},
    {"type":"list","listType":"ordered","markerStyle":"paren","items":[
      {"runs":["両辺から ",{"type":"math","tex":"2"}," を引くと，",{"type":"math","tex":"x=5-2=3"},"。"]},
      {"runs":["得られた値を代入すると，",{"type":"math","tex":"x^2=3^2=9"},"。"]}
    ]},
    {"type":"paragraph","runs":[{"type":"text","text":"答","marks":["bold"]},"　(1) ",{"type":"math","tex":"x=3"},"　(2) ",{"type":"math","tex":"9"}]}]
}}
```

3. 手元は `node sigma.cjs local call lesson.sigma edit_problem --input-file input.json`、共有は `node sigma.cjs call edit_problem --input-file input.json` で保存する。次の編集では直前の revision を使う。
4. 段組みは `sigma-page-layout` を読んでから `update_column_layout` を使う。図や表が必要な問題には必ず入れる。関数なら `sigma-graph-editing` を読んで `insert_graph`、増減表は `sigma-table-editing` を読んで `insert_table` の kind を variation、模式図は `sigma-svg-figure` を読んで `insert_svg_image` を使う。入力は `local tools <ツール名>` で調べる。
5. 手元は `node sigma.cjs local check lesson.sigma --paper` で issues と warnings を確認し、`node sigma.cjs local preview lesson.sigma --pdf lesson.pdf --png-dir pages` で出力する。共有は `node sigma.cjs call validate_local_document --input '{"fileId":"取得したID"}'` で検査し、`node sigma.cjs pdf <fileId> lesson.pdf` で出力する。
6. **渡す前に必ず全ページの画像を自分の目で見る。** 共有は PDF を画像にして見る。問題枠・小問番号・解法の見出し・数式・図表の切れと重なりを確認し、直したら再出力して見直す。手元で仕上げて共有するには `node sigma.cjs create 方程式 --from lesson.sigma --parent <共有フォルダのID>` を使う。応答を失ったら引数・トークン・状態ディレクトリを変えずに再実行する。

## 手元の .sigma

パスが対象なら `node sigma.cjs help local` を使う。ログイン・status・共有サーバー・アプリ起動は不要。以下の例では `node sigma.cjs` を省略する。

1. 新規は `local create a.sigma --title 教材名`。完成した SigmaDoc JSON を使うなら `local create a.sigma --input-file document.json`。既存ファイルは置き換えない。
2. `local read a.sigma --full`（入力の runs は保存後に children になる）と `local tools insert_content` で本文と入力形式を読む。共有用と同じ公開ツールに、直前の data.file.revision を expectedRevision として渡す。fileId は省略できる。図表の公式スキルは下の一覧を参照する。
3. `local call a.sigma insert_content --input-file input.json --dry-run` で変更を確かめ、反映するときだけ --dry-run を外す。削除には利用者の許可と --yes が必要。競合時は再読込して編集内容から見直す。
4. 図表の場所は `{"type":"paragraph","text":"図1　関数のグラフ","spaceAfterPx":230}` のように短い見出しの下を空ける。余白は図表の高さと軸ラベルの分を含める（最大 400 px）。`local read a.sigma --full` で得たその段落 ID を図表の targetId に指定し、area、x、y は省く。画像は `local image a.sigma photo.png --revision 123 --input '{"targetId":"段落ID","w":160}'` を使う。
   図表を置いたら `local fit a.sigma --revision 123` で見出しとラベルの位置を測って合わせる。123 は直前の版。下の行と重なるときは `edit_text` に `edit:{"action":"update","blockId":"段落ID","spaceAfterPx":260}` を渡して下余白を増やし、新しい版でもう一度 fit する。
   増減表は行見出しまで読めるか確認する。A4 全幅で 8 列なら `"w":502,"defaultCellStyle":{"fontSize":12,"paddingX":3}` を目安にする。狭い段に収まらなければ表を段の外に置く。
5. `local check a.sigma --paper` で形式・数式と紙面を調べ、`local preview a.sigma --pdf a.pdf --png-dir pages` で紙面を実見する。修正後は `local preview a.sigma --compare-dir pages --png-dir changed` が変化したページだけを保存する。流し表示には `local preview a.sigma --flow-width 360 --png-dir mobile` を使う。出力先は空か新規のフォルダを使う。

全幅の帯の下だけを 2 段にするには、帯の次から連続する本文の ID を `update_column_layout` の `scope:"blocks"`、`columnCount:2`、`blockIds` に渡す。保存後は `local read --full` で `layout.columnStartIds` が左右の先頭 ID になったか確かめる。直すときは `sigma-page-layout` を読む。問題の中には `boxBlock` を置けない。解答を隠す必要があるときは、通常本文に分けず `solution` の中で見出しと段組みを使う。

本文の囲みは `insert_content` の `boxBlock` で作る。タイトルなしの囲みは `"frame":{"titleVisible":false}` を指定し、紙面に「タイトルを入力」が残っていないか見る。

## 共有教材

1. macOS または Linux（x64 / arm64）にユーザーが指定した `sigma.cjs` を配置し、Node.js 24 を使う。`install-sigma.sh` は SHA-256 検証のあとに Chromium の有無も確かめ、不足していればヘッドレスシェルを導入する（Linux では root 実行時のみ `--with-deps` で OS ライブラリも入れ、非 root では `sudo` を使わずヘッドレスシェルのみ入れて不足時用の `install-deps` コマンドを案内する。非 root で `sudo` を使って OS ライブラリまで入れたい場合は `--with-deps` を明示する）。エージェント用トークンは secret から `SIGMA_AGENT_TOKEN` に設定する。会話やコマンドの引数には書かない。まず `node sigma.cjs status` で権限、対象範囲、有効期限を確認する。`AGENT_TOKENS_UNSUPPORTED` が返ったら、接続先のサーバーがまだエージェント用トークンに対応していないと利用者に伝えて止める。
2. 書き込みや無人処理を始める前に、`node sigma.cjs doctor`（ローカルの Node.js 24・Chromium・PDF 表示部品・同梱フォント確認）または `preflight --profile juku-math --document <fileId> --json --non-interactive`（必須スキル・対象教材の編集権限・PDF レンダラーの事前確認。`--document` 省略時はトークン権限のみ確認）を実行する。Chromium が無ければ、利用者の確認を取ってから `setup-chromium`（ヘッドレスシェル、約 200MB。非 root Linux では `sudo` を使わない。OS ライブラリまで入れるときは利用者の確認の上で `setup-chromium --with-deps` または `install-deps` を実行する）または `error.nextAction` のコマンドで導入する。
3. 教材を作る前に `node sigma.cjs skill list` で同梱の公式スキル一覧を確認し、作業に合うスキルを `skill show <id>` で読んでツールの使い分けを守る（ファイルが存在するだけでは読込済みにならない）。主な使い分け:
   - 高校数学の答案・用語・記号・不等号の厳密さ: `sigma-hs-math-answers`
   - 表・増減表（文章や array で代用しない）: `sigma-table-editing`（`insert_table` / `update_table`）
   - 関数グラフ・座標平面・数直線・不等式領域図: `sigma-graph-editing`（`insert_graph` / `update_graph`）
   - 立体・回転体・空間図形: `sigma-graph3d-editing`（`insert_graph3d` / `update_graph3d`）
   - 図解・模式図・イラスト・挿絵: `sigma-svg-figure`（`insert_svg_image` / `convert_svg_image`）
   - 用紙・余白・全幅＋局所2段組・改段: `sigma-page-layout`（`update_page_layout` / `update_column_layout`）
   - 問題・解答・解説の構造化: `sigma-problem-authoring`（`edit_problem`）
4. `node sigma.cjs list` または `node sigma.cjs search "二次関数"` で共有教材を探し、`node sigma.cjs read <fileId>` で概要と最新の revision を読む。扱える教材は、ユーザーが共有しておりトークンの範囲内にあるものに限る。
5. `node sigma.cjs tools` でツールを探し、`node sigma.cjs tools read_local_document` のように指定して説明と `inputSchema` を読む。呼び出しは `node sigma.cjs call read_local_document --input-file input.json` の形式を使う。
6. 教材の編集は共同編集サーバーにそのまま反映され、アプリにも同期される。紙面を先に検品したいときは `--dry-run --draft-out draft.json` で下書きを保存し、`preview draft.json --pdf preview.pdf --png-dir ./pages` で共有教材を変更せずに SIGMA の実レンダラーで PDF とページ画像を書き出して確認する。全ページ縮小で余白・段の密度・読み順を、原寸で表セル切れ・数式はみ出し・図の軸とラベル・改段を確認し、構造検証 OK だけで「確認済み」にしない。教材本文には問題・答案・解説・出典だけを入れ、作業者名・操作テストの追記・確認報告は残さない。反映後は教材を読み直して結果を確かめる。`--yes` が必要な削除を実行するのはユーザーが明示した場合だけ。
7. 書き込みはトークンと教材の組み合わせごとに UTC の各分30件まで。まとめられる変更は1回の編集ツール呼び出しにまとめる。`AGENT_APPROVAL_LIMIT` が返ったら、`error.details.retryAt` まで待ち、必要な場合に同じ引数で再試行する。ほかの失敗では `error.code` がサーバーまたは CLI の理由になり、`error.message` と `error.nextAction` がその意味と次にすることを示す。`error.retryable` が true なら `error.nextAction` のとおり待つか読み直して再試行し、false なら再試行せず `error.nextAction` に従って利用者に伝える（たとえば `AGENT_TOKEN_INVALID` はトークンの確認、`NOT_INITIALIZED` は共有したアプリでの同期を待つ）。
8. 戻したいと頼まれたら、利用者にアプリの「過去の版」を案内する。初回のエージェント編集や、人間の変更後の最初のエージェント編集の直前の版は、保護版として一覧に残る。
9. PDF にしたいと頼まれたら `node sigma.cjs pdf <fileId> 教材.pdf` で書き出す。アプリの「PDFを書き出し」（解答つき）と同じ紙面になり、教材は変わらない。`CHROMIUM_NOT_FOUND` が返ったら、`error.nextAction` のコマンド（`setup-chromium` または Playwright の Chromium ヘッドレスシェル導入、約 200MB）を入れてよいか利用者に確かめてから入れ、同じコマンドを再実行する。Linux で非 root の場合、`setup-chromium` は `sudo` を使わずヘッドレスシェルだけを入れる。OS の共有ライブラリ不足で起動できない場合だけ、利用者に `install-deps` コマンドまたは `setup-chromium --with-deps` の実行を確認する。

## Meta Muse

この `SKILL.md` をそのまま Muse に渡し、「sigma CLI をカスタムコネクタとして使う」と頼む。利用者にはチャットにトークンを貼らず、Muse の安全な入力（Secure Credentials Store）を使い、コネクタに `SIGMA_AGENT_TOKEN` として渡すよう案内する。CLI には代替の値を渡す。

Sentinel が共同編集サーバーのドメインへの通信を確認したら、利用者は「常に許可」が提示された場合に選ぶ。CLI 実行時の通信先はそのドメインだけで、導入時のダウンロード先は別に扱う。Muse VM に Node.js 24 がなければ導入し、`node sigma.cjs status` で接続を確認する。Muse での Node.js の標準搭載、資格情報の受け渡し、実行は未確認。
