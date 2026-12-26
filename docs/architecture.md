# Architecture

## Summary

このエディタは、教材全体をTeX、HTML、Tiptap JSON、キャンバスライブラリのJSONのいずれかで保存しません。

正本は独自の中立フォーマットであるSigmaDoc JSONです。Tiptap、MathLive、KaTeX、オーバーレイキャンバス、Playwrightは、編集・表示・出力のための部品として使います。

現在の詳細な保存スキーマは [SigmaDoc Schema](sigma-doc-schema.md) にまとめます。

このリポジトリの標準ターゲットは Electron デスクトップアプリです。教材・ワークスペース・フォルダ・AI編集 proposal はローカルファイルを正本にします。

```text
SigmaDoc JSON
  ↓ adapter
Tiptap / ProseMirror
  ↓ user editing
SigmaDoc JSON patch

SigmaDoc JSON
  ↓ page canvas (エディタと共通の唯一のレイアウトエンジン)
確定した紙面DOM
  ↓ ページ帯ごとの切り出し
PDF

SigmaDoc JSON
  ↓ @sigma-studio/editor
controlled Web editor → onChange / onSave → SigmaDoc JSON
  ↓ @sigma-studio/viewer
read-only React pages + static overlay SVG
  ↓
host-owned mathematics website

SigmaDoc JSON
  ↓ PageCanvasEditor
TextFlowEditor + page metrics + overlay view cache
  ↓
page sheets / visible pages / editable overlay

SigmaDoc JSON
  ↓ overlay canvas
shapes / graphs / tables / images → SVG or live React preview
```

Web組み込みの公開境界は、閲覧専用の`@sigma-studio/viewer`と編集用の`@sigma-studio/editor`です。EditorはRead専用の`SigmaDocViewer`を再exportし、デスクトップ版の`EditorShell`を同じ実装のままcontrolled SigmaDocへ接続する`SigmaDocEditor`を追加します。Electron workspace/library、AI/MCP、認証は接続せず、教材の取得、権限、routing、保存、更新通知はホストサイトが所有します。編集結果は完全なSigmaDocとして`onChange` / `onSave`へ返します。閲覧だけが必要なホストは`@sigma-studio/viewer`を直接利用できます。

正本となる意味型は`apps/desktop/src/features/document/model`に置きます。公開パッケージの構造型は`packages/viewer/src/types.ts`から配布し、型互換testでfeature modelとの一致を検査します。デスクトップの既存import pathである`apps/desktop/src/types/sigma-doc.ts`はfeature modelを再exportする移行用facadeです。runtimeの正当性は引き続き`src/lib/sigma-doc-schema.ts`で検証し、型定義だけを信頼して外部JSONを表示・編集しません。

AI編集は派生レイヤーです。SIGMA AI、ChatGPT（Codex）、Claude、Antigravityは、同じローカルMCPサーバーのツールを通して教材を扱います。内蔵AIのモデルに接続する中継と、教材を読むローカルMCPの接続は別です。詳細は [内蔵AIの構成](sigma-ai.md) を参照してください。

デスクトップのAI権限は「読み取りのみ」「承認を求める」（既定）「自動で適用」の3段階です。「読み取りのみ」ではMCPサーバーが書き込み系ツールの実行を拒否します。教材本文や図形を編集するツールは、`expectedRevision` を照合して承認待ちの提案を作ります。「自動で適用」では条件を満たす検証済みの提案をデスクトップ側が承認します。権限の保存と自動承認の条件は [ローカルAIとの協調](local-ai-collaboration.md) の「AIの権限」を参照してください。

教材編集ツールは `verification` に検証結果と、生成できた場合は紙面のプレビューを返します。提案は発行元の実行（`runId` / `roomId`）に帰属し、古くなった提案は現在のrevisionへの再適用を試せます。実行中のrunは `ai-edit:cancel` で中断できます。

AI編集toolの拡張計画は `docs/ai-edit-tool-roadmap.md` に置きます。図形挿入の強化、既存教材編集tool、設定で有効化するWeb research / shell / MCP / connector capabilityはこの計画に沿って追加します。

本文の分割、続きの編集所有権、配置 snapshot と計測の版管理は [flow-pagination-architecture.md](flow-pagination-architecture.md) を参照してください。

## 任意の共同編集

明示的に共有した教材だけは、同じYjs履歴をElectron main・renderer・教材ごとの同期サーバーで複製する。SigmaDocの意味スキーマは維持し、JSONは表示・検証・書き出しの投影として扱う。ローカル専用教材は従来どおりJSONが正本で、ログインやサーバー接続を必要としない。

`features/document-session/contracts.ts` は汎用の編集・履歴・保存・一時selection契約。DesktopEditorが外側から共有sessionを注入する。純粋なdocument/rendering coreと公開Editor/ViewerへYjsやクラウドの実装を持ち込まない。共有中の通常保存はmainのjournal flushへ置き換え、古いJSONのwatcherやrevision整数を共有状態への上書き経路にしない。mainはsessionを登録したらその場で `reset` で知らせ、初回の同期を待たずに開く (編集はjournalに積み、同期が通ったら送る)。編集面は共有教材を読み込んだらsessionが届くのを待ってから表示し、接続は待たない。sessionの無い共有教材はJSONで編集させない (`features/document-session/writable.ts`)。

共有AIは本人のローカルMCPがmainの現在の投影を読み、private proposalを既存UIへ返す。承認時はサーバーで権限・上書きする対象のハッシュ・冪等操作IDを検証する。`mergeBasis`を持つ提案は、承認の直前に同期した文書へローカルの承認と同じ三者マージを当て、書き換えたdraftと、合成した単位・書き換えたdraftが上書きする対象とアンカーを今のハッシュにした事前条件を送る (合成できない対象とページ設定は元のハッシュのまま。AIが読んだだけの参照元と依頼時の選択範囲は事前条件にしない (MISS R24)。承認の記録の形式は変えない)。同期から承認までの間に入った編集でサーバーが断ったら、同期して合成し直す (最大3回)。共有中は従来の長時間予約と自動rebase/自動承認を使用しない。UndoはYjsの選択的履歴へ接続する。

共有カタログの読み取りはElectron mainの`DesktopSharedCatalog`が所有する。表示中の初回差分取得は5秒後で、revisionが変わらなければ間隔を倍増して最大30秒にする。revision更新の観測と明示的な再取得では5秒に戻す。失敗時はequal-jitter付き指数バックオフを最大60秒まで使い、`Retry-After`があればその最小待機時間も守る。画面が非表示の間は次の取得を予約しない。能力情報・差分・ローカル走査は同時に読む。能力情報は30秒だけキャッシュし、明示的な更新と変更操作の後にだけ再取得する。共有者の取得は同期と並列に行い、キャッシュ済みの対象が同期中に失効した場合は同期後の状態で判定し直す。フォルダ・ワークスペースの共有は、親を先に確定できるようフォルダを順に、教材の本文アップロードは最大4件を並列に処理する。ローカルのカタログキャッシュは内容が変わったときだけ`fsync`付きで書く。

