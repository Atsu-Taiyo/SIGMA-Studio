/**
 * What the editor of the material can do, and whether a note on the iPad can do it as well. `pc-parity.test.ts`
 * (beside the tools of the iPad) compares this list with the menus, commands and settings of the editor: something new there has to get a row here,
 * and `docs/ipad-pc-parity.md` is written from it.
 */
export interface ParityRow {
  /** 表に出す名前。 */
  name: string;
  /**
   * What the editor of the material calls it, as `source:id` (the sources are in the test). A star at the end stands for
   * the values of one setting, which a note takes from the same list. `code:` is a name in the code of the editor, for
   * what is in no list.
   */
  pc: readonly string[];
  /**
   * Whether it can be changed in a note. `part`: only some of it, which `note` tells. `ribbon`: only after changing to
   * the screen of the editor of the material, whose buttons are made for a mouse.
   */
  change: "yes" | "part" | "ribbon" | "no";
  /** Its way in on the iPad: words of buttons, or a part of the editor used as it is. Each has to be in the code of the iPad. */
  at?: readonly string[];
  /** Why a note does not need it. Without a reason, what cannot be changed is still to be added. */
  unneeded?: string;
  note?: string;
}

/** A finger which rests on the body opens the menu the editor of the material has under the second button of a mouse. */
const BODY_MENU = "requestPageMenu(";
const KEYBOARD = "キーボードやマウスのための入り口。iPad では道具の帯とメニューから同じことをする";
const APP = "ノートの中身ではなく、PC のアプリの設定";

