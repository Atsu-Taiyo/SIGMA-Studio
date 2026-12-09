# Local AI Collaboration

## Status

この文書は、現在の Sigma Studio デスクトップ版でのローカルAI連携境界を説明する。正本は Electron main process が管理する `data` 配下の library / workspace / document ファイルであり、AI編集はアプリ側の検証と承認境界を通す。

## Current Model

```text
Electron renderer
  EditorShell / PageCanvasEditor / AiEditPanel
      │
      ▼
Electron main process
  LocalSigmaDocStore
  LocalMcpEditProposalStore
  Codex app-server client / Claude stream client / Gemini headless client
      │
      ▼
app.getPath("userData")/data
  library.json
  workspace.json
  documents/<fileId>.sigmadoc.json
  proposals/*.proposal.json
  codex-agent-home/
  codex-agent-workspace/
  claude-agent-home/
  antigravity-agent-workspace/ (.agents/mcp_config.json を含む)
  ai-run-context/ (プロバイダごとの <provider>.run-context.json、Antigravityは <provider>[-<runId>].tool-activity.jsonl も)
```

`documents/<fileId>.sigmadoc.json` の中身はSigmaDoc JSONです。`library.json` は workspace / folder / file / revision の管理正本、`workspace.json` は開いているタブとactive fileだけを持つUI状態です。

`fileId` はローカルlibrary上の管理IDです。`docId` はSigmaDoc内部IDで、ファイル一覧やrevision管理のキーにはしません。

## Data Ownership

- SigmaDoc JSONが教材の正本です。
- Tiptap JSON、HTML、LaTeX全文、PDF、SVG、overlay編集途中状態は正本にしません。
- 画像、図形、表、グラフは `pageLayout.overlay.overlaySnapshot` に保存します。
- 単純な枠付き本文はoverlayではなく `boxBlock` に保存します。
- renderer の `localStorage` / IndexedDB は標準のデスクトップ教材保存経路ではありません。

## Desktop AI Sidebar

アプリ内AI編集は `AiEditPanel` から Electron bridge (`desktopAPI.aiEdit.run`) を通って `electron/ai-edit.ts` に入ります。プロバイダ(Codex app-server / Claude CLI `--mcp-config` / Antigravity CLI `agy`)ごとのクライアントが、共通ローカルMCPサーバー (`apps/desktop/mcp/sigma-doc-mcp-server-core.ts`) をツールとして呼び出しながらturnを進めます。

```text
AiEditPanel
  → desktopAPI.aiEdit.run
  → electron/ai-edit.ts (Codex) / ai-edit-shared-runner.ts の runMcpEditForIpc (Claude / Gemini)
  → provider client (CodexAppServerClient / ClaudeStreamClient / GeminiHeadlessClient)
  → 共通ローカルMCPサーバー (sigma-doc-mcp-server-core.ts) のツール呼び出し
  → pending proposal (data/proposals)
  → デスクトップ側の承認UIで反映
```

どのプロバイダも任意の教材ファイルを直接書き換えません。モデルはMCPツール経由でしか教材を読み書きできず、書き込み系ツールは`expectedRevision`必須のうえ既定でproposal化されます。アプリ実行時はアプリの実行コンテキストファイル(`ai-run-context/<provider>.run-context.json`)と `get_selected_block` などのapp-context系ツールで選択ブロックや添付ファイルを渡します。画像はimage content、その他の形式はresource contentとして `get_attached_media` から取得できます。

overlay図形を選択してAI編集を送るときは、選択範囲を1枚のPNGサムネイルにしてユーザーturnへ添付し、会話履歴にも保持します。これは見た目を確認するための派生画像であり、編集対象の正本は `selectedShapeIds` と選択図形JSON、挿入位置の正本は対象ブロックIDとanchorです。AIが作った図形挿入案もproposal内のネイティブ図形から小さなSVGを派生表示し、承認・却下後もproposalが残る間は同じassistant turnで確認できます。PNG/SVGをSigmaDoc図形の代わりに保存したり、派生画像を重複挿入したりはしません。