共同編集の操作手順は Web の使い方ガイドの[「共同編集」](https://sigma.chocoschools.com/docs/sharing/)、ガイドにない細かな動作は [共同編集の細かな動作](collaboration-user-guide.md) を参照。

本文のローカル選択は `DocumentSession.setSelection/getSelection` を通す。共有sessionは他端末の更新とundo/redoの直前にYjsの相対位置を作り、適用後の位置を投影へ渡す。Tiptap adapterは更新後の文書と選択を同じtransactionで反映し、遠隔更新をローカルの編集履歴へ追加しない。日本語変換中の遠隔更新は既存のcomposition待ちを通す。ブラウザは選択をすぐ動かすが、ProseMirrorは1フレーム後の`selectionchange`で知り、その間のdispatchは古い選択を画面へ書き戻す。sessionは更新の直前に`subscribeBeforeUpdate`で編集面へ知らせ、編集面は`readBrowserSelection` (`components/tiptap/document-projection.ts`) で選択を読んで渡す。利用者の操作によらないdispatch (他端末のカーソル・改ページなどの装飾の描き直し) も、直前に同じ関数を呼ぶ。

数式は1式全体を共有の更新単位にし、MathLive内部のキャレットはローカル入力欄が持つ。`inline-math-edit-request.ts` は要求元editorと数式IDを保持し、実行時に現在位置を解決する。紙面上の宛先は `editor-input-target.ts` のポートから既存の `caret-router.ts` に問い合わせ、同じIDを持つ全複製へ編集要求を配らない。選択された数式パネルもその入力元のコールバックだけを更新する。投影はブロック・数式のIDを保って差分を適用し、変更されていない数式の入力欄を作り直さない。

## Module Boundaries

ディレクトリ構成は、リポジトリ全体を `models` / `views` / `controllers` に分ける方式ではなく、feature単位を基本にします。各featureの内部では必要に応じてModel・Controller・Viewを分けますが、正本となるmodelと描画coreはUIやデスクトップ固有機能より内側に置きます。

```text
apps/desktop/src/
├─ features/
│  ├─ document/          SigmaDocの意味型、overlay型、validation、純粋操作
│  ├─ drawing/           headlessなtool・interaction・angle/bounds・resize
│  ├─ rendering/
│  │  ├─ core/           render model・SigmaDocの純粋解釈・DOM非依存の寸法推定
│  │  └─ adapters/
│  │     ├─ react/       本文・図中文字・印刷で共有する静的React描画
│  │     ├─ svg/         headless serializerとReact静的描画binding
│  │     └─ *.ts         HTMLなど出力形式のserialization
│  ├─ text-editing/      本文編集のheadless model・host/editor契約
│  ├─ ai-edit/           AI状態を汎用editor extensionへ変換するdesktop feature
│  ├─ webmcp/            WebMCP登録・ドラフト適用・状態通知のcomposition
│  ├─ pocket/            編集画面の上の一時置き場 (複数・何度でも持ち運べるクリップボード) の状態・転送・面
│  └─ right-dock/        キャンバス右のサイドバー (タブ列とHub。ファイル / ブラウザ / サイドチャット) の状態と面
├─ components/
│  ├─ editor/            本文・page・overlayの編集View/Controller
│  ├─ tiptap/            Tiptap固有の編集adapter
│  └─ print/             専用print View
├─ lib/                  desktop application serviceと既存互換adapter
└─ app/                  composition root
```

依存方向は次の通りです。矢印の左側だけが右側をimportできます。

```text
app / desktop features / editor UI
                 ├─→ rendering adapters ─→ rendering core
                 ├─→ drawing ──(types + limited font facade)─→ features/document
                 │       └─→ rendering core
                 └─→ features/document

features/ai-edit ─→ generic editor-extension contracts
features/text-editing ─→ features/document / rendering core
base text/overlay editor ─×→ AI store / AI feature internals
```

本文modelは文書の純粋な操作とrendering coreの問題表示判定も使います。
drawingのdocument依存は型のみを原則としますが、既存の`text-shape-font.ts`には
`document/overlay-text-font.ts`の単位変換を再利用するruntime参照が1箇所あります。
境界テストはこの参照元とexport名を限定して固定しており、一般のruntime依存を許可するものではありません。
drawingからrendering coreへの依存は公開入口の純粋なhelperに限定し、逆方向は禁止します。

境界ごとのルール:

- `features/document` はReact、Next.js、Tiptap、editor component、AI、`types/sigma-doc.ts`をimportしません。comment model、overlay snapshotのvalidation・migration・group正規化・graph migration・anchor補正・patch/remove/upsertに加え、コメントCRUD、top-level blockの挿入・重複ID修復、running regionと余白のresize遷移もここに置きます。UI、AI、MCP、Electronは同じ公開APIを使います。`types/sigma-doc.ts`は、新しいdocument featureの型を再exportする移行用facadeとしてだけ残し、productionコードからは参照しません。
- `features/drawing` はtool選択、interaction mode、角度・shape bounds、hit test、move/rotate/resize、point/arc編集、snap geometry、align/distribute/page内補正、anchor座標解決、曲線・line・polygon・callout・image crop・graph layoutといったheadless geometryを所有します。依存先は`features/document`の型とrendering core公開入口の純粋helper、上記の既存font単位変換facadeに限定し、React、Tiptap、AI、Electron、editor componentはimportしません。documentやrendering coreからdrawingへの逆依存は禁止します。DOM測定、event、pointer capture、group-awareなstack順変更の配線はUI/application adapter側に残します。
- `features/rendering/core` はReact、Tiptap、KaTeX、HTML、AI、componentを知りません。正本の`InlineNode`と`OverlayRichTextDocument`から中立なread-only render modelへの変換、囲み文字runの分割・スタイル解釈、overlay textのDOM非依存な寸法推定、問題エリア段組み、overlayのpage window/slice計算を純粋かつ同期的に行います。DOM実測値やshape boundsは入力として受け取り、coreからdrawingや出力adapterへ逆依存しません。
- `features/rendering/adapters` は出力境界を担当するため、HTML、React、SVGなど特定の出力形式をimportできます。HTMLのescape・serialization、KaTeX生成callbackの呼び出しはadapter側に閉じ、coreからadapterを参照しません。`adapters/react`の`InlineContent`、`MathPreview`、`Graph2DPreview`、`OverlayRichTextPreview`を本文・図中文字・印刷の共通read-only描画に使います。`adapters/svg`はheadless serializerへ数式・グラフの静的rendererを注入し、AI preview・素材・page表示・印刷が同じ公開入口を使います。旧componentパスは互換facadeだけにします。
- `features/text-editing` は本文編集のReact/Tiptap非依存なmodelとhost/editor間の契約を所有します。改ページと境界削除、段組み、本文block探索、box tree、問題番号表示値、本文flowの挿入・置換・ID正規化、全文検索・置換、command query、editor同期key、選択IDの包含判定などSigmaDocだけで決まる操作と、外部所有の本文範囲を表示するevent名・blockごとの範囲解決はここに置きます。`PageCanvasEditor`はDOM selection・pointer・focusの配線、`TextFlowEditor`とTiptap extensionはProseMirror command・Decoration生成・event購読だけを担当します。
- 用紙preset、正規化、寸法、簡易pagination、header/footer自動調整とresizeは`features/document/application`が所有します。`lib/page-layout.ts`、`lib/page-running-region-layout.ts`、`lib/line-height.ts`は移行用facadeであり、productionコードはdocument featureの公開入口を使います。
- Tiptapとの編集変換は`lib/tiptap-adapter.ts`を明示的な境界として維持します。overlay text/calloutも`OverlayRichTextDocument.blocks[].children`にsemanticな`InlineNode[]`を保存し、Tiptap JSONは編集セッションの開始・更新時だけadapterで生成・回収します。静的rendering、検索、AI、MCP、SVG/PDFはTiptapを経由しません。
- `TextFlowEditor`、`RichTextEditor`、`PageCanvasEditor`、`OverlayCanvasEditorClient`、`shape-renderer`は、AI run、proposal、provider、停止処理を知りません。編集禁止と追加表示は、汎用的な`TextFlowEditPolicy`、`OverlayEditPolicy`、`OverlayShapeDecoration`、`PageCanvasEditorExtension`として受け取ります。AI固有lockをgeneric overlayへ投影していた旧互換層は置かず、`features/ai-edit`がこれらの契約へ変換します。
- AI固有のhook、文言、停止操作、shimmer表現、proposal表示・決定モデルの組み立ては`features/ai-edit`が所有します。AI featureから汎用editor契約を利用する方向だけを許可し、`EditorShell`にはIPC・保存・React stateなどの副作用配線だけを残します。
- featureを跨ぐ参照は公開入口を優先し、別featureの内部ファイルへ依存しません。移行中のadapterだけは、その目的が明確な場合に限定して例外とします。
- `TextFlowEditor.tsx`はcompositionとTiptap event wiringを担当し、SigmaDoc block操作・同期判定・正規化は`features/text-editing/model/`、手動改ページ遷移は`features/text-editing/application/`に置きます。`components/editor/text-flow/`にはTiptap document adapterとtransaction、DOM操作、UI契約、旧pathのlogic-free互換facadeを置きます。
- スラッシュコマンドの候補定義・絞り込み・順位付けは`text-flow/slash-command-model.ts`、ProseMirror selectionからのquery計算・キー操作・transactionによる実行は`slash-command-controller.ts`が所有します。汎用query解析は`features/text-editing`の公開APIを利用し、popoverは表示、TextFlowEditorはevent配線とstate保持を担当します。
- 本文系editorに共通するTiptap書式commandとtoolbar stateの変換は`components/tiptap/text-format-controller.ts`に集約し、`TextFlowEditor`と`RichTextEditor`は対象selectionとblock種別だけを渡します。このcontrollerはReact、AI、editor compositionを参照しません。
- 本文のTiptap属性、段組・container node、ID修復は`components/tiptap/sigma-doc-text-attributes.ts`、`sigma-doc-container-extensions.ts`、`sigma-doc-text-identity.ts`が所有します。ProseMirror node照会は`node-queries.ts`で共有し、schema利用者やそのテストがReactの`TextFlowEditor`をimportする必要をなくします。旧controllerからのexportは互換入口として維持します。
- `PageCanvasEditor.tsx`はpage compositionとDOM測定・event wiringに限定し、TextFlow編集結果のSigmaDocへの調停、再帰的なID正規化、問題エリアやrunning regionの遷移、inline contentの区間構成は`components/editor/page-canvas/`の純粋modelへ置きます。
- 手書き (SigmaDoc 2.1) の正本は文書直下の `ink` と本文の図形の並びの `inkLayer` です。編集面 (`PageCanvasEditor`・図形の層・ノートの道具) は `lib/notebook-ink.ts` の `expandInkOverlay` で層を線 (`InkLine`、保存しない `props.ink`) に広げて扱い、`EditorShell` の図形の書き込みが `foldInkOverlay` で `ink` と層に畳み直します。三者マージも広げた形どうしで比べます。点が変わらない線は筆跡のデータを書き直しません。手書きを数式に変える「数式に変換」の読み方 (`FormulaReader`) は `EmbeddedEditorHost.formulas` で外から受け取り、編集画面はAIも通信も知りません (iPad版は `apps/ipad/ai/useFormulaReader.tsx`)。読み終えるまで `ink` には触れず、線を消すことと数式の箱を入れることを1つの変更で書きます (`notebook/written-formula.ts`)。
- 区間の開始 (`pageSection`) は組版では高さ 0 の印のユニット (`data-page-section-id`) です。`build-flow-model` がそれを `sectionStart` の改ページと印に変え、`place-flow` は文書の先頭以外で必ず新しい紙を始めます。印は中身に数えないので、開始の直後のブロックの手動改ページは紙を増やさず、空の区間は白紙 1 枚になります。ページ割りのエンジンは 1 つのままです。
  計測のlifecycleは `use-page-canvas-measurement.ts`、可視範囲は `use-page-canvas-viewport.ts`、
  選択は `use-page-canvas-selection.ts`、running regionと余白のpointer処理は `use-page-canvas-regions.ts`、
  コメント座標は `use-page-canvas-comments.ts` が所有します。計測ownerはcontent・geometry・surface・spaceAfterの
  portを受け取り、既存のprobe→build→place→plan→adoptを一度だけ実行します。observer・frame・font通知と
  drag listenerは文書切替・unmount時に無効化し、純粋modelやPDF用の別ページ割りを作りません。

- overlayのread-only shape rendererとinteractive shape editorは別moduleにします。`shape-renderer.tsx`、`text-shape-editor.tsx`、`table-shape-editor.tsx`から`OverlayCanvasEditorClient.tsx`への逆importは禁止し、canvas controllerだけが各Viewを組み立てます。
- 3D spec・cameraの更新、preview hashの検査、配置更新、設定パネルへの選択通知の発行と終了時クリアは`overlay-canvas/use-graph3d-controller.ts`が所有します。canvasから最新snapshotのrefと保存・履歴callbackを受け、camera操作と派生previewを同じUndo区間に保ちます。いつ絵を撮るか、保存済みの絵を撮った絵に替えてよいかは`overlay-canvas/graph3d-picture.ts`だけで決めます。canvasが消えた後に残った撮影は、`PageCanvasEditor`が持つ`overlay-canvas/graph3d-picture-finisher.tsx`が画面の外で終え、`editor-shell/graph3d-picture-document.ts`がdocumentへ入れます（`docs/pdf-parity-architecture.md`の「3D図の静止画」）。
- `EditorShell.tsx`はcomposition rootとして残し、素材取得、toolbar正規化、page navigation、workspace request、ブロックスタイル変換など単独で検証できるapplication logicは`components/editor/editor-shell/`へ切り出します。
- コメントCRUDのUI協調は`editor-shell/use-comment-actions.ts`、AI宛コメントのprovider実行は`features/ai-edit/application/use-comment-ai-run.ts`が担当します。コメントの純粋な変更は`features/document`に残し、hostのcommitを通して履歴・保存へ反映します。
- AI提案の適用・拒否・復元・取消とfeedbackは`features/ai-edit/application/use-ai-proposal-actions.ts`に置きます。保存待ち、busy区間、render時の対象一覧と実行時の最新ref、部分成功後の復旧順を保持し、文書採用・Undo・revision更新はEditorShellのcallbackへ委ねます。公開Editorでは同じexportをAI無効adapterに差し替えます。
- キャンバス右のサイドバーは`features/right-dock/`が所有します。サイドバーは「開いているページ」のタブ列1本で、固定の3タブは持ちません。「+」で開くHub (新しいタブ) からファイル・ブラウザ・サイドチャットを選ぶと、Hubの場所がその面に置き換わります (Hub・ファイル・サイドチャットは1つだけ、ブラウザのページは複数)。開閉・ページの並び・見ているページ・幅は`model/right-dock-state.ts`の純粋な遷移で、EditorShellは状態を1つ (`rightDock`) だけ持ちます。ブラウザのタブはメインプロセスが正本で、`view/RightDockHost.tsx`がその一覧を購読してページの並びへ映します (タブの追加・削除・前面化はブラウザ側から届き、ドックが勝手に増減させません)。AIのサイドチャットが開いている状態は「ドックがチャットのページを見せている」ことそのもので、別のフラグを持ちません。サイドチャットは本文と同じ大きさのタブにはせず、常にこのドックの面として開きます (旧`aiWorkspaceTab`の生成は廃止し、保存済みレイアウトの読み込みだけ互換のために残します)。ドックは本文の列 (`.workspace`) ではなく`.app-shell`の右の列に置き、ウィンドウの最上端から最下端まで全高で、左の列 (タイトル・メニュー・本文・ステータスバー) と横に並びます。開く入口はタイトル行の右端 (`chrome.shared.rightDockToggle`) で、閉じている間にウェブのページが開いていれば、その一覧のカード (`view/RightDockPeek.tsx`) をキャンバスの右上に出し、選ぶとそのページで開きます。左の列が狭くなったときのクロームの縮め方は`editor-shell/use-compact-chrome.ts`が決めます。コメントは、デスクトップ版では本文の右横の欄 (`PageCanvasEditor`の`commentPanel`) もホワイトボードの`CommentDock`も使わず、`components/editor/CommentRail.tsx`がキャンバス右上に浮かぶカードの並びとして描きます (サイドバーの内容のカードはこの並びの先頭へ`createPortal`で差し込みます)。並びの置き方 (用紙の右に余白があるか・各コメントの対象の位置) は、EditorShellが渡す本文のキャンバスを`comment-rail/use-comment-rail-layout.ts`が測って決め (紙面は`.app-shell`の外の固定のportal先に描かれるので、並びの側からDOMをたどって探さない)、判定の純粋な部分は`comment-rail/rail-fit.ts`と`anchor-placement.ts`に置きます。ブラウザ版と埋め込みは従来の右横の欄のままです。版履歴は引き続き本文の右の列を使うため、ドックと版履歴はどちらかを開くともう一方を閉じます。`AiEditorHost`はインラインの浮動パネルだけを担当し、`AiEditPanel`は常に1か所 (インラインならportal、サイドチャットならドックの面) にだけ描いて、実行中の状態を失わないようにします。
- 編集画面の上の「ポケット」は`features/pocket/`が所有します。選んだ文章・図形・ブロックを、**コピーと同じ内容**で複数溜めておき、別のページや別の教材へ何度でも挿入するための一時置き場です。ポケットは教材ではなくアプリの作業台なので、SigmaDoc・履歴・共同編集・保存・IPCのどこにも載りません (共有教材でも相手には見えず、再起動で空になります)。項目はコピー時の変更不可のクリップボード内容と、そこから決めた転送先 (`PocketItem.transferTarget`: `page` / `caret`) を持ちます。転送先をプレビューや現在のフォーカスから逆算しません。挿入ごとのID振り直しは通常の貼り付けが所有し、ポケットの内容は書き換えません。状態は`application/pocket-store.ts`のモジュール変数 (`useSyncExternalStore`) が持つだけで、`architecture.test.ts`が`localStorage`・`desktopAPI`・`fetch`などの書き出し先を実装に持ち込ませません。項目の中身は専用の直列化ではなく、**コピー時に編集面が`copy`イベントへ書いたクリップボードそのもの** (SigmaDocのpayload・HTML・プレーンテキスト・本文sliceの4種) です。入れるときは自前の`DataTransfer`に向けて合成した`copy`を使います。文章・ブロック・数式の挿入は、同じ内容の`paste`をフォーカス中の編集面 (無ければbody) へ送ります。表・図形・画像・グラフ・グループは、クリックもドロップも共通の紙面操作 (`pasteShapes`) へ渡します。ID再採番、Undoのまとまり、AIロックや読み取り専用の扱いは通常の⌘C/⌘Vと同じ受け手が決めます (`pocket-transfer.ts`)。OSのクリップボードは書き換えず、「最後のSigmaコピー」の記憶 (`preserveLocalEditorClipboardPayload`) も元へ戻します。紙面の窓口へ直接渡すことで、本文エディタに図形の貼り付けを奪われることも、表セル・図中文字のフォーカス状態を理由に挿入を見送られることも防ぎます。カードは**ドラッグして落とした場所へ入れる**こともできます。ブラウザ標準のドラッグ (`draggable`) は使いません: ポケットは「押しても本文のキャレットと選択を動かさない」ために`mousedown`の既定動作を止めており、止めるとブラウザはドラッグを始めず、既定動作を許すと焦点が本文から外れてクリックでの挿入が壊れるためです。代わりに`application/pocket-pointer-drag.ts`がポインタの動きから自前でドラッグを組み立て (しきい値・Escで取り消し・ゴースト)、指している場所へ標準のドラッグと同じ`dragover`/`drop`を合成して送ります (運ぶのは項目のIDだけで、本文や HTML は載せません。載せると落とし先の本文エディタが自分で挿入して二重になります)。受け口は紙面 (`PageCanvasEditor`の`externalDrop`、ファイルのドロップと同じ場所) で、座標の変換だけを紙面が持ち、何が起きるかはポケットが決めます (`dropPocketItem`)。落とし先が本文の上ならそこへキャレットを置いて通常の貼り付けと同じ経路で入れ (図形のレイヤーが本文を覆っているオーバーレイ編集中も、覆う要素を一時的にヒットテストから外してキャレット位置を求めます)、図形は落とした位置が中心になるように紙面へ置きます (`pasteShapes`要求の`centerAt`。ブロックのアンカーは外し、置いた場所に留めます)。紙面の座標系と図形の追加は編集画面が知っているので、ポケットは窓口 (`registerPocketPageHost`) だけを持ち、実装は`components/editor/editor-shell/use-pocket-page-host.ts`が登録します。**本文を持たない紙面 (ホワイトボード) では、本文のコピー (文章・ブロック・数式) を文章の図形 (オーバーレイ) として置きます** (`overlay-canvas/clipboard-overlay-payload.ts`が本文と同じ変換で`OverlayTextBlock`へ直し、図形の貼り付けと同じ経路で ID の振り直し・Undo・選択を行います)。クリックでの挿入は見えている範囲の中央に置きます。ホワイトボードは、パンで原点より左上 (負の座標) も見えるので、見えている場所へ置くときは紙のサイズ (20000px) への押し戻しを外します (`pasteShapes`要求の`unbounded`。外さないと、パン後に貼った図形が原点へ押し戻されて画面の外へ出る)。紙の上へのドロップは、従来どおり紙の中へ引き戻します。ポケットを使わない通常の貼り付け (⌘V・メニューの貼り付け) も同じで、ホワイトボードでSigmaの本文のコピー (問題・本文ブロック・数式) を貼ると、`editor-shell/clipboard-events.ts`が**テキスト部分だけ**を文章の図形にして見えている範囲の中央に置きます (番号・枠・タグは付かない)。編集中の文章の図形・入力欄・ダイアログ・素材ダイアログへの貼り付けと、他のアプリから来た文字は対象にせず、本文と図形が混在したコピーは従来どおり図形だけが貼られます。問題・囲み枠・段組は図形に入らないので、中のブロックを**ブロックのまま順に**並べて持ち込みます (問題は紙面の並びの導入文→問題文→ヒント→解答。段落・リスト・数式・書式は保たれ、番号・枠・タグは落ちます。1つの段落に連結はしません)。**ポケットは開閉で高さが動きます**: `--editor-pocket-height`を`@property`で長さとして登録し、`.app-shell`でそのトランジション (280ms) をかけるので、バー・紙面・ホワイトボードの高さの計算 (どれも同じトークンを引く) が同じ速さで揃って動きます (どのフレームでもバーの下端と紙面の上端が一致する)。バーの中身 (`.panel`) は開き切った高さ (`--editor-pocket-open-height`) のまま下端に揃えて、はみ出す分を隠します。閉じるときは、動きが終わるまで開いた中身を描き続け (`data-closing`、押せない)、終わってから畳んだ姿に切り替えます。`prefers-reduced-motion`では一瞬で切り替えます。**畳んでいるポケットは高さ0の段**で、件数だけの小さなチップを上部の真ん中へ重ねて出し続けます (ホバーを待たない。空のときはポケットごと出さない)。紙面は押し下げません。上部中央には「設定 > 表示」の絞り込みチップも出るので、両方あるときは`.app-shell`の`data-pocket`と`data-problem-display`を見て、真ん中の線を挟んで左にポケット・右に絞り込みを並べます (ポケット側は`--editor-pocket-chip-shift`を`translate`で読むだけで、絞り込みのことは知りません)。入れたとき (選択バーのボタン・⌘⇧C・コマンド・バーのボタンのどれでも) は、**選んでいた部分が新しいカードへ飛んでいきます**。出発点は編集画面が窓口の`getSelectionRect` (選ばれた図形の外接と文章の選択範囲の外接) で答え、着く先は新しいカードの位置です。ポケットが閉じていたときは、開く動きが終わって着く先のカードの位置が決まってから飛ばします (動きの最中は紙面もカードも動いているため)。着く先のカードと同じ姿のものを`transform`と`opacity`だけで運び、飛ぶ間は本物のカードを隠し、着いたらはずませます。選択の位置が分からないとき・動きが使えないとき・`prefers-reduced-motion`のときは出しません。カードの描画は`view/PocketPreview.tsx`で、本文は紙面と同じ静的描画 (`PrintBlock`、ブロックIDは付け替え済みで紙面の同じID要素と取り違えない)、図形は`exportOverlaySvg`の結果を`<img>`のdata URLとして描きます (DOMへ文字列を展開する注入点は増やしません)。紙面の高さは、`.app-shell`の2本目のグリッド行と`--editor-pocket-height` (表示しない間と畳んでいる間は0px、開いた並び88px) が決め、`.workspace`・`.document-paper`・`.page-mode`の`calc(100vh - …)`がクロームやステータスバーと同じようにこれを引きます。Backstage表示中と埋め込みEditorでは出しません。
- アプリ内ブラウザのページ面は、レンダラの`<webview>`ではなくメインプロセスの`WebContentsView` (`electron/browser/`) が描きます。`<webview>`は本体で`webviewTag`を有効にし、CSPの`frame-src 'none'`を緩める必要があるためです。ページは専用パーティション、`sandbox`、`contextIsolation`、preloadなしで動き、本体のIPCとNodeには届きません。権限要求 (カメラ・位置情報など) は既定で拒否し、http(s)以外への遷移は止めます。レンダラは位置 (`setViewport`) と操作だけを送り、状態 (タブ・ダウンロード) はメインが正本です。URLか検索語かの判定は`tldts`、ダウンロードの重複回避は`unused-filename`に任せ、保存先は「ダウンロード」フォルダで、開く・フォルダで表示するはメインが追跡するIDからだけ受け付けます。ネイティブビューはDOMより手前に描かれるため、`use-native-overlay.ts`がダイアログ・メニュー・選択リストを検知し、開いている間は静止画に置き換えてページ面を隠します (ドック内の候補・ダウンロード一覧も同じ)。新しい浮動UIを本文の右側に出すときは、`role="dialog|menu|listbox"`か`data-native-overlay`を付けてください。
- Claudeのモデル一覧は固定値を持たず、Claude Codeが`~/.claude/cache/model-catalog/`に保存している一覧を`electron/claude-model-catalog.ts`が読みます。今のラインナップは`sonnet`などの別名を選択肢のidにして新しい版へ自然に追随し、旧版は完全なモデルIDで固定します。読めないときだけ、`--help`の別名 (版番号なし) に縮退します。
- 拡張機能 (署名付きのパッケージをクラウドから取得して動かす仕組み) は`electron/plugins/`が所有します。取得・検証・更新・権限は`manager.ts`、署名とカタログの形は`manifest.ts`、実行は`worker-runner.ts`、保存先とログインへの接続は`host.ts`、IPCは`electron/ipc/plugins.ts`です。描画側との境界は`lib/extension-contracts.ts`と`lib/plugin-status-contracts.ts`だけで、拡張機能の名前・メニューの文言・対応ファイルの種類は、署名付きカタログのデータとして届きます (アプリのコードには書きません)。拡張機能が足した取り込みは`EditorShell`が`useExtensionMenu`で購読し、「取り込む」の一覧 (`components/transfer/import-kinds.ts`) がアプリの行の後ろに並べます。詳細・信頼の根・メニューの書式は`docs/extensions.md`を参照してください。
- 教材の出力と取り込みは`components/transfer/`が所有します。並ぶ形式は`output-formats.ts`と`import-kinds.ts`の一覧だけで決め、ファイルメニュー・Backstage・コマンドパレット・ショートカット・メニューバーは、どれも同じダイアログを開くだけです (形式ごとの入口を作りません)。ダイアログは選ぶことと見せることだけを持ちます。出力は`editor-shell/use-document-print-controller.ts`が形式に応じて行い、取り込みは`import-files.ts`がファイルを教材へ変換し、`editor-shell/use-document-file-commands.ts`が開いている教材か新しい教材へ入れます。教材一覧では`components/workspace/WorkspaceImport.tsx`が、見ている場所に新しい教材を作って編集画面で開きます (別のページなので、除いた所などの知らせは`lib/import-notes.ts`が受け渡します)。PDFは、変換も選んだ直後の1ページ目の絵も、教材から切り離した読み取り用のプロセス (`electron/pdf-reader-process.ts`) が描きます。前に使った形式は`lib/transfer-preferences.ts`がこの端末に覚え、SigmaDocには書きません。
- 書体メニューは、このPCに入っている書体に合わせます。一覧は`electron/local-fonts.ts`の`LocalFontService`が、メインウィンドウの`queryLocalFonts` (Local Font Access) で**名前・スタイル・PostScript名だけ**を読んで返し (書体の中身は読まず、保存・送信もしません)、`local-fonts:list`のIPCと`window.sigmaLocalFonts`で画面へ渡します。画面側は`lib/local-font-menu.ts`が、入っていない固定の選択肢を外し、固定の選択肢に無い入っている書体を「このPCのフォント」にまとめます。**読めないとき (非対応・失敗・0件) は`null`**を返し、画面は固定のメニューのままにします (空の一覧を返すと「何も入っていない」と受け取られて、メニューが空になるため)。権限 (`local-fonts`) は信頼できるメインウィンドウの最上位フレームにだけ許し、それ以外の権限はElectronの既定のままです。
- AIパネルの表示・portal・catcherと位置は`features/ai-edit/view/AiEditorHost.tsx`、drag中のrefと確定位置は`use-ai-inline-drag.ts`が所有します。`AiEditPanel`の文書・参照・提案propsはEditorShellで組み立てたchildrenとして渡し、表示だけのownerへ巨大な文書contextを渡しません。同じ表示modeの再描画・session更新ではpanelをremountせず、新sessionは古いdrag位置だけを無効にします。pointerup/cancelのcapture解除・cursor復元・focus順は既存どおりです。

- 範囲スクリーンショットは`components/editor/region-capture/`が所有します。⌥⇧ (Option/Alt + Shift) を押しながら紙面をドラッグすると (コマンドパレットの「範囲をスクリーンショット」なら、キーなしの次の1回のドラッグ)、windowのcapture段階でポインタを奪って範囲を選び、枠のそばにコピー・保存・差し込まれた操作のバーを出します。入力と状態は`use-region-capture.ts`、描画は`RegionCaptureLayer.tsx`、幾何と入力判定は純粋な`region-capture-model.ts`です。撮影はレンダラーでDOMを描き直すのではなく、メインプロセスの`webContents.capturePage` (IPC `app:capture-region`。入力検査と縮小計画は`electron/capture-region.ts`) で描画済みの画面そのものを取るので、数式・図・画像・TikZも見たまま入ります。撮る瞬間に枠・バー・選択ポップオーバーを隠し、隠した画面が描かれてから撮る順序は`tests/electron/region-capture.spec.ts`が実画素の比較で守ります。描かれたかどうかは、フレームの数では決めません (紙面が重いと、枠の残った画面を描いている間にも次のフレームが来ます)。`waitForNextPaint`が目印のアニメーションを1つ足し、それが始まるのを待ちます。汎用の撮影層はAIを知りません。「AIに聞く」は`features/ai-edit/view/AiScreenshotAskButton.tsx`を`AiPageCanvasEditor`が`actions`として差し込み、撮った画像 (長辺2048px) を`useAiPendingAttachments`に積みます。入力欄の下書きは会話の切り替えやパネルの開き直しで作り直されるので、画像は下書きの外に持ち、`AiEditPanel`の`pendingAttachments`として入力欄の添付の先頭に差し込みます (送信・×・インラインのAI面を閉じるまで残ります)。AIのインライン面の透明な幕には`data-region-capture-passthrough`を付け、面を開いたまま下の紙面から範囲を始められるようにしています。保存は`file:save-to-downloads` (保存ダイアログなし) で、許可拡張子に`png`を加えています。名前だけでなくPNGの署名も検査します。

WebMCPの登録とドラフト適用を組み立てるReact境界は`features/webmcp/view/WebMcpBridge.tsx`です。
汎用editorはWebMCPやAIの状態を所有せず、compositionから汎用extensionを受け取ります。
履歴と通知の型・event名は`features/webmcp/model`に置き、dockはcontrollerをimportせずに通知契約だけを読みます。
旧`components/editor/webmcp/WebMcpBridge.tsx`と`webmcp-history.ts`は再exportだけの互換入口です。

Electronの提案保存は`electron/local-sigma-doc-proposal-store.ts`がファイルI/O、排他、監視、通知を所有し、
`electron/proposals/`が契約、鮮度判定、再適用、選択的な取り消しを所有します。
後者から保存ストアへは依存しません。既存のストア入口からの型・関数exportは維持し、
モデルの入出力テストと、一時ディレクトリを使う保存・IPCテストを分けて検査します。
承認の協調処理は`electron/proposal-approval.ts`が所有し、mainとstorage IPCが同じcoordinatorを使います。
proposal lock、document lock、再検査、replay、revision付き保存、提案解決をこの順で進めます。
単体承認と一括承認の通知順・部分失敗の違いは各入口に保持し、Electronを起動せず実ファイルストアで検査します。

### AI提案の表示と三者マージ

提案は作成時に、上書きする単位 (置換・削除するブロック、更新・削除する図形) の元の内容を`mergeBasis`として保存します。承認は「元の内容 (base) → 今の文書 (人の編集)」と「base → 提案 (AI の変更)」を三者マージした内容を保存するので、提案の後に人が対象を直していても、別の箇所の編集も同じ範囲の編集も両方残ります。置き場と依存の向きは次のとおりです。

- 三者マージのカーネル (`mergeInline3` / `mergeEntity3`) は`features/document/application/three-way-merge.ts`の純粋関数です。`features/document`の外をimportせず、Yjsなどの協調編集の実装も使いません。結果は決定的で、同じ範囲への両側の挿入は「人 → AI」の順に並び、片側が消して片側が直した値は直した側を残します。両側が同じ値を別の値にした・並びを別々に変えたときは人の値を残し (AIの値を当てるために人の新しい値を巻き戻さない)、重なりとして数えます。
- 提案を今の文書へ合成するreplay (`replayProposalDraftMerging`)、1件を承認と同じ手順で適用する`replayProposalForApproval`、`mergeBasis`の計算と読み込み時の検査は`lib/ai/proposal-replay.ts`と`lib/ai/proposal-merge-basis.ts`に、複数の提案をまとめて適用する一括承認の中核 (`mergeProposalDraftsIntoDocument`: 作成順・置き換えの親が先・図形の置き換えの組は原子的・適用できない提案だけを飛ばす) とグループの代表の選び方は`lib/ai/proposal-batch-replay.ts`に置きます。rendererからも読める純粋な関数で、`electron/proposals/replay.ts`と`contracts.ts`はこれを再exportして承認・自動追従・MCPの作業文書で同じ関数を使います。`mergeBasis`を持たない旧レコードは従来のreplayと内容ハッシュの鮮度判定のままです。
- 承認IPCの往復中に入った打鍵とAIの結果の採用 (`lib/ai-run-applier.ts`の`decideAiApprovedDocument`) は、`lib/document-block-merge.ts`の文書単位の三者マージで両方を残し、採用前の文書をUndoに積みます。お知らせは合成のreportから出し分けます (`describeAiAdoptionMergeStatus`)。
- 保留中の提案の中身は1つのモデル (`features/ai-edit/model/proposal-content.ts`) と1つの描画部品 (`view/AiProposalContentView.tsx`) で、紙面・サイドバー・⌘Kのパネル・チャットの図形サムネが共有します。中身は一括承認と同じ`mergeProposalDraftsIntoDocument`の結果 (`model/proposal-merge-preview.ts`の`resolveProposalMergePreview`) から作り、第二の差分計算を持ちません。提案ごとに直近1件だけを覚え、文書が変わっても提案が読む単位 (対象のブロック・図形とその入れ物、挿入の付け替え先、問題・見出しの番号) が同じなら作り直さないので、打鍵の手間は提案の数×対象の数の参照比較に収まります。どの提案も合成replayで適用できず従来の適用に代えた・何も見せられなかった状態に入った回数は`AiProposalMerge.previewFallback` / `previewNoPreview`で数えます (保留中の対象は人が直せるので、対象を消したまま提案が読む単位を直し続けても数え直さない。抜けてからまた入れば数える。承認が文書を差し替えている間は数えない)。
- 紙面では提案を本文フローの拡張ノード (`PageCanvasInlineContent`) として置き、ページ割りが行として計測・配置します (`docs/flow-pagination-architecture.md`)。承認・破棄は全面共通の承認バー (`components/ui/ai/AiProposalDecisionBar.tsx`) で、カードの先頭の行に置きます。本文フローにカードを持たない提案 (図形だけなど) は同じバーを図形のそばに浮かべます。人の編集と合成したカード (人が直した単位のカード) には、バーの下に「現在の編集内容に合わせて提案を調整しました。」を添えます (書き込み時の合成も提案の`mergeCarry`から同じ単位に入る)。⌘Kの結果パネルも常に同じバーを持ちます。パネルは実行を始めた位置 (多くは紙面のカードの上) に浮かぶため、パネルを開いている間も適用・破棄が届くことを優先します。1つの提案に見える浮かぶバーは1本で、パネルがその提案の判断を出している間は図形のそばのバーを出しません (パネルが知らせる提案の id で外す、`selectAiFloatingDecisionPreviews`。パネルを閉じれば戻る)。図形のそばのバーは、図形の選択ポップオーバーが出ている間、選択の操作 (選択ポップオーバーと回転ハンドルの帯。選んだ範囲そのものは含めない、`page-canvas/popover-anchors.ts`の`getOverlaySelectionControlsCanvasRect`。ポップオーバーは画面のpxなので紙面の座標ではズームで割り、幅は描いた実寸) を紙面の拡張に渡される障害物 (`PageCanvasOverlayPresentationContext.selectionControlsRect`) として避け、先に置いたバーと同じ規則 (`placeFloatingDecisionBars`) で上下を選び直します。ずらした先は図形のあるページに収め、収まる側が無ければページの中へ戻してから、先に置いたバーと障害物に重ならないよう上か下へ積みます (重ならず押せることをページに収めることより優先。ホワイトボードは面全体が1ページ)。ポップオーバーを出さない間 (⌘Kの入力中・画像の切り抜き中・本文の選択) と選択を外したときは、元の位置です。パネルと本文フローのカードのバーが重なって見える点は残っている課題です。
- 紙面のカードのバーだけに「適用後だけを表示」の切り替えがあります (既定は差分の表示。浮かぶバー・サイドバー・⌘Kには出しません)。押すと同じ提案のカードと図形すべてから差分の装飾 (本文の変更前・単語の印・追加側の下地・操作の要約・問題エリアの区分の名前・図形の変更前と削除・変更後の枠) を外し、承認と同じ合成後の内容だけを紙面に組みます。本文の変更前は汎用の変更装飾 (`TextFlowChangeDecorationState.collapsedIds`、`display: none`) で畳みます。畳むブロックと変更前を隠す図形の集合は紙面の拡張が 1 か所で決め (`collectResultOnlyCollapsedBlockIds` / `deriveAiResultOnlyShapeIds`)、編集面の読み取り専用ガード・面をまたぐ削除と結合 (`resolveVisibleBoundaryDelete`。空行を消すときのキャレットは見えるブロックへ)・文書の変更口と履歴の巻き戻し (`withAiResultOnlyTargets` で AI のロック集合に足す。共有セッションの巻き戻しは先に覗けないので、隠したものがある間は断る)・検索 (見つけず数えない。置換は変更口が断る) がどれも同じ集合を読みます。このゲートが止めるのは人の編集だけで、AI の承認の適用 (WebMCP)・版の復元は変更の由来 (`@/features/document` の `DocumentChangeOrigin` / `aiLockedTargetsForOrigin`) で通します。同じブロックに実行中の一部予約と全体のガードが重なれば全体を守ります (`combineTextFlowEditGuards`。変更口と同じ判定)。描かれていないブロックの扱いは `page-canvas/undrawn-blocks.ts` の 1 か所で決め、本文を測る 3 本 (ページ割りの `probeFlow`・紙面の `measureFlowBlocks`・図形の層の `measureBlockTops`) と図形の固定がどれもそこを通ります: ページ割りは行を作らず、ブロックの計測は 0 の矩形を読まずに最後に描かれていた矩形を印 (`MeasuredBlock.undrawn`) 付きで (ズームを変えても) 残し、計測の比較と鍵は印の差も見ます。畳んだブロックは、どの経路 (新しい固定先・削除後の付け替え・保存時の付け替え・図形の移動) でも図形の固定先の候補にしません。図形が固定されたブロック (直接・行・グループの固定。中のブロックへの固定を含む) は畳まず、組めない変更と同じく注記を添えて数えます。畳んだブロックに固定された図形を作らないので、付け替え・保存・変更口に特例を持ちません。「適用後だけ」で隠した図形 (`OverlayEditPolicy.preservedShapeIds`) は、派生の書き換え (保存時の付け替え・固定の補修・ページ設定の変更前の dx の補い・表から作るグラフのデータの更新) で書き換えません。削除後の付け替えだけは隠した図形も含めて 1 回のコミットで付け替えます (固定先が消えた図形しか選び直さない)。変更口が隠した図形を比べるときは、固定で決まる座標 (固定先から解き直した x/y) と、固定先が文書から消えた固定の選び直しを比べません。畳んだブロックの中のコメントは、ブロックがあった位置 (後ろの描かれた要素の上端) に置きます。選択の両端が同じ畳んだブロックの中にあれば、見えるブロックへ移します (`selectionOutsideCollapsedBlocks`。ノード選択・全選択・またぐ範囲は動かさない)。畳むのはカードの削除側のうち紙面の編集面の最上位に並ぶブロック (紙面のユニット分け `buildRenderUnits` が編集面に渡すもの) で図形が固定されていないものだけで、箱・リストの中・問題や段組みそのもの・図形が固定されたブロック・移動のように適用後の姿に組めない変更は、カードに一言を添えて数えます (`AiProposalResultLayout.complete`、`AiProposalResultOnly.notLaidOut`)。状態は会話の key でカードの外 (`model/proposal-display-state.ts`) に持つので、改ページで切れたカードの続きの複製も同じ表示になります。「適用後だけ」と「内容を隠す」は排他で (`routeAiProposalCardDisplayPatch`)、カード・本文・図形は同じ状態を読みます。
- 競合の通知 (`AiStaleProposalNotice`) に回すのは、合成で解決できない提案だけです: mainが記録した解決できない競合 (対象の消失・合成後の検証失敗・合成しない操作 (図形の整列・段組みの設定の更新) の対象の変更)、保存済みのdraftが壊れている提案 (`invalidReason`)、`mergeBasis`も依頼時の選択範囲も持たない旧提案のrevision切れ。
- AIの変更分は「AIが読んだ単位 → AIが書いた単位」です (MISS R24)。MCPの読み取りツールが返したブロック・図形はrunごとに内容ごと記録し (`electron/ai-read-state.ts`)、書き込みツールは、AIが読んだ後に人が直した単位をその内容をbaseにして合成します (`mcp/sigma-doc-mcp-read-merge.ts`、AI側には倒さない)。読んだ記録の無い単位だけ、ローカル教材では従来のrevisionの照合に残します。同じチャット (room) の保留中の提案が今の教材へ合成できないときは、行き先の無い変更 (人が消した対象・アンカー、人が変えた合成しない対象) だけを作業案から外して続け (`electron/proposals/room-adjustment.ts`)、外した変更をAIへの応答と提案の注意に書きます。挿入するidが同じ種類で教材にすでにあれば、その挿入は済んだものとして外します (`collectAlreadyAppliedInsertions`、承認の応答を失ったときの二重適用を防ぐ。`alreadyApplied`で数える)。
- 合成が退避した箇所 (重なり・AI側の採用・削除より編集を残した・旧レコード) はrendererの`AiProposalMerge.*`カウンタとmainのledger (`proposal-merge-fallback`) で数え、重なりの無い通常の承認では0です (MISS R3)。作成 → 人の編集 → プレビュー → 承認 → 保存 → Undo/Redo → 再起動は`tests/electron/ai-proposal-merge.spec.ts`が実アプリで確かめます。

文書台帳のJSON解析、行の修復、隔離とその報告は`electron/local-library-record.ts`に置きます。
workspace・folder・file行は`lib/library-ledger.ts`の型を共有し、ファイルID検査はI/Oを持たない
`electron/document-file-id.ts`を使います。`local-sigma-doc-store.ts`はファイル書込、排他、watch、
バックアップとログ順序を所有し、parserから保存ストアや履歴sidecarへ依存しません。
自己書込のhash・stat識別情報は`electron/local-store-write-identity.ts`、外部本文の読取・復旧と台帳への反映は
`electron/local-document-reconciler.ts`が所有します。watcherは対象fileを渡し、reconcilerはストアが供給する
排他・バックアップ・台帳更新のportを使います。rename前の署名登録、作成直後の本文欠落の猶予、
不正な外部編集時の台帳保持を独立して検査し、OSのwatch通知回数をテストの前提にしません。

台帳と文書履歴のプロセス間排他は`electron/file-lock.ts`が所有します。
`file-lock-native.ts`だけが`fs-native-extensions`へ接続し、削除しない`<lockPath>.mutex`の
descriptorをロック取得から保存・releaseの終了まで保持します。診断用JSONは別ファイルに置き、
生成・残骸の回収・削除・進行中heartbeatの完了を同じ排他権の内側で処理します。
mtimeの古さだけで生存中の所有者を追い出さず、クラッシュ時の解放はOSに任せます。
新protocolの残存JSONは排他取得後に回収し、旧protocolの生存PIDや別hostの所有者は待機します。
ロック非対応時は保存へ進まず、時刻ベースの旧方式にfallbackしません。
旧版と新版の同時稼働は排他の保証対象外です。`.mutex`は所有者情報ではなく安定した排他対象なので、
通常のreleaseや残骸cleanupで削除しません。

ローカルMCPでは`sigma-doc-mcp-tool-registrar.ts`が公開するtool、annotation、実行帰属、計測と、本文編集の4ツールが呼ぶ内部実装の保持を担い、
`sigma-doc-mcp-response.ts`が応答envelopeを所有します。SDKの`server.registerTool`を実行中に上書きせず、
coreが明示的なregistrarに既存tool定義を渡します。tool名、description、schema、公開順と実行経路はそのまま維持します。
`apps/desktop/cli/` は同じMCPコアのクライアントです。コマンド実行はSDKのInMemoryTransportを使い、`node sigma.cjs mcp` は同じサーバーをstdioで提供します。CLIに編集ツールや入力スキーマの写しは置きません。
visual sessionのlive・terminal・書込待ち状態と描画世代の検証は`mcp/visual-edit-session-lifecycle.ts`が所有します。
clockと状態書込先を受け取るprocess共通のinstanceを使い、tool handlerから状態遷移を呼びます。
状態ファイルの保存は`mcp/visual-session-status-file.ts`、Electron側と共有する形式は
`electron/visual-session-status.ts`に置きます。終了状態の保存完了後にlive sessionを削除する順序を維持します。
runIdを持つsessionは`mcp/visual-edit-session-state-file.ts`がrun単位のファイルへ保存し、別processの
MCPサーバーが同じsessionIdで読み戻します。lifecycleは保存先をportとして受け取り、memoryを保存のcacheとして扱います。

この依存規則は `src/features/headless-boundaries.test.ts`、`src/features/document/architecture.test.ts`、`src/features/drawing/architecture.test.ts`、`src/features/rendering/architecture.test.ts`、`src/features/text-editing/architecture.test.ts`、`src/features/ai-edit/editor-boundary.test.ts`、`src/components/editor/text-flow/architecture.test.ts`、`src/components/tiptap/text-format-controller-architecture.test.ts`、`src/components/editor/page-canvas/architecture.test.ts`、`src/components/editor/overlay-canvas/shape-renderer-architecture.test.ts` で検査します。互換性を型検査するtestと出力adapterは境界を跨ぐこと自体が役割なので、純粋coreと同じ禁止規則は適用しません。

### Future OSS Surface

将来、描画部分だけを公開できるよう、公開候補を段階で分けます。

1. `features/document` の意味型・validation・migration・純粋操作
2. `features/drawing` のheadless tool・interaction mode・angle/bounds・hit test・transform・snap・arrangement
3. `features/rendering/core` のrender model・正本`InlineNode`変換・囲み文字runの純粋解釈・DOM非依存のoverlay text寸法推定・段組み・page window
4. HTML・React・SVGなど出力先ごとの必要最小限のadapter。React adapterでは本文・図中文字・印刷の静的数式／本文描画を共有
5. selection・history・snapshot操作など、UIから段階的に移すheadless application logic

Electron、workspace保存、ローカルMCP、AI provider、proposal承認、認証は公開描画engineに含めません。`@sigma-studio/viewer`と`@sigma-studio/editor`は公開境界として固定し、Editorはデスクトップ`EditorShell`と汎用editor componentを再利用します。AI編集はデスクトップ専用拡張です。EditorShellと設定・背景ペインは`editor-shell/editor-host.tsx`のhost servicesを読み、DesktopEditorが`desktop-editor-host.ts`の実装を明示的に注入します。公開Editorはproviderを渡さず、安定した空snapshot、書き込みを行わないproposal action、描画しないAI viewを既定hostとして使います。AI moduleを公開buildのaliasで差し替える構成は使いません。hostはmount時に確定し、hook実装の異なるhostへの切替にはremountが必要です。現在の`EditorAssistanceServices`はUI application境界の移行契約で、既存のAI関数の入力・出力型をtype-onlyで参照しています。provider/controllerをまとめた小さな契約への整理は残っています。文書model、描画core、基底canvas/editorの汎用契約からこの移行契約を参照してはいけません。esbuildの入力一覧にデスクトップ専用AI moduleが現れた場合はbuildを失敗させ、UIを非表示にするだけで実装moduleを公開bundleへ残す構成を許可しません。例外はWebMCPが使う純粋なSigmaDoc moduleだけで、draftの実行 (`sigma-doc-agent-tools.ts` など) と人の編集との三者マージ (`proposal-merge-basis.ts`・`proposal-replay.ts`・`applied-document-diff.ts`・`proposal-merge-metrics.ts`) を、`packages/editor/scripts/build.mjs` の `allowedWebMcpExecutionModules` (と `package-boundary.test.ts`) にファイル名で載せます。`features/ai-edit/` は許可しません。一方、UI非依存で個別利用できるheadless drawing/editor coreは、リポジトリ内のimport境界とcharacterization testでAPI候補を安定させてから切り出します。旧Tiptap形式のoverlay rich textは読み込みmigrationだけでsemantic形式へ変換する互換層であり、公開coreや保存データへ戻しません。

## Design Principles

### 1. TeX Is For Math, Not The Whole Document

TeXは数式ノードの中だけに閉じ込めます。

```json
{
  "type": "paragraph",
  "id": "paragraph_formula_example",
  "children": [
    {
      "type": "mathInline",
      "id": "math_formula_example",
      "tex": "\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}",
      "display": "inline"
    }
  ]
}
```

教材構造、採番、参照、教師版/生徒版切り替え、デザイン、改ページ制御はJSON側で管理します。

### 2. SigmaDoc JSON Is The Source Of Truth

保存形式をTiptap/ProseMirrorの内部JSONにすると、将来エディタを差し替えにくくなります。

保存形式をキャンバスライブラリのJSONにすると、本文、問題構造、解答、PDF出力制約を表現しづらくなります。

保存形式をHTMLにすると、見た目と意味構造が混ざり、教材としての再利用性が落ちます。

そのため、正本は独自のSigmaDoc JSONにします。

### 2.1 Persistence Is Local First

デスクトップ版では、Electron main process が `app.getPath("userData")/data` 配下に `library.json`、`workspace.json`、`documents/<fileId>.sigmadoc.json` を保存し、このローカルファイル群をSigmaDocとワークスペース表示の正本にします。`library.json` は workspace、folder、file の管理正本です。初期 workspace は `マイ教材` です。`workspace.json` は開いている `openFileIds` と `activeFileId` だけを持つUI状態です。Codex app-server のログ、セッション、ログイン状態は同じ `data` 配下の `codex-agent-home` に置き、作業用cwdは `codex-agent-workspace` に分離します。この作業用cwdは永続で、AIリソース(AGENTS.md / skills)が同期されます。Claude CLI も同様に `claude-agent-home` を持ち、Antigravity CLI は作業用cwd `antigravity-agent-workspace` に `AGENTS.md`、`.agents/skills`、`.agents/mcp_config.json` を持ち、共有設定 `~/.gemini/config/mcp_config.json` と併用します。Studio管理のグローバル指示とskillはCodex・Claude・Antigravityの3社共通リソースとして各実行cwdへ投影し、ワークスペース指示は実行時プロンプトで共通適用します。Antigravity 経由の提案は provider `antigravity` として保存します。各プロバイダのアプリ実行コンテキスト(選択ブロックや添付画像など)は `ai-run-context/<provider>.run-context.json` で受け渡します。renderer の IndexedDB / `localStorage` はデスクトップ版の教材保存経路では使いません (Web版の保存先については 2.2 を参照)。

デスクトップ版は `data/documents`、`library.json`、`workspace.json` を監視します。外部エディタやファイル同期ツールが現在開いている `documents/<fileId>.sigmadoc.json` を更新した場合、main process は `{ type: "document", fileId, change }` をrendererへ通知し、renderer はそのSigmaDocを読み直して画面に即時反映します。アプリ内編集がdirtyな状態で外部更新が来た場合は、新しい `fileId` の退避教材を作ってから外部変更を反映します。外部削除時は削除済みfileを復活させず、別fileへ切り替えます。

教材ごとのバージョン履歴はSigmaDoc本体に焼き込まず、`data/doc-versions/<encodedFileId>/` のサイドカーとして保持します。各版の本文は個別の `<versionId>.sigmadoc.json`、一覧に必要な時刻と出所は追記型 `index.jsonl` に分け、通常の保存で履歴全体を読み書きしません。通常編集は最新版から10分ごと、それに加えて教材タブを離れる時とアプリ終了時に、最新版と本文が異なる場合だけスナップショットを追加します。履歴は右上の専用ボタンから開き、選択した版を編集面の代わりに読み取り専用の紙面として表示します。版は数で打ち切らず間引いて残します（`apps/desktop/src/lib/document-version-retention.ts`）。直近24時間はすべて、30日まではその日の最後の版、1年まではその週の最後の版を残し、それより古い版は消します。版を足すときだけindexを読み、消す版があればスナップショットの削除とindexのcompactionを行います。共有教材の版は共有サーバーが同じ規則で間引きます。数でなく期間で間引くのは、数で打ち切ると、よく編集する教材ほど残る期間が短くなるためです（以前の200版の打ち切りでは、1日2時間の編集で約2週間分）。期間ごとの枠にすると、版の数は編集量によらず上限が決まります。10分ごとの版は、24時間編集し続けても、直近24時間の144、日ごとの約30、週ごとの約49、最新の1版で約224版です（1日2時間の編集を毎日続けて約90版、週1回で約65版、一度だけなら13版）。ほかの契機（ローカル教材のAIの適用・タブを離れる時・終了時、共有教材の復元）で作られた版は、その分だけ直近24時間の版に加わります。直近は細かく戻したく、古い版は「その日・その週の終わり」に戻れれば足りる、という使い方に合わせています。間引きは版を足すときだけ行うため、編集されなくなった教材の版は、次に編集されるまでそのまま残ります（新しい版は増えません）。共有教材の版は共有サーバーが教材ごとに作るので参加者の人数では増えず、前の版と同じ内容なら作りません。日・週の区切りは、参加者のタイムゾーンによらず同じ版が残るよう協定世界時（日本時間の午前9時）を使います。所有者が保存したバックアップは間引きません。Web版でもIndexedDBのメタデータと本文を別object storeに保存し、一覧取得は本文をdeserializeしません。

共有履歴の読み取りキャッシュは `electron/collaboration/version-cache.ts` が所有し、`collaboration-v1/version-cache/` にサーバー・本人・共有教材ごとに保存します。一覧を先に表示し、通信断・タイムアウト・5xx では最後の成功から7日未満の一覧と取得済み本文を使います。本文は教材ごとに20版・一覧と合計64 MiBまでで、初めて見る本文・未取得画像・共有全体の復元には接続が必要です。401/403や応答不正ではフォールバックせず、サインアウト時に削除します。編集用journalやローカル教材の版履歴へは混ぜません。パネルはオフライン状態を表示し、再接続イベントと開いている間の1分間隔で一覧を更新します。

設定 > 表示 の「問題 / 解答 / コメント」は、紙面に出す問題の領域を絞る表示だけの状態です。SigmaDocには書かず、保存もしません。教材 (タブ) ごとにEditorShellが持ち、再読み込みするとふつうの表示に戻ります。絞り込み中も編集面はそのままで、見えている領域はふだんどおり編集できます。領域を描くかどうかは`features/rendering/core`の`shouldShowProblemArea`が`display`を受けて決め、導入文と問題文は「問題」として一緒に隠れます。紙面に直に置いた問題は`buildRenderUnits`が隠した領域をユニットにせず (領域ごとの書き戻しは描いていない領域に触れません)、箱の中の問題は箱の編集面が隠した領域を畳み (`nested-problem-extension.ts`)、畳んだ領域を変える編集を通しません。描かれないブロックと図形は`problem-display-targets.ts`が決めます。隠した領域に錨を下ろした図形は、錨の先が描かれず前回の位置に浮き、保存時の付け替えが見えている本文へ錨を移してしまうので、`useProblemDisplayEditing`が`OverlayEditPolicy`で見せず・選ばせず・派生の書き換え (`preservedShapeIds`) もさせません。錨を持たない図形も、絞った紙面で錨を推定されないよう書き換えから外します。検索は描かれないブロックを数えず、置換もしません。隠した領域に書いた手書き (`ink`の線) も、錨の先と一緒に隠します。iPad のノートでは「…」の「問題と解答の表示」が同じ状態を切り替えます (`notebook/ProblemParts.tsx`)。iPad のノートだけは、解く前に答えが見えないよう、解答の書いてある教材を初めて開くときは「問題」だけを出し、選んだ表示を端末が教材ごとに覚えます (`editor-shell/use-problem-display-choice.ts`・`notebook/problem-view.ts`)。空の解答欄は「解答」の領域でできているので、このときは絞り込みに解答欄を残す問題を添えます (`ProblemDisplay.answerSpaces`)。領域を出すかどうかは、紙面・箱の中の問題・手書きと図形・書き出しのどこでも`problem-answer-spaces.ts`が決めます。そこへのAI提案は描かれないカードの代わりに紙面に浮かぶバーで決めます。「出力する」の「載せるもの」はこの絞り込みから始まり、選んだ領域でプレビューと保存するファイル (TeX の ZIP では本文の `.tex`・`artwork.pdf`・`reference.pdf`) を作ります。ダイアログで選び直しても、画面の絞り込みは変わりません。問題番号は編集画面と同じく、絞り込む前の教材から求めます。全表示のときや、出力プロファイルを指定して開く印刷画面では、教材の出力プロファイル (`outputProfiles`) を使います。

手書きの答案の採点は、編集画面と採点する側を`Grader` (`notebook/grading.ts`) の約束だけでつなぎます。編集画面の側 (`notebook/use-grading.tsx`) は、紙の上の場所から答案の行と、どの問題の答案かを決めて渡し (`answers.ts`・`answer-rows.ts`)、返ってきた行に印を描きます (`GradeMarks.tsx`)。印は教材・履歴・共同編集・書き出しのどこにも入りません。誰がどう採点するか、結果をどう見せるかは知りません。`embeddedHost.grader`を渡さない画面には、入り口も出ません。いま渡すのは iPad 版だけで、SIGMA AI に答案を見せます (`apps/ipad/ai/grade.ts`。詳しくは [iPad の README](../apps/ipad/README.md#問題を解いて採点する))。

ワークスペースの検索欄は、題名と本文を同時に探します。題名は画面 (`WorkspaceManager`) が全ワークスペースの一覧からその場で絞り、本文は`useWorkspaceBodySearch`が検索語を送って、見つかった教材から差分で受け取ります (題名で一致した教材が先、本文だけで一致した教材は後ろに一致箇所の抜粋つきで並び、検索結果は100件ずつ描きます)。照合・抜粋・索引の読み進め方は`lib/workspace-body-search.ts`の純粋な`WorkspaceBodyTextIndex`と`WorkspaceBodySearchSession`が持ち、教材から人が読む文字を取り出すのは`features/document`の`documentSearchText`です。デスクトップ版では索引とセッションをElectron main (`electron/workspace-body-search.ts`、IPCは`electron/ipc/workspace-search.ts`) が持ちます。ローカル教材の本文はワーカースレッドで読んで解析し (main を止めない)、取り出した文字列を`userData/workspace-search-index/`の64の束に追記して、版が変わった教材だけを読み直します。本文の文字列はメモリに抱えず、検索のたびに束を読み通して照合します (数万教材でもmainが持つのは教材ごとの版の印だけ)。共有教材の本文は端末に残さず、メモリにだけ置いて一定時間で読み直し、サインインしている人が替わったら捨てます。ブラウザ版は同じ中核を画面の中で動かします。iPad版も画面の中で動かし、ローカルのノートの文字だけをアプリ側 (`apps/ipad/Notebook/NoteTexts.swift`) から受け取ります。アプリ側は同じ`documentSearchText`を画面なしで実行し (`apps/ipad/note-text.ts`)、取り出した文字を端末の`Caches`に置きます。iPad版だけは手書きの文字も探します。線を字にするのは端末の中の文字認識 (`apps/ipad/Notebook/NoteInk.swift`) で、手が止まっている間に進み、読めた字は同じく`Caches`にだけ置いて、教材・同期・共有には書きません。本文の結果はそれを待たず、読み終えた教材から`WorkspaceBodySearchSession.changed`で加わります。編集画面は読み方 (`ReadHandwriting`) を外から受け取るだけで、認識の仕方を知りません。抜粋が見せた所を開いた教材から探すのは`lib/search-place.ts`で、読む行 (`documentSearchLines`) と語の当て方 (`firstTermMatch`) を索引と共有します (iPad版の`notebook/FoundPlace.tsx`が使います)。

検索欄への入力は何より優先します。Electronでは打鍵もmainを通って画面へ届くので、打っている間にmainや画面で重い処理を走らせないことを守ります。教材の一覧 (台帳を丸ごと読む) は検索欄に入った時点で1回だけ取り (題名用と本文用の同時の要求は`DesktopSharedCatalog.searchOverview`が1回の読み込みにまとめる)、打鍵中には取り直さず、教材が変わったときだけ取り直して、開いている検索は今の検索語で自動的に探し直します (変更の後の求めには、変更の前に読み始めた一覧を渡しません)。教材一覧はリスト表示だけで、教材のサムネイル画像は作りません (一覧を出すために本文を読んだり組版したりしない。以前の版が端末に残した画像は起動時に消します)。画面の一覧は`useDeferredValue`で入力の後に組み、本文の結果は`startTransition`で反映し、並べ替えは描く分の上位だけを選びます。テンプレートのギャラリーのサムネイルは、Electronでは隠した窓の印刷ページ (`task=thumbnail`、main の `renderTemplateThumbnail`) で1枚ずつ描き、画面には描き上がった画像だけを渡します。紙面を組むと全テキストのエディターの生成と紙面の配置がまとめて走り、画面のプロセスで描くと遅いパソコンで数秒固まるためです。描くのはブラウザ版と同じ `PagedThumbnailRenderer` (印刷プレビュー・PDFと同じ面) で、見た目は変わりません。

IDの境界は分けます。`fileId` はローカルのファイル管理IDで、workspace、folder、revision、タブ、一覧、watch、AI編集対象の基準です。`docId` はSigmaDoc内部IDで、教材本文の内部識別子としてだけ残します。

教材作成、保存、削除、フォルダ移動、workspace変更、画像参照はすべてローカルlibrary内で完結し、標準UIもこのローカルデータだけを表示します。`library.json` が現行スキーマに適合しない場合は専用エラー画面で違反箇所とAI修復用プロンプトを示し、再読み込みされるまで台帳へ書き込みません。

### 2.2 Web Version Persists In The Browser

Web版 (Electron の preload bridge `window.desktopAPI` が無い素のブラウザ) は、同じ台帳とSigmaDocをそのブラウザの IndexedDB (`sigma-studio`) へ保存します。教材、ワークスペース、フォルダ、タブ状態、テンプレート、素材がすべて再読み込み後も残ります。サーバもログインも使いません。同期先はこのブラウザだけで、別の端末やブラウザへは渡りません。

保存先の選択は `src/lib/runtime/app-runtime.ts` の `getAppRuntime()` が 1 か所で行います。bridge があれば desktop runtime、無ければ browser runtime です。`src/lib/storage.ts` と `src/lib/workspace-repository.ts` はこの runtime だけを呼ぶので、画面側は保存先を意識しません。MCP提案・データフォルダ・AI実行のように desktop でしか意味を持たない操作だけが `getDesktopRuntime()` を使い、`null` を分岐します。

台帳の行の形と操作の意味 (既定ワークスペースの生成、ソフト削除、フォルダの入れ子、`revision` の楽観ロック) は `src/lib/library-ledger.ts` の純関数が唯一の出典で、デスクトップ版の `library.json` と同じ形です。両実装が同じ操作列で同じ結果になることは `electron/browser-store-parity.test.ts` で縛ります。

デスクトップ版がプロセス間ロックで守っている台帳の read-modify-write は、ブラウザでは IndexedDB のトランザクション 1 つに置き換えます。台帳と本文を同じトランザクションで書くので、「行はあるが本文が無い」状態は原理的に作れません。外部変更の通知は `fs.watch` の代わりに `BroadcastChannel("sigma-studio:storage")` で、他タブの作成・改名・保存が同じ形のイベントで届きます。

ブラウザがサイトデータを拒む場合 (プライベートウィンドウなど) はメモリ上の保存先へ落ち、`capabilities.browserStorage` が `false` になります。このときは編集できてもタブを閉じると失われるので、起動時にその旨を表示します。

### 3. Semantic Nodes Before Visual Styling

教材では、見た目ではなく意味を先に持ちます。

```text
section
heading
paragraph
list       ── listItem / nested list を内包
problem   ── lead / prompt / answer / solution / hints / areaLayout / numbering / frame を内包
layoutSection ── 本文途中の段組み範囲
boxBlock  ── TeX風の箱、RichBlock本文、BoxFrameSpecを内包
mathInline (インライン)
```

教材構造は意味で持ちます。例えば問題の解答を書く領域 `solution` と、画面上は「コメント」と呼ぶ補助領域 `hints` は問題ノードのフィールドです。箇条書きや番号付きリストは、記号を付けた段落ではなく `list` / `listItem` として保持します。Tiptap の `bulletList` / `orderedList` / `listItem` は編集時の派生表現で、保存時はSigmaDocの `list` に戻します。生徒版では非表示、教師版では表示、解答冊子では解答のみを別建てにする、といった切り替えを出力プロファイルで行うため、見た目の折りたたみではなく意味として保持します。

ただし、`problem` は常に枠付きコンテナとして描画するわけではありません。編集・印刷では `lead`、`prompt`、`hints`、`solution` を本文中の連続したエリアとして展開し、`problem.frame.enabled === true` の場合だけ問題文エリアに枠線を付けます。導入文、コメント、解答エリアには枠線を回しません。自動の「問題」「コメント」「解答」見出しは紙面へ出さず、エディタだけが紙面外のサイド注とガイド線でエリア境界を示します。導入文エリアはふだん常に表示し、使わない場合は空欄のままにします。問題設定の「導入文の行を表示」をオフにした問題 (`problem.areaLayout.lead.hidden`) は、導入文の行を畳み、番号は問題文の先頭に付きます。オフにする操作は導入文の文字を削除します。文字が残った導入文は、設定があっても畳みません (見えない文字を作らないため)。空のコメントや解答エリアは編集画面でも既定では表示せず、必要に応じて追加します。エリアの手動高さは `problem.areaLayout.*.minHeightMm` に保存し、内容が増えた場合は内容高さを優先します。問題番号は `problem.numbering.enabled !== false` の問題だけを本文順に採番し、数字だけを表示して右隣に導入文を置きます。番号は未指定なら直前の表示番号 + 1 として導出し、`problem.numbering.value` があればその番号から続けます。番号サイズは `problem.numbering.fontSize` で調整できます。

図・グラフ・画像は本文ノードではなく、本文に重ねるオーバーレイのシェイプとして持ちます（後述）。

一方で、`/itembox`、`/tcolorbox`、`/doublebox` のような単純な箱はoverlay shapeではなく本文フロー内の `boxBlock` です。箱の本文は `boxBlock.blocks` に置き、見た目は `styleId` と `frame: BoxFrameSpec` で保存します。編集画面と印刷画面は同じ `BoxFrameSpec` からCSS変数と `data-box-*` 属性を作ります。任意TeX/TikZを実行せず、安全に表現できる装飾だけを `BoxDecorationSpec` に写します。

本文中の部分的な文字装飾は `TextInlineNode` の属性として保持します。太字・斜体・下線・四角囲みは `marks`、文字色は `color`、フォントファミリーは `fontFamily`、部分的な文字サイズは `fontSize` に保存し、Tiptap の `styledText` マークは編集時の派生表現として扱います。数式を四角で囲む場合だけ、`mathInline` に `marks: ["boxed"]` と必要に応じて `boxedPaddingY` を保存します。

本文の行高も inline run から導出します。`rendering/core/text-block-typography.ts` が段落内の最小文字サイズとサイズ未指定の run を判定し、`rendering/adapters/text-block-typography-dom.ts` が共有CSSへの値に変換します。段落の基準サイズだけを下げ、未指定の文字・数式は段落スタイル本来のサイズを保つことで、折り返し後も各行の文字・数式に応じた高さをブラウザが決めます。編集面は `styledText` の装飾プラグイン、静的表示は `TextFlowStaticBlock` が同じ射影を使います。段落の最低高さは実際の行間に従う `1lh` とし、下余白は別に加えます。派生した行高・基準サイズをSigmaDocへ保存せず、再計測や別のPDF組版で補正しません。

### 4. PDF Is The Editor Screen, Sliced Into Pages

**PDFは編集画面のDOMをページ帯ごとに切り出したものです。印刷専用のレイアウトを組んではいけません。**

詳細と不変条件は `pdf-parity-architecture.md` にあります。要点だけ:

- レイアウト計算はドキュメント1つにつき1回。PDF側で再計測・再ページ割りをしない
- PDFに出るDOMは画面に出るDOMのクローン。PDF専用のブロックコンポーネントやCSSクラスを作らない
- ブロック座標を算術で逆算しない。図形のアンカー解決は実測矩形だけを使う
- 図形は画面と同じReactコンポーネントで描く。SVG文字列シリアライザはPDFの経路に入れない
- ズームは `transform: scale()` で見た目だけを変え、倍率が変わっても測り直さない。CSSの `zoom:` はレイアウトを再計算するため使用禁止
- 用紙サイズは `pageLayout` が唯一の出典。`printToPDF` にハードコードしない
- 表示中のプレビューDOMとrevisionをOutputSessionとして固定し、別ウィンドウで再読込しない
- Chromiumには確定済み用紙窓を1ページずつ渡し、検証後にベクターPDFページを結合する
- 標準ゴシックは同梱した`M PLUS 1p`、標準明朝は同梱した`Noto Serif JP`で描き、丸数字・ローマ数字・数学記号などの不足グリフも同梱した`Noto Sans Symbols`と`STIX Two Math`で補う。OSごとに異なるシステムフォントの文字幅をページ計測へ入れず、旧SigmaDocの標準明朝フォールバックも描画時に`Noto Serif JP`へ解決する

用紙・余白・ページ番号・フォント・数式サイズ・図版サイズ・分割禁止といった紙面の制御は、印刷側ではなくページキャンバス（＝編集画面そのもの）が担います。

手動の改ページ/改段(`pagination.break: true`)は、枠付き問題文や全幅エリアでは「分割禁止」より優先します。`boxBlock`・引用・問題エリア・1段組の`layoutSection`の中のブロックに付けた区切りも、その位置で入れ物を分割して次のページ (段組みのページでは次の段) へ続けます (TeXの`\newpage`と同じ)。例外は独立した複数段の`layoutSection`の中で、段の所属は`columnStartIds`が決めるので区切りを置けません (箱内の複数段の既存の区切りは改段として扱います)。長い箱のページ・外側段への分割は自動ページネーションも担当します。区切りを置ける場所・持ち上げ・隣接の判定は`features/text-editing/application/manual-break-rules.ts`が唯一の出典です。どこで分けるかはDOM非依存の`features/rendering/core/pagination`が唯一の出典で、編集画面・PDF・公開ビューアの紙面が同じ計算を使います。分割位置がページキャンバスとPDFで一致することは`tests/e2e/object-break-parity.spec.ts`で担保します。

`components/print/PrintPreview.tsx` の静的レンダラはPDFの経路から外れており、`packages/viewer`とエディタのページ一覧・テンプレートの見本が使います。ページ割りはPDFと同じ計算ですが、描くDOMは別です。ここに用紙出力を追加しないこと。

### 5. Read-only Viewer Shares The Static Renderer

Web Viewerは編集DOMを流用せず、`PrintPreview.tsx`のプレビューと同じ静的描画を使います。本文、数式、header/footer、overlayの描画部品を共有しつつ、Tiptap、選択状態、編集イベントを公開bundleから外します。用紙窓の確定と正確なPDF出力は、前節の`PagedRenderSurface`とOutputSessionが担当します。

```text
SigmaDoc
  ├─ desktop editor → editable derived views → SigmaDoc patch
  ├─ paged preview  → PageCanvas → OutputSession → PDF
  ├─ page list / template preview → shared static renderer
  ├─ web viewer     → shared static renderer → read-only React DOM
  └─ flow HTML      → shared static renderer (no pages) → HTML string at build time
```

Viewerはhostから渡されたSigmaDocを検証し、新しいdocumentオブジェクトを受け取るたびにページ組版をやり直します。Viewer自身はfetch、polling、storage、asset署名URLの解決を行いません。

紙面 (`SigmaDocPrintSurface`) のページ割りは、編集画面・PDFと同じ計算です。編集画面と同じユニット (`buildRenderUnits`) を見えない1本の流れ (`.print-flow`) に置き、同じ計測 (`probeFlow`) で読んで、`buildFlowModel` → `placeFlow` → `planFlowRender` に渡します (`components/print/print-flow/plan-print-pages.ts`)。どの行をどのページに置くかを、紙面の側では決めません。2つ目の計算を作らないことは`components/print/print-flow/architecture.test.ts`が見張ります。

編集画面は1本の流れの中で要素をずらして描きますが、紙面はページごとに独立したDOMを持つので、答えを片 (`PrintPagePiece`) に写して絶対配置で置きます。ページをまたぐブロックは、どのページでも丸ごと描き、見える帯だけを`clip-path`で残します。ブロックの最後の帯 (`endsBlock`) だけは、編集画面・PDFと同じく下を1px広げます。帯とブロックの高さは別々に丸まるので、ちょうどで切ると、位置しだいで枠の下の線が細ります (`tests/public-browser/paper-split-lines.spec.ts`)。またいだ問題の枠は`frame`の片が描き、切れ目の辺を開けます。描く幅が測った幅と1/64pxでも違うと折り返しが変わって切れ目の字が消えるか2度出るので、片の幅には測った値をそのまま使います。

計測する流れの寸法は、編集画面と同じでなければなりません。最上位の問題の枠は、編集画面と同じpxの値を`.print-flow-unit`の`--unit-frame-*`で持ち (`lib/problem-frame.test.ts`が編集画面のCSSと照合します)、箱の中の問題と流す形はこれまでのmmのままです。本文は編集面と同じく`white-space: break-spaces`で折り返し、合字を使いません。段に入りきらない語は途中で折り返します (`overflow-wrap: anywhere`)。段に入らない数式は折り返せず隣の段に重なるので、段の間の中ほどで切ります。最後の段と全幅の片は切りません。段落に固定した図の位置は、描いたページの段落から読みます (`measureBlockTops`)。図は本文の配置に影響しないので、読んだ後にページ割りへは戻りません。書体が違って折り返しが変わっても、図は固定した段落と一緒に動きます。

ビューアは書体を同梱しません。ページ割りの計算は同じでも、字の幅は使う書体で決まるので、PDFと同じ行で折り返すには、ホストがPDFと同じ書体を読み込んで`.print-a4-page`と`.print-measure-layer`の両方に指定する必要があります。`tests/public-browser/paper-pdf-parity.spec.ts`は書体をそろえ、見えている字を1つずつ、ページと位置 (1px以内) でアプリのPDFの紙面と比べます。段より長い数式で始まる段落だけは一致しません。編集画面は先頭にカーソル用の幅0の字を置くので、PDFでは数式の前に空の行が1つ入ります。

紙面の図は、SVGのviewBoxをページの位置までずらして切り出すのではなく、図形のほうをページの左上が原点になるように動かします。WebKit (Safari) は`<foreignObject>`の中の層にviewBoxのずらしを当てず (理由は下の流す形の図と同じです)、2ページ目からの図がページの外に描かれて消えるためです。SVGの中のid (矢じりの`<marker>`・切り抜き・塗りの模様) は、`exportOverlaySvg`の`idPrefix`でviewerとページごとに分けます。viewerごとの接頭辞 (`useSurfaceId`) は、Reactの`useId`に乱数を足したものです。`useId`だけだと、Reactごと束ねたscriptを2つ読み込んだページや、別々にハイドレーションした根の間で同じ値になります。乱数はサーバーのHTMLとハイドレーションの最初の描画には入れず、その後に足すので、HTMLは食い違いません。`url(#…)`はホストのページで最初の同じidを指すので、分けないと、閉じた`<details>`に入れた流す形のHTMLのidを指してChromiumが矢じりを描かず、座標を持つ切り抜きは別のページの位置で切ります。紙面の図は`tests/public-browser/paper-figure-layout.spec.ts`が画面を撮って、どのページでも行が切れないことは`paper-pagination.spec.ts`が、idが重ならないことは`paper-surface-ids.spec.ts`が確かめます (流し方は下の流す形の図の検査と同じです)。

`@sigma-studio/viewer/server`の`renderSigmaDocHtml`は、同じ静的描画をページ割りなしで並べる「流す形」(`components/print/SigmaDocFlowSurface.tsx`) を`renderToStaticMarkup`でHTML文字列にします。2つ目のページ組版ではなく、ページ・段・縮小・ヘッダー/フッターを持たないので、測定もDOMも要りません。本文ブロックは紙面と同じ`PrintBlock`が描き、流す形だけが`static-block-decoration.tsx`のProviderでブロックの前後に図を差し込みます (紙面はProviderを置かないので何も変わりません)。段落に固定した図は`flow-figures.ts`が固定先の段落ごとにまとめ、段落の左上を原点に紙面と同じ解決関数で座標を解き、`exportOverlaySvg`で切り出します。位置の参照 (グループの親、図形への固定) は根の図形ごとに同じ図へまとめるので図の中で解けます。

流す形の段落は、画面の幅に収まらない長い式をその中で横に送るため`overflow-x: auto`にし、縦は`overflow-y: hidden`にします (片方だけを`visible`にはできません)。根号の先や分数の分母は数式の箱の外にも少し描かれるので、そのままでは段落の上下で欠けます。`document-surface.css`は流す形の数式の箱に上下の余白 (下線と数式の間と同じ`--doc-underline-math-padding-bottom`) を付けて、その分を行の高さに入れます。`tests/public-browser/flow-math-clip.spec.ts`が、描かれた画素が段落の枠から出ないことを測ります。

流す形の図は、SVGのviewBoxで縮めもずらしもしません。図の中のグラフ・文字・数式は`<foreignObject>`のHTMLで、WebKit (Safari) はその中の層 (position・transform・opacityを持つ要素。グラフの枠やMathLiveの数式) にSVGの拡大縮小とviewBoxのずらしを当てず、元の大きさ・元の位置のまま描きます ([WebKit Bug 23113](https://bugs.webkit.org/show_bug.cgi?id=23113)、未解決)。`getBoundingClientRect`の値は正しいまま描画だけがずれるので、狭い画面では図が右にはみ出して下の本文に重なり、PCの幅でも切り出した位置のぶん右にずれます。そこで`flow-figures.ts`は図形を切り出す範囲の左上が (0, 0) になるようにずらして返し (`bounds`は段落の座標のまま)、viewBoxは0から始めます。縮めるのは`document-surface.css`で、SVGを紙面での大きさ (px) のまま置き、SVGの外からCSSの`transform: scale()`で縮めます。CSSの層ごと縮むので、foreignObjectの中も一緒に縮みます。枠の高さは`aspect-ratio`で先に取るので、サーバーで描いたHTMLもJavaScriptなしで正しい大きさの枠になります (読み込みで本文がずれません)。SVGは通常の流れに置いて`float: left`で枠の左端にそろえ (流れのままだと、右から左に読むページ (`dir="rtl"`) で枠より広いSVGが右寄せになり、左に切れます)、枠は`min-height: 0`で縦横比の高さに留めます。縮める前のSVGは枠からはみ出すので、枠に`contain: layout`を付けて、はみ出しを描画だけのもの (ink overflow) にします (付けないとFirefoxがページを横に広げます。独立した整形文脈にもなるので、floatのSVGも枠に収まります)。ホストのリセット (`svg { max-width: 100%; max-height: 100% }`) で縮める前の大きさが詰まると二重に縮むので、どちらも`none`にします。縮める比 (枠の幅 ÷ 紙面での幅) は、長さどうしの割り算 (`calc(100cqw / 500px)`) を書けないブラウザがまだあるので、`tan(atan2(a, b)) = a / b`で作ります。枠の幅 (`100cqw`) は`@property`で登録した`<length>`のプロパティでpxに直してから`atan2`に渡します (cqwとpxを混ぜると、古いChromeは単位を無視し、古いFirefoxは受け付けません)。`tan()`は`calc()`で包みます。古いSafariは`calc()`の外の`tan(atan2())`を0にしました ([WebKit Bug 263000](https://bugs.webkit.org/show_bug.cgi?id=263000))。esbuildは関数1つだけの`calc()`を外すので、`* var(--sigma-doc-flow-figure-scaling)`を掛けて残します。この値は`@property`で登録した`<number>`で、登録の初期値の1だけが入ります。登録できないブラウザ (Safari 16.4・Firefox 128より前) では`var()`の既定の0になり、SVGの幅は100%、`transform`は無効になって、これまでどおりviewBoxで縮めます。縮める値 (紙面での幅と縦横比) は図の枠のstyle属性で渡すので、値が届かないとき (CSPでstyle属性を禁じたホスト、値を持たない古い版のHTML) も、各値の`var()`の既定で同じ形に戻ります。`@supports`で外れるブラウザも、これまでどおりviewBoxで縮めます。読む人がページを拡大したとき (Safariの拡大はページ全体に掛かるCSSの`zoom`と同じです) の食い違いも直します。紙面での幅も`@property`で登録した`<length>` (`--sigma-doc-flow-figure-natural-size`) に移してから`atan2`に渡します (CSSの`zoom`を掛けたFirefoxは、登録した長さと`transform`にじかに書いた長さで倍率の扱いが違い、そのままでは図が倍率ぶん大きく描かれます)。拡大したWebKitは、さらに`cqw`だけを倍率ぶん大きく出し ([WebKit Bug 300066](https://bugs.webkit.org/show_bug.cgi?id=300066))、foreignObjectの中のHTMLには倍率を掛けません (Bug 23113と同じ理由です)。そのため比は倍率ぶん大きくなり、HTMLはちょうど正しい大きさになりますが、図形 (矢印・枠) は倍率が二重に掛かって本文に重なります。WebKitでだけ (`@supports (font: -apple-system-body)`)、SVGの幅に`tan(atan2(100%, 枠の幅))` (幅の`%`は倍率の掛からない枠の幅なので、1 ÷ 倍率) を掛けて、図形にだけ掛かる倍率を打ち消します。拡大しなければこの値は1です。この形は`tests/public-browser/flow-figure-layout.spec.ts`が、画面を撮って色ごとの描かれた範囲を測って確かめます (125%・200%に拡大した場合も含みます)。右から左に読むページでも確かめ、viewBoxに戻る3つの場合は、枠とSVGの大きさで確かめます。CIはChromiumだけで流し、WebKitとFirefoxは手元で`pnpm run editor:example:build && pnpm run test:public-browser:engines`で流します。

素材の棚の見本 (`components/editor/MaterialPreview.tsx`) も、同じ理由で同じ形にします。図形のほうを左上が (0, 0) になるように動かし、SVGは紙面での大きさのまま置いて、外のCSS (`.material-library-preview-svg`) の`transform: scale()`で枠に収めます。文字が図の上に描かれることは、iPad版の`tests/browser/materials.spec.ts`が画面を撮って確かめます。

流す形のリストでは、段落と違って、送るのを長い式そのもの (`.sigma-doc-flow .print-list .math-preview`) だけにします。番号は字下げの左へぶら下がり、字下げより広い番号 (`10.`・`(viii)`・字下げを狭めたリストの番号) は本文の左へはみ出すので、リストごと送ると箱の端で切れ、`10.`が`0.`に見えます。番号の幅は書体と番号しだいなので、見積もって箱を左へ広げる作りにはしません。足りなければ番号が切れ、多すぎれば送った式が枠の線や隣の段に重なって、隣の段のクリックも取ります。項目の本文を送る箱にすると、WebKit (Safari) が番号ごと隠します ([WebKit Bug 314626](https://bugs.webkit.org/show_bug.cgi?id=314626)、未解決)。式だけなら、番号はどの箱にも入りません。式の外枠は`inline-flex`にして、中を送っても式の高さの位置 (baseline) が動かないようにします。式の字は箱の外にも少し描かれるので、送る箱に余白 (`--math-ink-room`) を足して同じだけ負のmarginで引き、行の高さも字の位置も変えません。この余白が行の右端から出てもページが横に広がらないように、リストに`contain: layout`を付けます (リストごと送る箱と同じく、独立した整形文脈になります)。リストごとは送らないので、区切りのない長い語は、編集画面や紙面と同じく折り返します。字下げそのものは`defaultListIndentEm`と教材の`indentEm`だけが決め、viewerの`styles.css`は上書きしません。番号が切れないことと、送る箱が枠や段の外へ出ないことは`tests/public-browser/flow-list-markers.spec.ts`が、式の字が欠けないことは`flow-math-clip.spec.ts`が、字下げ・折り返し・改ページがPDFと同じことは`paper-list-pdf-parity.spec.ts`が確かめます。

描く図形と、参照を引く範囲は分けて持ちます。描く図形は出力の設定 (生徒用・解答集)・ビューアの`visibleParts`・段落ごとやページごとの切り出しで絞られますが、中身の参照 (グラフの参照元の表) は絞る前の文書から引きます。範囲を作るのは`features/document/overlay-reference-scope.ts`の`getDocumentOverlayReferenceScope`だけで、絞る側が絞る前の文書を渡します: ビューアは`prepareViewerDocument`の`referenceDocument`を流す形 (`SigmaDocFlowSurface`) と埋め込み (`SigmaDocPrintSurface`) へ、アプリの印刷プレビューは出力の設定で絞る前の文書を`SigmaDocPrintSurface`へ、PDFの出力 (`PagedRenderSurface`) は同じ範囲を`OverlayReferenceScopeContext`で紙面の`OverlayPreview`へ渡します。範囲は参照を引くためだけのもので、見せない部分の表は出力に出ません。参照の種類ごとに紙面と同じ中身になることは`flow-figure-references.test.tsx`が、`visibleParts`の指定ごとにグラフが今の表の値で描かれることは`packages/viewer/src/server-references.test.ts`が確かめ、図形のモデルに参照を足して表に載せないとどちらも落ちます。ページに固定した図形は置き場所が決まらないので出さず、呼び出し側へ`omittedShapeIds`で返します。数式は`MathSourceTextProvider`の下でだけ元のTeXを見えない文字として添えます。

画像はv1では`data:image/png`、`data:image/jpeg`、`data:image/webp`、`data:image/svg+xml`だけを表示します。raster画像はbase64と実ファイル署名を検証し、SVGはactive contentと外部resource参照を拒否します。外部URL、`blob:`、`sigma-doc-storage://`は通信せずplaceholderに置き換えます。SVG data URLもDOMへ展開せず、静的SVGの`<image>`として描画します。

## Editor Layers

### Editor Chrome

編集画面のメニューバーとコマンド面（クローム）は `src/components/editor/editor-shell/chrome/` にあります。Googleドキュメント風とWord風リボンの2系統を、同じ部品から作り分けます。

- `renderEditorChrome`（`editor-chrome.tsx`）が**唯一のJSX生成関数**です。ツールバーの各コントロールはこの関数の中でローカル `const` として1回だけ作られ、`chrome-parts.ts` の `EditorChromeParts` に束ねられます。
- `renderDocsComposition` / `renderRibbonComposition`（`chrome-composition.tsx`）は、**生成済みのelementを並べるだけ**です。ラッパ（`<header>` / `.menubar-row` / `EditorToolbar` / リボンのタブバーと本体）しか作らず、コントロールのJSXは一切作りません。
- **クロームのJSXを複数の関数や子コンポーネントに分割してはいけません。** 分割するとoverlay（図形）のスタイル指定が描画へ届かなくなります。機序は未解明で、実測のみで確認されています（純関数への分割・単一の子コンポーネント化のいずれでも `arrowhead-kinds.spec.ts` が落ち、単一関数 + ローカル `const` 共有では落ちません）。共有したいものが増えたときは、関数を増やさずローカル `const` を細かく割ってください。
- **状態の所有権は `EditorShell` から動きません。** クロームはpropsとして受け取った値バケットを読むだけで、SigmaDocの書き込みや選択状態を持ちません。リボン固有の状態（開いているタブ、Backstageの開閉とセクション、リボンの折りたたみ）も `EditorShell` が持ち、遷移規則だけが純関数 `ribbon-tabs.ts` / `ribbon-backstage.ts` にあります。どちらも「変化が無いときは同じオブジェクトを返す」ことでReactのbail-outを効かせます（`EditorShell` は毎キーストローク再レンダーされるため）。
- レイアウトの選択は `src/lib/ui-layout-preference.ts`（localStorage、既定はGoogleドキュメント風）にあります。Word風リボンは再検討まで画面に出しません。切り替える入口は無く、保存済みの値が `word` でも、`EditorShell` が値を消さずに表示だけGoogleドキュメント風にします。リボンの折りたたみ状態（`ribbonCollapsed`）も同じ設定に永続します（per-fieldガードなので、保存済みの値に無くても既定で読めます）。

Word風クロームは Word 365 の画面構成に倣って5つの面を持ちます。いずれも `renderEditorChrome` 内のローカル `const` として作り、`renderRibbonComposition` は並べるだけです。

| 面 | クラス | 中身 |
|---|---|---|
| タイトル行 | `.menubar-row` | アプリアイコン / クイックアクセスツールバー `.ribbon-qat`（保存状態・元に戻す・やり直す）/ 中央の教材タイトル / 右端の常設アクション `.ribbon-titlebar-actions`（ワークスペース） |
| タブ行 | `.ribbon-tabs-row` | `.ribbon-tabs`（`role="tablist"`）と右端の `.ribbon-tab-actions`（コメント表示・AIチャット） |
| リボン本体 | `.ribbon-body` | グループごとに「大ボタンのスロット + 小ボタンの段（2段）+ 下端の見出し行（ラベルとダイアログランチャー）」。右端に折りたたみボタン |
| Backstage | `.ribbon-backstage` | ファイルタブで開く全画面。左ナビ8項目（ホーム/新規/開く/情報/取り込む…/出力する…/オプション/ヘルプ）と右の内容。「取り込む…」と「出力する…」はダイアログを開く |
| ステータスバー | `.ribbon-statusbar` | 画面下端。左に「ページ N / M」、右にズーム |

- **大ボタンの見た目はスロットが与えます。** リボンに並ぶコントロールの多くは docs のツールバーと**同じelement**を共有していて（`ref` を持つものは複製もできません）、element側に `large` を付けると docs 側の見た目とDOM署名まで変わります。`.ribbon-group-large` の中身を大きく描くCSSに寄せ、`EditorToolbarIconButton` の `large` はリボン専用のボタンにだけ使います。
- **Backstage・折りたたみ中は「見えていない本文」へコマンドが効かないようにします。** Backstage表示中はリボン本体・タイトル行/タブ行のコマンド・ステータスバーを描かず、`<main>` を `inert` にし、window の capture フェーズで Escape 以外の keydown を止めます。**capture の `stopPropagation()` は同じ window に付いた別の capture リスナーを止められず、`inert` も window レベルのリスナーには効きません。** 本文側で window capture に張っているショートカット（`PageCanvasEditor` の図中テキスト挿入）は `shortcutsSuppressed` プロパティで自分から降ります。window capture の keydown リスナーを増やすときは、この抑止の輪に必ず加えてください。
- 高さは `--editor-chrome-height`（タイトル行 + タブ行 + リボン本体、折りたたみ時はタブ行まで）と `--editor-statusbar-height`（docsでは `0px`）の2トークンで決まります。本文キャンバスの `calc(100vh - …)` は両方を引きます。**派生トークンを `:root` に作ってはいけません** — カスタムプロパティの `var()` 置換は宣言された要素の値で解決されるため、`.app-shell` 側のWord風上書きが反映されなくなります。
- docs側のDOMは `tests/e2e/editor-chrome-signature.spec.ts` が署名として固定しています。クロームの**挙動**（タブ・Backstage・2段リボン・折りたたみ・ステータスバー・高さ）は `tests/e2e/ui-layout-ribbon.spec.ts`、**両レイアウトのコマンド集合が一致すること**は `tests/e2e/ui-layout-parity.spec.ts` が双方向で見ます。両方の spec は収集・操作ヘルパを `tests/e2e/ui-layout-chrome.ts` から取り、**同じ関数で両側を観測します**（片側だけ広い収集にすると、判定は必ず緩い方へ倒れて緑になります）。リボンを画面に出していない間、この2つの検査は止めてあります（`test.skip`）。リボンを設定から選べるようにすると `ui-layout-parity.spec.ts` の見張りのテストが落ちるので、そのときに戻してください。
- **コマンドを片方のレイアウトにだけ足すとパリティ spec が落ちます。** 落ちたら許容リストで隠さず、まずもう一方の置き場所を決めてください。意図的な差分（Backstageの左ナビ、折りたたみ、ダイアログランチャーなど）は理由付きで許容リストに載せ、実体が消えたエントリは spec 側が検出します。
- Word風では同じコマンドが複数の面に出ます（ワークスペース = タイトル行とBackstage、コメント表示 = タブ行右端と表示タブ、ズーム = 表示タブとステータスバー）。Word 自身がそうなので受容しますが、**Word風のe2eは必ず `.ribbon-qat` / `.ribbon-titlebar-actions` / `.ribbon-tab-actions` / `.ribbon-body` / `.ribbon-backstage` / `.ribbon-statusbar` / `.document-title-row` のいずれかでスコープしてください**（無スコープの `getByRole` は strict mode で落ちます）。

### Flow Editor

Tiptap/ProseMirrorを使う領域です。

担当範囲:

- セクション見出し
- 見出し
- 段落
- 導入文・問題文・コメント・解答
- インライン数式
- 本文フロー内の `boxBlock`

Tiptapは編集UIとして使い、保存形式にはしません。

`TextFlowEditor` はSigmaDoc本文ブロックからTiptap文書を作り、編集後にSigmaDoc本文ブロックへ戻します。`boxBlock` はTiptap内では編集用の表現を持ちますが、保存正本は常にSigmaDocの `boxBlock` です。ページ分割用の高さ測定や手動改ページもSigmaDoc側の `pagination` とページレイアウト計算に戻します。

### Page Canvas

`PageCanvasEditor` は、SigmaDoc本文を用紙・余白・段組みへ流し込み、ページシートとして表示する編集面です。`features/document` の `getPageMetrics` と `PAGE_GAP_PX` を使って、mm単位のpage layoutをCSS px相当の連続キャンバスへ変換します。

担当範囲:

- 用紙サイズ、余白、段組み、ヘッダー/フッターの編集
- 本文ブロック、問題エリア、`layoutSection`、`boxBlock` のページ/段への流し込み
- 本文の自然配置の計測 (`flow-probe.ts`) と、行モデルを詰める配置エンジン (`features/rendering/core/pagination`) によるページ・段への分割
- 可視ページwindowingと、重いoverlay/graph/text viewの描画範囲制御
- body選択とoverlay選択を同じページ座標で扱うための選択popover配置

選択popover (文字・画像・図形を選んだときに近くへ出る操作バー) の分担:

- `PageCanvasEditor` は選択の測定と配置だけを持つ。何を並べるかは汎用の選択拡張 (`PageCanvasSelectionExtension`) が決め、機能側の拡張 (AI) と編集操作の拡張 (`selectionTools`) を `page-canvas/selection-extension-merge.ts` で1つにまとめる。並びは「編集操作 → AI → コメント」。幅は描画後の実寸で決め、選択の中心 (`centerX`) へ寄せて画面端に収める。
- 編集操作は `editor-shell/selection-toolbar/` が持つ。書式の実装は持たず、上部ツールバーと同じ状態・同じ要求 (`FORMAT_TEXT_EVENT`、`OverlayActionRequestInput`) の窓口 (`SelectionToolbarBinding`) を `EditorShell` が Provider で渡す。押せる/押せないの判定は上部ツールバーと一致する。
- 図形に何を出すかは `selection-toolbar/model.ts` の `planShapeTools` (純粋関数) が選択の概要から決める。種類固有の操作 (画像のトリミング・差し替え、グラフの設定など) は右クリックメニューと同じ処理を `OverlayActionRequestInput` の `shapeCommand` で呼ぶ。
- 図形のメニューは 1 つだけで、右クリックとカードの「…」の両方がそれを開く。項目・並び・区切り・灰色の判定は `overlay-canvas/shape-action-menu.ts` の `buildShapeActionMenu` (純粋関数) が、選んだ図形・ロック・ほかの機能の押さえ (`OverlayEditPolicy`)・書き換えられるか (`useDocumentWritable`)・その面が素材や PDF を受けるかから決め、`overlay-canvas/context-menu.tsx` が描く。カードはメニューを持たず、「…」は `openShapeMenu` の要求でボタンの下の座標を渡すだけ。開いているかはオーバーレイが選択の概要 (`shapeMenuOpen`) で返し、ボタンの押された状態と `aria-expanded` に使う。項目を足すときは `shape-action-menu.ts` に足す (`shape-menu-openers.test.tsx` が 2 つの入口のメニューを比べる)。
- メニューを開いてもDOMの文字選択が外れないよう、入力欄は置かない (フォントサイズは −/＋ と候補一覧)。

ページは保存データではありません。`content` は論理順の1本の配列であり、ページや段ごとの配列は保存しません。

### Page Layout

用紙サイズ、向き、余白、文書全体の段組み、ヘッダー/フッターは `SigmaDocument.pageLayout` に保存します。

```json
{
  "pageLayout": {
    "preset": "B4",
    "orientation": "portrait",
    "pageSize": { "widthMm": 257, "heightMm": 364 },
    "marginsMm": { "top": 18, "right": 17, "bottom": 18, "left": 17 },
    "flow": { "type": "columns", "columnCount": 2, "columnGapMm": 8 },
    "footer": {
      "enabled": true,
      "heightMm": 8,
      "offsetMm": 5,
      "showOnFirstPage": true,
      "blocks": [
        {
          "type": "paragraph",
          "id": "page_footer_running_body",
          "align": "center",
          "children": [{ "type": "text", "text": "{page}" }]
        }
      ]
    }
  }
}
```

`preset` は `A4` / `A3` / `B5` / `B4` / `custom` を持てます。文書全体の本文 `content` は段ごとの配列に分けず、論理順の1本の配列を正本にします。ページ段への流し込み、ページ寸法、本文矩形、ヘッダー/フッターの表示テキストは `features/document` の正規化・metrics関数から派生させます。一方、本文途中だけを段組みにする `layoutSection` は新聞型の自動流し込みではなく、`layout.columnStartIds`で各childの列所属、`layout.columnWidths`で相対幅を明示します。列ごとに独立した編集面とページカーソルを持つため、左列末尾のEnterやページ溢れで右列へ本文が移ることはありません。短い列は空白のまま、長い列だけが次ページへ続きます。`pagination.break`は局所段組の列境界には使いません。ヘッダー/フッター本文は `blocks` を正規データにし、Tiptapのページ表示拡張は実験的な表示レイヤーとして使い、Tiptap JSONや拡張内部状態は正本にしません。紙面 (編集画面とPDF) のヘッダー/フッターは、編集していないページでも本文と同じ `TextFlowEditor` を読み取り専用で描きます (`page-canvas/running-region-view.tsx` の `RunningRegionPageView`、箱の位置は編集中の帯と同じ数で決める)。静的な描画 (`PageRunningRegionView`) はエディタを持たない面 (埋め込みビューア・サムネイル) だけのもので、紙面が使うと空白や差し込みの見え方が編集に入った途端に変わります。差し込み (`{title}` `{page}` `{total}`) は本文に書いた文字のまま残し、見つけ方と値は `features/document/application/running-region-fields.ts` の 1 か所で決めます。`{page}` `{total}` に出す番号は組版上のページ (1 始まり) から `getRunningRegionPageNumbers` で求め、`pageLayout.pageNumberStart` (表紙を 0 ページにするなど) だけを反映します。表示するページの指定・ページ専用の中身・ページ移動は、開始番号に関係なく組版上のページのままです。エディタでは `components/tiptap/running-field-extension.ts` が値を装飾として重ね、差し込みを 1 つの塊として扱います (カーソルは中に入らず、Backspace / Delete は塊ごと消す)。

### Math Editor

MathLiveを使います。

担当範囲:

- 数式入力
- TeX生成
- 既存TeXの再編集

表示はKaTeXを使います。MathLiveは入力とTeX検証に使い、KaTeXは表示に使います。

左に添字の付く記号 (`={}_{2n}\mathrm{C}_n`、アプリのnCrボタンが書く `=_n\mathrm{C}_r`、同位体の `{}^{14}_6\mathrm{C}`) では、等号・演算・分数の後の空きを左の添字の前に入れ、左下の添字の右の余白 (0.05em) を付けません。MathLiveは基底の無い添字を字間の計算で飛ばし、その空きを添字と記号の間に入れるためです。直しは入れ時の差し替え `scripts/patch-mathlive.mjs` の1か所にあり、編集中の式・確定した式・PDF・Web版が同じMathLiveを通ります。公開ビューアは、利用者の環境の直していないMathLiveを読まないよう、直したものを同梱します (`packages/viewer/scripts/build-options.mjs`)。どの添字を次の記号のものとみなすかの規則は `sigmaIsPrescript` のコメントにあります。 MathLiveが描けずKaTeXに回る式 (`\dots` など) では、描画用のTeXの `+_n\mathrm{C}_r` に `{}` を補って同じ位置に組みます (`lib/left-scripts.ts`)。

数式の見えない字 (`opacity:0` の中の字と、透明な色の字) は、MathLiveでもKaTeXでも、同じ幅の空き (`display:inline-block;width:…em` の空の要素) に置き換えて出します。`\phantom` (MathLiveは中身を `opacity:0` の字で、KaTeXは透明な色の字で出す) や `\textcolor{transparent}` で隠した解答は、紙面に見えなくても、字のままだと公開ビューアのHTMLのソースやコピー、PDFの選択や検索から取り出せるためです (`features/rendering/adapters/math-hidden-text.ts`)。空きの幅は、その字を組むKaTeXの書体の字幅 (`katex/src/fontMetricsData.js`) の和で、MathLiveも同じ書体で組むので、式の幅と位置は変わりません。字の書体を決めるクラスの表は、KaTeXとMathLiveのCSSと同じであることを検査が確かめます。数式の書体に無い字 (本文の書体で組む `\text` の中の英数字、著者が選んだ書体) は、全角を1em、ほかをKaTeX_Mainの幅で空けるので、幅がわずかに変わることがあります。著者の指定と `\phantom` は区別せず、要素とその指定 (寸法・枠・背景) は変えません。白など、ほかの色の字は変えません。式に直接書いた値 (`\phantom{42}`) は、元のTeX (`data-tex` と流す形の読み上げ用の文字) に残ります。

数式の入力欄のキー入力は、本文と図形内テキストで同じ入力欄 (`components/tiptap/inline-math-extension.tsx`) を通ります。次の3つはMathLiveの既定とは違う動きなので、各ファイルが持ちます。
- 分数のテンプレート (`\frac{#?}{#?}`・`\dfrac`・`\tfrac`・`\cfrac`) は、数式の中のCtrl+/・本文から押したCtrl+/・数式パレット・`/frac`の入力のどれでも、入れた直後に分母の空欄が選ばれます (`lib/math-keyboard-shortcuts.ts` の `focusMathFractionDenominator`。入口ごとに分けず挿入の1か所で揃える)。分子へはMathLiveの↑で移ります。選んだ範囲を包むテンプレート (`wrapsSelection`) と、分数ではない二項係数 (`\binom`) は最初の空欄のままです。
- 上付きと下付きの両方を持つ原子 (`\int_a^b`・`\sum`・`x_1^2`) では、上付きの中で↓、下付きの中で↑を押すと反対側の枠の末尾へ移ります。いちばん内側の枠で決め、分数・配列・片側だけの原子はMathLiveの動きのままです (`lib/mathlive-script-navigation.ts`)。MathLiveの内部 `_mathfield.model` はこのadapter、`mathlive-open-fence.ts`、`mathlive-vv.ts` に限定し、ほかのファイルから読まないことを `lib/mathlive-internals-boundary.test.ts` が見張ります。`mathlive-vv.ts` は組み込みベクトルの編集用atomだけに直列化・矢印・caretの補正を適用し、共通prototypeを変更しません。caretはマクロの端と、矢印の下の見えない枠 (`\phantom` の中まで) に止めず中身へ移します。静的な形状・寸法・markupは `vv-vector.ts` が所有し、MathLive内部を参照しません。実MathLiveの入力契約 (`mathlive-vv-real.test.ts`。原子の木の位置の数え方・書き戻し・矢印・caret) と `tests/electron/math-vv-vectors.spec.ts` で、組み込みベクトルの編集後も別教材の独自マクロが変わらず、保存・全終了後の再起動でも同じTeXを保持することを確かめます。
- IMEが全角で確定した英数・記号 (U+FF01〜U+FF5E と全角スペース) は、MathLiveへ渡す前に半角へ戻します (`lib/half-width-ascii.ts`・`lib/mathlive-half-width-input.ts`)。変換中の文字には触れず、かな・漢字はそのままです。入力ソースの英数への切り替え (`electron/input-source.ts`) は非同期で英語の入力ソースが無いと失敗するため、この確定時の変換が本体で、切り替えの失敗は開発中だけ `console.warn` に出します。

数式の一部に選んだフォントは、TeXの `\htmlStyle{font-family:…}{…}` として正本に残します (`lib/math-font-style.ts`)。ツールバーのフォントは、数式の入力欄で範囲を選んでいればその範囲だけに付きます (`components/tiptap/inline-math-font.ts`。範囲はMathLiveが構造の境目をまたいで持つことがあるので、同じTeXを表す最も狭い範囲へ詰めてから置き換える)。数式の入力欄は焦点を失うと確定して閉じますが、フォントメニュー (`INLINE_MATH_FONT_MENU_ATTRIBUTE` の印の中) の検索欄へ移ったときだけは閉じずに待ち、メニューを開いた時点の入力欄へ付けます。メニューの外へ焦点が出るか、入力欄へ焦点が戻らないままメニューが閉じたら確定します。数式の文字は書体クラスが自前のフォントを持つので、包んだ要素の指定を継がせる規則を静的描画 (`document-surface.css`) と編集中の入力欄 (`SIGMA_MATHLIVE_MACRO_STYLES`) の両方に置きます。無害化 (`math-markup.ts`) は `font-family` をフォント名の並びとしてだけ通します。

### Overlay Canvas

図・グラフ・画像は、本文の上に重ねるオーバーレイキャンバスで扱います。Excalidrawなどの外部ライブラリは使わず、SigmaDocを正本とする自前実装です（`src/components/editor/overlay-canvas/`）。

AI生成SVGもSigmaDocの`OverlayAsset`と`image` shapeとして保存します。`insert_svg_image` / `update_svg_image`はローカルMCPとWebMCPから同じdraft実装を呼び、静的SVGの要素・属性・外部参照・サイズを検証して承認待ち提案を作ります。SVG原文はアセットのdata URLに保持し、本文構造やキャンバス全体の正本にはしません。本文とは独立した画像なので、配置はページプレビューで確認します。ローカルMCPは既存のPNG検証結果、WebMCPは画面上の提案プレビューを返します。承認前の挿入→画像差し替えも操作順に描画し、更新後のアセットを使います。


ドキュメント全体で**1つの連続したオーバーレイ**（`pageLayout.overlay`）を持ち、シェイプは全ページにまたがる連続キャンバス座標で配置します。各シェイプは本文ブロックへ `anchor` でき、`dy` とブロック左端基準の `dx` によってテキストのリフローや段移動に追従します。AIやimportからanchorなしのシェイプが入った場合も、本文が画面上で測定可能になった時点で近傍の本文ブロックへ自動でanchorし、SigmaDocへ確定します。教材を開いたときには、本文と繋がっていない図形 (anchorなし・`page` anchor) を、紙面が落ち着いてから1回だけ、その図形がある高さの本文 (同じページ・同じ段。段は図形の高さにある本文の左右の範囲で決め、ページ内の段組の上下にある全幅の段落も候補に残します) へ繋ぎます (`page-canvas/use-connect-unanchored-on-open.ts`、決め方は `overlay-canvas/connect-unanchored-shapes.ts`)。落ち着く前に本文を直し始めたときは、直す前に、いま描かれている高さで繋ぎます (字体が揃ってから測った行なら、出たばかりの書式の島の字などでまた読み込みが始まっていても使います)。図形は動かさず、重なり合う図形は1つの図として同じブロック・同じ行へ繋ぎ、すでに本文や別の図形へ繋がっている図形は変えません。ロックした図形、本文域のほぼ全高を占める図形、上下の余白だけにある図形、本文の無いページの図形はページの飾りとして `page` のままにし、ホワイトボードと固定オーバーレイの取り込み (`metadata.source.layoutMode: "fixedOverlay"`) は対象外です。紙面が落ち着いたかは `page-canvas/use-page-canvas-measurement.ts` の `linesAreSettled` が1か所で決めます: 字体が載っていて、いま描いている配置で測り終えていること。描き直しがいつ済むかは決まっていないので、時間では待ちません。落ち着くまでは、開いたときの1回・計測のたびの補修・図形の編集・保存のどれも、図形を新しく本文へ繋ぎません。図形の編集面の保存がanchorを計算し直すのは、前に書いた後で変えた図形 (それを含むグループと、その部品) だけで、ほかの図形のanchorは、繋いだ先の本文がある限り書かれているまま残します。必要に応じてブロック内の表示行にも `line` 補助アンカーを持たせ、アンカー行そのものの移動にも追従します。行は番号で持つので、本文を編集すると、同じ文字の載っている行の番号へ付け直します (`page-canvas/use-figures-follow-text.ts`)。付け直しも、字体が載って、編集した後の本文を測り終えるまで待ちます。編集そのものは待たず、その間に保存・共有されるのは元の結び付きです (結び付いた段落ごと無くなった図形だけは、残った段落へすぐに移します)。図形は横には動かないので、付いていった後は、横に別の文字が来ても、元の文字がその行にある限りその文字に付いていきます。付け直しは直前の編集の続きとして扱い、取り消しの手を増やさず、やり直しも消しません (共有教材では `DocumentSession.change` の `coalesce`)。アンカーUIとoverlay座標は本文flowの外にあり、図形の位置やアンカー操作によって本文の高さ・改ページは変えません。用紙サイズが変わっても、オーバーレイはその時点のページmetricsを使って表示・SVG切り出しを行います。

本文の範囲選択と図形選択が同時に立っているコピーは、本文のProseMirror sliceと図形を `textAndShapes` payloadにまとめます。
貼り付けで生成した本文ブロックはidを再採番し、コピー範囲内のブロックへ向いていた図形のanchorを対応する貼り付け先ブロックへ付け替えます。
コピー範囲外のブロックへのanchorとpage anchorは、通常の図形貼り付けと同じ規則で扱います。

overlayは見た目のレイヤーとして `stackLayer: "background" | "foreground"` を持てます。背景shapeは本文の背面、前景shapeは本文の前面に描きます。グループ化は `type: "group"` shape と子shapeの `parentId` で表します。描画やヒットテストでは正規化後の階層とvisual stack orderを使います。

紙面の重なりは下から 本文 (`.page-flow`) → 図形 (`.page-overlay-layer`) → 紙面の操作 (`.page-controls-layer`) の順です。拡張が紙面に置く操作 (AI提案の承認バーなど) は図形より上の操作の層に描きます。本文フローの中に組まれる部品は `.page-flow` の重なりの文脈から出られないので、本文には同じ寸法の見えない場所取りだけを残し、操作そのものを `page-canvas/page-controls-layer.tsx` の `LiftedPageControl` で層へ持ち上げて重ねます。`data-page-control` を持つ要素の上の押下は、紙面の図形の当たり判定 (`handlePagePointerDownCapture`) に回しません。

紙 (`.page-stack`) とホワイトボード (`.whiteboard-canvas`) の中には、止まっているときに自分の面 (合成レイヤ) を持つものを置きません。`will-change`・動き続けるアニメーション・スクロールする箱・`<canvas>` のどれかが中にあると、拡大の `transform` が付いた外箱も面になります。WebKit (iPad・Safari) はその面を100%で1度だけ絵にして引き伸ばすので、拡大した紙面がぼやけます。Chromium (デスクトップ版) でも、`will-change: transform` を付けたままのホワイトボードは、ホイールで拡大するとぼやけました。面が無ければ、見えている所だけが画面と同じ細かさで描かれます。ホワイトボードが面を持つのは動いている間 (`data-moving`) だけです。手に付いて動くもの (なげなわ・消しゴムの輪・ポインタ・向きを変えている立体など) は、紙に重ねた `.page-glass`・`.whiteboard-glass` に置きます (`page-canvas/paper-glass.ts`)。

図形の問題エリア所属は、shapeに専用fieldを増やさず `anchor.blockId` から導出します。`anchor.type === "block"` の `blockId` が `problem.lead`、`problem.prompt`、`problem.hints`、`problem.solution` 内のrich blockを指す場合、そのshapeは該当エリア所属です。`anchor.type === "shape"` のshapeは親shapeの所属と出力可否を継承します。`anchor.type === "page"` (開いたときの接続でもページの飾りとして残ったもの・固定オーバーレイの取り込み)、または本文をまだ測定できず自動anchorが確定していない互換データは文書共通として扱い、生徒版/解答冊子などの問題エリア表示制御では隠しません。開いたときに問題エリアの本文へ繋がった図形は、そのエリアの表示可否に従います。

担当範囲（シェイプ種別）:

- `graph2dShape`: 2D関数グラフ・数直線（`Graph2DSpec`）
- `graph3dShape`: 数式曲面・立体・共通部分・3D注釈（`Graph3DSpec`）。Three.jsのscene/meshは保存しない
- `geo`: 矩形・楕円などの図形。角錐・角柱・球(`pyramid` / `prism` / `sphere`)は頂点と辺ごとの線種を正本に持つ立体図形で、幾何は`features/drawing/solid-geometry.ts`だけが持つ(編集画面もSVG出力もここを読む)
- `arc`: 円弧・扇形
- `arrow` / `line`: 矢印・折れ線・曲線・フリーハンド
  - 矢印と開いた線（フリーハンドを除く）は、両端に任意の `startConnection` / `endConnection` を持つ。接続先の `shapeId` と回転・反転前の枠内の比率 `rx` / `ry` を保存する。グループでは描画される個々の図形に接続する。
  - `features/drawing/connector.ts` がアンカーの配置後に端点を解決する。編集時は従来の端点座標も更新するので、接続情報を読めない版や接続先を含まない出力でも線が残る。接続先を削除した場合はその端の接続だけを外し、複製では複製に含まれる接続先だけに新しい ID を割り当てる。
- `callout`: 吹き出し
- `tableShape`: 座標で配置する表・増減表（セル内容は `InlineNode[]`）
- `image`: 画像（オーバーレイの `assets` からdata URLまたはローカルasset参照を持つassetを参照）
- `text`: 補助的なページ注釈（多用しない）

板書風の補助図、図形問題の図、ベクトル図、数直線、面積図、増減表などをここで作ります。PowerPoint代替ではありません。

### Images And Assets

画像はオーバーレイのスナップショット内 `assets` に保持し、`image` シェイプの `props.assetId` から参照します。ローカル教材ではdata URLまたはローカルasset参照を使えます。本文ノードとしての画像ブロックや、ドキュメント直下の `assets` フォルダ/マップは持ちません。画像shapeは任意の `props.crop` を持ち、元画像内の表示範囲を正規化座標で保存します。`crop` がない既存画像は、枠いっぱいに写真が入る中央cover表示として扱います。

```text
pageLayout.overlay.overlaySnapshot
├─ shapes[]            ← graph2dShape / geo / line / image / tableShape ...
└─ assets{ assetId }   ← 画像表示情報（data URLまたはローカルasset参照）
```

画像assetも教材本文と同じくローカルSigmaDoc側を正本とし、署名URLやprovider側metadataは標準データモデルに保存しません。

### PDF Output

`getPrintableDocument` が表示の絞り込みまたは `outputProfiles` に応じて問題の領域を選び、その領域にアンカーされた図形も同じ表示条件で絞ります。**この投影だけがPDF固有の処理で、レイアウトはエディタと共通です。**紙面に出ない内容が教材に残っているかは、この投影の結果と教材を比べる `hidesContent` だけで決めます。TeXの出力は、これが真のとき、教材のマクロを展開して書き、定義も、紙面に描かれない式の文字も残しません。 投影後のドキュメントをページキャンバスに描き、表示中のプレビューと同じOutputSessionから確定済み用紙窓を1ページずつベクターPDF化し、検証後に結合します。詳細は `pdf-parity-architecture.md`。

`exportOverlaySvg` によるSVG文字列化はPDFの経路から外れており、`packages/viewer`・サムネイル・AIプレビュー・素材書き出し専用です。以下の落とし穴はそれらの経路にだけ残っています。

overlayのテキストをSVGに落とす場合、テキストは `<foreignObject>` に入ります。**`<foreignObject>` は宣言した width/height の外へ出たグリフを「クリップする」のではなく落とす**ので、はみ出した文字は出力から完全に消えます(画面側は `overflow: visible` のHTMLなので見えてしまい、気づけません)。`overlay-svg.ts` はこれに対して、矩形をフォントサイズ由来のbleed分だけ広げる方式(表シェイプの `getTableForeignObjectOverflow` と同じ規約)と `overflow="visible"` の二重で対処しています。片方だけでは、推定が大きく外れたとき(背の高い数式)に取り返しがつきません。

図形内テキストの実効サイズは `features/drawing/overlay-text-box.ts` が内容から導出します。SigmaDocの `props.w`/`props.h` は書き換えません。`getShapeBounds` が図形寸法の唯一の合流点です。数式の実寸法は `features/rendering/adapters/math-metrics.ts` がKaTeX/MathLiveの箱メトリクスから取り、`features/drawing` へはポート注入で渡します(`features/drawing` は `katex` も `@/lib` も import できないため)。

PDFは派生物です。正本ではありません。

## Image Insertion

画像はオーバーレイの画像シェイプとして挿入します。本文に画像バイナリを埋め込まず、オーバーレイスナップショットの `assets` に画像asset情報を保持し、`image` シェイプから参照します。

エディタUIでは、画像メニューからのファイル選択、クリップボード上の画像ファイル貼り付け、ページ上への画像ファイルドラッグ&ドロップを同じ挿入経路で扱います。標準のデスクトップ保存では、PNG/JPEG/WebP/SVGをdata URL化して `overlaySnapshot.assets` に保存します。URL貼り付けやHTML内の `<img>` 参照はv1の画像挿入対象ではありません。

アセット側（`pageLayout.overlay.overlaySnapshot.assets`）:

```json
{
  "asset_001": {
    "id": "asset_001",
    "type": "image",
    "props": {
      "w": 640, "h": 360,
      "name": "img_001.png",
      "isAnimated": false,
      "mimeType": "image/png",
      "src": "data:image/png;base64,...",
      "fileSize": 12345
    },
    "meta": {}
  }
}
```

remote asset参照の例:

```json
{
  "asset_001": {
    "id": "asset_001",
    "type": "image",
    "props": {
      "w": 640, "h": 360,
      "name": "img_001.png",
      "isAnimated": false,
      "mimeType": "image/png",
      "src": "sigma-doc-storage://asset_001",
      "fileSize": 12345,
      "storage": {
        "kind": "remote-asset",
        "storageKey": "workspace/file/asset_001.png",
        "assetId": "asset_001"
      }
    },
    "meta": {}
  }
}
```

表示時だけremote asset参照を表示可能URLへ解決します。期限付きURLは永続保存せず、プレビューや書き出しは必要時に `overlaySnapshot` から再生成します。

シェイプ側（`pageLayout.overlay.overlaySnapshot.shapes`）:

```json
{
  "id": "shape_image_1",
  "type": "image",
  "x": 96, "y": 620, "rotation": 0,
  "props": {
    "assetId": "asset_001",
    "w": 240,
    "h": 135,
    "crop": {
      "topLeft": { "x": 0.1, "y": 0 },
      "bottomRight": { "x": 0.9, "y": 1 }
    }
  }
}
```

オーバーレイ上でリサイズ・移動・整列ができ、本文ブロックへの `anchor` でテキストのリフローに追従させられます。画像をダブルクリックするとキャンバス内トリミングモードに入り、表示中の写真範囲だけを変更できます。
ダブルクリックだけは、一番手前の図形が文字を直さない図形（画像・図・グラフ・四角形など）のとき、点の下にある編集できる文章の図形のうち一番手前（`overlay-canvas/double-click-target.ts`）の編集に入ります。覆っている図形は変更せず、クリックでの選択は従来どおり一番手前が勝ちます。下に文章が無い、またはロック・編集ポリシーの予約・非表示のときは従来の動き（画像ならトリミング）です。

## Graphs And Math Labels

グラフは外部ツールではなく、`graph2dShape`（`Graph2DSpec`）としてオーバーレイに持ちます。関数は `curves[].expr`、媒介変数表示の `y=g(t)` は `curves[].yExpr`、陰関数は `mode: "implicit"` と `curves[].expr` の `F(x,y)=0` 評価式、目盛・点・塗りつぶしは spec のフィールドで表現し、表示はアプリ内の2Dグラフレンダラ（`src/components/graph/Graph2DPreview.tsx`）がSVG化します。`graph2dShape` の `x` / `y` / `props.w` / `props.h` は軸や曲線が描かれるプロット範囲を表し、目盛り文字などに必要なSVG余白は選択・整列・回転・リサイズの図形範囲に含めません。座標内の軸名・点・注釈・曲線式ラベルと目盛りラベルのフォントサイズはptで保持し、グラフ図形の位置・幅・高さ・線幅とラベル配置用の矩形はpxで保持します。閉領域の塗りつぶしは `fills[].pattern` でベタ塗り、斜線、格子、横線、縦線、点々を切り替えます。手描きの線でグラフを近似しません。

現行schemaには専用の `mathBox` shape はありません。本文中の数式は常に `mathInline` です。軸名、点ラベル、注釈、曲線の式ラベルなど、ユーザーが紙面上で動かしたいグラフ文字は `graph2dShape` のSVG内部に描かず、グラフにshape anchorされた `text` shape として持ちます。`graph2dShape` は `axisLabelTextShapeIds`、`pointLabelTextShapeIdsByPointId`、`annotationTextShapeIdsByAnnotationId`、`labelTextShapeIdsByCurveId` で所有するラベルshapeを参照します。

所有するtext shapeをmaterializeした後は、対応する `GraphAxes` / `GraphPoint.label` / `GraphAnnotation.text` / `GraphCurve.label` の本文を空にし、ラベル本文の正本をtext shapeへ一本化します。グラフ更新コマンドがspec形式の入力を必要とする場合だけtext shapeから一時specへ投影し、その投影は保存しません。

### 3D teaching materials

3D教材は `graph3dShape` と、その `props.spec: Graph3DSpec` を正本にします。`Graph3DSpec` は次を数学的・engine非依存なデータとして保持します。

- `implicitSurface`、媒介変数曲線・曲面（`x = u`、`y = v` と書けば教科書の `z = f(x,y)` になる）
- 球・円柱・円錐・直方体、回転体、多面体、不等式で囲まれた立体（線形・非線形）
- 汎用parameterと再生範囲。animation frameは保存せず、その時点のparameter値から導出する
- 立体ごとの局所軸倍率・局所回転・ワールド座標の平行移動。数式文字列は書き換えず、描画と内外判定の双方へ同じアフィン変換を適用する
- 立体どうしの共通部分 (`objectIntersection` region)。何も切り落とさずに共有する体積を塗る。平面を1つ混ぜたときは共有する面を塗る。非表示の立体も判定には残る。閉じた媒介変数曲面も中身のある立体として使える
- 数式ラベルと、線種・太さ・端の形を持つ寸法線
- z-upのcamera・表示設定

数式文字列は編集中の未完成値も失わず保存します。評価は `features/drawing/math-expression.ts` の制約付きparserだけを使い、`eval`、`Function`、動的import、ユーザーcallbackは使いません。式長・構文step・再帰深さ・geometry分割数には上限を設けます。共通部分は `graph3d-solid.ts` が担当し、立体ごとの内外判定 (`Graph3DSolidField`) を作ってから交わりを求めます。半空間だけで表せる立体どうしは頂点列挙で厳密に、曲面や二次不等式を含む場合は格子上のmarching tetrahedraで標本化します。古い `cuts` は互換のため残しますが描画しません。平面との共通部分は `objectIntersection` へ移行します。

Three.jsは `features/rendering/adapters/three` と `adapters/react/Graph3DPreview.tsx` に限定した描画adapterです。OrbitControlsによる回転・pan・zoom、perspective/orthographic camera、lighting、grid、GPU resourceのdisposeを担当します。Three.jsの `Scene`、`Mesh`、camera stateをSigmaDocの正本にしてはいけません。

ページ上、PDF、静的ViewerではWebGLを常時起動しません。設定パネルのlive viewportからPNG previewを生成し、`previewAssetId`で通常のoverlay image assetとして参照します。`previewSourceHash`がspecと一致しない間は変更前の絵であることを表示します。コピー時はpreview assetも複製し、Viewerでは通常画像と同じdata URL安全検証を通します。previewは派生キャッシュなので、数学的内容の復元には使いません。

## PDF And Print Quality

HTML/CSS + ChromiumのベクターPDF出力は現実的ですが、商用品質の教材PDFを作るには構造検査と画像検査が必要です。複数ページのCSS fragmentationは使わず、確定済みの用紙窓を1ページずつ出力します。

必要な検査:

- ページ画像diff
- テキスト抽出
- フォント埋め込み確認
- 空白ページ検出
- はみ出し検出
- 未ロード画像検出
- 代替フォント検出
- 低解像度画像検出
- 数式欠け検出

ページ分割は自動ページネーションが担い、ノード側には手動の改ページ/改段だけを持たせます(`keepTogether` / `keepWithNext` は廃止しました)。

```json
{
  "pagination": {
    "break": true
  }
}
```

## License Notes

主要な利用ライブラリはおおむね商用利用しやすいライセンスです。

ただし、以下は個別確認が必要です。

- Tiptap Pro extensions
- フォント
- 教材テンプレート
- 画像素材
- アイコン
- 生成画像

初期からライセンス台帳を持ちます。

```text
package / asset
source URL
license
commercial use
redistribution
font embedding
notes
```

## 性能の原則

数値と計測方法は `docs/performance-budget.md`。ここには「なぜその形にしてあるか」を残す。

### レイアウトは文書につき 1 回

ページ割りは 1 つのエンジンが 1 度だけ決める。同じ文書に対して 2 つの経路が別々に
レイアウトを決めると、**どちらも自己整合なのに食い違う**状態が作れてしまう
（実際に、同じ教材の 2 つのマウントが 2px ずれた位置と、丸 1 ページずれた位置に落ち着いた）。
ページ割りが参照する値（隙間・行ボックス・ブロック矩形）は、**実際に描画された DOM から
読み戻す**。状態マップから取ると、DOM が追いつく前のパスと食い違って収束しない。

この不変条件の帰結として、**画面外の幾何を「描かない」最適化は現行のページ割りと両立しない**。
`content-visibility` はレイアウトを飛ばすが、ページ割りは矩形を読むので飛ばした部分木の
レイアウトを強制的に起こし、かつ高さが実測値と `contain-intrinsic-size` の間で往復する。

### 描画経路には唯一の出典を持つ

本文の見た目を決めるものは 1 箇所にしかない: `document-surface.css`、`rich-text-dom.ts`、
`TextFlowStaticBlock`、`OverlayTableStaticView`。編集面・印刷/PDF・viewer・素材プレビューは
すべてここを通る。**意図的に残した例外がある**（overlay テキストの囲み枠はセグメントごとに
border を引く、running region のリストは region スコープ、静的レンダラのリスト構造は編集面と
食い違う）ので、統一する前にその理由を読むこと。「速いから」と別の描画経路を足すと、そちらだけが古くなる。

同じ理由で、**ファイル形式にも唯一の出典を置く**。書き手と読み手が別々に定数とパーサを持つと、
片方だけ形式を変えたときに、もう片方が例外も出さずに「何も読めない」状態になる。

### 打鍵のコストはページ数から独立させる

打鍵で走る仕事は「打った場所の周り」に比例させ、文書の総ページ数に比例させない。具体的には:

- decoration は plugin state に持ち、`props.decorations` で文書全体を走査し直さない
- 計測は汚れたユニットから先だけ測る（列挙自体もユニット単位で持ち越す）
- 巨大コンポーネントに渡す props は identity を安定させる

同じ考え方を保存にも当てる。保存のコストは**履歴の長さから独立**させる
（履歴ファイルを毎回読み書きすると、保存が履歴の長さに比例して重くなる）。
教材の大きさからの独立はまだ達成していない（実測で main 側の保存は約 40ms かかり、文書サイズに比例する）。

### アイドルの描画は 0

何もしていない 3 秒間で React が描画したり、ページ割りが再計算したりするのは常に不具合。
「少しだけ回っている」は放置すると必ず増えるので、予算は 0 で厳格にしてある。

### 検証は境界で 1 回

信用できない入力（ファイル・IPC・MCP・貼り付け）を受ける**入口で 1 回だけ**検証する。
同じ文書を renderer と main の両方で検証していると、教材サイズに比例した時間を二重に払う。
逆に、入口を 1 つに絞ったつもりで裏口が残っていないかは、経路を全部辿って確かめる。

### 共通処理とコントローラの分割

- 公開Viewerの型は `packages/viewer/scripts/generate-document-types.mjs` が正本の
  `features/document/model` と `overlay-model` から生成する。`pnpm --filter @sigma-studio/viewer run types:generate` で更新し、`types:check` で更新漏れを検出する。
  公開宣言にはデスクトップのソースパスを持ち込まず、非公開の基底型も含めて自己完結させる。
- グラフの座標変換・軸位置・ラベル式の解釈は `drawing/graph-coordinate-label.ts`、
  表の結合セルは既存の `getTableCellMatrix` を共有する。
- 3Dの点・ベクトルの型と加減乗算・内積・外積は`drawing/graph3d-vector.ts`が所有する。
  平面の解釈、立体の構成、変換、サムネイルはこの共通演算を使い、正規化の許容値とエラー方針は各呼び出し元に残す。
- ズーム通知はブラウザ描画の契約なので`rendering/adapters/editor-zoom-event.ts`に置く。
  coreの公開入口へDOMイベントの責務を持ち込まず、必要なcanvas adapterだけがこの小さな入口を参照する。
- ネイティブclipboardのイベント所有権と転送は`editor-shell/clipboard-events.ts`が扱う。
  copyのbubble、pasteのcapture、複数editorにまたがる置換の遅延順序を維持し、SigmaDocの変更・履歴・選択はshell側のportへ返す。
- 図形の⌘Vはマウスポインタの位置へ置く。ポインタの最後の位置は`overlay-canvas/pointer-paste.ts`がwindowの`pointermove`/`pointerleave`だけで覚え
  （React stateを持たない）、貼る瞬間に`elementFromPoint`が文書の編集領域（`.page-mode`。分割表示の読み取り専用ペインとホワイトボードは除く）の上のときだけ
  `pasteShapes`要求の`pointerClient`（client座標）としてoverlayへ渡す。メニューバー・サイドバー・ダイアログの上や位置不明は渡さず、従来の「元の位置から20pxずらす」。
  紙面座標への変換とページへの押し戻し（灰色の隙間は近いページへ）は、キャンバスの実測を持つ編集面が`prepareOverlayShapesForPaste`の`pointerPlacement`で行う。
  ポインタに置いた図形はブロックのanchorを外し（ページ固定は固定のまま）、保存の再アンカーが置いた位置から新しい図形と同じように近い本文ブロックへ付け直す。
  ドロップ・ホワイトボードの`centerAt`は従来どおりページ固定に留め、ページの並びを持たない面（running region・素材編集）は従来の置き方のまま。
- 本文clipboardのcopy・cut・貼付経路と編集面ごとの履歴キーは`text-flow/clipboard-transactions.ts`が扱う。
  図中テキストも同じ`copyEditorSelection`・`pasteIntoEditorSurface`を通し、編集面ごとの独自のcopy・paste分岐を持たない。
  payloadを持たない貼付はスキーマ自身のHTML往復（`renderHTML`→`parseHTML`）で戻すので、markの`parseHTML`は
  自分の印を持つ要素だけを受ける（MISS.md R16）。
  `manual-break-transactions.ts`は改ページを跨ぐ置換の準備とProseMirror transactionの受理を確認し、
  受理できた本文変更だけが図形貼付へ進む結果を返す。拒否時もnative pasteを止め、
  図形の遅延保存まで同じUndo区間を保持する。SigmaDocだけで決まる遷移はtext-editing featureに残す。
- 文書ファイルの判別、復旧、形式別parserとID・用紙・題名の正規化は`editor-shell/document-file-import.ts`が扱う。
  `use-document-file-commands.ts`がパスワード・テキスト受け渡しdialogのstate/ref、入出力操作を所有する。
  `use-workspace-document-commands.ts`が教材の開閉・作成・複製・一覧操作を扱い、解析・保存待ち・record作成・タブ採用の順序を保つ。
  新規教材の作成先 (そのまま押すと直前の教材と同じワークスペース・フォルダ、作れなければ既定の作成先、メニューで選べば
  そのワークスペースの直下) と、作成後に示す実際の保存場所は`new-material-destination.ts`が決める。
- タブを閉じる操作と教材一覧からの削除は`editor-shell/document-tab-commands.ts`が扱う。
  通常のタブ操作に使うrender時点の状態と、未編集教材の削除時に再確認する現在の状態を区別する。
  読み取ったrevisionでの削除、一覧・workspace同期、最後の空タブを閉じる際の保存停止・画面遷移の順序を保ち、
  文書とタブの共有state/ref、採用と保存境界はshellに残し、workspace commandへ明示的に渡す。
- 素材repositoryの取得・作成・更新・削除と一覧への反映は`editor-shell/material-library-commands.ts`が扱う。
  メタデータの入力変換は`material-metadata-draft.ts`に置き、dialog Viewから独立して利用する。
  `use-material-library-controller.ts`はReact state・下書きref・図形編集のflushとref読取を所有し、
  `material-library-dialogs.tsx`へ表示と操作を渡す。commandはloading・error・完了通知の順序を保ち、
  文書の変更・履歴・選択はshellのcommitと共有refを使う。
- 通常コマンドの実行は`editor-command-actions.ts`へ、毎renderの配送先更新とkeydown購読・解除は
  `use-editor-command-routing.ts`へ置く。文字・図形・メニュー・アプリ操作を明示的なportに分ける。
  AIのロックはhostが汎用の禁止状態へ投影し、generic commandからAI storeを参照しない。
  `use-desktop-menu-actions.ts`はネイティブメニューの購読と最新renderのhandler配送を所有する。
  `use-command-palette.tsx`は開いたときだけ候補を解決し、閉じた後の1 frameを経て本文コマンドを実行する。
- 段組みの区間先頭は1回のlayout処理内で累積値を再利用する。同じprefixを断片ごとに再集計せず、
  元と同じ順番で加算して小数の丸めと配置結果を保つ。
- 1段本文のgap計測と配置計算は`page-canvas/single-column-layout.ts`が扱う。
  DOM計測値の取得と配置計算を分け、凍結中の計測拒否、古い計測や振動の判定、React stateへの採用はPageCanvasに残す。
- 下余白dragの操作世代、保存後の描画待ち、再計測の保留は`page-canvas/space-after-drag-session.ts`が扱う。
  `space-after-commit-paint.ts`は保存結果がDOMに現れるまでの監視と期限、古い監視のcleanupを所有する。
  PageCanvasはpointer、プレビューのDOM更新、React stateを接続し、描画完了までpaginationの凍結を続ける。
- `OverlayCanvasEditorClient` は図形編集の接続と描画を担当する。
  `use-overlay-snapshot-state.ts` が派生編集snapshotを所有し、`use-document-snapshot-sync.ts` が
  外部更新・Undo・自分の保存の反響を区別する。保存は `use-overlay-save-controller.ts` の一つの
  出口へ集め、`use-overlay-save-effects.ts` が変更通知とunmount時のflushを所有する。
  混在clipboard操作の履歴キーは読んだ時点で消費し、無関係な次の編集へ引き継がない。
  `use-pointer-session.ts` はpointer capture・修飾キー・スクロールとその後始末を所有し、
  開始・変形・確定の各controllerは `pointer-contracts.ts` のgeometry・selection・editing等のportで接続する。
  画像取込、グラフ操作、テキスト編集、clipboard、keyboard、context menuはそれぞれ専用ownerを使う。
  正本への更新とUndoの確定は引き続きhostの既存窓口へ返す。
- 画像のFileReader・Imageによるdecodeは`overlay-canvas/image-file.ts`、寸法と横並び配置は
  `features/drawing/image-insertion.ts`が扱う。canvasごとの`image-import-session.ts`が重複requestと完了通知を管理し、
  取り込み中は空canvasを維持する。完了時の配置情報、選択・履歴・保存への反映はcontrollerが供給する。
  場所を指定せずに入れる画像の置き場所（見えている所）は、置く時点の紙面から`page-canvas/image-place.ts`が読む。
  TIFFはこのbrowser adapterで先頭ページだけをPNGへ変換し、SigmaDocへTIFFを保存しない。
  UTIFへ渡す前に先頭IFDと値の範囲・ディレクトリ全体の値数を検証し、次ページ・再帰的なカメラmetadataへの参照を除く。
- 公開Editor/Viewerのバンドル設定は各`packages/*/scripts/build-options.mjs`を唯一の入口にする。
  本番buildとpackage-boundary testが同じalias・external・asset loaderを使い、テスト側では出力先への書込だけを止める。
- `AiEditPanel` は会話store・実行要求と表示部品を接続する。入力の下書き、添付・参照候補、
  ファイル読込と遅延focusは `ai-edit/application/use-ai-chat-composer.ts` が所有し、
  `use-ai-composer-lifetime.ts` が教材切替・下書きreset・unmount時に進行中の読込と予約処理を無効化する。
  共有契約はapplication側へ置き、`AiChatComposer`、`AiChatHistory`、`AiChatTurn`、
  `AiChatActivity`、`AiChatInlineSurface` は表示と明示的な操作callbackを受け取る。
  提案の承認・保存は既存のhost callbackとstoreを経由し、表示部品は文書の正本を所有しない。
- 添付画像の中の場所へのコメント (注記) は `lib/ai/ai-image-annotations.ts` が型・正規化・印の配置
  (`getAiImageAnnotationMarkLayout`)・プロンプトの対応表を持つ。React・DOM・AIの実行に依存せず、renderer・
  Electron main (履歴の正規化・run-contextの検査)・MCP (`get_attached_media` の `annotations`) が同じものを使う。
  座標は画像に対する割合 (0〜1) で、点は輪で囲み、範囲は枠で囲み、番号の丸は指した所を隠さない位置に置く。
  付ける画面は `features/ai-edit/view/AiImageAnnotationDialog.tsx` (クリック=点・ドラッグ=範囲、`ModalFrame`)、
  入力欄・履歴の画像に重ねる印は `AiImageAnnotationMarks.tsx`。注記は添付そのもの (`AiEditAttachment.annotations`)
  に持たせ、入力欄の添付は下書き、範囲スクリーンショットは `useAiPendingAttachments`、選択図形のプレビューは
  下書きの参照キーごとの表に置く (プレビューPNGは送信時に同じSVGから作るので座標をそのまま渡せる)。
  AIへ送る画像に印を描き込むのはIPCへ渡す直前の1回だけ (`lib/ai/ai-image-annotation-canvas.ts`、
  `runAiEditViaDesktopRuntime`)。会話履歴には元の画像と注記を残し、同じ配置の印をDOMで重ねる。画像の枠
  (1回4枚) に空きがあれば、番号の丸で隠れた文字を読めるよう印のない元画像も「（印なし）」として添える。
  コメントの対応表は3プロバイダ共通の `formatAttachmentsHint` (`lib/ai/mcp-edit-prompt.ts`) が添付の案内に続けて入れる。
- SVG を `<img>` / canvas で画像にするときは `lib/svg-embedded-styles.ts` を通す。図形の書き出しは foreignObject の
  中の HTML に入れ子の `<svg>` を名前空間なしで書き、グラフの線や文字は紙面の CSS クラスで描くので、そのままでは
  画像が白紙になる。`prepareSvgForImage` が名前空間の無い入れ子の `<svg>` / `<math>` に名前空間を書き足し、使っているクラスの CSS・書体・
  ルートのカスタムプロパティを埋め込む。AI へ渡す選択図形のプレビュー PNG と印刷のサムネイルが同じ部品を使う。
  選択図形のプレビューは選択サマリーの `previewShapes` (選択 + 選んだグラフが持つ軸・点の名前の文字図形) で描き、
  切り取り範囲はグラフの余白 (目盛りの数字・軸の名前) まで含める。AI が編集する対象 (`selectedShapes`) は変えない。
- `AiModelMenuContents` はモデル／推論強度メニューの表示とキーボード操作を所有し、
  選択値の保存とプロバイダ固有の補正は呼び出し側が所有する。
- 設定値の購読は `subscribe-storage-preference.ts` で共有し、同一タブ・別タブの変更を
  通知する前にキャッシュを無効化する。設定ごとの検証と保存失敗時の方針は各設定に残す。
- Electronの `cli-child-env.ts` は環境変数の選別とPATH構築を共有する。
  認証を上書きする変数の禁止やプロバイダ固有の追加変数は各clientに残す。
- `EditorShell` の正本文書・revision・Undo/Redo・commitは教材ごとに一つの所有者に保つ。
  `editor-shell/persistent-workspace.tsx` が表示中の教材のownerと分割レイアウトを保持する。
  各紙面は固定のportal先に描き、左右のフォーカス移動では保存・再読込・再マウントを行わない。
  フォーカスしたownerだけが共通のchrome、windowショートカット、clipboard、終了要求を受ける。
  終了要求は全ownerの保存結果とdirtyを集約し、非表示になったownerも保存成功後にのみ解放する。
  `EditorInputContext` は表示中の複数の紙面からwindow入力の所有者を同期的に判定する。
  ownerが自分の紙面だけに知らせること (教材を離れる合図と、過去の版を見る前の書き込み) は、windowではなく `OwnSurfacesContext` へ送る。
  復旧読込は `use-document-recovery.ts`、埋め込みhostの反響判定は `use-embedded-document-sync.ts`、
  終了時の保存と再試行は `use-window-close-boundary.ts` が所有する。遅延読込、timer、close要求の
  世代を各ownerが管理し、unmountや後続のキャンセル後に古い完了通知を採用しない。
  workspace初期化・教材移動・タブ協調、書式購読、検索、印刷、設定dialogは対応する
  `editor-shell/use-*.ts` に置き、正本の読取と変更は明示したgetter・commit・保存portへ返す。
  `use-overlay-settings-controller.tsx` がグラフ・表設定の選択、購読、失効を扱い、
  `use-mcp-proposal-controller.ts` が提案一覧の取得・debounce・引用と表示の派生を扱う。
  提案の意味付けには注入済みhost serviceを使い、汎用editorからAI実装への直接依存を増やさない。
- `editor-shell/use-document-save-boundary.ts` は保存と教材切替前の境界処理を所有する。
  EditorShellが所有する文書・revisionの参照とeditor-stateのsetterを受け取り、
  保存中の教材切替、保存失敗、競合を従来と同じ順序で処理する。自動保存の予約・完了反映も
  このownerで扱い、別の書込経路や保存状態を作らない。
- `editor-shell/document-storage-sync.ts`は外部通知の購読・解除、連続する保存の完了待ち、
  通知の世代と教材切替の確認、分類・マージ・退避の順序を所有する。
  正本の採用・Undo履歴・保存はhostへ返し、embeddedでの無効化とeffectの依存境界はshellに保つ。
- ページのDOMヒット判定は `page-canvas/pointer-targets.ts`、図形の選択ハンドルは
  `overlay-canvas/selection-handles.tsx`、外部文書との同期は
  `overlay-canvas/use-document-snapshot-sync.ts` に置く。操作中・保存待ちの同期保留と
  Undo時の選択維持を保ち、各モジュールから親コントローラへ依存しない。
- 本文のコマンドポップオーバーは `text-flow/command-popovers.tsx` に置く。
  Tiptapの同期とevent配線はTextFlowEditorに残し、clipboardと改ページのtransactionは専用moduleを使う。
- PowerPointのXML解析・継承解決は `powerpoint-import/xml-source.ts`、
  入力モデルの変換とSigmaDocへの集約は `powerpoint-import.ts` が担当する。
- `globals.css` は `styles/` の機能別CSSを元のカスケード順に読み込む。
  文書面の正本は引き続き `document-surface.css`。CSSの契約テストは共通の
  `tests/helpers/read-stylesheet.ts` を通して分割先も検査する。

### 文書のフォント参照

新しい取り込み文書は `pageLayout.overlay.overlaySnapshot.extensions["sigma.font-references"]`
に `{ family, resourceId }` を保存します。`resourceId` はフォントファイル全体のSHA-256で、
パスや取得先URLを文書へ入れません。書体名だけで同一性を判断せず、同じバイトのフォントを
再利用するので、部分フォントや異なる版を混同しません。

デスクトップは必要なフォントを認証付き変換サービスから初回だけ取得し、
アプリの `data/font-resources/<resourceId>.font` に共有保存します。
`ApplicationFontStore` が大きさ・形式・ハッシュを確認し、`sigma-app-font://<resourceId>/`
で描画側へ提供します。文書由来の任意URLやローカルパスは受け付けません。

`features/document/font-references.ts` はデータ契約、rendering coreは検証済み識別子から
CSSを生成し、ElectronのストアとプロトコルがI/Oを担当します。フォントfaceは同期的に登録し、
既存のPageCanvasの `document.fonts.ready` / `loadingdone` と出力確定に参加させます。
旧文書の `sigma.embedded-fonts` の読み込みも継続します。

フォント参照への変更は格納方式の変更です。変換時に使う字幅・輪郭・記号対応の計算を
省略するものではありません。これらを事前計算したデータへ置き換える場合も、元の座標・
形・数式・警告を比較して検証します。初回取得には設定された変換サービスへの接続と認証が
必要です。キャッシュ済みのフォントはオフラインでも参照できます。
