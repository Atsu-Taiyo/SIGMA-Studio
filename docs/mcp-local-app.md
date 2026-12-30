# ローカルアプリMCP

Sigma Studioデスクトップ版のアプリ内AI（SIGMA AI、ChatGPT（Codex）、Claude、Antigravity）が、ローカルに保存した教材を扱うためのMCPサーバーです。アプリが各AIにサーバーを登録し、内蔵AIも端末内のstdio経由で接続します。Linux VM の [`sigma.cjs` CLI](sigma-cli.md) は、同じ MCP コアを共同編集サーバーの共有教材に対して使います。

## 起動

`apps/desktop/scripts/build-electron.mjs` が `apps/desktop/mcp/sigma-doc-mcp-server.ts` を `apps/desktop/dist-electron/sigma-doc-mcp-server.cjs` へビルドし、配布版にも同梱します。アプリは Electron の実行ファイルを `ELECTRON_RUN_AS_NODE=1` で起動して、このファイルを stdio サーバーとして動かします。起動時の環境変数は `apps/desktop/electron/sigma-studio-mcp-launch.ts` の `buildSigmaStudioMcpEnv` が決めます。MCP は stdout をプロトコルに使うため、起動ログは出しません。

各ツールは MCP annotations (`readOnlyHint` / `destructiveHint` / `idempotentHint` / `openWorldHint`) を宣言します。ホスト側の承認ポリシーはこの情報を利用できますが、annotations自体は認可機構ではありません。アプリ内のCodexには `codex-agent-home/config.toml` を自動生成して `default_tools_approval_mode = "approve"` を設定します。

## 保存先

アプリは起動時に `SIGMA_STUDIO_USER_DATA_DIR` へ自分の userData (Electron の `app.getPath("userData")`) を渡します。MCPサーバーが書く承認待ち提案を main の watcher が監視するので、両者は一致している必要があります。指定がない場合は同じローカル保存先を探します。macOS では次を見ます。

```text
~/Library/Application Support/Sigma Studio
```

`data` そのものを指す場合は `SIGMA_STUDIO_DATA_DIR` も使えます。

MCPからの書き込み系ツールは、既定では教材ファイルを直接保存しません。`data/proposals` に承認待ちの編集提案を作り、デスクトップアプリ側の「AI提案」ボタンから承認・却下します。

同じ `runId`(無ければ同じチャットルーム)の連続する書き込みは1つの提案グループに積み上がり、承認UIには「1ラン=1件(1ページ分の変更)」としてまとまって表示され、まとめて承認/却下できます。グループ内の後続ツールは、同一グループ内の未承認の先行操作を反映した中間状態に対して解決するため、`edit_problem` (`edit.action:"create"`) で作ったばかりの(まだ承認していない)problemを同じrunの `edit_problem` (`edit.action:"update"`) や overlay の anchor から参照できます(以前はNOT_FOUNDになっていました)。グループ内の挿入順はツール呼び出し順で確定し、承認順には依存しません。`withdraw_current_edit_proposal` はグループ全体を取り下げます。

例外として、`create_local_document` / `update_local_document` / `delete_local_document` / `create_local_folder` / `update_local_folder` / `delete_local_folder` は教材ライブラリの構成を直接更新します。対象はSigma Studio管理下の個人ワークスペースID・フォルダID・fileIdに限定され、任意のOSパスは受け付けません。教材の更新・削除はrevisionを照合し、削除ツールには`destructiveHint:true`を付けます。

## 公開ツール

`(Codexのみ)` と付けた画像ツールは、`SIGMA_STUDIO_MCP_PROVIDER=chatgpt` で起動したときだけ公開します(後述の `SIGMA_STUDIO_MCP_PROVIDER` の説明を参照)。

- `get_local_app_status` - ローカル保存先を確認します。
- `save_ai_resource` - Studio管理下のAIリソース(skill/instruction)を新規作成または更新します。skillは常にアプリ全体スコープ(全ワークスペースで使用)・全プロバイダ(Codex/Claude/Antigravity)向けに保存されます。`kind:"instruction"` はnameに既存の `global-instructions` のみ指定できます。
- `delete_ai_resource` - Studio管理下のskillをnameで削除します。ユーザーが明示的に削除を依頼した場合のみ使用してください。
- `update_ai_settings` - `aiAutoApplyVerifiedProposals` / `aiWebSearchEnabled` を部分更新します。変更内容は必ずユーザーへ報告してください。

AIの権限が「読み取りのみ」(`aiReadOnlyMode`) の間は、読み取りツール以外のすべてのツールが `PERMISSION_DENIED` で断られます ([ローカルAIとの協調](local-ai-collaboration.md) の「AIの権限」)。
- `list_local_documents` - ワークスペース、フォルダ、教材ファイルと revision を一覧します。
- `create_local_document` - 個人ワークスペース内に空のSigmaDoc教材を作成します。`workspaceId` / `folderId` は `list_local_documents` が返すアプリ管理IDだけを受け取り、任意のOSパスは扱いません。
- `update_local_document` - 個人ワークスペース内の教材名または配置フォルダを更新します。競合防止のため `expectedRevision` が必須で、ルート直下への移動は `folderId:null` を指定します。
- `delete_local_document` - 個人ワークスペース内の教材を削除します。直前の `expectedRevision` が必須で、ユーザーが削除を明示した場合だけ使います。OS上の任意ファイルは対象にできません。
- `create_local_folder` - 個人ワークスペース内にフォルダを作成します。ルート直下は `parentFolderId` を省略するか `null` を指定します。
- `update_local_folder` - 個人ワークスペース内のフォルダ名または親フォルダを更新します。自分自身や配下への移動は拒否されます。
- `delete_local_folder` - 個人ワークスペース内の空フォルダを削除します。教材または子フォルダがある場合は拒否され、OS上の任意ディレクトリは対象にできません。
- `read_local_document` - 既定の `detail:"summary"` ではrevision・ブロック数・構成・`pageLayout`の要約を返します。完全なSigmaDocが必要な場合だけ `detail:"full"` を指定します。
- `get_edit_context` - AI編集開始時に、現在revision・軽量outline・対象ブロックまたはoverlay図形の完全JSON・アンカー周辺の前後ブロックを1回で返します。アプリ実行時は`runId`を渡すと、実行開始時の選択テキスト・範囲offset・複数参照を`context.selection.references`に、複数ブロックにまたがる本文選択を`blockIds`/`blocks`に、複数図形選択を`shapeIds`/`shapes`に返します。`targetId`を省略した場合は`selectedId`、実行コンテキストの選択対象の順に使います。
- `get_document_outline` - 編集対象に使うブロックIDと現在の`pageLayout`を確認します。あわせて `overlayShapes`(表・グラフ・図形のID/種別/説明/アンカーブロックID/親グループID/絶対ページ座標 `x`,`y`)と `blockRects`(本文ブロックのページ矩形。問題エリアの子ブロックなどネストしたブロックも含みます。アプリが紙面を組んで測った位置なら `estimated: false`、測れずに概算した位置なら `estimated: true`)も返します。`blockRects` と `overlayShapes` の座標は insert / update 系ツールの絶対 `x`/`y` と同じ座標系です。表(`tableShape`)・グラフ(`graph2dShape`)・図形はSigmaBlockではなくoverlay図形なので、削除・更新・整列したい場合はここからIDを確認してください。
- `get_block` - 指定ブロックを読みます。
- `get_blocks` - 複数ブロックを最大10件までIDでまとめて読みます。既定では `{id, type, text}` の軽量ビューのみを返し、`includeFull: true` を指定した場合のみ各ブロックの完全なJSONも含めます。
- `search_document` - 本文テキスト、TeX、表セル、overlayテキスト図形を横断してクエリ文字列を検索します。`get_document_outline` より対象を絞り込みたい時に使います。
- `search_library` - 今開いている教材だけでなく、ユーザーの過去教材ライブラリ全体から類似の問題・記述を検索します。`query`(必須)、`scope`(`"all"` 既定 / `"problems"`)、`limit`(既定8、上限20)、`excludeFileId`(結果から除外するfileId。通常は現在編集中の教材)を受け取ります。`scope: "problems"` にすると問題ブロック単位でヒットし、prompt本文とtagsを含む詳しい抜粋を返すため、類題を探す用途に向きます。
- `validate_local_document` - SigmaDoc と MathLive TeX を検証します。
- `search_problems` - jukenmathの公開済み問題を検索します。例: `{ "category": "整数", "sort": "likes", "limit": 5 }`。`q`（検索語）、`category`、`sort`（newest / likes / difficulty）、`limit`（1〜50、既定5）を指定できます。ログインが必要で、応答は `data.search` に入ります。結果の `id` を解答取得に使えます。
- `get_problem_solution` - jukenmathの公開済み問題の非公開解答を参照します。入力は `{ "problemId": "問題ID" }` のみ。ユーザー指定または検索結果の正確なIDを使い、IDの推測・総当たりは行いません。解答・解説に関する依頼時にだけ利用します。取得したJSONは `data.solution` に入り、教材への挿入は別の編集操作です。
- `list_edit_proposals` - 現在のrun/チャットに帰属するMCP編集提案の軽量な一覧を返します。`draft`、変更後教材全体、内部proposal IDは含みません。
- `get_edit_proposal` - `fileId`/`runId`から現在の作業案を読みます。既定の `detail:"summary"` は要約のみ、`detail:"full"` は再適用可能な `draft` を含みますが、内部の教材スナップショットとproposal IDは返しません。
- `withdraw_current_edit_proposal` - 同じチャットルームの未承認の作業案全体を取り下げます。
- `list_materials` - 保存済み素材を `description` / `usage` / `visualConcepts` / 内容要約で検索します。
- `get_material` - 保存済み素材のカタログ情報とSigmaDoc contentを読みます。
- `begin_visual_edit_session` - 図形を試作し、preview/inspection後に提案化するscratch sessionを作ります。必須の `sourceAnalysis` には、元画像と教材本文(問題文・近接ブロック・ラベル・寸法)から読み取った図の意味的構成を20字以上で記述してください(輪郭トレースではなく、『この図は何をどう作図したものか』の分析)。必須の `plannedShapes` には、図を構成する標準図形の分解計画を `{kind, purpose}` の配列で指定してください(円・円弧・扇形・曲線をpolylineで近似してはいけません)。
- `visual_insert_shape` - scratch sessionへ図形を追加します。提案はまだ作りません。`kind`が `polyline` または `freehand` の場合、begin_visual_edit_session の `plannedShapes` に同じ `kind` が宣言されていなければエラーになります。`rotationDeg`とarc/sectorの`startAngleDeg`/`endAngleDeg`は度で指定し、サーバーがoverlay内部のラジアンへ変換します。ページ座標はy軸下向きで0°=右、弧は`startAngleDeg`から`endAngleDeg`へ画面上の時計回りです(上半円は180→360)。circle/arc/sectorの`x`/`y`は円全体のバウンディングボックス左上で、中心は`(x+r, y+r)`です(ellipseは`(x+rx, y+ry)`)。
- `visual_replace_shape` - scratch session内の既存図形を置き換えます。位置・サイズ・折れ線pointsなどの修正に使います。角度fieldは`visual_insert_shape`と同じく度で指定します。
- `visual_remove_shape` - scratch session内の余分な図形を削除します。
- `render_visual_edit_session` - scratch session内の図形を、アンカーブロック周辺のページコンテキストと一緒にPNG previewとして返します(アプリのrender bridge経由、失敗時はresvgによるsvg-fallback)。`preview.previewFile`にはrun-scopedな絶対PNGパスが入り、画像右上にはreview用の5文字コードが描画されます。ChatGPTではinline image contentを既定で省略するため、必ず`previewFile`を`view_image`で開いて確認します。
- `inspect_visual_edit_session` - 不可視、極小、ページ外(全くページに重ならない/50%を超えてはみ出す場合はerrorとしてauto-fail)、折れ線点不足、自己交差などを検査します。polyline/freehand/curveが円またはその近似(Kåsa円フィット、点数6以上、RMSE < 半径の3%、中心角90°以上)と判定されたら、error「この折れ線は円/円弧の近似です (中心(x,y), 半径r)。kind:"arc" または "circle"/"sector" で表現し直してください」を返します。幅・高さ・opacity・font sizeが妥当な範囲外の場合はwarningとして知らせます(自動補正はしません)。

