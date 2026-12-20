export const print = {
  texProject: {
    instructions: String.raw`SIGMA Studio 編集用TeX

ZIPを展開し、pages/page-001.tex などを編集してください。各行の最後の引数が本文または数式です。教材独自のマクロは main.tex に SigmaUser で始まる名前で収録しています。紙面に出ていない内容が教材にあるとき (解答・コメント・図形を隠したときなど) は、マクロを展開して書き、定義は収録しません。
main.tex のあるフォルダーで次のコマンドを実行すると main.pdf ができます。

  lualatex -halt-on-error main.tex

TeX Live の追加パッケージは次のコマンドで導入できます。

  tlmgr install fontspec mathtools amsfonts graphics xcolor eso-pic pdftexcmds esvect geometry mhchem

Debian・Ubuntu では apt install texlive-luatex texlive-latex-recommended で組めます。化学式（\ce）を含む場合は texlive-science（mhchem）も必要です。esvect が無い場合、\vv の矢印は \overrightarrow で組みます (esvect は texlive-fonts-extra に含まれます)。

エンジンは LuaLaTeX、クラスは article です。本文は同梱の M PLUS 1p・Noto Serif JP、補助記号は Noto Sans Symbols・STIX Two Math、数式は標準の Computer Modern 系を使います。個別指定の書体はコンパイル環境にあれば使用します。ライセンスは fonts/ にあります。

各行・式は元の開始位置と幅に収めます。行を増やす場合は SigmaPlace を追加し、座標を調整してください。図・罫線は artwork.pdf にあります。未編集ページは reference.pdf の紙面を等倍で使用し、ページの TeX を編集するとそのページを組み直します。main.tex を編集すると全ページを組み直します。常に再組版するには main.tex の \SigmaReuseLayouttrue を \SigmaReuseLayoutfalse に変更します。

formulas/ がある場合は、標準の組版に移せなかった式 (Web専用の書き方、書きかけの式、マクロを展開すると形が変わる式、LuaLaTeXにない色や表の形、同梱の書体にない文字など) を収録しています。ファイル先頭のコメントが原式です (紙面に出ていない内容が教材にあるときは、原式を載せません)。末尾の数式を書き換えると、元の描画を新しい式で置き換えられます。`,
  },
  toolbar: {
    title: "PDFプレビュー",
    pageCount: "全{{count}}ページ",
    stalled: "プレビューの準備に失敗しました",
    openExternal: "別ウィンドウで開く",
    texTitle: "TeXプレビュー",
    texSaveAfterReady: "紙面の準備が完了すると保存できます",
    texSave: "TeXを保存（ZIP）",
    texSaving: "TeX保存中",
    saveAfterReady: "プレビューの準備完了後にPDF保存できます",
    saving: "PDF保存中",
    save: "PDF保存",
    desktopOnly: "PDF保存はデスクトップ版で利用できます",
    close: "閉じる",
  },
  load: {
    checkingAvailability: "PDF保存の利用可否を確認しています",
    aiDocumentFailed: "AIレンダリング対象の教材を読み込めませんでした",
    requestedDocumentFailed: "指定された教材を読み込めませんでした",
    documentRequired: "PDF保存する教材が指定されていません",
    documentRequiredShort: "PDF保存する教材が指定されていません",
    failed: "教材を読み込めませんでした",
    failedTitle: "教材を読み込めませんでした",
    backToEditor: "エディタへ戻る",
    pending: "教材を読み込み中",
  },
  export: {
    previewNotReady: "プレビューの準備が終わってから、もう一度お試しください",
    exporting: "PDFを書き出しています",
    exported: "PDFを書き出しました: {{path}}",
    cancelled: "PDF書き出しをキャンセルしました",
    failed: "PDFを書き出せませんでした",
    retryAfterReady: "プレビューの準備が終わると、もう一度書き出せます",
    retry: "もう一度書き出す",
    closeError: "エラーを閉じる",
    texSavedTitle: "TeXを保存しました",
    texSavedBody: "ZIPを展開し、pages 内の本文・数式を編集し、main.tex を LuaLaTeX でコンパイルしてください。",
    savedTitle: "PDFを保存しました",
    savedBody: "PDFをこのPCに保存しました",
  },
  figureProblems: {
    title: "確認が必要な図があります",
    onPage: "{{page}}ページの{{figure}}: {{message}}",
    only: "3D図",
    numbered: "3D図{{number}}（{{area}}）",
    area: {
      topLeft: "左上", top: "上", topRight: "右上",
      left: "左", center: "中央", right: "右",
      bottomLeft: "左下", bottom: "下", bottomRight: "右下",
    },
    showAll: "{{count}}件すべてを見る",
    showFewer: "折りたたむ",
    close: "知らせを閉じる",
  },
  pagination: {
    page: "ページ {{page}} / {{total}}",
    preview: "ページプレビュー",
    stalledTitle: "プレビューを表示できませんでした",
    stalledBody: "ページの準備を完了できませんでした。もう一度お試しください。",
    retry: "もう一度準備",
  },
  baked: {
    answerBookTitle: "{{title}} 解答冊子",
    answerHeading: "解答",
    problemHeading: "問題 {{number}}",
    unnumberedProblemHeading: "番号なしの問題",
  },
} as const;