export const PC_PARITY: Readonly<Record<string, readonly ParityRow[]>> = {
  "図形の書式": [
    { name: "塗りつぶしの色・塗りなし", pc: ["format:fill", "style:fill", "style:fillColor", "command:overlay.fill.*"], change: "yes", at: ["<ShapeSelectionTools", "<FillPalette"] },
    { name: "塗りの濃さ", pc: ["style:fillOpacity"], change: "yes", at: ["<FillPalette"] },
    { name: "線の色", pc: ["format:stroke", "style:color", "command:overlay.stroke.black", "command:overlay.stroke.red", "command:overlay.stroke.blue", "command:overlay.stroke.green"], change: "yes", at: ["<ShapeSelectionTools", "<StrokePalette"] },
    { name: "線なし・線の濃さ", pc: ["style:strokeOpacity", "command:overlay.stroke.none"], change: "yes", at: ["<StrokePalette"] },
    { name: "線の太さ", pc: ["style:size", "command:overlay.line.width.*"], change: "yes", at: ["<ShapeSelectionTools", "<LineStyleRows"] },
    { name: "線の種類（実線・破線・点線）", pc: ["format:lineStyle", "style:dash", "command:overlay.line.solid", "command:overlay.line.dashed", "command:overlay.line.dotted"], change: "yes", at: ["<ShapeSelectionTools", "<LineStyleRows", "<LineDashRow"], note: "これから描く図形の線は、選んである太さをもう一度押すと選べる" },
    { name: "手描き風", pc: ["style:roughness"], change: "yes", at: ["<LineStyleRows"] },
    { name: "角の丸み", pc: ["style:rounded"], change: "yes", at: ["<LineStyleRows"] },
    { name: "線の端の形（矢印・丸など19種類）", pc: ["format:lineEndpoints", "style:arrowheadStart", "style:arrowheadEnd", "command:overlay.arrowhead.start.*", "command:overlay.arrowhead.end.*"], change: "yes", at: ["<LineEndpointRows all"] },
    { name: "図形全体の透明度", pc: ["format:opacity", "style:opacity"], change: "yes", at: ["<OpacityRow"] },
    { name: "立体の辺ごとの線", pc: ["code:setSolidEdgeDash"], change: "yes", at: ["takeEdge("], note: "選んだ立体の辺をもう一度押して選ぶ" },
  ],
  "図形の操作": [
    { name: "複製", pc: ["menu:duplicate", "command:overlay.duplicate"], change: "yes", at: ['entry("duplicate"'] },
    { name: "削除", pc: ["menu:delete", "command:overlay.delete"], change: "yes", at: ['entry("delete"'] },
    { name: "コピーと貼り付け", pc: ["code:createOverlayClipboardPayload"], change: "yes", at: ['entry("copy"', "notebook.paste"] },
    { name: "最前面・最背面へ", pc: ["menu:arrange.front", "menu:arrange.back", "command:overlay.arrange.front", "command:overlay.arrange.back"], change: "yes", at: ['"arrange.front": true', '"arrange.back": true'] },
    { name: "1つ前面・背面へ", pc: ["menu:arrange.forward", "menu:arrange.backward", "command:overlay.arrange.forward", "command:overlay.arrange.backward"], change: "yes", at: ['"arrange.forward": true', '"arrange.backward": true'] },
    { name: "整列（左・中央・右・上・中央・下）", pc: ["menu:align.left", "menu:align.center", "menu:align.right", "menu:align.top", "menu:align.middle", "menu:align.bottom", "command:overlay.align.*"], change: "yes", at: ['"align.left": true', '"align.middle": true'] },
    { name: "等間隔に並べる", pc: ["menu:distribute.horizontal", "menu:distribute.vertical", "command:overlay.distribute.*"], change: "yes", at: ['"distribute.horizontal": true', '"distribute.vertical": true'] },
    { name: "グループ化・解除", pc: ["menu:group", "menu:ungroup", "command:overlay.group", "command:overlay.ungroup"], change: "yes", at: ["group: true", "ungroup: true"] },
    { name: "ロック・解除", pc: ["menu:lock", "menu:unlock", "command:overlay.toggleLock"], change: "yes", at: ["lock: true", "unlock: true"] },
    { name: "90° 回転", pc: ["menu:transform.rotateClockwise", "menu:transform.rotateCounterclockwise"], change: "yes", at: ['"transform.rotateClockwise": true'] },
    { name: "左右・上下反転", pc: ["menu:transform.horizontal", "menu:transform.vertical"], change: "yes", at: ['"transform.horizontal": true', '"transform.vertical": true'] },
    { name: "好きな角度に回すハンドル", pc: ["code:rotateShapesAround"], change: "yes", at: ["turnGrip("], note: "手書きも回せる。回している間のもう1本の指が、15度ごとに止める Shift キーの代わり" },
    { name: "大きさを変えるハンドル・線の端や角の点", pc: ["code:resizeShapesToBounds"], change: "yes", at: ["<SelectionFrame"], note: "計算は PC と同じ関数で、引いている間の数字（角の丸み・円弧の角度など）は PC と同じ部品。引いている間のもう1本の指が Shift キーの代わり。手書きが入ると、角では縦横の比を保つ" },
    { name: "線の端を図形につなぐ", pc: ["code:findConnectionGuide"], change: "yes", at: ["findConnectionGuide("], note: "つないだ線は、図形を動かす間もついて動く" },
    { name: "動かすとき・大きさを変えるときに、ほかの図形にそろう", pc: ["code:snapBoundsToGeometry"], change: "yes", at: ["snapBoundsToGeometry("], note: "いつもそろう。細かく置くときは紙を拡大するか、「位置とサイズ」の数値で決める" },
    { name: "位置・大きさ・角度の数値", pc: ["menu:placement"], change: "yes", at: ["<FigurePlacementFields", "placement: true"] },
    { name: "図形の種類の変更", pc: ["menu:changeShapeType"], change: "yes", at: ["changeShapeType: true"] },
    { name: "図形を PNG・SVG・PDF に出力する、画像としてコピー", pc: ["menu:exportPng", "menu:exportSvg", "menu:exportPdf", "menu:copyImage"], change: "yes", at: ["notebook.picture", "exportPdf: true, exportSvg: true"], note: "PNG とコピーは「画像にする」から" },
    { name: "素材に追加・素材を挿入", pc: ["menu:saveAsMaterial", "body:saveAsMaterial", "body:saveSelectionAsMaterial", "body:problemSaveAsMaterial", "command:insert.material"], change: "yes", at: ["saveAsMaterial: true", "<NotebookMaterials"], note: "棚は PC と同じ画面。中身はその iPad だけのもの" },
    { name: "表示・非表示", pc: ["command:overlay.toggleHidden"], change: "no", unneeded: "PC でもコマンドを自分で割り当てた人だけが使う。隠した図形を選び直す画面が無い" },
    { name: "本文と図形をすべて選ぶ", pc: ["command:edit.selectAllWithShapes"], change: "no", unneeded: "なげなわで囲む" },
    { name: "ポケット", pc: ["command:edit.pocketAdd", "command:view.pocket"], change: "no", unneeded: "iPad のコピーは別のノートでも貼れる" },
  ],
  "図形の種類": [
    { name: "線・矢印・四角形・円・三角形", pc: ["tool:line", "tool:arrow", "tool:rectangle", "tool:circle", "tool:triangle", "command:overlay.line", "command:overlay.arrow", "command:overlay.rectangle", "command:overlay.circle", "command:overlay.triangle"], change: "yes", at: ["<FigureChoices"] },
    { name: "折れ線・曲線・太矢印・菱形・正多角形・円弧・扇形", pc: ["tool:polyline", "tool:curve", "tool:blockArrow", "tool:diamond", "tool:pentagon", "tool:hexagon", "tool:heptagon", "tool:octagon", "tool:nonagon", "tool:decagon", "tool:hendecagon", "tool:dodecagon", "tool:arc", "tool:sector", "tool:threePointArc",
      "command:overlay.polyline", "command:overlay.curve", "command:overlay.blockArrow", "command:overlay.diamond", "command:overlay.pentagon", "command:overlay.arc", "command:overlay.sector", "command:overlay.threePointArc"], change: "yes", at: ["<ShapeGalleryMenu"] },
    { name: "立体（球・角錐・角柱）", pc: ["tool:sphere", "tool:pyramid*", "tool:prism*"], change: "yes", at: ["<ShapeGalleryMenu"] },
    { name: "フリーハンド・蛍光ペン", pc: ["tool:freehand", "command:overlay.freehand", "command:overlay.highlight"], change: "yes", at: ['"ballpoint", "fountain", "pencil", "highlighter"'] },
    { name: "選ぶ", pc: ["command:overlay.select"], change: "yes", at: ['lasso: [nameOf("lasso")'] },
    { name: "吹き出し", pc: ["tool:callout", "command:overlay.callout"], change: "yes", at: ["<ShapeGalleryMenu", "getShapePointHandles"] },
    { name: "テキスト", pc: ["tool:text", "command:overlay.text", "insert:text"], change: "yes", at: ["notebook.text"] },
    { name: "画像", pc: ["tool:image", "command:overlay.image", "app:insert.image"], change: "yes", at: ['icon: "photos"'] },
  ],
  "部品の設定": [
    { name: "グラフを入れる・設定", pc: ["command:overlay.graph", "insert:graph", "app:insert.graph", "menu:graphSettings"], change: "yes", at: ["shapesFromInsertDrag(", "<GraphSettingsPanel"], note: "PC と同じく、範囲を引いてから原点を決める。計算、途中の表示、設定の画面は PC と同じもの" },
    { name: "グラフの原点・塗る所を選ぶ", pc: ["menu:graphOriginPick", "menu:graphFillPick"], change: "yes", at: ["<GraphOrigin", "<NotebookGraphSettings"], note: "原点は、押している間に PC と同じ軸が出て、離した所に決まる" },
    { name: "グラフの範囲を切り抜く", pc: ["menu:graphCrop"], change: "yes", at: ["graphCrop: true", "<NotebookGraphCrop"], note: "PC と同じ枠。外へ引くと範囲が広がる" },
    { name: "3D教材を入れる・設定", pc: ["command:overlay.graph3d", "insert:graph3d", "app:insert.graph3d", "menu:graph3dSettings"], change: "yes", at: ["shapesFromInsertDrag(", "<Graph3DSettingsPanel"], note: "PC と同じく、引いた範囲に入り、設定の画面が開く" },
    { name: "表からグラフを作る・そのグラフの設定", pc: ["menu:chartFromTable", "menu:chartSettings", "table:createChart"], change: "yes", at: ["chartFromTable: true", "<ChartSettingsPanel"], note: "表を直すとグラフも変わる" },
    { name: "化学構造式", pc: ["insert:chemistry", "menu:editChemistry"], change: "yes", at: ["<ChemicalStructureDialog", "<StructureEditor"], note: "PC と同じひな形と画面。1手ごとに残り、「適用」は無い" },
    { name: "実験装置", pc: ["insert:apparatus"], change: "yes", at: ["insert.apparatus"], note: "PC と同じ一覧から入れる" },
    { name: "画像の切り抜き・元に戻す", pc: ["menu:imageCrop", "menu:imageResetCrop"], change: "yes", at: ["notebook.crop", "notebook.wholePhoto"] },
    { name: "画像の置き換え", pc: ["menu:imageReplace"], change: "yes", at: ["imageReplace: true"] },
    { name: "画像を元のサイズに戻す", pc: ["menu:imageNaturalSize"], change: "yes", at: ["imageNaturalSize: true"] },
    { name: "SVG を図形に変換", pc: ["menu:svgConvert"], change: "yes", at: ["svgConvert: true"] },
  ],
  "表": [
    { name: "表・増減表を入れる", pc: ["tool:table", "command:overlay.table", "table:insert", "insert:table", "insert:variationTable"], change: "yes", at: ["shapesFromInsertDrag(", 'createTableShapeProps("variation")'], note: "PC と同じく、押すと2行2列、引くと行と列が増える" },
    { name: "行・列の追加と削除", pc: ["table:addColumnLeft", "table:addColumnRight", "table:addRowAbove", "table:addRowBelow", "table:deleteRows", "table:deleteColumns", "table:addColumnAt", "table:addRowAt"], change: "yes", at: ["<OverlayTableShapeEditor", "notebook.tableActions"] },
    { name: "罫線を選んで太さと種類を変える", pc: ["table:selectAllLines", "table:selectOuterLines", "table:selectInnerLines"], change: "yes", at: ["<OverlayTableShapeEditor"] },
    { name: "列幅・行高・文字の大きさ", pc: ["table:columnWidth", "table:rowHeight", "table:fontSize"], change: "yes", at: ["<OverlayTableShapeEditor"] },
  ],
  "文字の書式": [
    { name: "太字・斜体・下線", pc: ["text:toggleInline", "command:edit.bold", "command:edit.italic", "command:edit.underline"], change: "yes", at: ["text.toggleInline("] },
    { name: "大きさを1段ずつ変える", pc: ["text:stepFontSize"], change: "yes", at: ["<TextSelectionTools"] },
    { name: "大きさを数値で選ぶ", pc: ["text:setFontSize", "command:format.fontSize.*"], change: "yes", at: ["text.setFontSize("] },
    { name: "文字の色", pc: ["format:text", "text:setTextColor"], change: "yes", at: ["text.setTextColor(", "<ColorPalette"] },
    { name: "文字の背景色", pc: ["text:setTextBackgroundColor"], change: "yes", at: ["text.setTextBackgroundColor("] },
    { name: "書体", pc: ["command:format.font.*"], change: "yes", at: ["<FontFamilyMenuContent"] },
    { name: "文字揃え", pc: ["text:applyTextAlign", "command:format.align.*"], change: "yes", at: ["text.applyTextAlign("] },
    { name: "選んだ段落の行間", pc: ["command:format.lineHeight.*"], change: "yes", at: ["LINE_HEIGHT_OPTIONS.map("], note: "表のセルには PC にも無い" },
    { name: "箇条書き・番号・引用・コード・区切り線", pc: ["text:applyBlockStructure", "command:format.block.bulletList", "command:format.block.orderedList", "command:format.block.quote", "command:format.block.code"], change: "yes", at: ["textBlockItems("], note: "文字を書いている間だけ。表のセルには PC にも無い" },
    { name: "囲み文字", pc: ["text:toggleBoxed", "text:selectBoxedVariant", "text:setBoxedPaddingY", "text:setBoxedRoundness", "command:edit.boxedText"], change: "yes", at: ["text.toggleBoxed", "<BoxedTextSettings"] },
    { name: "数式", pc: ["command:insert.inlineMath", "insert:math", "app:insert.math"], change: "yes", at: ['icon: "math"', "useFormulaReader("], note: "手書きの数式を囲んで変える「数式に変換」は、PC には無い" },
  ],
  "本文とページ": [
    { name: "本文・見出しに変える", pc: ["text:applyBlockStyle", "command:format.block.paragraph", "command:format.block.h1", "command:format.block.h2", "command:format.block.h3"], change: "yes", at: ["text.applyBlockStyle("] },
    { name: "本文・見出し・問題を入れる", pc: ["app:insert.paragraph", "app:insert.heading", "app:insert.problem", "command:insert.paragraph", "command:insert.heading", "command:insert.problem"], change: "yes", at: ["notebook.addBelow"], note: "長押しした段落の下に入る" },
    { name: "囲み枠を入れる", pc: ["text:insertBoxBlock"], change: "yes", at: ['"fancybox"'] },
    { name: "囲み枠の題・設定・枠だけ外す", pc: ["box:editTitle", "box:settings", "box:copy", "box:unwrap", "box:delete", "body:boxEditTitle", "body:boxSettings", "body:boxCopy", "body:boxUnwrap", "body:boxDelete"], change: "yes", at: [BODY_MENU] },
    { name: "問題の設定・コピー・解答やヒントの追加", pc: ["body:problemSettings", "body:problemCopy", "body:problemPasteBefore", "body:problemPasteAfter", "body:addArea", "body:deleteArea"], change: "yes", at: [BODY_MENU, "problemSign("], note: "長押しと右クリックのほかに、紙の左の「問1 問題文」などの名前と、書いている間の「…」を押しても開く。設定は PC と同じ画面" },
    { name: "段組みにする・段数と線の変更・解除", pc: ["body:wrapInColumns", "body:wrapSelectionInColumns", "body:columns", "body:changeColumns", "body:unwrapColumns"], change: "yes", at: [BODY_MENU], note: "用紙全体の段組みは設定にある" },
    { name: "改ページ", pc: ["command:insert.pageBreak"], change: "yes", at: [BODY_MENU] },
    { name: "本文の部品の削除", pc: ["body:deleteSelection", "body:deleteProblem", "body:deleteProblemBlock", "body:deleteParagraph", "body:deleteHeading", "body:deleteList", "body:deleteBox", "body:deleteColumns", "body:deleteBlock"], change: "yes", at: [BODY_MENU] },
    { name: "用紙・余白・段組み・ページ番号・見出し番号", pc: ["command:settings.page", "app:settings.pageSettings"], change: "yes", at: ["<PageSettingsDialog"], note: "PC と同じ設定の画面" },
    { name: "ヘッダーとフッター", pc: ["code:PageRunningRegionOverlay"], change: "yes", at: ["editRegion"], note: "図形も置ける" },
  ],
  "ノートの扱い": [
    { name: "コメント", pc: ["command:view.comments", "app:settings.comments"], change: "yes", at: ["<CommentDockPanel", "<SelectionCommentButton"], note: "PC のコメントの欄をそのまま使う。選んだ文字には、PC と同じ選択のカードから付ける" },
    { name: "検索", pc: ["command:edit.search", "find:find", "find:previous", "find:next"], change: "yes", at: ["useNoteSearch(", "handwritingReader("], note: "PC では探さない手書きの文字も探す" },
    { name: "置換", pc: ["find:replace", "find:replaceAll"], change: "yes", at: ["replaceInNote("] },
    { name: "取り消す・やり直す", pc: ["command:edit.undo", "command:edit.redo"], change: "yes", at: ["notebook.undo", "notebook.redo"] },
    { name: "PDF・TeX・.sigma・テキストのコピーに出力する", pc: ["app:file.export", "command:view.printPreview", "output:pdf", "output:tex", "output:sigma", "output:text"], change: "yes", at: ['item("export",openOutput', "<OutputDialog"], note: "PC と同じ「出力する」。TeX の ZIP も PC と同じ" },
    { name: "PDF・PowerPoint・TeX・画像・.sigma・テキストを取り込む", pc: ["app:file.import", "command:document.import", "import:pdf", "import:powerPoint", "import:tex", "import:image", "import:sigma", "import:text"], change: "yes", at: ['item("import",()=>openImport(', "<ImportDialog"], note: "PC と同じ「取り込む」。PDF は文字と図に分けず、上から書ける紙になる" },
    { name: "ノートの新規作成・複製・削除", pc: ["command:document.new", "command:document.duplicate", "command:document.library", "app:file.duplicate", "app:file.delete"], change: "yes", at: ["notebook.create"] },
    { name: "拡大・縮小", pc: ["command:view.zoomIn", "command:view.zoomOut", "command:view.zoomReset"], change: "yes", at: ['nameOf("zoomIn")', 'nameOf("zoomOut")'] },
    { name: "見出しの一覧", pc: ["command:view.toggleOutline", "command:view.outlineDialog"], change: "yes", at: ["<NotebookOutline"], note: "ページの一覧と同じ場所で切り替える" },
    { name: "AI に質問する・範囲を画像にして聞く", pc: ["command:ai.chat", "app:ai.openChat", "command:view.regionCapture"], change: "yes", at: ["notebook.askSigma"], note: "なげなわで囲むか、文字を選ぶ" },
    { name: "問題・解答の表示の切り替え", pc: ["app:settings.display", "app:settings.displayProblem", "app:settings.displaySolution", "app:settings.displayHints", "app:problems"], change: "yes", at: ["<ProblemParts"], note: "「…」の「問題と解答の表示」。解答のある教材は、初めは問題だけを出す" },
    { name: "拡張機能", pc: ["app:settings.extensions"], change: "yes", at: ["<ExtensionsPanel"] },
    { name: "コマンドパレット・ショートカット", pc: ["command:view.commandPalette", "command:settings.commands", "app:settings.shortcuts"], change: "no", unneeded: KEYBOARD },
    { name: "AI のアカウントと参考資料・TeX の環境・アプリ設定", pc: ["command:settings.aiAccount", "command:ai.resources", "app:ai.settings", "app:settings.texReference", "app:settings.texEnvironment", "app:settings.appSettings"], change: "no", unneeded: APP },
  ],
};

export const parityRows = () => Object.entries(PC_PARITY).flatMap(([group, rows]) => rows.map(row => ({ group, ...row })));
/** Still to be added on the iPad. */
export const isMissing = ({ change, unneeded }: ParityRow) => change !== "yes" && !unneeded;