通常のAI作図は、完成レイアウトの自動生成ではなく、ユーザーがクライアント上で選択・移動・サイズ変更・内容編集できるネイティブ図形の叩き台を作ることを優先します。元画像や参照図への忠実な再現が依頼された場合だけvisual edit sessionで見た目を反復確認し、通常の図形挿入では細かな位置・重なりの調整を完了条件にしません。

MCPツール呼び出しの承認プロンプトはプロバイダごとに無効化しています。Codexは`approval_policy = "never"`だけではread-only sandboxでMCPツール承認が抑止されないため、アプリ生成の`codex-agent-home/config.toml`で`[mcp_servers.sigma-studio-local]`に`default_tools_approval_mode = "approve"`を設定して承認要求自体を出させません。加えて`CodexAppServerClient`は、承認要求(`mcpServer/elicitation/request`)が届いた場合に備えて`sigma-studio-local`宛に限り自動許可し、他サーバー宛はエラー応答で拒否します。ClaudeはallowedTools指定、Antigravityはセッション限定のMCP許可で同等の自動許可をしています。教材反映の承認境界はプロバイダ側ではなくアプリのproposal承認UIです。

ユーザーが承認するまで、開いているSigmaDocの正本は更新しません。

AI設定の「サブエージェントを使う」がオンのとき、Claude・Codex・Antigravity・内蔵AI (既定ではオフ) は調査や下書きを別のエージェント (サブエージェント) に分担させられます。サブエージェントも同じMCPサーバーだけを通り、作った編集は親と同じ実行の承認待ちの提案になります。入れ子の深さ・同時に動かす数・AIごとのスイッチと、AIごとに強制できる範囲は[サブエージェント](./mcp-local-app.md#サブエージェント)を参照してください。

アプリ内AI編集中は、明示した本文の文字範囲・インライン数式・ブロック・overlay図形をロックし、対象外は編集できます。文字範囲を渡した場合は同じ段落の範囲外も入力・書式変更できます。開始時の本文を一時的な基準として範囲を追跡し、ProseMirrorの変更位置とSigmaDocへの確定時の内容比較の両方で保護します。基準を持たない旧形式のrunやブロック全体への依頼はブロック単位です。図形グループのメンバーやグラフの所有ラベルは、その図形と一緒に保護します。

pending proposalの対象 (置換・削除・移動するブロック、更新・削除する図形) はロックしません。提案は作成時に上書きする単位の元の内容 (`mergeBasis`) を保存しており、人間が保留中の対象を直しても、承認は元の内容・今の文書・提案の三者マージで人間の編集とAIの変更の両方を残します (下の「提案の三者マージ」)。紙面のカード・サイドバー・⌘Kのパネルのプレビューも、直すたびに同じ合成の結果へ更新されます。適用・破棄までロックするのは、人間が直すと承認が競合になる合成できない対象だけです: `mergeBasis` を持たない旧レコードの対象 (置換・削除・段組み設定の更新・図形の更新/整列/削除。移動は中身を上書きしないので含めない)、`mergeBasis` に元の内容が無い対象、図形の整列・段組み設定の更新の対象 (合成後の単位に操作が素のまま当たり、人の値を上書きするため。同じ提案がその単位を合成していても)、提案が削除・更新・整列する図形が連れて行く図形 (group とそのメンバー、group のメンバー、その図形に固定された図形。削除と同じ連鎖 `collectOverlayShapeDeletionIds` で辿る)、提案が更新・整列・削除するグラフとそのグラフが持つラベル (ラベルは別の図形なので、合成するとラベルを作り直す提案で古いラベルが持ち主なしで残る)、図形の置き換え (削除と、その id を求める挿入の組) の元の図形。段組み設定の更新を含む提案は、その段組みブロック全体を適用・破棄までロックします (承認は段組み全体の内容hashを比べるため)。この判定は `collectNonMergeableTargets` の 1 か所にあり、承認も同じ対象を内容hashで比べて、人間の変更があれば競合として知らせます。これらを編集しようとすると「あなたの編集と合わせられないAI提案の確認待ち」と知らせます。本文や図形を挿入するだけの案、および移動先として参照するだけの本文はロックしません。実行中のrunが握る範囲のロック (上の段落) は変わりません。文書全体の編集停止は、承認などで文書を差し替える書き込み中だけです。人間の編集を黙って上書きせず、合成で解決できないときだけ通常の適用を止めて競合として知らせます。

Antigravityは標準入出力のNDJSONで応答と会話IDを取得し、教材ツールの進行をrun別に表示します。起動引数・MCPの配置・セッション権限の詳細は[Antigravity CLI の非対話実行](./mcp-local-app.md#antigravity-cli-の非対話実行)を参照してください。

- `@ファイル参照` の添付画像はモデルに届かないため、`get_attached_media` が返すimage content経由で渡します。
- 画像や文書の「そのまま再現」「文字起こし」「レイアウト再現」は転記・構造化として扱います。ユーザーが解答・解説の作成を明示しない限り、元資料にない解答、途中式、ヒント、補足、ラベルをAIが追加してはいけません。問題文だけの画像ではproblemのanswer / solution / hintsを空または未指定にします。

## Local MCP Server

アプリ内AI (Codex / Claude / Antigravity) は、アプリが起動する stdio MCP server 経由でローカル教材を読み、編集提案を作ります。アプリの外 (ターミナルの Claude Code / Codex など) から接続して使う構成は提供しません。
アプリ内 Claude MCP 実行の並列化計画は `docs/claude-mcp-parallel-sessions-plan.md` に置きます。

MCP server は `scripts/build-electron.mjs` が `apps/desktop/mcp/sigma-doc-mcp-server.ts` から `dist-electron/sigma-doc-mcp-server.cjs` へビルドし、アプリが Electron の実行ファイル (`ELECTRON_RUN_AS_NODE=1`) で起動します。アプリは `SIGMA_STUDIO_USER_DATA_DIR` に自分の userData を渡します。`SIGMA_STUDIO_USER_DATA_DIR` と `SIGMA_STUDIO_DATA_DIR` のどちらも無ければ、Electron と同じ userData 保存先を探します。

## MCP Write Policy

MCPの書き込み系ツールは、既定では教材を直接保存しません。`data/proposals` に承認待ち提案を作り、デスクトップアプリ側で承認・却下します。

編集前の基本手順:

1. `list_local_documents` で `fileId` と `revision` を確認する。
2. `get_document_outline` / `get_block` で対象IDを確認する。
3. 書き込み系toolは `expectedRevision` が必須(schemaで強制)。省略はMCPツール入力エラーになる。
4. 通常は `writeMode` を省略してpending proposalを作る。
5. 検証だけしたい場合は `writeMode: "dryRun"` にする。

MCPから教材本体へ直接commitする経路はありません。標準運用ではproposalを作り、デスクトップ側の承認UIで反映します。承認時、提案は現在の教材へ再適用されます。提案の後に対象が変更されていても、作成時の元の内容 (`mergeBasis`) との三者マージで人間の編集を残して適用します。対象ブロック自体が削除された・合成後の内容が検証を通らないなど、合成で解決できずに適用できない場合だけ、最新の `revision` と対象IDを読んで作り直します。

教材本文の更新は、rendererの自動保存・名前変更・提案承認・revertを含めて `LocalSigmaDocStore.saveDocument` のCASを必須とします。rendererは文書payloadと「そのpayloadを組み立てた時点で観測したrevision」を `ObservedDocumentWrite` として同時に保持し、保存直前の一覧再取得で新しいrevisionへ差し替えません。CAS不一致のpayloadは破棄し、最新SigmaDocを読み込んで `documentRef` を更新できるまでは再保存しません。提案承認中は承認IPCの返す文書を正本として、`documentRef` と観測revisionを更新してから延期中の自動保存を解放します。

insertだけの提案は選択範囲やアンカー本文のhash差分を競合理由にしません。同じ提案内で作られない外部アンカーが現在のSigmaDocに存在することだけを鮮度契約とし、アンカーが消えていれば競合、存在すれば最新文書へのreplayを試します (`mergeBasis` を持つ提案は、消えたアンカーの直前にあったブロックへ付け替えます)。既存内容を置換・削除・更新する提案は、`mergeBasis` を持てば内容hashの違いを競合にせず三者マージで合成し、持たない旧レコードだけが引き続き実際の対象IDを内容hashで比較します。

### 提案の三者マージ

- 提案は作成時 (同じ会話の後のターンでは、前のターンを保存文書へ載せ替えた時点) の、上書きする単位の内容を `mergeBasis` として保存します。教材全体は保存しません。
- 承認 (単体・一括・検証済み自動承認) は、単位ごとに「元の内容 → 今の文書 (人間の編集)」と「元の内容 → 提案 (AIの変更)」を三者マージした内容を保存します。同じ段落の別の位置の編集は両方残り、同じ範囲の編集も文字単位で両方残ります (人間 → AI の順)。AIが削除する対象を人間が直していれば、直した内容を残します (編集は削除に勝つ)。表・図形の属性など同じ値を両側が別の値にしたときはAIの値を採り、記録します。結果は決定的で、保存・再読込後も同じです。
- 承認IPCの往復中に入った打鍵も、承認された文書と三者マージして同じ1ファイルの中で両方残します。採用前の文書はUndoに積むので、Ctrl+Zで承認前と同じ内容に戻せます。お知らせは合成の結果で出し分けます (両方残した / 入力の一部がAIの内容に置き換わった / AIの変更の一部を反映しなかった / その両方)。一部の提案を適用できなかったお知らせは、合成のお知らせで隠さず続けて出します。
- 保留中の提案のプレビュー (紙面のカード・サイドバー・⌘Kのパネル) は、一括承認と同じ関数・同じ順序の合成replayの結果から作ります (適用できない提案だけを飛ばし、承認ならその提案は競合として保留に残ります)。人間の編集と合わせた内容を見せているカード (人間が直した単位のカード) には、承認バーに「現在の編集内容に合わせて提案を調整しました。」を添えます。紙面のカードの承認バーには「適用後だけを表示」の切り替えもあり (既定は差分の表示)、同じ合成後の内容から、本文の変更前を畳み差分の印を外した承認後の紙面の姿だけを見せます。
- 競合として知らせる (`AiStaleProposalNotice` の破棄・AIの提案で上書き・作り直し) のは、合成で解決できない提案だけです: 対象の消失、合成後の検証失敗、合成しない操作 (図形の整列・段組みの設定の更新) の対象と `mergeBasis` に元の内容が無い対象の変更 (`collectNonMergeableTargets`)、保存済みのdraftが壊れている提案、`mergeBasis` を持たない旧レコードの対象の変更。
- 検証済み自動承認は、人間の編集と重ならない (合成が何も起きない) 提案だけを適用し、合成が要る提案は保留のまま人間の確認を待ちます。
- 合成が退避した回数 (重なり・AI側の採用・旧レコード) は数えられ、重なりの無い通常の承認では0です (MISS R3)。
- Web版のWebMCPの作業ドラフトも同じ合成で適用します (`docs/webmcp.md`)。元の内容はブラウザのメモリにある元の文書から再生のたびに作り (保存しない)、合成できない対象 (`collectNonMergeableTargets`) と人間が消した単位だけを `STALE_DRAFT` で止めます。
- 共有教材の提案も同じ合成で承認します (`electron/collaboration/proposal-approval.ts`)。承認の直前に同期して今の共有文書を読み、一括承認と同じ順で合成し、合成で書き換えたdraftと作り直した事前条件を同期サーバーへ送ります: 合成した単位・挿入の付け替え先・書き換えたdraftが上書きする対象と挿入の目印 (とそれを含む・その中にあるブロック。AIが問題を読んでから中の段落を書き換えた場合など) は今のハッシュ、合成できない対象 (提案が消す図形が連れて行くgroupのメンバー・固定された図形・グラフのラベルを含む。提案の記録時に元のハッシュを残す) とAIが参照として読んだ資料は元のハッシュのまま確かめます。承認の記録 (`collaboration-v1/proposals/*.json`) の形式は変えず、`mergeBasis` を持たない旧レコードは記録どおりに送ります。共有教材にはロックが無く別の参加者には人間向けのお知らせも届かないので、合成が検証を通らない単位をAI側の版に戻すことはせず、対象の消失・合成できない対象の変更とあわせて `PROPOSAL_CONFLICT` (承認できない) のままにします。合成で操作が全部不要になったときは送らずに承認済みにします。書き換えた承認の操作IDは記録の操作IDと送る内容から決まるので、同じ文書の状態からの再試行は同じ操作になります。ただし、`mergeBasis` を持つ提案の承認 (書き換えたものも記録どおりのものも) をサーバーが適用したのに応答が届かなかった後の再試行は、適用済みの文書の上で合成し直すので別の操作になります。挿入を含む提案はAI自身の挿入IDで `PROPOSAL_CONFLICT` になって適用済みのまま保留に残り (破棄して片付ける)、置換の提案は2回目が送られ、AI自身の変更が人間の編集として数えられて誤ったお知らせになりえます。同じ操作IDで送り直して冪等なのは `mergeBasis` を持たない旧レコードだけです (冪等な送り直しは今後の課題)。

AI編集で渡す選択ブロックは位置と文脈の手掛かりであり、編集をそのブロック内だけで完結させる境界ではありません。意味やレイアウトを正しくするために必要なら、同じrun/roomの作業案内で既存ブロックの更新と `insert_content` / `organize_blocks` (`edit.action:"delete"` / `"move"`) を組み合わせ、ブロックを分割・追加・削除・移動します。独立した日本語説明を位置合わせ目的で数式の `\text{...}` や `aligned` に残さず、左揃え等の独立paragraphへ分離します。

## Public MCP Tools

登録済みツールの正確な一覧・説明文は `docs/mcp-local-app.md` を正本とする(外部のCodex importツールが同ドキュメントを読むため、ツール名の変更時は必ずそちらを更新すること)。カテゴリだけ示す。

- 読み取り: 教材一覧・本文・アウトライン・検証・提案一覧・素材一覧、AIリソースファイル一覧/読み取り
- アプリ実行時のみのapp-context読み取り: 選択ブロック・参照コンテキスト・挿入候補・前後ブロック・添付画像・メンション教材(fileId指定不要)
- 書き込み提案: 本文/問題/表/グラフ/図形の挿入・型付き更新、素材挿入、および図形専用のvisual edit session系(begin/insert/replace/remove/render/inspect/review/propose/discard)

図形、表、グラフはoverlayへ挿入します。通常の図形、補助線、矢印、模式図、注記は `insert_shape` を使います。図形内ラベルの寸法はツール側で決めます。テキスト注記 (`kind:"text"`) は幅だけを指定し、高さは内容から導出されます。円・楕円・矩形・三角形など標準kindで表せる図形はそのkindを使い、`polyline` で近似しないでください。`polyline` は折れ曲がった線、開いた経路、区分線、標準kindにない閉じた多角形など、線分列であること自体が意味を持つ場合だけ使います。閉じた多角形は `closed: true` を指定できます。問題内へ置く場合は `area: "lead" | "prompt" | "hints" | "solution"` を指定し、ツール側が対象rich blockへの `block` anchorを張ります。空のエリアへ挿入する場合は、空paragraphを作ってからanchorします。

図形の品質を確認しながら作る場合は、`begin_visual_edit_session` でscratch sessionを作り、`visual_insert_shape`、`render_visual_edit_session`、`inspect_visual_edit_session`、`review_visual_edit_session` を繰り返してから `propose_visual_edit_session` でpending proposalを作ります。`render_visual_edit_session` はアンカーブロック周辺のページコンテキストを含むPNG previewを返します(アプリのrender bridge経由、失敗時はresvgによるsvg-fallback)。元画像や参照図を再構成する場合は、previewを元画像と見比べ、足りない要素・位置ずれ・ラベル違い・余分な図形があれば `visual_replace_shape` / `visual_remove_shape` / `visual_insert_shape` で修正してから再度render/inspect/reviewします。円・楕円・円弧は標準kindで作り、多数点の折れ線で近似しません。`propose_visual_edit_session` は最後の変更後のrender、inspection合格、review合格がない場合に拒否されます。試行錯誤中はproposalを作らないため、不要な承認待ち提案が増えません。

保存済み素材は `description`、`usage`、`visualConcepts`、`ports` を持てます。画像や添付資料に近い素材がある場合は、AIが通常の作図toolで作り直す前に `list_materials` / `get_material` で候補を確認し、`insert_material` でexact cloneとして挿入します。

編集提案には作成したプロバイダ(`sigma` / `chatgpt` / `claude` / `antigravity`、環境変数 `SIGMA_STUDIO_MCP_PROVIDER` から解決)が付記され、承認UIのプレビューにも表示されます。同じ会話 (roomId、無ければrunId) の複数提案は1つのプレビューへ合体し(`groupMcpProposalsForPreview`)、revisionが進んでも合体したままにします。`AiStaleProposalNotice`側に分離表示するのは、合成で解決できない競合を記録した提案、保存済みのdraftが壊れている提案、`mergeBasis` も依頼時の選択範囲も持たない旧提案でrevisionが進んだものだけです。

提案には作成元の `runId` / `roomId` / `turnId` / 任意の `sessionLabel` も付記できます(すべて任意。実行コンテキストファイル `ai-run-context/<provider>[-<runId>].run-context.json` 経由でMCPサーバーへ渡り、`resolveProposalAttribution()` でproposalへ写す)。stale化した提案は、作り直させる代わりにその場で `rebaseMcpEditProposal` (IPC: `storage:rebase-mcp-edit-proposal`) を呼ぶと、現在のドキュメントへの再適用を試み、成功すれば `baseRevision`/`nextDocument` をその場で更新して(元のrevisionは `rebasedFrom` に残す)再びプレビュー対象に戻せます。`mergeBasis` を持つ提案は、保存後の自動追従・rebaseでdraftと元の内容を書き換えず、revisionだけを進めます (合成は承認のたびに今の文書へ行います)。却下は理由つきの一括版 `rejectMcpEditProposals` (IPC: `storage:reject-mcp-edit-proposals`、`{ proposalIds, reason? }`)を使うと `rejectedReason`/`rejectedAt` が記録されます(単体版 `rejectMcpEditProposal` はそのまま後方互換で残る)。

### AIの権限 (読み取りのみ / 承認を求める / 自動で適用)

教材の変更を AI にどこまで任せるかは、3 段階のうち 1 つで決めます (`src/lib/ai/ai-permission-mode.ts`)。チャットの入力欄で「＋」の隣にある権限のボタン (アイコン) と、AI設定の「接続・動作」の「AIの権限」が同じ値を見ます。端末ごとの設定で、アカウント間では同期しません。

| 段階 | 設定 | 動き |
|---|---|---|
| 読み取りのみ | `aiReadOnlyMode: true` | AI は教材を読んで答えるだけ。編集案を作るツールも、教材・フォルダ・スキル・AI設定を直接書くツールも、MCPサーバーが実行せずに断ります |
| 承認を求める (既定) | どちらも無し | 編集は承認待ちの提案になり、承認すると教材に入ります |
| 自動で適用 | `aiAutoApplyVerifiedProposals: true` | 検証を通った提案を自動で承認します (下の段落) |

- **読み取りのみの強制は MCP サーバーの 1 か所** (`mcp/sigma-doc-mcp-tool-registrar.ts` の `readOnlyMode`) です。呼び出しのたびに `settings.json` を読み、読み取りツール (`READ_ONLY_TOOL_NAMES`) 以外には `PERMISSION_DENIED` を返します。4 つの AI と、ローカルMCPへつないだ外部のクライアントのどれにも同じに効き、実行中に切り替えても次の呼び出しから変わります。
- アプリからの実行では、毎ターンのプロンプトにも一文 (`prompt.ts` の `readOnlyMode`) を足し、AI が断られるツールを試さずに返答で答えるようにします。
- `update_ai_settings` は `aiReadOnlyMode` を受け取りません。読み取りのみを外せるのは利用者だけです (読み取りのみの間は、このツール自体も断られます)。
- 読み取りのみを選ぶと自動承認は切れます。戻すときは「承認を求める」か「自動で適用」を選び直します。

デスクトップ設定 `aiAutoApplyVerifiedProposals` (既定false) をONにすると、MCPサーバーが `verification.validationOk === true` を報告したpending提案は、`baseRevision` が現在のファイルrevisionと一致する限り自動承認されます(承認イベントに `autoApplied: true` が付く)。人間の編集との合成が要る提案は自動承認せず、保留のまま残します。承認 (手動・自動どちらも) の際、承認直前に読み込んだドキュメントを `revertDocument` として、保存直後のrevisionを `appliedRevision` として提案レコードに保存しておきます。`revertMcpEditProposal` (IPC: `storage:revert-mcp-edit-proposal`) でその承認を取り消す際、現在のファイルrevisionが `appliedRevision` のままなら `revertDocument` をまるごと書き戻します。承認後にさらに教材が変更されていても、その提案 (および同じ1回の保存を共有した承認バッチ) が触ったブロック/overlay図形自体がその後無編集であれば、現在のドキュメントを土台にその範囲だけを選択的に戻します(`local-sigma-doc-proposal-store.ts` の `getRevertPlan`/`buildSelectiveRevertDocument`)。触った範囲へさらに人手の編集が入っている、ブロックの移動やレイアウト変更(`moveBlocks`/`wrapBlocksInColumns`/`updateLayoutSection`)を含む、削除されたブロックが本文直下ではなくネストされた位置にあった、といったケースは安全のため取り消し不可のまま残ります(取り消し後のstatusは共通して `reverted`)。この `verification.validationOk` は、全ての書き込み系MCPツールが変更後のSigmaDocを検証した結果からproposal作成時に埋めます(schemaレベルの検証のみで、page-context previewの見た目は含みません)。数式のTeXは、ツールごとではなく書き込みの入口1か所 (エージェントの書き込みの確定と、提案作成前の検証) で、書き込み後の文書の式をすべて画面と同じ判定 (MathLive / KaTeX、教材の前文マクロ `metadata.texPreamble` を含む) で検査します。式の置き場所 (本文・問題・表のセル・図形・グラフのラベル・立体の注記・問題の答えなど) の一覧は `lib/sigma-doc-formulas.ts` だけにあり、文書の型に式の欄を足して一覧に載せ忘れると型検査が通りません。描けない式は同じTeXごとに数え、書き込み前より増えたときだけ書き込みを止めます。前からある描けない式を残したまま地の文を直す書き込みや、IDを付け直すだけの書き込みは通り、その式は `verification.validation.existingTexIssues` に載せます。前からある描けない式を別の場所へ写して増やす書き込みは止めます。ツール呼び出し自体のレスポンスにも同じ検証結果とpreview PNGが `verification` フィールドとして返り、エージェントはcommitを待たずにその場で確認・自己修正できます。既存内容や承認前のproposalのブロック周辺は `render_block_context`、ページ全体と実際のページ割当は `render_page` で確認します。

## External File Changes

デスクトップ版は `data/documents`、`library.json`、`workspace.json` を監視します。外部エディタや同期ツールが現在開いている `documents/<fileId>.sigmadoc.json` を更新した場合、main process がrendererへ通知し、renderer はSigmaDocを読み直します。

アプリ内編集がdirtyな状態で外部更新が来た場合は、新しい `fileId` の退避教材を作ってから外部変更を反映します。外部削除時は削除済みfileを復活させず、別fileへ切り替えます。

## Excluded Directions

標準実装では、次を採用しません。

- 任意のローカル教材フォルダを直接正本にする方式
- AIエージェントが `lesson.sigmadoc.json` を直接編集する方式
- `localStorage` を教材保存の正本にする方式
- 外部canvas形式を共同編集形式にする方式

同じPC上でAIと連携する場合も、現在は Electron local store と、全プロバイダ共通のMCP proposal経由を通します。

## Testing Strategy

この境界を変えるときは、次を優先して検証します。

- `local-sigma-doc-store` のlibrary / workspace / revision処理
- `local-sigma-doc-proposal-store` のproposal作成・承認・拒否・rebase・revert・検証済み自動承認判定(`shouldAutoApplyProposal`)
- `sigma-doc-mcp-server` の `expectedRevision` とproposal生成
- `ai-edit-shared-runner.ts` の `runMcpEditForIpc`、`mcp-edit-prompt.ts` のプロバイダ別プロンプト、プロバイダ付記
- `groupMcpProposalsForPreview` による会話単位のプレビュー合体・stale分離 (合成で解決できる提案を競合に回さない)
- 三者マージ: カーネル (`three-way-merge.test.ts`)、合成replay (`proposal-replay.test.ts`)、承認と同じreplayから作るプレビュー (`proposal-merge-preview.test.ts`)、作成 → 人間の編集 → 承認 → 保存 → Undo/Redo → 再起動の実アプリ確認 (`tests/electron/ai-proposal-merge.spec.ts`)
- `parseSigmaDocument` / `getDocumentIssues` による保存前検証

AIやMCPから得た入力は不信頼入力として扱い、SigmaDoc正本へ反映する前に必ずschemaと専用validatorを通します。

## Codexの画像生成・画像編集

ChatGPTチャットではCodex app serverのネイティブ画像生成を利用できます。添付画像は`get_attached_media`、教材の既存画像は`get_image_reference`で参照入力を取得し、生成結果を`insert_generated_image` / `update_generated_image`で承認待ち提案へ変換します。承認・却下・Undoは通常の提案と同じ経路です。

`item/completed`の`imageGeneration`結果をElectronでrun/thread/turn/itemごとに取り込みます。元画像は`data/ai-generated-images`に保持し、チャット履歴には512px以下のサムネイルとID参照だけを保存します。拡大時はIPCから元画像を読みます。生成結果は1runにつき8枚、1枚20MiB・最大辺8192px・32Mピクセルまで。教材への提案は既存の画像上限（1枚2MiB・2500万画素、提案全体8MiB）に従い、超過時はプレビューを残して挿入エラーを返します。PNG/JPEG/WebPの実データを検証し、ネイティブデコーダーの異常が本体へ波及しないよう子プロセスでデコードします。

画像の登録は直列化し、turn完了後に取り込みを待ってから、未完の配置提案を1回だけ継続します。生成失敗を自動再試行しません。キャンセル後の通知は捨て、キャンセルしたrunの生成結果を削除します。正常終了したrunの原画像はチャットの再表示用に保持します。提案・承認済みSigmaDocには元画像のdata URLを埋め込むため、Codexの一時生成ファイルには依存しません。教材の直接書き込みや他エージェントの起動制限は維持します。

ローカルCLI 0.153.4のスキーマで`imageGeneration`の`status` / `result` / `savedPath` / `failure`を確認しています。実際の利用可否はCLI・選択モデル・ChatGPTアカウントにも依存し、利用できない場合はチャットで説明します。
