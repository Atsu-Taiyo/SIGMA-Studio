/**
 * The pictures of the usage guide (chocoschools.com `/docs/`, source in the choco-web repository:
 * `content/docs/chapters/<chapter>.html` and `public/docs/images/<file>`), and what each one shows.
 *
 * `file` is the guide's own file name, so new pictures replace the old ones one for one. `group` is the
 * scene in `scenes/` that takes the picture: each group starts its own app with a fresh profile, and
 * may take several pictures in a row when they are steps of one operation. `gone` marks a picture the
 * script does not take, with the reason: its screen is no longer in the app, or it shows a real AI
 * conversation that cannot be made without calling an AI. It is listed in the report instead.
 *
 * To add a picture: add an entry here, take it in its group with `session.shot(file, …)`, and run
 * `pnpm --filter @sigma-studio/desktop run docs:shots --grep <group>`.
 */
export type ShotEntry = {
  file: string;
  chapter: string;
  group: string;
  /** The operation or state the picture shows (the guide's caption, or what the new chapter needs). */
  shows: string;
  /** Set when the script does not take the picture: why, and what the guide should do instead. */
  gone?: string;
};

const chapter = (name: string, group: string, entries: [file: string, shows: string, gone?: string][]): ShotEntry[] =>
  entries.map(([file, shows, gone]) => ({ file, chapter: name, group, shows, ...(gone ? { gone } : {}) }));