`plannedShapes` で `polyline` を宣言していても、inspectionで円・円弧の近似として拒否された場合は、セッションを作り直さず、`visual_replace_shape` で指摘された標準kind (`arc`、`circle`、`sector` など)へ変更してください。

- `review_visual_edit_session` - 元画像または参照図とpreviewを見比べた結果を記録します。必須の`previewCode`には、preview画像右上のバッジを実際に読んだ5文字コードを渡します(コードはpayloadに返しません)。合否はモデル自己申告の`score`ではなく、`previewCode`一致、`verdict:"pass"`、`issues`が空、直近の`inspect_visual_edit_session`が合格、直近の変更後に`render_visual_edit_session`が実行済み、という機械的な条件で決まります。`score`は引数として受け取り記録しますが、合否判定には使用しません。
- `propose_visual_edit_session` - render済み、inspection合格済み、review合格済みのscratch sessionをpending proposalにします。提案化直前にもinspectionを再実行し、失敗していれば拒否します。
- `discard_visual_edit_session` - scratch sessionを破棄します。
- `search_apparatus` は器具45点、実験装置のひな形39点、粒子と結晶12点を日本語名・英語名・別名・用途で検索します。`query` を省略すると全件を返します。
- `insert_apparatus` は検索結果の `name` を受け取り、通常の図形グループを挿入します。位置は `targetId`（問題内なら `area` も指定）、`x`・`y`、倍率は `scale` で調整できます。[CLI の例](sigma-cli.md#実験器具とひな形)と同じ名前を使います。
- `insert_material` - 保存済み素材を exact clone として挿入します。問題内へ置く場合は `area`、図形素材の配置調整には `x` / `y` / `scaleX` / `scaleY` を指定できます。追加回転の`rotationDeg`は度で指定します。
- `insert_content` - 本文、小見出し、リスト、枠を基準ブロックの直後へ挿入します。教材末尾は `targetId:"END_OF_DOCUMENT"` です。ホワイトボードには本文がないため使用できません。本文は `content:{format:"markdown",markdown:"..."}` (段落・見出し・入れ子リスト・fenced code・太字・斜体・`$...$` / `$$...$$` 数式。通常のドル記号は `\$`) か、型付きブロックの `content:{format:"blocks",blocks:[...]}` で渡します。囲み枠・明示的な書式・ページ指定は `blocks` を使い、各blockに `pagination: { break? }` (改ページ。段組み内では改段) を指定できます。problem内の既存段落直後へ入れる場合はその段落IDを`targetId`にして`area`を省略し、problemの特定領域へ末尾追加する場合だけ`area`を指定します。枠(boxBlock)を作成する場合は `{type: "boxBlock", styleId: "...", title?: "...", blocks: [...]}` の形式を使用します。styleIdは以下から選択: `fancybox`/`itembox`/`tcolorbox`/`tcolorbox-note`/`doublebox`/`shadebox`/`leftbar`/`dashedbox`/`ruledbox`/`screenbox`/`ovalbox`/`cornerbox`。`blocks` 内には段落、見出し、リスト、入れ子の枠を指定できます。枠は問題エリア内には挿入できません。
- `edit_text` - 既存の本文・見出しを `edit.action` で編集します。`"patch"` は1〜20件の型付き編集を1回のpending proposalへまとめます。`replace_text`は既存SigmaDocを土台に本文の指定範囲だけをcopy-with置換し、元のフォント・ptサイズ・太字・色・囲みと範囲外内容を保持します。厳密な差分指定は`target:{type:"range",blockId,from,to,quote}`、完全一致文字列は`target:{type:"text",blockId,text,occurrence?}`、選択範囲は`target:{type:"activeSelection"}`、段落全体は`target:{type:"block",blockId}`を使います。`format_inline`は内容を変えず、paragraph/headingおよびtext/callout図形内テキストの書式だけを変更します。`style.reference`は指定した文字だけに別の教材・素材への参照を付け、`null`で外します(本文の文字だけ。数式と図形の中の文字には付きません)。教材の`id`には`list_local_documents`の`fileId`を渡せば、共有教材はどの端末でも同じ番号(`catalog_…`)で保存します。見つからない`id`は断ります。組み込みフォントは`fontFamilyToken:"body"|"sans"|"mincho"|"m-plus-1p"`です。`"update"` は既存paragraph/headingの文章を `text` または型付き `runs` で更新し、`pagination` だけの更新もできます。`pagination: null` でページ指定を解除します。ID・type・heading levelなどはサーバー側で保持します。前の文と先頭・末尾から同じ文字の書式と参照は、書かなくても残ります。`"replace_structure"` は他の操作で表せない構造変更のfallbackです。`pagination` を含む既存ブロックを完全な型付きブロック定義で置換し、IDとtypeは変更できません。
- `edit_problem` - `edit.action:"create"` で問題を作成し、`"update"` で既存problemの `lead` / `prompt` / `answer` / `solution` / `hints` / `pagination` / `areaLayout` / `frame` / `numbering` のうち指定した項目だけを更新します。`lead` / `solution` / `hints` は空配列、`answer` と `pagination` は `null` で消去できます。ホワイトボードには本文がないため使用できません。
- `organize_blocks` - 本文ブロック(トップレベル、および問題のlead/prompt/hints/solution内のブロック)を、`edit.action:"move"` で指定した対象ブロックの前後へ移動し、`"delete"` でIDを指定して削除します。表・グラフ・図形はoverlay図形なのでここでは削除できません(`delete_shapes` を使ってください)。
- `update_page_layout` - SigmaDocのページ設定を部分更新します。`preset` (`A4`/`A3`/`B5`/`B4`/`custom`)、`orientation` (`portrait`/`landscape`)、`customSizeMm`、`marginsMm`、`header`・`footer`（表示・初頁・高さ・距離・共通文と揃え）、`pageNumberStart`（開始番号）のうち指定した項目だけを変更し、段組みとページ専用の文・図は保持します。[帯の部分更新の例](sigma-cli.md#表紙を除いて柱とページ番号を入れる)を参照してください。用紙サイズと余白の単位はmmです。`customSizeMm`は`preset:"custom"`と同時に指定します。変更前に`read_local_document`または`get_document_outline`で現在の`pageLayout`とrevisionを確認し、成功後はverificationのページpreviewを確認してください。
- `update_column_layout` - 段組みを変更します。`scope: "document"` は文書全体、`scope: "blocks"` は連続した本文ブロックを新しい `layoutSection` で囲み(問題のsolutionエリアやboxBlock内の段落も対象にできます)、`scope: "section"` は既存 `layoutSection` の段数・段間を更新します。文書全体の段の間の縦線は`columnRule`(`style` / `widthPx` / `color`)で引き、`style:"none"`で消します。boxBlock内の複数段layoutSectionでは子の `pagination.break` が改段になります。箱・引用・問題エリアの中のブロックの `pagination.break` はその位置で改ページ(段組みのページでは改段)し、箱や引用はそこで分割されて次のページへ続きます。ローカル段組みの解除は `scope: "section", unwrap: true` を使い、`columnCount: 1` は1段のsectionとして保持します。`scope: "document"` はブロック単位のrevision緩和を行わず、`expectedRevision` の完全一致が必要です。実行前に `get_document_outline` で現在の段組みとsection IDを確認し、実行後は `data.verification.validation` とPNG previewを確認してください。
- `list_generated_images` - (Codexのみ) Codexの現在の依頼で生成した画像の`imageId`、寸法、プレビューを返します。依頼と同じ`fileId` / `runId`が必須です。生成完了直後に空ならturnを終了し、ホストの取り込み後の続行を待ちます。
- `insert_generated_image` - (Codexのみ) `imageId`を通常の画像assetとimage shapeに変換し、挿入の承認待ち提案を作ります。`targetId`または`selectedId`が必須で、ホワイトボードは`CANVAS`。同じ画像の再呼び出しでは図形を重複させません。
- `update_generated_image` - (Codexのみ) `shapeId`の画像を生成結果へ差し替える承認待ち提案を作ります。位置、表示サイズ、回転、アンカーを保持し、assetを共有する別の図形へ影響させません。
- `get_image_reference` - (Codexのみ) 教材内のimage shapeをCodexの画像編集へ渡す参照画像として取得します。`fileId` / `runId` / `shapeId`が必須。返る`filePath`を`view_image`と画像生成ツールの参照入力に使います。自己完結SVGは検証後にPNGへ変換します。
- `insert_svg_image` - 図・図解・模式図・イラスト・挿絵・連立不等式の数直線・背面破線や直角記号が必要な静的な空間図形の見取図を入れる既定の入口です(迷ったらSVG)。AIが書いた自己完結した静的SVGを、画像アセットとimage shapeとして承認待ち提案へ追加します。関数グラフは`insert_graph`、回転体・曲面・断面・共通部分の3D表示は`insert_graph3d`、表は`insert_table`、本文段落を丸ごと囲む枠は`insert_content`の`boxBlock`、図や本文に重ねる注記・強調・吹き出しだけ`insert_shape`を使います。部品ごとに編集したい図もSVGで描き、`convert_svg_image`(またはユーザーが画面の「図形に変換」、画像の右クリックメニュー)で線・図形・文字・数式に分解します。見た目は元のSVGのまま保たれます。分解されるように、説明は変換しやすい書き方(線だけの要素は`fill="none"`、曲線は`M…Q…`を1本ずつ、円弧`A`と3次ベジェは分解されないので円弧はQで近似、矢印は線の`stroke`と同じ色の標準`marker`(三角・V字・丸)、文字は1行ずつ`<text>`、`stroke-width`は0.75/1.25/2/3/5、viewBoxの幅を表示幅に合わせる)を案内します。TeXは解釈されないため、図中の記号はUnicodeで書き、凝った式は図の上に`insert_shape`(`kind:"text"`, `tex`)で重ねます。`svg`にxmlnsとviewBoxが必須。`targetId`（ホワイトボードは`CANVAS`）または`selectedId`、必要に応じて`area`/`x`/`y`/`w`/`h`/`name`を指定します。片方だけの表示寸法は縦横比を保持します。座標省略時はアンカーの下へ配置します。本文とは独立した画像レイヤーなので、自動検査の`verification.diagnostics`（viewBoxはみ出し・未変換TeX・極小文字・文字重なり・`fill="none"`漏れ・本文重なり等）と`verification.preview`で重なりを確認し、必要なら`update_svg_image`や`update_shape`で位置・サイズを調整します。SVG原文はSigmaDocのasset.props.src（base64）に保存し、描画結果は`verification.preview`で確認します。
- `update_svg_image` - `shapeId`と新しい`svg`でSVG画像を差し替える承認待ち提案を作ります。位置・表示サイズ・回転・アンカーを保持し、共有アセットは対象画像だけを変更します。原文は`read_local_document(detail:"full")`で取得できます。両ツールとも最大256 KiB・4096要素・64段、xmlnsと正のviewBoxが必要です。静的なpath・基本図形・text/tspan・defs・グラデーション・clipPath・mask・markerと表示属性のみを受理し、style・script・外部参照・use・foreignObject・アニメーション・XML宣言を拒否します。`verification.preview`のPNGを実見して必要なら更新します。previewが生成できない場合は未確認として扱い、`render_block_context`/`render_page`で再確認します。「図形に変換」した後の図は図形のグループなので`update_svg_image`では直せず、部品を`update_shape`で直します(分解されずに残ったSVG断片は`update_svg_image`で直せます)。
- `convert_svg_image` - SVG画像を、画面の「図形に変換」と同じ変換器(`lib/svg-to-sigma.ts`)で線・図形・文字・数式に分解する承認待ち提案を作ります。提案は新しい操作 `replaceOverlayShape {shapeId, shapes, assets}` で、画像はID・重なり順・アンカーを保ったままグループ(部品が1つならその図形)になります。最小サイズ未満の円・楕円（表示倍率とtransformを反映した径が1px未満）や分解できない部分は、見た目を保つため切り出したSVG断片として残ります(1回の上限16か所)。文字・数式・断片の大きさは、アプリのrender bridgeの `/convert-svg` が隠した印刷ページ(`/print?task=svg-convert`)で、画面と同じフォント・KaTeX・文書の前文を使って測ります(`verification.svgConversion.source:"app-bridge"`)。bridgeが無い・失敗したときは同じ変換器の推定で続け、`source:"estimate"` と理由(`warnings`)、`toolResult.data.conversion.measurement:"estimate"` を返し、提案の説明にも「文字・数式の位置は推定」と書きます。AIの変換だけは線の太さを細(s, 1.25px)以上に切り上げ、極細(xs)を作りません(xsを読めない古い版への配慮。画面の「図形に変換」は切り上げない)。承認待ちの間は変換前の画像をロックし(`collectNonMergeableTargets`)、承認時の三者マージでは合成しません。選択的な取り消しでは画像とそのassetを戻します。
- `insert_shape` - 図や本文に重ねる補助線・矢印・折れ線・曲線・ハイライト・テキスト注記・吹き出しなど、個別に動かす図形を overlay に挿入します。図全体は、部品ごとに編集したい場合も`insert_svg_image`で描き、「図形に変換」で分解します。本文段落を丸ごと囲む枠は`insert_content`の`boxBlock`を使います。ホワイトボードでは `targetId:"CANVAS"` と絶対座標 `x`/`y` を指定し、本文・ページ anchor を作りません。吹き出し(`kind:"callout"`)は`text`/`tex`を内部のリッチテキストとして保持する単一オブジェクトです。`kind:"text"`と吹き出しでは`markdown`に複数段落、見出し、リスト、`$...$`数式を指定でき、`text`/`tex`/`label`とは併用できません。`w`/`h`は本文矩形のサイズ、`cornerRadius`は吹き出し(`callout`)または長方形(`rectangle`)の角丸半径、`kind:"highlight"`は既定で`stackLayer:"background"`になります。`tailBaseStart`/`tailBaseEnd`は本文矩形外周上の独立した麓2点、`tailTip`は自由に動く頂点で、3点は本文矩形左上基準の相対座標です。麓を省略すると、`tailTip`に向いた辺に置きます。中の文字揃えは`textAlign`、長方形などの大きさも`w`/`h`で指定します。`rotationDeg`とarc/sectorの`startAngleDeg`/`endAngleDeg`は度で指定し、サーバーがoverlay内部のラジアンへ変換します。ページ座標はy軸下向きで0°=右、弧は`startAngleDeg`から`endAngleDeg`へ画面上の時計回りです(上半円は180→360)。circle/arc/sectorの`x`/`y`は円全体のバウンディングボックス左上で、中心は`(x+r, y+r)`です(ellipseは`(x+rx, y+ry)`)。`kind:"text"`は`w`がテキストの折り返し幅で、省略すると既定幅になります。高さは内容から導出されるので`h`は指定できません。標準kindで表せる図形を`polyline`で近似しません。線・矢印・開いた曲線・開いた円弧の端点装飾は`arrowheadStart`/`arrowheadEnd`に`none`/`arrow`/`triangle`/`openArrow`/`thinArrow`/`diamond`/`dot`/`bar`、またはそれぞれを小さく描く`arrowSmall`/`triangleSmall`/`openArrowSmall`/`thinArrowSmall`/`diamondSmall`/`dotSmall`/`barSmall`を指定します(始点と終点は独立、線幅に比例して拡大)。**位置指定**は絶対座標(`x`/`y`)または`placement`のいずれか一方です。`x`/`y`・`points`・`start`/`end` はページ左上基準の絶対座標で、`update_shape` と同じ座標系です。基準にする座標は `get_insertion_candidates` の `rect` や `get_document_outline` の `blockRects` / `overlayShapes` の `x`,`y` から取得します。`x`/`y` を省略するとアンカーブロック直下24pxに配置され、位置を意味で指定できる場合は `placement` が推奨です。書き込み結果の`verification.diagnostics`ではページ外はみ出し・`label`内の生TeX・本文ブロックとの重なり等を自動検出します。
- `update_shape` - 通常のoverlay図形をIDで指定し、位置・回転・表示状態・色・線・サイズ・ラベルなどを部分更新します。吹き出しは`w`/`h`/`text`/`tex`/`fontSize`/`cornerRadius`/`tailBaseStart`/`tailBaseEnd`/`tailTip`を同じshapeへ直接更新できます。text図形の`text`/`tex`/`markdown`/`fontSize`を更新すると、本文変換と高さの導出を同じ操作で行います。text図形の幅は`w`で指定し、高さは内容から導出されるので指定できません。`rotationDeg`は時計回りの度で指定し、サーバーがoverlay内部のラジアンへ変換します。`points`はline、`start`/`end`はarrowの絶対座標更新に使います。表とグラフには専用ツールを使います。
- `align_shapes` - 複数のoverlay図形をIDで指定し、指定したモードで整列または等間隔配置します。
- `delete_shapes` - overlay図形(表・グラフ・通常の図形をすべて含む)をIDで指定して削除します。IDは `get_document_outline` の `overlayShapes` または `search_document` で確認してください(本文ブロックの削除は `organize_blocks` の `edit.action:"delete"`)。
- `insert_table` - 表や増減表を overlay に挿入します。通常表は `kind: "plain"` と `cells` を使います。ホワイトボードでは `targetId:"CANVAS"` を指定し、本文・ページanchorなしで配置します。増減表は `kind: "variation"` と `criticalPoints` / `intervalSigns` / `trends` / `criticalValues` を使います。増減表の定義域端点は `leftEndpoint` / `rightEndpoint`、端点での関数値または極限は `endpointValues`、行ラベルは `variableLabel` / `derivativeLabel` / `functionLabel` で指定できます。表全体の枠線は `grid` の `borderStyle` (`solid` / `dashed` / `dotted` / `double`)・`borderColor`・`borderWidth`・`showOuterBorder`・`showInnerBorders`、共通の文字色・背景色などは `defaultCellStyle` で指定できます。問題内へ置く場合は `area` に `lead` / `prompt` / `hints` / `solution` を指定できます。
- `update_table` - 既存tableShapeのID・位置・anchorを保持したまま部分更新します。1セルだけの修正は`cellPatches`(`{row, col, content}`の配列)を使うと、列幅・行高さ・`grid`・`defaultCellStyle`・他のセルを完全に保ったまま対象セルだけ置き換えます。`cells`/`rows`/`columns`等で内容を部分再構成する場合も、未指定の列幅・行高さ・`grid`・`defaultCellStyle`は既存表の値を引き継ぎ、既定値へリセットしません。`delete_shapes`+`insert_table`で作り直すとこれらが失われるため避けてください。
- `insert_graph` - 2Dグラフを overlay に挿入します。問題内へ置く場合は `area` に `lead` / `prompt` / `hints` / `solution` を指定できます。軸名、点ラベル、注釈、曲線式ラベルはグラフ本体SVG内ではなく、graph-owned text shapeとして作られ、フォントサイズはptで保持されます。目盛りラベルのサイズも `axes.tickFontSize` にptで指定します。グラフ図形の位置・幅・高さはpxのままで、`w` / `h` は目盛り文字などのSVG余白を除いたプロット範囲を指定します。グラフは白黒基調が既定で、色を指定しなかった曲線・点・塗り領域は黒/グレー階調になり、複数曲線は色ではなく線種 (`dash`) で区別されます。色は明示的に指定した場合だけそのまま使われます。`points[].labelPlacement` (`n`/`ne`/`e`/`se`/`s`/`sw`/`w`/`nw`) で点ラベルの方位を指定でき、省略時は曲線・軸・他の点やラベルを避けて自動配置されます。
- `update_graph` - 既存graph2dShapeのID・位置・anchorを保持したまま、`insert_graph` と同じ型付きGraph2D fieldで指定箇所を更新します。未指定fieldは保持され、旧graph-owned labelは削除して更新後specのラベルへ同期します。
- `insert_graph3d` - 3Dグラフ(`graph3dShape`)を overlay に挿入します。数学座標はz軸が上向き(`zUp`)の右手系です。`preset` (`revolution` / `surface` / `tricylinder` / `sphereTetrahedron` / `blank`) を出発点に、指定した配列 (`objects` / `regions` / `annotations` / `parameters`) だけが丸ごと置き換わり、`camera` / `view` は既存値へ浅くマージされます。式はTeXではなく評価用の式で、オブジェクトの `rotation` はラジアンの式 (`pi/2` = 90°、overlay図形の `rotationDeg` とは別系統)、`camera.fov` だけが度、`w` / `h` はpxです。`annotations[].labelTex` はTeXで、ラベルは派生PNGへ焼かず印刷・PDFでもベクタのラベル層として重ねられます。挿入時にサーバー側でヘッドレスに派生PNGを作り、`previewAssetId` / `previewSourceHash` を埋めるため、アプリで開かなくても印刷・PDF・ビューアに実物の図が出ます(描けなかった場合も挿入は成功し、アプリが開いた時にWebGLが描き直します)。関数グラフ・座標平面・数直線・領域図は2Dの `insert_graph` を使います。
- `update_graph3d` - 既存graph3dShapeのID・位置・anchor・未指定fieldを保持したまま、`insert_graph3d` と同じ型付きGraph3D fieldと `w` / `h` を部分更新します。指定した配列は丸ごと置き換わり、`camera` / `view` は浅くマージされます。specを変更した場合は派生PNGも同じ操作で差し替えます。`w` / `h` だけの変更でも、PNGが今の図のもので、ページ上で動かない図なら描き直します。`delete_shapes` + `insert_graph3d` で作り直すと位置・サイズ・カメラが失われるため避けてください。
- `render_block_context` - 教材の現在の保存内容、または`currentProposal:true`で現在のrun/チャットの作業案を今の教材へ再適用した結果を、`blockId`(省略時は作業案の変更ブロックの先頭)周辺のページコンテキストPNGとして返します。`preview.previewFile`に絶対PNGパスを返し、ChatGPTではinline image contentを省略します。
- `render_page` - `pageNumber`(ページ番号)または`blockId`(そのブロックが配置されたページ)のどちらか一方を指定し、ページ全体のPNGを返します。`profile`(`student` / `teacher` / `answerBook`)を指定でき、`currentProposal:true`で未承認案を再適用した結果を描画します。応答の`page`に`pageNumber` / `totalPages` / `blockIds` / `splitBlockIds`を含むため、独立したpagination情報取得ツールは設けません。`compareWith:{attachmentId, pageNumber?}`を渡すと、添付したPDF・画像のページと今の紙面を1枚に並べた画像と、用紙・余白・段・枠の寸法の違い(`comparison.differences`)を返します(寸法はPDFの添付だけ)。**TODO:** 生徒用・教師用・解答集という出力プロファイル分岐は暫定であり、将来はこの区分と`profile`引数を廃止して単一の描画経路へ統合します。
- `get_selected_block` - デスクトップアプリのAIチャットから実行した時に、ユーザーが選択中のブロックを返します。アプリの実行コンテキストがない場合は空の結果を返します。
- `get_active_reference` - 同様にアプリ実行時、ユーザーが選択・参照中のコンテキストを `references` 配列(複数可、0件 = 参照指定なし)で返します。各要素は kind/targetId に加え、テキスト選択の抜粋やmathInlineのTeXなどの詳細を持ちます。「この式」「選択部分だけ」のような単一参照だけでなく、ワンドボタンでピン留めした複数の参照も同時に返ります。旧clientとの互換用に先頭要素を `reference` (0件ならnull)でも返します。アプリの実行コンテキストがない場合は空の結果を返します。
- `get_insertion_candidates` - 同様にアプリ実行時、選択ブロック付近の挿入候補位置を返します。各候補にはページ矩形 `rect`(`pageIndex` / `left` / `top` / `width` / `height` / `estimated`)が付き、insert 系ツールの絶対 `x`/`y` の基準に使えます。アプリの実行コンテキストがない場合は空の結果を返します。
- `get_neighbor_blocks` - 同様にアプリ実行時、選択ブロックの前後ブロックを返します。アプリの実行コンテキストがない場合は空の結果を返します。
- `get_attached_media` - 同様にアプリ実行時、ユーザーが添付した任意形式のファイルを返します(最大4件)。各attachmentにはrun-scopedな絶対`filePath`が付きます。PNG/JPEG/GIF/WEBPはimage content、その他の形式は埋め込みresource contentとして実内容を返します(ChatGPTではinline image contentを省略するため、画像は`filePath`を`view_image`で開きます)。PDFは、どのAIにもページ画像と抽出テキストへ変換して返し(PDFそのものは返しません)、`pdf.pageCount`、`pdf.pages[].pageNumber/text/previewFile/geometry`、`pdf.nextPageStart`を付けます。`geometry`は[紙面の寸法](#紙面を再現する依頼)です。1回最大4ページで、続きは同じ`runId`に`attachmentId`と`pageStart=nextPageStart`を指定します。ChatGPTは`previewFile`を`view_image`で開き、ほかはページ順のimage contentを読みます。PDFは先に依頼へ付けてあるので([添付PDFの渡し方](#添付pdfの渡し方))、`attachmentId`を省いた呼び出しではPDFのページを描き直さず、`note`で読み方だけを返します。変換失敗はattachmentの`error`と`warnings`で通知します。図形参照から作ったpreviewには `sourceReferenceKey` が付き、`get_active_reference.references` の対応要素を特定できます。ユーザーが画像の中の場所にコメントした添付は `annotations` (番号順。`x`/`y` は点または範囲の左上、`width`/`height` は範囲のときだけ。いずれも画像に対する割合0〜1、`comment`) を持ち、画像そのものには同じ番号の青い印が描き込まれています。枠に空きがあれば、印のない元画像も名前の末尾に「（印なし）」を付けた別の添付として続きます。アプリの実行コンテキストがない場合は空の結果を返します。
- `get_mentioned_sigma_docs` - 同様にアプリ実行時、ユーザーが@メンションした他教材のSigmaDocを返します。アプリの実行コンテキストがない場合は空の結果を返します。

以上6つのアプリ実行時コンテキストtoolに加えて、`read_local_document` / `get_document_outline` / `get_block` / `get_blocks` / `search_document` / `search_library` も任意の `runId` 引数を受け取ります(後者は参照元の自動記録に使われます — 「Agentic RAG」節参照)。これらのtoolは、任意の `runId` 引数を受け取ります。プロンプトはエージェントに自分のrunIdを伝え、毎回のtool呼び出しで渡すよう指示します。Codex (app-server) とAntigravityはMCPサーバーの起動設定(環境変数)を全runで共有するため、`runId` を渡すことで並行実行中の複数run分の実行コンテキストファイル(`<provider>-<runId>.run-context.json`)から自分のものを解決できます。省略した場合は、起動時にMCP設定へ焼き込まれた provider 単位の静的な実行コンテキストファイル(`<provider>.run-context.json`)にフォールバックします(単発実行や、runIdを渡し忘れた場合の互換用)。Claudeは1turnごとに `--mcp-config` を渡すため元々runId別ファイルですが、同じ命名規則で解決されるため `runId` を渡しても矛盾なく動作します。添付がある場合は `get_attached_media` に `runId` を渡してimage/resource contentを取得します。特にAntigravityの画像は `@` ファイル参照だけに依存しません。

### 本文編集の4ツール

本文編集は `insert_content` / `edit_text` / `edit_problem` / `organize_blocks` の4ツールです。各ツールは操作ごとに次の内部実装を呼びます。内部実装の名前はMCPツールとして公開しません。

| ツール | 操作と内部実装 |
|---|---|
| `insert_content` | `content.format:"markdown"` を既存のMarkdown変換器でSigmaDocブロックへ変換し、`insert_body_content` へ渡します。囲み枠・明示的書式・paginationには `content:{format:"blocks",blocks:[...]}` を使います。 |
| `edit_text` | `edit.action:"patch"` は `apply_edits`、`"update"` は `update_rich_content`、`"replace_structure"` は `replace_block`。構造置換は完全な現在ブロックを読んでから使うfallbackです。 |
| `edit_problem` | `edit.action:"create"` / `"update"` を `create_problem_content` / `update_problem_content` へ振り分けます。 |
| `organize_blocks` | `edit.action:"move"` / `"delete"` を `move_blocks` / `delete_blocks` へ振り分けます。 |

`fileId` / `runId` / `expectedRevision` / `writeMode` と、対応する操作の `sourceReferences` は最上位です。操作別の入力は `edit` 内へ入れます。`insert_content` は `targetId` / `selectedId` / `area` を最上位、本文を `content` 内へ入れます。操作の種類によって必要な引数が異なるため、`edit` / `content` は判別可能なunionとして公開し、混在した引数や必須項目の不足を実行前に拒否します。

```json
{
  "fileId": "file_1",
  "runId": "run_1",
  "expectedRevision": 3,
  "edit": {
    "action": "patch",
    "operations": [
      {
        "op": "replace_text",
        "target": { "type": "text", "blockId": "p_1", "text": "変更前" },
        "replacement": "変更後"
      }
    ]
  }
}
```

この入力例は `edit_text` 用です。IDとrevisionは実行時に `get_edit_context` などで取得します。Markdownは段落・見出し・入れ子リスト・fenced code・太字・斜体・`$...$` / `$$...$$` 数式に対応し、通常のドル記号は `\$` と書きます。表・リンク・画像・blockquote・inline codeの構造変換は行いません。ホワイトボードでは内部実装と同じ制約が適用されます。

4ツールは内部実装の検証、対象の鮮度確認、run/roomへの帰属、1件の作業案への蓄積、dryRun、検証・previewをそのまま通します。本文を直接保存する経路はありません。プロンプト・ツール説明・サーバーのinstructionsはこの4ツールの名前で書き、ユーザーの指示・選択テキスト・添付リソースは書き換えません。古い会話・スキルの呼び出し例より現在の `inputSchema` を優先する旨は、再開turnでも通知します。

### Claudeの実行許可

Claudeの `--allowedTools` は `mcp__sigma-studio-local__*` で、sigma-studio-local のツールをすべて許可します (Claude Code の許可ルールは、サーバー名の後の `*` でそのサーバーの全ツールに一致します)。指示文の語・選択中の対象・選んだスキルから使うツールを推定して許可を絞ることはしません。Codex・Antigravityにもツールの絞り込みはありません。Claudeでは Skill・Read を許可し、Bash・Write・Edit は常に不許可です。WebSearch・WebFetch は、Web検索の設定がオンのturnだけ許可します。サブエージェントを起動する Agent (旧名 Task) は、サブエージェントの設定がオンのturnだけ許可します ([サブエージェント](#サブエージェント))。`sigma-doc-mcp-app-tools.test.ts` は、実際の `tools/list` が内部実装の名前を公開しないことを確かめます。

### サブエージェント

AI設定の「サブエージェントを使う」(`aiSubagents`。既定はオン・入れ子なし・同時3つ) で、AIが調査・下書き・検証を別のエージェントに分担させます。設定は全体のスイッチ、入れ子の深さ (1〜5。1は入れ子なし)、同時に動かす数 (1〜10)、AIごとのスイッチです。AIごとのスイッチは、内蔵AI (SIGMA AI) だけ既定でオフです (モデルの利用料が利用者の枠ではなく中継の負担になるため)。値の範囲と既定値は `apps/desktop/src/lib/ai/subagent-settings.ts`、保存は `electron/desktop-settings.ts`、実行ごとの解決は `resolveAiSubagentPolicy` が持ちます (設定は実行のたびに読み直します)。

サブエージェントも同じMCPサーバーを通るので、教材を直接書き換える経路は増えません。作った編集は親と同じ実行の承認待ちの提案になります。毎ターンのプロンプトの「サブエージェントの方針」(`buildMcpSubagentPrompt`、文は `prompt.ts` の `subagentsEnabled`) が、上限、引き継ぎに `fileId`・`runId`・対象IDを書くこと、同じブロックや図形を複数に同時に編集させないこと、結果を待って自分で確かめることを伝えます。

AIごとに、設定を強制できる範囲が違います (`AI_SUBAGENT_ENFORCEMENT`)。2026-11-27 に実機で確かめました (Claude Code 2.1.332、Codex CLI 0.171.0、Antigravity CLI 1.5.18、DeepSeek Harness 0.2.1-rc.5)。

| AI | オン・オフ | 入れ子の深さ | 同時に動かす数 |
| --- | --- | --- | --- |
| Claude | `--allowedTools` に `Agent Task` を足し、`--disallowedTools` から `Task` を外す。オフでは `Task` の不許可で Agent ツールが外れる | `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH` (1 でサブエージェントから Agent ツールが外れる) | `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` |
| ChatGPT (Codex) | `config.toml` の `[agents] enabled` (false で協調ツールが外れる)。保険として `subAgentActivity`・`collabAgentToolCall` の item を拒否する | `[agents] max_depth` を書くが、読むのは従来方式だけ (現行方式は無視する)。アプリは `subAgentActivity` の `agentPath` の深さを数え、上限を超えた子スレッドを `turn/interrupt` で止める。プロンプトでも伝える | `[agents] max_concurrent_threads_per_session` |
| Antigravity | CLIに設定が無く、権限ルールの `deny` (`invoke_subagent(*)` など) でも止まらない。プロンプトで「呼ばない」と伝えるだけ | CLIの固定上限 (10段) の中で、プロンプトで伝えるだけ | プロンプトで伝えるだけ |
| 内蔵AI (SIGMA AI) | オンのときだけ dsh の構成にサブエージェントの部品 (`dsh-subagent`・`dsh-subagent-spawn-in-process`・`dsh-tool-subagent`) を足す。オフでは `subagent` ツールが無い | `dsh-tool-subagent` の `maxDepth` (超えた起動は `subagent depth N exceeds maxDepth M` のエラーになる) | `dsh-subagent` の `maxActiveSubagents` (超えた起動は `subagent limit reached` のエラーになる) |

- **Claude**: サブエージェントは親の許可ルールとMCPサーバーを引き継ぐので、Bash・Write・Edit はその中でも使えません。`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` も付け、サブエージェントをturnの中で最後まで待たせます (アプリは `result` を受け取るとプロセスを終わらせるため、裏で動かすと作業の途中で止まります)。stream-json では、起動が `Agent` の `tool_use` (`description`・`subagent_type`・`prompt`)、中の出来事が `parent_tool_use_id` 付きのメッセージで届きます。中のツール呼び出しは進行表示と編集案の数え上げに使い、本文はメインの応答に混ぜません。
- **Codex**: 子スレッドの通知は同じ接続に子の `threadId`・`turnId` で届きます。`CodexAppServerClient` は `subAgentActivity` の `agentThreadId` から子スレッドと親の実行を対応付け、子のMCPツール呼び出しを親の実行へ取り次ぎ (編集案の数え上げ)、子が禁止された操作 (`fileChange`、オフのときのWeb検索) を試みたらその子スレッドだけを止めます。子スレッドは自分のMCPサーバーを起動するので、実行の区別は引数の `runId` が頼りです。`config.toml` は常駐 app-server の起動時にしか読まれないため、設定を変えると誰も実行していないときに再起動します (実行中なら次の実行の前)。Codex は `[agents]` の知らないキーを設定エラーとして扱い、スレッドを開始できなくなります (`failed to load configuration ... expected struct AgentRoleToml`)。このキーを持たない古いCLIでは、クライアントが `[agents]` を外して一度だけやり直し、以後そのCLIにはテーブルを書きません (`requestWithAgentsConfigFallback`)。そのときのオン・オフは item の拒否、上限はプロンプトと `agentPath` の深さの確認だけになります。
- **Antigravity**: サブエージェント (`invoke_subagent`) は設定に関係なく既定で使えます。起動は stream-json の `step_type:"subagent"` (`subagent_info.subagents[]` に `type_name`・`role`) で届き、進行表示に出します。このステップの `DONE` は起動し終えたことだけを表し、作業はその後も続くので、行は完了にしません。サブエージェントは会話を引き継がないため、親が指示に書いた `runId` を付けて教材ツールを呼びます (実機で、提案がその実行に帰属することを確認)。

- **内蔵AI (dsh)**: `subagent` ツールは子のセッション ID をすぐ返し、子は裏で動きます。子が終わると親の受信箱に完了の知らせが入り、親がもう 1 ターン動いて仕上げます。SDK の `session.run` は親が最初に idle になった時点で終わるので、橋渡し (`dsh-runtime/bridge.mjs` の `runUntilTreeSettles`) が SDK の低レベルの購読 (`subscribeSessionTree`) でセッションの木を見届けます。終わりと決めるのは、親が idle・起動した子がすべて終了・どのセッションにも未読の受信箱が無い、がそろい、その後 1.5 秒何も届かなかったときです (子の終了から親が動き出すまでに、全員が idle に見える短い間があるため)。サブエージェントを使わない実行は、これまでどおり親が idle になった時点で終わります。子は親と同じ道具 (教材のMCPツールと `skill`) を持ち、会話は引き継ぎません。子のツール呼び出しは進行表示と編集案の数え上げに使い、子を起動したツールの結果は、その子が終わった時点で流します。実アプリでの確認は `tests/electron/sigma-ai.spec.ts` (偽の中継の台本で、本物の dsh とMCPサーバーを動かす)、判定の単体テストは `electron/dsh-bridge-session-tree.test.ts` です。

進行表示では、どのAIでも「サブエージェント: <役割>」の行 (`itemType:"subagent"`) になります。

### 構造式のツール

手元の教材と共有教材で構造式・電子式を扱えます。共有教材の挿入・更新には編集権限が必要です。ほかの図と同じ提案・承認の手順を使います。

- `search_chemical_structures` は名前、別名、分子式を `query` に指定して候補を探します。
- `insert_chemical_structure` は `targetId` に固定して図を挿入します。複数候補のときは確認後に `templateId` を指定してください。
- `get_chemical_structure` は `shapeId` で図の位置、寸法、`spec` を読みます。同じ `runId` の未承認案も参照できます。
- `update_chemical_structure` は `shapeId` と位置を維持し、図をひな形または指定した構造に更新します。

書き込みには `fileId` と直前に読んだ `expectedRevision` を渡します。同じ案を続けて直すときは同じ `runId` を使います。辞書にない分子の `spec` と `formula`、電荷、電子、ラジカルの指定は [CLI の構造式の例](sigma-cli.md#構造式を探して入れる) と共通です。

## 公式スキル

アプリは、AIが作業の種類ごとに参照する公式スキルを同梱します。定義は `apps/desktop/electron/official-skill-definitions.ts`、本文は `apps/desktop/electron/official-skills/<name>/SKILL.md` です。プロバイダには必要なときだけ参照させ、本文を毎ターン一括で渡しません。ユーザーが編集した公式スキルはアプリ更新で上書きしません。

公式スキルの本文編集は `insert_content` / `edit_text` / `edit_problem` / `organize_blocks` の名前で書きます。内部実装の名前 (`insert_body_content` など) は公開されないので書きません。`electron/official-skills.test.ts` が、定義とディレクトリの1対1、frontmatterと定義の一致、ツール名の実在、SVG・JSON例の検証、本文の長さ上限(`SKILL_CONTENT_MAX_LENGTH`)を確かめます。

| id | 用途 |
| --- | --- |
| `official-svg-figure` | 図・図解・模式図・イラスト・挿絵をSVG1枚として入れる(`insert_svg_image`)。図が必要なら最初に使う。変換できる形と最小サイズ、画像のまま残す判断、`convert_svg_image` での分解、変換後の直し方も持つ |
| `official-image-material` | 画像・PDF・手書きラフを、編集できる教材へ再構成する。部品ごとに動かしたい図はSVGで描いてから `convert_svg_image` で分解する |
| `official-graph` / `official-graph3d` | 関数グラフ・座標平面(`insert_graph`)と、立体・回転体・断面(`insert_graph3d`) |
| `official-problem` | 問題・解答・解説・ヒントの作成と更新(`edit_problem`) |
| `official-hs-math-answers` | 高校数学の解答・答案(範囲・記号・論理の作法と、SIGMAでの書き方・点検)。公開スキルの写しにSIGMA用の差分を当てて作る(下) |
| `official-body` | 本文・数式・囲み枠・書式(`insert_content` / `edit_text` / `organize_blocks`) |
| `official-table` | 表と増減表(`insert_table` / `update_table`) |
| `official-page-layout` | 用紙・余白・段組み・改ページ |
| `official-proofreading` | 書式と数式を保った最小差分の校正 |
| `official-shape` | 個別に動かす図形、図の上に重ねる数式ラベル、既存図形の修正 |
| `official-material-library` | 保存済み素材・過去教材・公開問題の検索と再利用 |
| `official-document-management` | 教材・フォルダの作成と整理 |

### 公開スキルから作る公式スキル

`sigma-hs-math-answers` は、公開リポジトリ [Atsu-Taiyo/high-school-skills](https://github.com/Atsu-Taiyo/high-school-skills) (MIT) の `high-school-math-answers` を正本とし、SIGMA用の差分だけを持ちます。写し・差分・取り込みの手順は `apps/desktop/electron/official-skills-upstream/README.md` です。同梱の SKILL.md を直したら `node scripts/sync-upstream-skills.mjs write-patch`、公開版を更新したら `node scripts/sync-upstream-skills.mjs update` を使います。CI (`pnpm run test:scripts`) は、写しが記録したコミットのものと一致し、差分が当たって同梱の SKILL.md になることをネットワークなしで確かめます。

### AIへの指示 (agent.md) の初期文

設定の「AIへの指示」(`data/ai-agent-config/instructions/global.md`。各AIへは `AGENTS.md` / `CLAUDE.md` として渡る) は、**新規インストールでだけ**運用ルール(進め方・教材の書き方・報告)の初期文で始まります。文は `desktop.resource.defaultGlobalInstructions` (ja/en) が持ち、作成時の表示言語で保存されます。既存のファイルは、空でも上書きしません。基盤ルール(SigmaDocが正本、編集は提案経由、日本語の扱いなど)は組み込みプロンプトが毎回渡すので、初期文には複製しません。初期文が入ると毎ターンのプロンプトにも載るため、短く保ちます。

## AIへの指示の置き場所

同じ規則をプロンプト・server instructions・ツール説明に重ねて書くと、同じturnでモデルが何度も読むことになります。規則ごとに置き場所を1つに決めます。

| 置き場所 | 書くもの | 3つのホストへの届き方 |
|---|---|---|
| 毎ターンの厳守事項 (`prompt.ts` の `editTurnHardRules` と `officialSkillGuide`、本文ツールの案内 `bodyToolGuide`) | 再開turnでも外せない短い規則: expectedRevisionと競合の扱い、writeMode、`data.changeSummary` / `data.verification.validation` の確認、図はSVGが既定、選択ブロックは編集境界ではない、本文の4ツールと `edit:{action}` | Claude・Codex・Antigravity とも毎ターンのプロンプト |
| MCP編集方針 (`buildMcpEditInvariantGuidanceSection`) | ツールをまたぐ方針: 教材のデザインの指針「よい紙面」(`dictionaries/{ja,en}/material-design.ts`。CLI の手引き `cli/skill/SKILL.md` も同じ本文を読み込むので、写しを作らない。公式スキルは節の名前で指す)、読み取りの順、編集の経路、表・グラフ・図形はoverlayで作り直さず部分更新、insert系の `targetId` (`END_OF_DOCUMENT` / ホワイトボードは `CANVAS`)、図・イラストの使い分け (`svgImageGuidance`)、visual edit session、素材、画像からの再構成、ライブラリ参照、AI設定の変更 | Claude と Antigravity は会話の最初のプロンプト、Codex はスレッド開始時の developerInstructions |
| 各ツールの description と inputSchema | そのツールだけの使い方: SVGの制約・描き方・確認 (`insert_svg_image`)、`kind:"text"` の寸法や標準kind (`insert_shape`)、`cellPatches` (`update_table`)、部分更新とpreviewでの確認 (`update_page_layout`) など | 3ホストとも、モデルがそのツールを調べたときだけ (最初のプロンプトにはツール名の一覧だけが載る) |
| server instructions (`SIGMA_DOC_MCP_SERVER_INSTRUCTIONS`) | サーバーの素性だけ (SigmaDoc JSONが正本、書き込みは承認待ちの提案)。作業方針は書かない | 下のとおりホストごとに違う |
| 紙面の再現の手順 (`prompt.ts` の `mcp.pageReproduction`) | 添付したページの再現を頼まれた依頼 (`lib/ai/page-reproduction.ts`) にだけ付ける: 「よい紙面」より元の組み方を優先、用紙と段を先に合わせる、`compareWith` で差が無くなるまで直す。枠・吹き出しの作り方は公式スキル `official-image-material` の「紙面ごと再現する」 | 4つのAIとも、その依頼のターンだけ |
| 権限「読み取りのみ」の一文 (`prompt.ts` の `readOnlyMode`) | AIの権限が「読み取りのみ」の実行にだけ、利用者の指示の直前へ付ける: 編集ツールは断られるので呼ばず、読み取りツールで確かめて返答で答える。断るのは MCP サーバーで、この一文は試行を省くためのもの | 4つのAIとも、その権限の間の毎ターン |
| 内蔵AIの道具の案内 (`prompt.ts` の `sigmaSkillTool`) | 内蔵AI (SIGMA AI) だけに毎ターン付ける短い節: シェル・ファイル・Web検索の道具は無い、スキルは `skill` ツールで読む、ツールを呼ばずに完了を報告しない。構成は [docs/sigma-ai.md](sigma-ai.md) | 内蔵AIだけ |
| 公式スキル | 作業の種類ごとの詳しい手順 (図の作り方は `official-svg-figure`) | プロバイダが必要なときだけ |

server instructions の届き方は、2026-10-13 に固有の合言葉を入れた検証用MCPサーバーと実際の Sigma Studio MCP で確かめました (Claude Code 2.1.296、Codex CLI 0.154.0 とアプリの実行記録 0.156.1、Antigravity CLI 1.3.4)。

- Claude Code (`--print`): APIへ送られた要求を見ると、最初のユーザーメッセージに「# MCP Server Instructions」として入り、先頭約4,000字で切られます (`… [truncated]`)。MCPツールは tool search で遅延読み込みされ、最初は名前の一覧だけが載り、説明とスキーマはモデルが `ToolSearch` で読み込んだときに届きます (アプリからの実行でも `ToolSearch` → `get_edit_context` → `insert_svg_image` の順でした)。APIの宛先を変えると tool search が既定で切れて68本すべてが毎回送られるため、要求を記録する中継では `ENABLE_TOOL_SEARCH=auto` を付けてアプリと同じ条件にしました。
- Codex (app-server / exec): MCPのツールは code mode の `exec` から呼ぶ入れ子ツールで、説明は最初のプロンプトに入りません。モデルが `ALL_TOOLS` などでツールを調べると、**各ツールの説明の前に server instructions 全文が付いて**返ります。調べたツールの数だけ繰り返し読むことになります。
- Antigravity (`agy --print`): プロンプトにはサーバー名とツール名だけが載り、server instructions は `~/.gemini/antigravity-cli/mcp/<server>/instructions.md`、ツール定義は同じ場所の `<tool>.json` に書き出されます。モデルが読みに行ったときだけ届きます。

このため、3つのホストに確実に届くのはアプリのプロンプトだけです。ツールをまたぐ方針はプロンプトに、ツール固有の使い方はツールの説明に置き、server instructions は最小限にします。Codex のプロンプトには SigmaDoc の文脈節 (`buildSigmaDocContextPrompt`) が入らないので、正本の一文だけは server instructions に残しています。`src/lib/ai/mcp-edit-prompt.test.ts` は各規則が初回のプロンプトに1回だけ出ることを、`mcp/sigma-doc-mcp-guidance-placement.test.ts` は server instructions の短さとツール説明への移動を確かめます。

内蔵AI (SIGMA AI) は事情が違い、dsh が公開中のツールの定義を毎ステップ全部送ります。そのため内蔵AIにだけ、使う機会の少ないツールを `load_tools` で求められてから公開します ([sigma-ai.md](sigma-ai.md) の「ツールの定義を必要なときだけ送る」)。プロンプトとツールの説明に同じ規則を書くと、内蔵AIは毎ステップ両方を読むので、規則は上の置き場所の1か所だけに書きます。ChatGPT だけに要る案内 (previewFile を view_image で開くなど) はツールの説明に書かず、Codex の毎ターンのプロンプト (`chatgptVisualPreview`) か、ツール結果の message に置きます。`mcp/sigma-doc-mcp-guidance-placement.test.ts` がこれを確かめます。

1か所にまとめるときも、次の3つは削りません。同じテストが確かめます。

- 挿入ツールと更新ツール (`insert_shape` と `update_shape` など) が同じ名前の引数を持つときは、両方に説明を書き、座標の基準 (ページ左上基準の絶対座標か、本文の左上を原点とするか) をそろえる。式の書き方・座標系・角度の単位のような約束ごとも、挿入ツールだけに書かない。Claude と Codex は使うツールの説明だけを読むので、既存の図を直すときは更新ツールの説明しか届かない。x/y がどの点かは図形の種類で違う (四角形などは左上、`insert_shape` で作った線は先頭点、矢印は始点) ので、テストは実際に `insert_shape`・`update_shape` を適用し、説明の言う点が x/y に来ることを測る。
- プロンプトとツールの説明の呼び出し例には必須の引数を含める。プロンプトでは、値を書かないキー (`fileId` など) を文脈から補う値として使い、ツールの説明では `"..."` を教材ID・ワークスペースIDの代わりに使う。テストは例が指す対象を持つ文書を用意し、例を実際のツールへ dry run で渡して `ok: true` になることを確かめる。
- 利用者の編集を作り直す・失わせるツールは、そのことを説明に書く (`update_graph` はラベルを作り直すので手で動かした位置が戻る、`update_table` は cells を渡すとセルごとの書式が置き換わる、など)。

SVGは、AIが教材へ入れられる絵の既定の形式です。部品ごとに編集したい図もSVGで描き、`convert_svg_image` (画面の「図形に変換」と同じ変換器) で分解します (AIが `insert_shape` で部品を作り直さない)。既定 (迷ったらSVG、部品ごとの編集もSVG→`convert_svg_image`) は毎ターンの厳守事項、`insert_graph` / `insert_graph3d` / `insert_table` / `insert_shape` との使い分けは `svgImageGuidance`、SVGの書き方・分解されやすい書き方の要点・確認は `insert_svg_image` の説明、作り方と変換しやすい書き方の詳細 (円弧はQ曲線で近似する等) は `official-svg-figure` が持ちます。変換器 (`apps/desktop/src/lib/svg-to-sigma.ts`・`features/drawing/svg-to-shapes.ts`・`svg-markers.ts`・`svg-path.ts`) の対応範囲を変えたら、スキルの書き方もそろえます (`electron/official-skills.test.ts` が、スキルの例が残らず分解されることと、スキルが「分解されない」と書く形が実際に残ることを確かめます)。

## AI向けの選択・入力例

次の例の `fileId` / `targetId` / `expectedRevision` / `runId` はプレースホルダです。実行時は読み取りツールの返値に置き換えます。`writeMode` は通常省略し、pending proposalを作成します。

本文とインライン数式を教材末尾へ追加する例 (`insert_content`。Markdownなら `content:{format:"markdown",markdown:"式 $x^2+1$ を考える。"}` でも同じ段落になります):

```json
{
  "fileId": "file_...",
  "targetId": "END_OF_DOCUMENT",
  "content": {
    "format": "blocks",
    "blocks": [
      {
        "type": "paragraph",
        "id": "ai_body_1",
        "runs": [
          "式 ",
          { "type": "math", "id": "ai_math_1", "tex": "x^2+1" },
          " を考える。"
        ]
      }
    ]
  },
  "expectedRevision": 3,
  "runId": "run_..."
}
```

問題を新規作成する例 (`edit_problem`):

```json
{
  "fileId": "file_...",
  "expectedRevision": 3,
  "runId": "run_...",
  "edit": {
    "action": "create",
    "targetId": "p_1",
    "prompt": [
      {
        "id": "ai_prompt_1",
        "runs": [
          "方程式 ",
          { "type": "math", "id": "ai_prompt_math_1", "tex": "x^2-4=0" },
          " を解け。"
        ]
      }
    ],
    "answerTex": "x=\\pm2",
    "solution": [{ "id": "ai_solution_1", "text": "因数分解する。" }]
  }
}
```

配置済みの問題で、問題文を含めた高さを最低 35 mm にし、枠を付け、開始番号を 3 にする例です。問題文や解答は再送しません。内側余白は各領域で4辺をまとめて指定します（px）。`numbering.value:null` は本文順の自動採番に戻します。

```json
{
  "fileId": "file_...",
  "expectedRevision": 4,
  "runId": "run_...",
  "edit": {
    "action": "update",
    "targetId": "problem_1",
    "areaLayout": { "prompt": { "minHeightMm": 35, "paddingPx": { "top": 8, "right": 12, "bottom": 8, "left": 12 } } },
    "frame": { "enabled": true },
    "numbering": { "value": 3 }
  }
}
```

本文・見出しの文章変更は`edit_text`の`edit.action:"patch"`で`replace_text`を使って差分だけを送り、既存書式を継承します。内容を変えず選択範囲の書式だけを変更する場合は同じ`patch`の`format_inline`を使います。`edit.action:"update"`は段落内run構造全体を意図的に再構成する場合、問題内の各領域は`edit_problem`の`edit.action:"update"`を使います。`edit.action:"replace_structure"`は部分patchではありません。他の操作で表せない構造変更に限り、先に`get_block`で完全な現在値を読み、`id` / `type`と変更しないfieldを保った置き換え後ブロック全体を`block`へ渡します。

選択ブロックは編集位置の手掛かりであり、編集範囲の上限ではありません。意味やレイアウト上必要なら、同じrun/room内で `edit_text` / `edit_problem` の `update` と `insert_content` / `organize_blocks` を組み合わせ、1件の作業案としてブロックを分割・追加・削除・移動します。独立した説明文を配置目的だけで数式の `\text{...}` や `aligned` の1行に残さず、説明paragraphへ分離します。たとえば数式中の「よって，両辺を…」を左端へ出す場合は、元の数式paragraphを前半だけに更新し、その直後へ `align:"left"` の説明paragraphと後半の数式paragraphを順に挿入します。

すでにある参照 (別の教材へのリンク) は、黙って外しません。書き換えでは、前の文と新しい文の、**先頭から同じ所と末尾から同じ所だけ**を、残った文字と見ます。間に同じ語があっても、残ったとは見ません。先頭から同じ所と末尾から同じ所が重なるとき (「ああ」を「あ」にしたときなど) は、重なる文字のどれが残ったか決められないので、残った文字に数えません。

| 前の文字 | 参照 | 太字・色・波線・字間などの書式 |
| --- | --- | --- |
| 残った文字 | 書かなければそのまま。別の値か `null` を書けば、そのとおりにする | 書かなければそのまま。別の値か `null` (`marks` は `[]`) を書けば、そのとおりにする |
| 間の文字 (決められない所も含む) | 新しい文字の `runs` に `reference` を書いていなければ、その文字を示して止まる | 止まらない。返事の `message` と `formattingNote` に「消えた書式: 太字の「…」。」と出す |
| ブロックや図形ごと消した文字 (`organize_blocks` の `delete`、`delete_shapes`) | 止まらない。返事に「消えた参照: 「…」。」と出す | 止まらない。同じように返事に出す |

- `reference` を書いたと見るのは、間にあった参照と同じ相手への参照が、新しい文字に同じ数だけあるときと、間の新しい文字のすべてに `reference` (値か `null`) があるときです。同じ相手への参照が別の文字に移ったときは、返事に「リンクを付け替えました: 「鉄則」→「ヒント」。」と出します。足した参照が、消えた参照を隠さないようにするためです。同じ文字に付いたままなら出しません。数式の前と後ろに付いた参照は、相手が同じでも2つと数えます。
- 間に書いた新しい文字は、間の前の文字のすべてにそろっている書式を引き継ぎます。参照は引き継ぎません。何も消さずに書き足した文字は、両隣にそろっている書式と参照を引き継ぎます。段落の先頭と末尾では、段落のすべてにそろっている書式だけを引き継ぎます。
- `replace_text` では、指定した範囲の外は必ず残ります。ほかの書き換えは、問題の解答、囲みのタイトル、表のセルなど、項目ごとに前の文と比べます。
- 止まったときは、示された文字に `reference` を書く、`replace_text` で範囲を絞る、外してよいなら `discardFormatting:true` を付ける、のどれかで送り直します。`discardFormatting:true` では、書いたとおりに保存し、外れたものは示しません。止まったとき、教材は変わりません。
- 数式には参照を付けられず、付けようとすると断ります。指定どおりにしても変わるところが無い編集は、できたとは返さず `ok:false` で返します。

本文とoverlayの操作対象は分けます。

- 本文・見出し: `get_block` / `edit_text` / `organize_blocks`
- problem: `get_block` / `edit_problem` / `edit_text` (`replace_structure`) / `organize_blocks`
- 表・グラフ・図形: `get_document_outline` の `overlayShapes` / `edit_text` の `patch`（text/callout内の書式）/ `update_table` / `update_graph` / `update_graph3d` / `update_shape` / `align_shapes` / `delete_shapes`

書き込み後は `data.proposalCreated` だけで完了判定せず、`data.changeSummary` と `data.verification.validation` / `data.verification.preview` を確認します。`data.proposalCreated: true` は承認待ちであり、教材本体への反映済みを意味しません。

## 添付PDFの渡し方

送る直前に、メインプロセス (`electron/ai-edit-pdf-attachments.ts`) がPDFの渡し方を決めます。道具の往復を待たずに、AIが最初の応答から中身を読めるようにするためです。

| AI | 依頼に付けるもの | 続き |
| --- | --- | --- |
| Claude | PDFそのもの (document content)。先に開けるかだけ確かめる | 付いている文書を読む |
| Codex | 最初の4ページの文字 (プロンプト) と画像 (`localImage`) | `get_attached_media` |
| SIGMA AI | 最初の4ページの文字と画像 (image content) | `get_attached_media` |
| Antigravity | 最初の4ページの文字と、作業フォルダのページ画像の場所（`@`参照だけでは画像が見えないので、`read_file`で開くよう伝える。agy で2026-12-20に確認） | `get_attached_media` |

- 変換は`pdf-reader-process.ts`を別プロセスで動かします。1つのPDFにつき60秒で止め、落ちてもアプリは残ります。パスワード付き・壊れている・大きすぎる (90MB超)・時間切れは、AIへ送る前に直し方の分かる文で止めます。変換中はチャットの進行に出て、停止で取り消せます。
- PDFは`data/ai-chat-attachments/<会話>/`に保存し、実行コンテキストのJSONには`filePath`と渡し方 (`pdf.delivery`) だけを書きます。大きなPDFのbase64を、メインプロセスが実行の間ずっと持たないためです。会話を消すと一緒に消え、もう無い会話の分は次の起動時に消えます。
- 会話の続きでは、同じ会話 (`agentThreadId`) に渡し済みのPDFを付け直しません (中身のsha256で見分けます)。前に添付したPDFは、続きの依頼でも`get_attached_media`で読めます。
- どのページが付いていて、続きをどう読むかは、プロンプトの`turn.pdf` (`lib/ai/mcp-edit-prompt.ts`の`formatPdfHint`) だけが伝えます。

### 紙面を再現する依頼

「再現して」「同じレイアウトで」のように添付のページを写す依頼では、画像だけを渡すと、AIが用紙・段・枠の大きさを見た目から推し量ることになります。そこで、ページを描いた画素から寸法を測って渡します。

- 測るのは`lib/pdf-import/page-geometry.ts`です。用紙・余白・段と段の線・柱とページ番号・本文の文字の大きさ・枠・吹き出し・線を、`update_page_layout` / `update_column_layout` / `insert_shape`の引数と同じ名前と単位で返します。PDFの描画命令ではなく画素を読むので、スキャンしたPDFでも使えます。
- 依頼の文面が再現を求めているとき (`asksToReproducePage`) だけ、最初の4ページの寸法をプロンプトへ載せます。続きのページと、当たらなかった依頼は`get_attached_media`の`pdf.pages[].geometry`で読めます。
- 文を囲む枠は、`boxBlock`として返します (`marginPx`は枠の外の空き、`paddingPx`は内側の余白)。本文の上に`insert_shape`の四角形を重ねると、行の送りが少しずれただけで線が文字を貫くためです。四角形になるのは、中が空の枠と、横に別の文が並ぶ枠だけです。
- 見比べは`render_page`の`compareWith`です。線が文字に重なっている枠は`crossedFrames`に出ます。描いた紙面も同じ手順で測り、違いを`lib/pdf-import/page-geometry-diff.ts`で出します。

### 添付したPDFを画面で見る

チャットの入力欄の札と、送った発言のPDF名を押すと、アプリの中で開きます (`features/ai-edit/view/AiPdfPreviewDialog.tsx`)。rendererへPDFの場所は渡さず、`ai-edit:pdf-preview-open` / `-page` / `-open-externally` / `-close` で1ページずつ画像を受け取ります (`electron/ai-edit-pdf-preview.ts`)。描画はAIの添付と同じ`pdf-reader-process.ts`です。送る前のPDFは`data/ai-pdf-previews/`に置いて閉じると消し、送った後は`data/ai-chat-attachments/`の控えを読みます。「別のアプリで開く」は写しを渡すので、控えは書き換わりません。

## Antigravity CLI の非対話実行

- アプリは専用の `agy` を使用します。macOS の標準配置は `~/.local/bin/agy`、Windows は `%LOCALAPPDATA%\agy\bin\agy.exe` です。設定画面で選択した実行ファイルについても、ヘッドレス入出力とセッション設定の対応を `--help` で確認します。[CLIリファレンス](https://antigravity.google/docs/cli/reference)
- 編集は1ターンにつき1プロセスです。`--input-format stream-json --output-format stream-json` で起動し、本文を1件の `user` イベントとして標準入力に書き、入力を閉じます。`step_update` から応答とツールの進行を、`result` から本文・エラー・次の `--conversation` に使う会話IDを取得します。CLIの診断ログや会話履歴の書式には依存しません。[ヘッドレスモード](https://antigravity.google/docs/cli/headless/)
- ログインはターミナルで `agy` を起動して行います。アプリは `agy models` で利用状態を確認し、そのアカウントのモデルIDと表示名を使います。「自動」はCLIに選択を任せます。認証はCLIが管理します。[認証](https://antigravity.google/docs/install?tab=cli)
- 編集用MCPはアプリ管理の作業ディレクトリ内の `.agents/mcp_config.json` に `sigma-studio-workspace` として登録します。実機の1.5.12では、グローバルとワークスペースで同じサーバー名を使うと、古いグローバル登録にツール呼び出しが届きました。共有設定 `~/.gemini/config/mcp_config.json` とツール定義キャッシュ `~/.gemini/antigravity-cli/mcp/` はアプリから書き換えません。[MCPの設定とキャッシュ](https://antigravity.google/docs/mcp?tab=cli)
- 非対話編集に必要な `mcp(sigma-studio-workspace/*)` と `read_file(<userDataDir>/data/ai-run-context)` は、そのプロセスの `--settings` に渡します。CLI設定 `~/.gemini/antigravity-cli/settings.json` の既存の許可・確認・拒否ルールを引き継ぎ、旧サーバーへの確認・拒否指定は新しい名前にも適用します。編集セッション内では旧サーバーへの呼び出しを拒否します。[設定](https://antigravity.google/docs/settings?tab=cli)・[権限](https://antigravity.google/docs/permissions?tab=cli)
- 組み込みツールとサブエージェントの起動 (`step_type:"subagent"`) はCLIの `step_update`、SIGMAの教材ツールはMCPサーバーが記録するrun別の `*.tool-activity.jsonl` から進捗を表示します。サブエージェントの有効・上限の扱いは[サブエージェント](#サブエージェント)を参照してください。後者からは `call_mcp_tool` の内側で実行した教材ツールの名前と完了を取得できます。
- `@ファイル参照` で渡した画像はprintモードのモデルに届きません(実機確認)。MCPツールの結果として返されるimage content(`get_attached_media`)は届くため、添付画像は必ず `get_attached_media` 経由で渡します(プロンプトの誘導は `apps/desktop/electron/gemini-edit.ts` の `formatAttachmentInstruction` / `apps/desktop/src/lib/ai/mcp-edit-prompt.ts` を参照)。

## 編集ルール

SigmaDoc JSON が正本です。MCPツールは Tiptap JSON、HTML、LaTeX全文、overlay canvas の編集途中状態を正本として扱いません。

図形、画像、表、グラフの問題エリア所属は、shape専用fieldではなく `anchor.blockId` から導出します。`insert_shape` / `insert_table` / `insert_graph` / `insert_graph3d` の `area` は、対象problem内の実rich blockへ `block` anchorを張るための補助指定です。空の `lead` / `hints` / `solution` へ挿入する場合は、ツール側で空paragraphを作ってからそのIDへanchorします。

表(`tableShape`)・2Dグラフ(`graph2dShape`)・3Dグラフ(`graph3dShape`)・通常の図形は、いずれも本文ブロック(SigmaBlock)ではなくoverlay図形です。IDは `get_document_outline` の `overlayShapes` から確認し、表は `update_table`、2Dグラフは `update_graph`、3Dグラフは `update_graph3d`、通常図形は `update_shape`、整列は `align_shapes`、削除は `delete_shapes` を使ってください。誤って `organize_blocks` の `delete` に図形/表/グラフのIDを渡した場合、またはその逆(`delete_shapes` に本文ブロックのIDを渡した場合)は、正しいツールを案内するエラーメッセージが返ります。

図・図解・模式図・イラスト・挿絵は`insert_svg_image`でSVG1枚として提案し、`verification.preview`を見て`update_svg_image`で直します。部品ごとの個別編集を求められた図もSVGで描き、previewで確かめてから`convert_svg_image`で線・図形・文字・数式に分解する提案にします (見た目は元のSVGのまま。変換後の部品は`update_shape`で直します)。図や本文に重ねる文字注記・強調・吹き出しは`insert_shape`で編集可能なネイティブ図形として提案し、細かな位置・サイズはユーザーがクライアントで仕上げます。部品単位での忠実な再現、またはユーザーが見た目の一致と個別編集を明示した場合だけvisual edit sessionを使います。その場合は`begin_visual_edit_session` → `visual_insert_shape` → `render_visual_edit_session` → `preview.previewFile`を`view_image`で開く → `inspect_visual_edit_session` → `review_visual_edit_session`(`previewCode`に画像右上の5文字コードを渡す)を必要なだけ繰り返し、最後に`propose_visual_edit_session`を呼びます。円・楕円・円弧は標準kindで作り、多数点の折れ線で近似しません。

### 視覚レビューの強制継続と状態ファイル

デスクトップのAI編集runは、各turnの完了後に、同じrunIdのvisual edit sessionが視覚レビュー合格・提案化または破棄まで到達したかを確認します。未完了セッションが残っている場合、同じ会話(thread/session)へ継続指示を送り、新しいセッションを作らずに同じ`sessionId`のまま `render_visual_edit_session` → preview画像の実見 → `inspect_visual_edit_session` / `review_visual_edit_session` → 必要な修正 → `propose_visual_edit_session` のループを最大3回まで続けます。ChatGPTでは`previewFile`を`view_image`で開くように指示されます。3回継続しても未完了なら、AI編集結果に「図形の視覚レビューが合格しないまま終了しました。図形提案は作成されていません。」という警告を付けます。ユーザーがキャンセルした場合は継続せず、通常のキャンセル結果を返します。

MCPサーバーは、run-contextディレクトリへ次のrun単位のJSONをbest-effortで書き出します。

`<provider>-<runId>.visual-sessions.json`

`<provider>` は `claude` / `chatgpt` / `antigravity` のいずれかです。内容は次の形式です。

```json
{
  "version": 1,
  "updatedAt": "2026-01-01T00:00:00.000Z",
  "sessions": [
    {
      "sessionId": "visual_session_...",
      "targetId": "block_...",
      "operationCount": 1,
      "revision": 1,
      "lastReviewPassed": false,
      "proposed": false,
      "discarded": false
    }
  ]
}
```

Electron側が判定する未完了セッションは `operationCount > 0` かつ `proposed:false` かつ `discarded:false` です。ファイルが存在しない、JSONが壊れている、または書き込み先を解決できない場合は空として扱われ、状態ファイルの書き込み失敗がMCPツール実行や教材編集を失敗させることはありません。runIdを渡さないツール呼び出しは、このrun単位の強制継続の対象として紐付けられません。

MCPサーバーのプロセスの寿命はproviderごとに違います(Claude Code 2.1 / codex-cli 0.154 / agy 1.3で確認)。Claudeはturnごと(継続の`--resume`を含む)に`claude`プロセスとMCPサーバーを起動し直し、Antigravityもturnごとの`agy --print`がMCPサーバーを起動し、turnの終わりに止めます。Codexは常駐app-serverの中でthreadごとにMCPサーバーを1つ起動し、同じthreadの継続turnでは同じプロセスを使います(app-serverを起動し直すと新しいプロセスになります)。そのため、runIdを持つvisual edit sessionの状態は、MCPサーバーのメモリに加えて次のrun単位のファイルへ世代ごとに保存します。

`<provider>-<runId>.<sessionId>.g<世代>.visual-session-state.json`

1行目は世代(`generation`)・provider・runId・sessionIdだけの小さなheader(ファイル名の世代と照合します)、2行目が本体です。本体には開始時の文書、作業中の文書、図形操作、revision、直近のpreview・inspection・reviewの結果、`sourceAnalysis` / `plannedShapes`などを入れます。素材一覧と操作ごとの途中の文書は入れず、読み戻すときに作り直します。visual edit session系のツールは、状態を変えた呼び出しの応答を返す前にこのファイルとstatusファイルの書き込みを待ちます。メモリに無い`sessionId`は、呼び出し元のrun(引数の`runId`、無ければこのMCPサーバーの実行コンテキスト)のファイルからだけ読み戻すので、次のturnのMCPサーバーでも同じ`sessionId`で続けられます。ファイル名とheaderの`runId`の両方が呼び出し元のrunと一致しないものは読みません。引数で`runId`を渡した呼び出しには、メモリにある別のrunのsessionも見つからないものとして扱います。visual edit session系のツールは、ほかの書き込みツールと同じく任意の`runId`引数を受け取ります。previewのコードは`sessionId`とrevisionから決まるため、プロセスが変わっても同じです。

書き込みは、一時ファイルに書いてから、同じ名前が無いときだけ作れるhard linkでその世代のファイルとして公開します。世代は保存済みの世代の次に決めるので、同じ世代を別のプロセスが先に公開していれば上書きせず、先を越されたと分かります(lockを使わないプロセス間の比較更新で、止まったプロセスに妨げられません)。公開した後により新しい世代があれば、自分の世代を消して先を越された扱いにします。読み戻すのは一番新しい世代だけで、壊れていても古い世代へは戻りません。メモリのcopyより新しい世代を見つけて読めなかった場合も、古いcopyでは続けず、次の呼び出しで読み直します。`propose_visual_edit_session`は提案を保存する直前にも、より新しい世代や終了の記録が無いことを確かめます。先を越された呼び出しは成功として返さず、`INVALID_SESSION_STATE`(retryable)で同じ`sessionId`での再実行を求めます。同じプロセスで待っていた後続の書き込みも保存せず、次の呼び出しで最新の保存から読み直します。statusファイルを書き直すときも、別のプロセスが記録してこのプロセスが知らない未完了sessionは残します。最終更新から1時間を過ぎたsessionは、メモリと同じく破棄として記録してファイルを消します。提案化・破棄したsessionは、statusファイルへ終了を書き、終了の目印(`<provider>-<runId>.<sessionId>.terminal.visual-session-state.json`)を置いてから世代のファイルを消します。目印のあるsessionは読み戻さず、書き足しもしません(メモリに古いcopyを持つプロセスも、次の呼び出しでそのcopyを捨てます)。目印を置けなかった場合に備え、読み戻す前にstatusファイルの終了の記録も確かめます。statusファイルを書き直すときは、このプロセスが知らない終了済みの記録も残し(memoryと同じ200件まで)、別のプロセスが記録した終了を、メモリの未終了のcopyで未終了へ戻しません。メモリにあるsessionも、終了の目印か記録があれば続けません。runが終わると(強制継続を含む)Electronがそのrunのファイルを消し、アプリの起動・終了時の掃除でも消えます。書き込みに失敗したときは古い世代を`g<世代>-invalid`の名前に変えて無効にし(書けなかった変更より古い状態を、次のturnが最新として読み戻さないため。消さずに残すのは、どの世代まで進んだかの記録で、それより古いcopyからの書き込みを拒むため)、応答の`warnings`で「このturnのうちに提案化まで進める。次のturnでは同じ`sessionId`で再開できない」と伝えます。ツール実行や教材編集そのものは失敗させません。runIdを持たないsessionはこれまでどおりプロセスのメモリだけに置きます。

保存済み素材は、AIが意味的に選べるように短い `description`、用途カードの `usage.useCases` / `usage.aliases` / `usage.avoidWhen`、画像内パーツ照合用の `visualConcepts`、接続点の `ports` を持てます。添付画像や参照図を再構成する場合は、まず画像内部を部品・記号・注記・接続構造に分解し、それぞれの一般名、用途、形状特徴を `list_materials` の `query` / `concepts` に渡して素材を探します。必要なら `get_material` で内容を確認してから `insert_material` で挿入します。合う素材がある場合は、通常の作図toolで再生成せず、保存済みcontentをcloneして使います。

書き込み系ツールでは `expectedRevision` が必須です。まず `list_local_documents` または `read_local_document` のsummaryで `fileId` と `revision` を確認してから渡してください。指定がない場合はツール呼び出し自体がエラーになります。`writeMode` の既定値は `"proposal"` です。提案を保存せず検証だけしたい場合は `writeMode:"dryRun"` を指定します。教材へ直接commitする経路はありません。

`expectedRevision` は完全一致でなくても、その書き込みが実際に触るブロック/overlay図形が `expectedRevision` 時点から変わっていなければ受理されます(renderer側の人間の編集は保存のたびにrevisionを進めるため、無関係な編集のたびに書き込みが失敗するのを防ぐための緩和です)。受理された場合はツール応答の `data.revisionReconciliation` に実際に使われた現在revisionが入るので、以後はそちらを `expectedRevision` に使ってください。触った対象自体が実際に変更されていた場合のみ `REVISION_MISMATCH` になり、`error.details.conflictBlockIds` / `error.details.conflictBlocks` に競合したブロックの現在の内容が入るので、それを踏まえて編集を作り直してから、`error.details` に含まれる現在revisionで再試行してください。`propose_visual_edit_session` もセッション開始時のrevisionを基準に同じ判定を行います。

書き込み系ツールと visual edit session 系のツールは任意の `runId` 引数も受け取ります。渡すと、作成されるpending proposalが呼び出し元のAIセッション(runId/roomId/turnId/sessionLabel)へ帰属します。プロンプトはエージェントに自分のrunIdを毎回渡すよう指示します。

`insert_content` / `edit_problem` (`edit.action:"create"`) / `insert_table` / `insert_shape` / `insert_graph` / `insert_graph3d` / `insert_material` は `targetId` または `selectedId` が必須です。省略はできません(以前は無指定時に教材の最後のブロックへ黙って挿入していましたが、この暗黙フォールバックは廃止しました)。教材末尾に追加したい場合は `targetId: "END_OF_DOCUMENT"`、ホワイトボードへ図形・表・グラフを追加したい場合は `targetId: "CANVAS"` を明示的に指定してください。対象ブロックIDが分からない場合は `get_document_outline` / `search_document` / `get_block` (`get_blocks`)で確認します。

### Agentic RAG: 過去教材を参照して編集する

現在の教材内だけでなく、ユーザーが過去に作った教材ライブラリ全体から類似の問題・記述を探して今の編集に活かしたい場合は、次のループで進めます。

1. `search_library` にクエリを渡して呼びます。クエリの言い回しを変えて複数回呼ぶと、単語が完全一致しない類題も拾いやすくなります。類題探しが目的なら `scope: "problems"` を使うと、問題ブロック単位のヒットとprompt/tagsを含む詳しい抜粋が返るため、内容を読まなくても関連度をある程度判断できます。
2. ヒットした `fileId` に対して `get_document_outline` / `get_blocks` (必要なら `get_block`)を呼び、実際の内容を確認します。`read_local_document` は既定でsummaryを返しますが、対象確認にはさらに絞られた読み取りツールを優先します。
3. 参考にする内容を今の教材へ適用します(`insert_content` / `edit_problem` / `edit_text` などの通常の書き込みツールを使います)。
4. 参照元の記録はアプリが自動で行います。`search_library` でヒットし **かつ実際に読んだ** 教材と、`get_mentioned_sigma_docs` のメンション教材が、書き込み時に自動で `sourceReferences` へ入ります(そのために読み取りツールにも `runId` を渡してください)。書き込みツールの `sourceReferences` 引数は補足用で、特定ブロックを参考にした場合に `blockId` を添えるといった用途に使います。自動記録分と同じ出典を指定しても1件に畳まれます。

`insert_content` / `edit_text` / `edit_problem` / `insert_table` / `update_table` / `insert_graph` / `update_graph` / `insert_graph3d` / `update_graph3d` / `insert_material` は任意の `sourceReferences` 引数を受け取ります。配列で最大10件、次の種類を指定できます(自動記録分と合算した上で10件に切り詰められます)。

- `{ type: "document", fileId, title?, blockId?, note? }` - 参照した過去教材。`title` を省略すると、教材の現在のタイトルで自動的に補完されます。
- `{ type: "web", url, title? }` - 参照したWebページ。出典URLが分かる場合に指定します。
- `{ type: "webSearch", query }` - Web検索したがURLが得られない場合。Codexのweb検索イベントは検索語しか通知しないため、アプリがrun終了時にこの形で自動記録します(開けないURLを捏造しないための種別で、UIでもリンクにはなりません)。
- `{ type: "material", materialId, name? }` - 参照・挿入した保存済み素材。`insert_material` では `sourceReferences` を省略すると、挿入した素材自身がこの形で自動的に記録されます。

いずれも編集内容そのものには影響せず、デスクトップアプリの承認UIに「参照元」として表示されるだけです。壊れた/削除済みの `fileId` を渡しても書き込み自体は失敗せず、`title` の自動補完だけが行われません。

各ツールの `inputSchema` で、1つのツールの中に何度も現れる共有部品 (本文ブロック・インラインrun・3Dグラフのobjectsなど) は、そのツールの `definitions` に1回だけ定義して `$ref` で参照します (`apps/desktop/mcp/sigma-doc-mcp-schema-definitions.ts`)。定義はツールごとに自己完結し、受け付ける入力は変わりません。

すべてのツールはこの共通形式を `structuredContent` (同じJSONをtext contentにも) で返します。`tools/list` には `outputSchema` を載せません (載せるとクライアントが `structuredContent` を必須として検証し、全ツールに同じ定義が複製されるため)。形式はサーバー側で確かめ、崩れた成功応答はツールエラーになります。正常応答は `{ "ok": true, "message": "...", "data": {...}, "nextAction"?: "..." }`、ツール実行エラーは `{ "ok": false, "error": { "code", "message", "retryable", "nextAction", "details"? } }` です。主なエラーcodeは `INVALID_INPUT` / `REVISION_MISMATCH` / `TARGET_REQUIRED` / `NOT_FOUND` / `INVALID_SESSION_STATE` / `PREVIEW_UNAVAILABLE` / `DOCUMENT_INVALID` / `PERMISSION_DENIED` / `TOOL_FAILED` です。inspection/reviewの品質不合格は通信・実行エラーではないため `ok:true` かつ `data.passed:false` で返ります。

書き込み系ツールの `data` は、教材全体やブロックごとの前後スナップショットを含む重い `draft` オブジェクトの代わりに、軽量な `changeSummary`(`operationSummaries` / `blockCount` / `revisionInfo.changedIds`)と `documentSummary`(`blockCount` / `revision` / `changedIds`)を返します。`data.proposal` も `nextDocument` と内部の `draft` を除いた要約です。教材全体が必要な場合は `read_local_document({detail:"full"})` を明示してください。

書き込み系ツールの成功時レスポンスには `data.verification` が付きます。`data.verification.validation` は変更後のSigmaDocを検証した結果(`ok` / `issues`(最大10件) / `issueCount`)です。`data.verification.preview` は可能であれば変更後の最初の対象ブロック周辺のページコンテキストPNGで、`source`(`"app-bridge"` / `"svg-fallback"` / `"none"`)、`warnings`、`previewFile`(取得できた場合の絶対PNGパス)を持ちます。PNGが取得できた場合、ChatGPT以外ではtool結果のimage contentとしても添付されます。ChatGPTでは`previewFile`を`view_image`で開いてください。render bridgeが使えない、または対象を特定できない場合は `source:"none"` になりますが、書き込み自体は失敗しません。既存内容や承認前の提案のブロック周辺は `render_block_context`、ページ全体と実際のページ割当は `render_page` を使ってください。

図形・表・グラフ・画像は、固定先の本文ブロックからの距離で保存し、描くときにそのブロックの実際の位置へ足します。そのため位置を決めるツールは、書き込む前にアプリのrender bridgeの `/measure-block-rects` で本文の位置を測ります(隠した印刷ページで、画面・PDFと同じ紙面を組みます)。結果は `data.verification.placement` に入ります。`source:"app-bridge"` は実測、`source:"estimate"` はアプリなしの概算(`estimateBlockRects`)で、理由が `warnings` に入ります。同じ本文に続けて図形を入れるときは測り直しません。固定先と別のページに置いた図形には、`verification.diagnostics` で `shape_far_from_anchor` を返します。

環境変数 `SIGMA_STUDIO_MCP_PROVIDER` (`claude` / `chatgpt` / `antigravity` / `sigma` / `external`) を設定すると、作成される提案にそのプロバイダが付記されます。CLI は `external` を使って下書きを作成し、共同編集サーバーの適用処理に渡します。未設定または不正な値の場合はプロバイダなし (`null`) として扱われます。

`list_generated_images` / `insert_generated_image` / `update_generated_image` / `get_image_reference` は、Codex (app-server) のrunが生成した画像と、そのrunの参照画像だけを扱います。Codex以外のrunでは必ず失敗するため、`SIGMA_STUDIO_MCP_PROVIDER` が `chatgpt` のときだけ `tools/list` に公開し、`claude` / `antigravity`・未設定・不正な値では登録しません。

デスクトップ側で承認するとき、提案は現在の教材へ再適用されます。提案の後に対象が変更されていても、提案が作成時に保存した元の内容 (`mergeBasis`) との三者マージで人間の編集を残して適用されるため、作り直しは要りません (承認UIは合成した内容を見せ、「現在の編集内容に合わせて提案を調整しました。」と添えます)。対象ブロック自体が削除された、合成後の内容が検証を通らないなど、合成で解決できずに適用できない場合だけ失敗するため、その場合はMCP側でもう一度最新の `revision` と対象IDを読んで提案を作り直します。

書き込みツールは、AIがそのrunで読んだ後に人が対象を直していても拒否しません。読み取りツールが返したブロック・図形を読んだ時の内容のまま覚えておき、それをbaseにして書いた内容と人の編集を合成した提案を作ります (応答の `readStateMerge`)。そのrunで読んでいない対象を人が直していた場合と、合成が検証を通らない場合だけ、従来どおり `REVISION_MISMATCH` と対象の今の内容 (`conflictBlocks`) を返します。同じチャットの作業案のうち、人が対象を消した・人が変えたなどで行き先の無くなった変更は、次の書き込みで作業案から外して続け、外した変更を応答の `roomAdjustment.droppedChanges` と提案の注意に示します。必要なら今の教材に合わせて作り直してください。