export const SHOTS: readonly ShotEntry[] = [
  // ── 2つの画面の使い分け・ワークスペース画面 ──
  ...chapter("start", "workspace-overview", [
    ["ws-filled.jpg", "ワークスペース画面（フォルダと教材が行で並ぶ）"],
  ]),
  ...chapter("start", "editor-overview", [
    ["ed-overview.jpg", "編集画面。①教材名 ②メニュー ③教材のタブ ④タイトル行のボタン ⑤ツールバー ⑥AIタスク／アウトライン ⑦紙面（「編集画面の見方」でも使う）"],
  ]),
  ...chapter("workspace", "workspace-overview", [
    ["ws-overview.jpg", "ワークスペース画面の各部（番号は本文の表と対応。⑩ 表示の切り替えは今の版に無い）"],
  ]),
  // ── 教材の作成と開き方 ──
  ...chapter("create", "create", [
    ["ws-newdoc-1.jpg", "新規 → 新しい教材"],
    ["ws-newdoc-2.jpg", "教材名の入力欄（「作成して開く」と「作成のみ」）"],
    ["ws-newdoc-3.jpg", "教材が作られたところ（「作成のみ」で行が選ばれる）"],
    ["ws-open-1.jpg", "教材の行をダブルクリック"],
    ["ws-open-2.jpg", "編集画面で開いたところ"],
    ["ed-to-ws.jpg", "編集画面の「ワークスペース」"],
    ["ws-to-ed.jpg", "ワークスペース画面の「編集画面に戻る」"],
  ]),
  // ── フォルダの整理 ──
  ...chapter("folders", "folders", [
    ["ws-folder-1.jpg", "新規を押す"],
    ["ws-folder-2.jpg", "新しいフォルダを選ぶ"],
    ["ws-folder-3.jpg", "フォルダ名を入れて作成"],
    ["ws-folder-4.jpg", "フォルダができた"],
    ["ws-ctx.jpg", "空いているところを右クリック"],
    ["ws-move-1.jpg", "教材をフォルダの上へドラッグ"],
    ["ws-move-2.jpg", "「教材を移動しました」と出て、一覧から消える"],
    ["ws-infolder-tree.jpg", "フォルダの中。パンくずと左のツリー"],
    ["ws-rename-1.jpg", "「…」→ 名前を変更"],
    ["ws-rename-f2.jpg", "F2 でその場で名前を変更"],
    ["ws-foldermove.jpg", "フォルダ名と移動先の編集"],
    ["ws-filemenu.jpg", "教材の「…」"],
    ["ws-foldermenu.jpg", "フォルダの「…」"],
    ["ws-wsmenu.jpg", "ワークスペースの「…」"],
    ["ws-delete-1.jpg", "「…」→ 削除"],
    ["ws-delete-2.jpg", "削除の確認"],
  ]),
  // ── 教材の検索 ──
  ...chapter("find", "find", [
    ["ws-search.jpg", "検索欄に「三角」と入れたところ"],
    ["ws-list-1.jpg", "一覧表示（名前・更新日時・場所の列）"],
    ["ws-list-2.jpg", "列の見出しで並べ替え"],
    ["ws-bookmark-1.jpg", "教材のしおり（行のブックマークボタン）"],
    ["ws-bookmark-2.jpg", "「ブックマーク」の一覧"],
  ]),
  // ── 保存とファイルの受け渡し ──
  ...chapter("files", "files", [
    ["ed-export-1.jpg", "「出力する」で「sigmaファイル」を選んだところ"],
    ["ed-import-1.jpg", "ファイル → 取り込む…"],
    ["ed-import-2.jpg", "取り込んだ .sigma が新しい教材「二次関数の最大・最小-2」として開いた"],
    ["ws-import.jpg", "取り込んだ教材は「マイ教材」に入る"],
  ]),
  // ── テンプレート ──
  ...chapter("templates", "templates", [
    ["ws-template-1.jpg", "「…」→ テンプレートに追加"],
    ["ws-template-2.jpg", "テンプレートギャラリー"],
  ]),
  // ── 共同編集 ──
  ...chapter("sharing", "sharing-signed-out", [
    ["ed-share.jpg", "未ログインのときは、まず Google ログイン"],
  ]),
  ...chapter("sharing", "sharing", [
    ["share-dialog.jpg", "共有ダイアログ"],
    ["share-invite.jpg", "招待リンクをコピーして送る"],
    ["share-join.jpg", "招待に参加する"],
    ["share-titlebar.jpg", "共有中のタイトル行"],
    ["share-mention.jpg", "@でメンバーやAIを呼ぶ"],
  ]),
  ...chapter("sharing", "sharing-workspace", [
    ["ws-menu.jpg", "ワークスペースの「…」→「共有する」"],
    ["ws-dialog.jpg", "ワークスペースの共有ダイアログ"],
    ["ws-owner.jpg", "共有中のワークスペース（共有した人の画面）"],
    ["ws-member.jpg", "招待されたワークスペース（参加した人の画面）"],
    ["ws-shareditems.jpg", "1つずつ共有されたものは「共有アイテム」に並ぶ"],
  ]),
  // ── 編集画面の見方 ──
  ...chapter("editor", "editor-overview", [
    ["ed-titlerow.jpg", "タイトル行のボタン"],
    ["ed-title.jpg", "教材名はクリックして入力"],
    ["ed-toolbar-1.jpg", "ツールバー 1～12"],
    ["ed-toolbar-2.jpg", "ツールバー 13～27（24 構造式が新しく入り、以降の番号が1つずつ後ろへずれた）"],
    ["ed-toolbar-3.jpg", "ツールバー 28～40（右端までスクロールしたところ）"],
  ]),
  // ── 文字の入力と書式 ──
  ...chapter("text", "text-selection", [
    ["ed-selbar-full.jpg", "文字を選ぶと選択バーが出る"],
    ["ed-selbar.jpg", "選択バーの拡大"],
  ]),
  ...chapter("text", "text-heading", [
    ["ed-heading-1.jpg", "段落スタイルから見出し 1 を選ぶ"],
    ["ed-heading-2.jpg", "見出しになった"],
  ]),
  ...chapter("text", "text-boxed", [
    ["ed-boxed-1.jpg", "▾で囲みの種類を選ぶ"],
    ["ed-boxed-3.jpg", "「ポイント」が角丸の枠で囲まれた"],
  ]),
  ...chapter("text", "text-color", [
    ["ed-color-1.jpg", "文字色を選ぶ"],
    ["ed-color-2.jpg", "「頂点と端点」が赤になった"],
  ]),
  ...chapter("text", "text-font", [
    ["ed-font.jpg", "フォントの一覧と検索欄"],
    ["ed-lineheight.jpg", "行間の選択"],
  ]),
  ...chapter("text", "text-list", [
    ["ed-list-1.jpg", "番号の形を選ぶ"],
    ["ed-list-2.jpg", "(1)(2)(3) のリスト"],
  ]),
  ...chapter("text", "text-insert", [
    ["ed-slash.jpg", "行頭で / を打つ"],
    ["ed-at.jpg", "@ で教材を選ぶ"],
  ]),
  // ── 数式の入力 ──
  ...chapter("math", "math", [
    ["ed-math-1.jpg", "Σ を押して数式を入力"],
    ["ed-math-palette.jpg", "Σ にマウスを乗せると数式パレット"],
    ["ed-math-frac.jpg", "⌃/ で分数。カーソルは分母"],
    ["ed-math-2.jpg", "入った数式と分数"],
  ]),
  // ── 問題と箱 ──
  ...chapter("problems", "problems", [
    ["ed-prob-1.jpg", "挿入 → 問題"],
    ["ed-prob-2.jpg", "問題の各部"],
    ["ed-prob-ctx.jpg", "問題の中で右クリック"],
    ["ed-prob-settings.jpg", "問題設定"],
    ["ed-prob-frame-2.jpg", "「標準」の枠を付けた問題"],
  ]),
  ...chapter("problems", "problem-library", [
    ["ed-prob-library.jpg", "問題ライブラリ（未ログインの表示）"],
  ]),
  ...chapter("problems", "boxes", [
    ["ed-box-1raw.jpg", "/titlebox と打つ"],
    ["ed-box-menu.jpg", "囲み枠の操作 → 囲み枠の設定"],
    ["ed-box-settings.jpg", "囲み枠の設定"],
    ["ed-addpara.jpg", "箱の下の「＋ ここに本文を追加」"],
  ]),
  // ── 紙面のレイアウト ──
  ...chapter("layout", "layout-body", [
    ["ed-break.jpg", "「改ページ」の印"],
    ["ed-columns-1.jpg", "右クリック → ここを段組にする → 2段組"],
    ["ed-columns-2.jpg", "2段組になった。右の段にも書ける"],
    ["ed-grip.jpg", "⋮⋮ で移動・選択"],
  ]),
  ...chapter("layout", "layout-page", [
    ["ed-pagesetup-1.jpg", "設定 → ページ設定"],
    ["ed-pagesetup-2.jpg", "ページ設定の各部"],
    ["ed-pagesetup-3.jpg", "ヘッダーをオンにして適用"],
    ["ed-header-opts.jpg", "帯の右の丸いボタンから差し込む"],
    ["ed-header-done.jpg", "ヘッダーに「数学I 二次関数」と「1 / 2」が入った"],
  ]),
  // ── 図形と線 ──
  ...chapter("shapes", "shapes", [
    ["ed-shape-1.jpg", "図形 → 形を選ぶ"],
    ["ed-shape-2.jpg", "ドラッグして置く"],
    ["ed-shape-selbar.jpg", "図形の選択バーとつまみ"],
    ["ed-shape-fill-1.jpg", "塗りつぶしの色を選ぶ"],
    ["ed-shape-fill-2.jpg", "水色に塗られた"],
    ["ed-shape-more.jpg", "「…」の中身"],
    ["ed-shape-ctx.jpg", "図形の右クリックメニュー"],
  ]),
  ...chapter("shapes", "lines", [
    ["ed-line-1.jpg", "線 → 矢印"],
    ["ed-line-2.jpg", "矢印を引いた"],
    ["ed-text-1.jpg", "テキスト → ドラッグして入力"],
  ]),
  // ── 化学構造式と実験装置（新しい章） ──
  ...chapter("chemistry", "chemistry", [
    ["chem-insert-menu.jpg", "挿入 → 構造式"],
    ["chem-search.jpg", "名前や分子式でひな形を探す"],
    ["chem-inserted.jpg", "挿入した構造式"],
    ["chem-edit.jpg", "構造式の編集（原子を選んで結合を伸ばす）"],
    ["chem-apparatus.jpg", "挿入 → 実験装置。素材パネルに実験装置が並ぶ"],
    ["chem-titration.jpg", "「中和滴定」を挿入したところ"],
    ["chem-liquid.jpg", "液体だけを選び、上辺のつまみで液面を調整する"],
  ]),
  // ── グラフ・3D教材・表・画像 ──
  ...chapter("graphs", "graphs", [
    ["ed-graph-1.jpg", "グラフ → ドラッグで範囲を決める"],
    ["ed-graph-2.jpg", "原点にしたい所をクリック"],
    ["ed-graph-3.jpg", "グラフの設定"],
    ["ed-graph-4.jpg", "式を入れるとグラフが描かれる"],
  ]),
  ...chapter("graphs", "graph3d", [
    ["ed-3d-1.jpg", "3D教材を置く"],
    ["ed-3d-2.jpg", "3D教材の設定"],
  ]),
  ...chapter("graphs", "tables", [
    ["ed-table-1.jpg", "表 → ドラッグで大きさを決める"],
    ["ed-table-ctx.jpg", "セルを右クリック"],
    ["ed-table-3.jpg", "できた表"],
  ]),
  ...chapter("graphs", "images", [
    ["ed-image-1.jpg", "挿入 → 画像"],
    ["ed-image-2.jpg", "入れたSVG画像"],
    ["ed-svg-convert-1.jpg", "右クリック → 図形に変換"],
    ["ed-svg-convert-2.jpg", "「n個の図形に変換しました」。グループ解除で部品ごとに編集"],
  ]),
  // ── 素材と検索・置換 ──
  ...chapter("materials", "materials", [
    ["ed-pocket-1.jpg", "選んで「ポケットに追加」"],
    ["ed-pocket-2.jpg", "ポケットのカード"],
    ["ed-pocket-3.jpg", "畳んだポケット"],
    ["ed-material.jpg", "素材ライブラリ（公式の素材が最初から並ぶ。旧版の「まだ空の状態」ではない）"],
    ["ed-region.jpg", "option＋shift ＋ ドラッグで撮影"],
    ["ed-search.jpg", "検索と置換"],
  ]),
  // ── AI による教材の編集 ──
  ...chapter("ai", "ai-setup", [
    ["ed-sidebar-0.jpg", "右サイドバーを開く"],
    ["ed-sidebar-1.jpg", "新しいタブで道具を選ぶ"],
    ["ed-chat-1.jpg", "AIを選んでログイン"],
    ["ed-ai-menu.jpg", "AI → AI設定"],
    ["ed-ai-settings.jpg", "AI設定"],
    ["ai-composer.jpg", "サイドチャットの各部"],
    ["ai-picker.jpg", "モデルと考える深さを選ぶ"],
  ]),
  ...chapter("ai", "ai-proposal", [
    ["ai-proposal.jpg", "AIの提案（まだ教材には入っていない）"],
    ["ai-applied.jpg", "適用すると教材に入る"],
    ["ai-tasks.jpg", "AIタスク（提案が待っている作業）"],
  ]),
  ...chapter("ai", "ai-followup", [
    ["ai-graph-proposal.jpg", "提案のグラフが文字と重なっている"],
    ["ai-followup.jpg", "続けて修正で直してほしいことを書く", "「続けて修正」はAIとの会話から生まれた提案にだけ出る。AIを呼ばずに会話は作れないため、スクリプトでは撮らない。実際にAIに頼んで撮り直す"],
    ["ai-discard.jpg", "破棄する"],
  ]),
  ...chapter("ai", "ai-chat-transcript", [
    ["ai-cmdk-result.jpg", "AIの説明に注意点が書かれる", "AIとの実際の会話の記録。AIを呼ばずに毎回同じ会話は作れないため、スクリプトでは撮らない。実際にAIに頼んで撮り直す"],
    ["ai-raw-question.jpg", "AIからの確認の質問", "同上（AIの返答そのものの写真）"],
    ["ai-followup-result.jpg", "直した提案", "同上（AIが作り直した提案の写真）"],
  ]),
  ...chapter("ai", "ai-request", [
    ["ai-sel-1.jpg", "選んで「AIに依頼」"],
    ["ai-sel-2.jpg", "選んだ部分について頼む"],
    ["ai-cmdk.jpg", "⌘Kの入力欄"],
  ]),
  // ── コメントと過去の版 ──
  ...chapter("comments", "comments", [
    ["ed-comment-1.jpg", "選んで「コメント」"],
    ["ed-comment-2raw.jpg", "コメントを書く"],
    ["ed-comment-3.jpg", "コメントのカード"],
    ["ed-outline.jpg", "アウトライン"],
  ]),
  ...chapter("comments", "history", [
    ["ed-history-0.jpg", "過去の版"],
    ["ed-history-1.jpg", "版を選ぶ"],
    ["ed-history-2.jpg", "この版に戻す／現在の版に戻る"],
  ]),
  // ── PDF・印刷・アプリ設定 ──
  ...chapter("pdf", "pdf", [
    ["ed-pdf-1.jpg", "ファイル → 出力する…"],
    ["ed-pdf-2.jpg", "「出力する」で「PDF」を選んだところ"],
    ["ed-view-1.jpg", "設定 → 表示 → 解答のチェックを外す"],
    ["ed-view-2.jpg", "絞り込み中は上に札が出る。「すべて表示に戻す」で元通り"],
  ]),
  ...chapter("pdf", "settings", [
    ["ed-app-settings.jpg", "アプリ設定"],
    ["ed-shortcuts.jpg", "ショートカット設定"],
    ["ed-palette.jpg", "コマンドパレット"],
  ]),
  // ── 新しい章：インストール・MCP ──
  ...chapter("install", "install", [
    ["install-first-launch.jpg", "インストールして初めて起動したところ（空の教材が開く）"],
  ]),
  ...chapter("mcp", "mcp", [
    ["mcp-token-menu.jpg", "アカウントメニュー → エージェント用トークン"],
    ["mcp-token-issue.jpg", "トークンを発行（名前・範囲・期限）"],
  ]),
];

/** The groups in the order they run. */
export const GROUPS: readonly string[] = [...new Set(SHOTS.map((shot) => shot.group))];
