import {
  AlignCenter, AlignHorizontalDistributeCenter, AlignHorizontalJustifyCenter, AlignHorizontalJustifyEnd, AlignHorizontalJustifyStart, AlignJustify, AlignLeft, AlignRight,
  AlignVerticalDistributeCenter, AlignVerticalJustifyCenter, AlignVerticalJustifyEnd, AlignVerticalJustifyStart, AppWindow, ArrowDown, ArrowDownToLine, ArrowDownWideNarrow, ArrowLeft, ArrowRight, ArrowUp, AtSign, Atom,
  Beaker, Bold, Bookmark, BookOpen, Braces, BringToFront, Building2, Camera, ChartColumnBig, ChartSpline, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Circle, CircleCheck, CircleDashed,
  ClipboardCopy, ClipboardPaste, Clock3, CloudDownload, Code, Columns3, Copy, Cpu, Crop, Crosshair, Cuboid, Download, Droplets, Ellipsis, Eraser, ExternalLink, Eye,
  FileCode, FileCog, FileDown, FileImage, FilePen, FilePlus, FileQuestion, FileText, FlaskConical, FlipHorizontal2, FlipVertical2, Folder, FolderInput, FolderOpen, FolderPlus, FolderSync, Funnel, Globe, Grid3x3, GripVertical, Group,
  Highlighter, Image as ImageIcon, Italic, Keyboard, Lasso, Layers, LayoutGrid, LayoutTemplate, Library, Link, Link2, List, ListChecks, ListChevronsUpDown, ListOrdered, ListPlus, Loader2, Lock, LockOpen, LogIn, LogOut,
  MapPin, Maximize2, Merge, MessageSquare, MessageSquarePlus, MessagesSquare, Minus, MinusCircle, Move, MoveDown, MoveUp, NotebookPen, PackagePlus, PaintBucket, Palette, PanelBottom, PanelLeft, PanelLeftClose, PanelLeftOpen, PanelRight, PanelTop, PanelTopOpen,
  Pencil, PenLine, PenTool, Pilcrow, Pin, Play, Plus, PlusCircle, Pointer, Presentation, Printer, Puzzle, Quote, Radical, RectangleVertical, Redo2, RefreshCw, Replace, RotateCcw, RotateCw, Rows3, Scan, ScanEye, ScanText, Search, SearchX, SendToBack, SeparatorHorizontal, Settings, Settings2,
  Shapes, Share, Share2, ShieldCheck, Sigma, Slash, SlidersHorizontal, Sparkles, Split, Square, SquareDashed, SquareFunction, SquarePlus, TableOfContents, Tablet, Trash2, TrendingUp, Triangle, Type, Underline, Undo2, Ungroup, UserPen, Users, Video, X, Zap,
  createLucideIcon, type LucideIcon, type LucideIconNode,
} from "lucide-react";
import type { ParseKeys } from "i18next";
import { createTranslator, type AppLocale, type AppNamespace } from "@/lib/i18n";

/** 辞書の名前と、その中の語。書き間違いは型で止まる。 */
type Word = { [Ns in AppNamespace]: readonly [namespace: Ns, key: ParseKeys<Ns>] }[AppNamespace];

/** マスキングテープ。輪と、右下に出た切れ端。Lucide に無いので、同じ描き方 (24 の枠、太さ 2、丸い端) で描く。 */
const TapeRoll = createLucideIcon("tape-roll", [
  ["circle", { cx: "10", cy: "11", r: "8", key: "tape-roll" }],
  ["circle", { cx: "10", cy: "11", r: "3", key: "tape-core" }],
  ["path", { d: "M10 19h12l-2-2.5 2-2.5h-4.6", key: "tape-end" }],
]);
/**
 * 赤シート。罫線のある紙の下半分に、透けるシートがかぶさっている。Lucide に無いので、同じ描き方で描く。
 * シートは文字の色を薄くして塗る。出している間は、ボタンが `--sheet-face` に選んだシートの色を入れる (`SheetControls.tsx`)。
 */
const ColoredSheet = createLucideIcon("colored-sheet", [
  ["path", { d: "M4 13V4a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9", key: "sheet-paper" }],
  ["path", { d: "M8 6h8M8 9.5h8", key: "sheet-lines" }],
  ["path", { d: "M4 13h16v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z", fill: "var(--sheet-face, color-mix(in srgb, currentColor 28%, transparent))", key: "sheet-face" }],
]);

/** 赤のポインタの光。紙の上と同じ赤で、芯のまわりがにじむ。赤にするのは光だけ (DESIGN.md > Colors > Exceptions)。 */
const light = (cx: number, cy: number, core: number, glow: number): LucideIconNode[] => [
  ["circle", { cx, cy, r: glow, fill: "color-mix(in srgb, var(--pointer-light) 28%, transparent)", stroke: "none", key: "light-glow" }],
  ["circle", { cx, cy, r: core, fill: "var(--pointer-light)", stroke: "none", key: "light-core" }],
];
/**
 * 赤のポインタ。斜めに持った本体から光が出て、指した所が赤く光る。Lucide の `Laser` (火花と1本の線) は 18px では細く、
 * 隣の道具に比べて弱いので、同じ描き方で描く。
 */
const LaserPointer = createLucideIcon("laser-pointer", [
  ["path", { d: "m10.6 8.6 5.8-5.8a2 2 0 0 1 2.8 0l2 2a2 2 0 0 1 0 2.8l-5.8 5.8z", key: "laser-body" }],
  ["path", { d: "M10.6 13.4 6 18", stroke: "var(--pointer-light)", key: "laser-beam" }],
  ...light(6, 18, 2.8, 5.2),
]);
/** 赤のポインタの光の残り方。点だけ、尾から消えていく線、そのまま残る線。消すボタンは、同じ線に × を付ける。 */
const TRAIL = "M2.5 17.5c1.8-5.6 4.6-8.4 6.8-7.4 3.4 1.6-1 7.4 2.4 8.4 3 .9 4.3-4.6 6-9";
const PointerDot = createLucideIcon("pointer-dot", light(12, 12, 4, 9));
const PointerFading = createLucideIcon("pointer-fading", [["path", { d: TRAIL, strokeDasharray: "0.01 3.6 1 3.6 3.6 3.6 40", key: "trail" }], ...light(18.6, 6, 2.7, 4.8)]);
const PointerLasting = createLucideIcon("pointer-lasting", [["path", { d: TRAIL, key: "trail" }], ...light(18.6, 6, 2.7, 4.8)]);
const TrailsCleared = createLucideIcon("trails-cleared", [
  ["path", { d: "M2.5 17.5c1.8-5.6 4.6-8.4 6.8-7.4 3.4 1.6-1 7.4 2.4 8.4 2.2.7 3.5-2 4.7-5", key: "trail" }],
  ["path", { d: "m16.5 3 5 5M21.5 3l-5 5", key: "trail-x" }],
]);

/**
 * 操作や物 → 絵と名前。PC の画面も iPad の画面 (`editor/notebook` と `apps/ipad`) も、ここから `Icon` で出す。
 *
 * - 同じ意味の操作は、同じ名前の行を使う。別の絵を選ばない。PC の中で場所によって違っていたものは、挿入のメニューと
 *   ツールバーの絵を正とした。
 * - `word` は PC の画面での呼び名。文字を付けない画面では、読み上げとヒントに使う (`useIconName`)。言い方を足したい所
 *   (「テキストでコピー」「フォルダを削除」など) は、絵だけを使って言葉は自分で渡す。
 * - `word` の無い行は、向きや開閉などの印。
 * - iPad にしか無い操作 (ペン、消しゴム、なげなわ、赤シート、赤のポインタなど) も、同じ線画でここに足す。
 * - 図形の種類の絵は `overlay-canvas/shape-gallery.tsx`、線種と線幅の絵は `editor/overlay-line-style-menus.tsx` が持つ。
 */
export const ICONS = {
  // 元に戻す・編集
  undo: { picture: Undo2, word: ["chrome", "toolbar.undo"] },
  redo: { picture: Redo2, word: ["chrome", "toolbar.redo"] },
  copy: { picture: ClipboardCopy, word: ["editor", "notebook.copy"] },
  paste: { picture: ClipboardPaste, word: ["chrome", "chemistryEditor.paste"] },
  duplicate: { picture: Copy, word: ["shape", "menu.duplicate"] },
  delete: { picture: Trash2, word: ["common", "actions.delete"] },
  edit: { picture: Pencil, word: ["common", "actions.edit"] },
  rename: { picture: Pencil, word: ["workspace", "action.rename"] },
  search: { picture: Search, word: ["chrome", "search.find"] },
  notFound: { picture: SearchX },
  findPrevious: { picture: ArrowUp, word: ["chrome", "search.previous"] },
  findNext: { picture: ArrowDown, word: ["chrome", "search.next"] },
  replace: { picture: Replace, word: ["chrome", "search.replace"] },
  select: { picture: CircleCheck, word: ["editor", "notebook.selectPage"] },
  add: { picture: Plus, word: ["common", "actions.add"] },
  more: { picture: Ellipsis, word: ["editor", "selectionToolbar.more"] },
  close: { picture: X, word: ["common", "actions.close"] },
  back: { picture: ArrowLeft, word: ["common", "actions.back"] },
  done: { picture: Check, word: ["editor", "notebook.finish"] },
  refresh: { picture: RefreshCw, word: ["workspace", "webShared.refresh"] },
  retry: { picture: RotateCcw, word: ["common", "actions.reload"] },
  swap: { picture: RefreshCw, word: ["editor", "selectionToolbar.replaceImage"] },

  // 挿入する物
  insert: { picture: Plus, word: ["chrome", "appMenu.insert.label"] },
  paragraph: { picture: FileText, word: ["chrome", "appMenu.insert.paragraph"] },
  heading: { picture: ListPlus, word: ["chrome", "appMenu.insert.heading"] },
  problem: { picture: FileQuestion, word: ["chrome", "appMenu.insert.problem"] },
  reaction: { picture: Atom, word: ["shape", "mathTemplateGroup.chemistry"] },
  math: { picture: Sigma, word: ["chrome", "appMenu.insert.math"] },
  text: { picture: Type, word: ["chrome", "insert.text.label"] },
  graph: { picture: ChartSpline, word: ["chrome", "appMenu.insert.graph"] },
  graph3d: { picture: Cuboid, word: ["chrome", "appMenu.insert.graph3d"] },
  apparatus: { picture: Beaker, word: ["chrome", "insert.apparatus"] },
  chemistry: { picture: FlaskConical, word: ["chrome", "insert.chemistry.label"] },
  image: { picture: ImageIcon, word: ["chrome", "appMenu.insert.image"] },
  photos: { picture: ImageIcon, word: ["editor", "notebook.photoLibrary"] },
  camera: { picture: Camera, word: ["editor", "notebook.photoCamera"] },
  scan: { picture: ScanText, word: ["editor", "notebook.photoScan"] },
  shape: { picture: Shapes, word: ["chrome", "appMenu.insert.shape"] },
  table: { picture: Rows3, word: ["chrome", "insert.table.label"] },
  variationTable: { picture: TrendingUp, word: ["chrome", "insert.variationTable"] },
  material: { picture: Library, word: ["chrome", "actions.materials"] },
  addToMaterials: { picture: PackagePlus, word: ["shape", "menu.saveAsMaterial"] },
  video: { picture: Video, word: ["editor", "notebook.video"] },

  // 教材・ファイル
  document: { picture: FileText },
  newDocument: { picture: FilePlus, word: ["chrome", "tabs.newDocument"] },
  whiteboard: { picture: Square, word: ["chrome", "tabs.newWhiteboard"] },
  template: { picture: LayoutTemplate, word: ["workspace", "action.templatesShort"] },
  insertTemplate: { picture: ClipboardPaste, word: ["chrome", "tabs.insertTemplate"] },
  library: { picture: Library, word: ["chrome", "tabs.library"] },
  import: { picture: FolderOpen, word: ["chrome", "transfer.import.title"] },
  export: { picture: Download, word: ["chrome", "transfer.output.title"] },
  exportPdf: { picture: FileDown, word: ["shape", "menu.exportPdf"] },
  exportImage: { picture: FileImage, word: ["shape", "menu.exportPng"] },
  exportSvg: { picture: FileCode, word: ["shape", "menu.exportSvg"] },
  location: { picture: FolderSync, word: ["editor", "notebook.location"] },
  history: { picture: Clock3, word: ["chrome", "versionHistory.title"] },
  workspace: { picture: Building2, word: ["chrome", "actions.workspace"] },
  folder: { picture: Folder },
  newFolder: { picture: FolderPlus, word: ["workspace", "newFolder"] },
  moveTo: { picture: FolderInput, word: ["workspace", "action.moveFolder"] },
  bookmark: { picture: Bookmark, word: ["workspace", "nav.bookmarks"] },
  sort: { picture: ArrowDownWideNarrow },
  covers: { picture: LayoutGrid },
  list: { picture: List },
  note: { picture: NotebookPen },
  recent: { picture: Clock3 },
  backToEditor: { picture: PenLine, word: ["workspace", "action.backToEditor"] },
  thisTablet: { picture: Tablet },
  inCloud: { picture: CloudDownload },

  // 共有・アカウント
  share: { picture: Share2, word: ["chrome", "collaboration.shareAction"] },
  shared: { picture: Users, word: ["chrome", "collaboration.sharedBadge"] },
  /** iPad の共有シートで、別のアプリへ渡す。 */
  shareSheet: { picture: Share, word: ["editor", "notebook.share"] },
  signIn: { picture: LogIn, word: ["chrome", "collaboration.login"] },
  signOut: { picture: LogOut, word: ["chrome", "collaboration.signOut"] },
  profile: { picture: UserPen, word: ["chrome", "collaboration.editProfile"] },
  comments: { picture: MessageSquare, word: ["editor", "comment.toggle"] },
  addComment: { picture: MessageSquarePlus, word: ["editor", "comment.addComment"] },
  mentions: { picture: AtSign, word: ["editor", "comment.filterMentions"] },
  link: { picture: Link, word: ["chrome", "collaboration.copySelectionLink"] },

  // 設定・表示
  settings: { picture: Settings, word: ["chrome", "appMenu.settings.label"] },
  appSettings: { picture: AppWindow, word: ["chrome", "appMenu.settings.appSettings"] },
  pageSettings: { picture: FileCog, word: ["chrome", "appMenu.settings.pageSettings"] },
  shortcuts: { picture: Keyboard, word: ["chrome", "appMenu.settings.shortcuts"] },
  texReference: { picture: SquareFunction, word: ["chrome", "appMenu.settings.texReference"] },
  texEnvironment: { picture: Braces, word: ["chrome", "appMenu.settings.texEnvironment"] },
  extensions: { picture: Puzzle, word: ["chrome", "appMenu.settings.extensions"] },
  addFont: { picture: FolderOpen, word: ["settings", "extensions.font.addButton"] },
  reportIssue: { picture: FileQuestion, word: ["chrome", "actions.reportIssue"] },
  view: { picture: Eye, word: ["chrome", "appMenu.settings.display"] },
  problemParts: { picture: Eye, word: ["editor", "notebook.problemParts"] },
  formatPdf: { picture: FileText },
  formatPrint: { picture: Printer },
  formatTex: { picture: FileCode },
  formatSigma: { picture: FilePen },
  formatPowerPoint: { picture: Presentation },
  formatImage: { picture: ImageIcon },
  formatText: { picture: ClipboardPaste },
  formatExtension: { picture: Puzzle },
  zoomOut: { picture: MinusCircle, word: ["chrome", "view.zoomOut"] },
  zoomIn: { picture: PlusCircle, word: ["chrome", "view.zoomIn"] },
  onePage: { picture: RectangleVertical, word: ["chrome", "view.pageArrangementSingle"] },
  twoPages: { picture: BookOpen, word: ["chrome", "view.pageArrangementSpread"] },
  background: { picture: Grid3x3, word: ["editor", "notebook.paper"] },
  header: { picture: PanelTop },
  openSidebar: { picture: PanelLeftOpen, word: ["workspace", "nav.sidebarExpand"] },
  closeSidebar: { picture: PanelLeftClose, word: ["workspace", "nav.sidebarCollapse"] },

  // AI
  aiChat: { picture: Sparkles, word: ["chrome", "actions.aiChatShort"] },
  aiSettings: { picture: SlidersHorizontal, word: ["chrome", "appMenu.ai.settings"] },
  send: { picture: ArrowUp, word: ["ai", "composer.send"] },
  stop: { picture: Square, filled: true, word: ["ai", "composer.stop"] },
  aiReadOnly: { picture: Eye, word: ["ai", "permission.readOnly"] },
  aiAsks: { picture: ShieldCheck, word: ["ai", "permission.ask"] },
  aiAlone: { picture: Zap, word: ["ai", "permission.auto"] },
  aiSeesSelection: { picture: Scan },
  aiSeesTalk: { picture: MessagesSquare },
  aiOnDevice: { picture: Cpu, word: ["workspace", "ipadAi.device"] },

  // 文字
  format: { picture: SlidersHorizontal, word: ["chrome", "toolbar.group.format"] },
  bold: { picture: Bold, word: ["chrome", "format.bold.label"] },
  italic: { picture: Italic, word: ["chrome", "format.italic.label"] },
  underline: { picture: Underline, word: ["chrome", "format.underline.label"] },
  textBackground: { picture: Highlighter, word: ["chrome", "format.backgroundColor.label"] },
  lineHeight: { picture: ListChevronsUpDown, word: ["chrome", "format.lineHeight.label"] },
  alignLeft: { picture: AlignLeft, word: ["chrome", "format.align.left"] },
  alignCenter: { picture: AlignCenter, word: ["chrome", "format.align.center"] },
  alignRight: { picture: AlignRight, word: ["chrome", "format.align.right"] },
  alignJustify: { picture: AlignJustify, word: ["chrome", "format.align.justify"] },
  bulletList: { picture: List, word: ["chrome", "format.blockStructure.bulletList"] },
  orderedList: { picture: ListOrdered, word: ["chrome", "format.blockStructure.orderedList"] },
  quote: { picture: Quote, word: ["chrome", "format.blockStructure.quote"] },
  code: { picture: Code, word: ["chrome", "format.blockStructure.code"] },
  divider: { picture: SeparatorHorizontal, word: ["chrome", "format.blockStructure.divider"] },
  fancybox: { picture: Square, word: ["chrome", "format.blockStructure.fancybox"] },
  columns: { picture: Columns3 },
  oneColumn: { picture: Rows3, word: ["chrome", "ribbon.columnsClear"] },
  paragraphActions: { picture: Pilcrow, word: ["editor", "notebook.paragraphActions"] },
  ribbon: { picture: PanelTopOpen, word: ["editor", "notebook.ribbon"] },

  // 図形
  stroke: { picture: PenLine, word: ["chrome", "shapeStyle.stroke.label"] },
  fill: { picture: PaintBucket, word: ["chrome", "shapeStyle.fill.label"] },
  opacity: { picture: Droplets, word: ["shape", "menu.opacity"] },
  lock: { picture: Lock, word: ["editor", "selectionToolbar.lock"] },
  unlock: { picture: LockOpen, word: ["editor", "selectionToolbar.unlock"] },
  group: { picture: Group, word: ["shape", "menu.group"] },
  ungroup: { picture: Ungroup, word: ["shape", "menu.ungroup"] },
  crop: { picture: Crop, word: ["editor", "selectionToolbar.crop"] },
  resetCrop: { picture: RotateCcw, word: ["shape", "menu.imageResetCrop"] },
  naturalSize: { picture: Maximize2, word: ["shape", "menu.imageNaturalSize"] },
  placement: { picture: Maximize2, word: ["shape", "placement.title"] },
  partSettings: { picture: Settings2 },
  chart: { picture: ChartColumnBig, word: ["shape", "table.createChart"] },
  graphOrigin: { picture: Crosshair, word: ["shape", "graph.pickOrigin"] },
  order: { picture: Layers, word: ["shape", "menu.order"] },
  toFront: { picture: BringToFront, word: ["chrome", "shapeStyle.arrange.front"] },
  forward: { picture: MoveUp, word: ["chrome", "shapeStyle.arrange.forward"] },
  backward: { picture: MoveDown, word: ["chrome", "shapeStyle.arrange.backward"] },
  toBack: { picture: SendToBack, word: ["chrome", "shapeStyle.arrange.back"] },
  rotateRight: { picture: RotateCw, word: ["shape", "menu.rotateRight"] },
  rotateLeft: { picture: RotateCcw, word: ["shape", "menu.rotateLeft"] },
  flipHorizontal: { picture: FlipHorizontal2, word: ["shape", "menu.flipHorizontal"] },
  flipVertical: { picture: FlipVertical2, word: ["shape", "menu.flipVertical"] },
  alignShapesLeft: { picture: AlignHorizontalJustifyStart },
  alignShapesCenter: { picture: AlignHorizontalJustifyCenter },
  alignShapesRight: { picture: AlignHorizontalJustifyEnd },
  alignShapesTop: { picture: AlignVerticalJustifyStart },
  alignShapesMiddle: { picture: AlignVerticalJustifyCenter },
  alignShapesBottom: { picture: AlignVerticalJustifyEnd },
  distributeHorizontal: { picture: AlignHorizontalDistributeCenter },
  distributeVertical: { picture: AlignVerticalDistributeCenter },

  // 手書き (iPad と、PC のペンの画面)
  pen: { picture: PenLine, word: ["editor", "notebook.pen"] },
  ballpoint: { picture: PenLine, word: ["editor", "notebook.ballpoint"] },
  fountain: { picture: PenTool, word: ["editor", "notebook.fountain"] },
  pencil: { picture: Pencil, word: ["editor", "notebook.pencil"] },
  highlighter: { picture: Highlighter, word: ["editor", "notebook.highlighter"] },
  tape: { picture: TapeRoll, word: ["editor", "notebook.tape"] },
  openTapes: { picture: ScanEye, word: ["editor", "notebook.reveal"] },
  eraser: { picture: Eraser, word: ["editor", "notebook.eraser"] },
  eraseLine: { picture: Slash, word: ["editor", "notebook.stroke"] },
  erasePart: { picture: CircleDashed, word: ["editor", "notebook.partial"] },
  eraserSettings: { picture: SlidersHorizontal, word: ["editor", "notebook.eraserSettings"] },
  /** 残す種類があるあいだ、消しゴムの設定のボタンに出す。 */
  erasesSome: { picture: Funnel, filled: true },
  lasso: { picture: Lasso, word: ["editor", "notebook.lasso"] },
  freehand: { picture: Lasso, word: ["editor", "notebook.freehand"] },
  rectangle: { picture: SquareDashed, word: ["editor", "notebook.rectangle"] },
  pointer: { picture: LaserPointer, word: ["editor", "notebook.pointer"] },
  pointerDot: { picture: PointerDot, word: ["editor", "notebook.pointerDot"] },
  pointerFading: { picture: PointerFading, word: ["editor", "notebook.pointerFading"] },
  pointerLasting: { picture: PointerLasting, word: ["editor", "notebook.pointerLasting"] },
  clearTrails: { picture: TrailsCleared, word: ["editor", "notebook.clearTrails"] },
  colorSheet: { picture: ColoredSheet, word: ["editor", "notebook.sheet"] },
  finger: { picture: Pointer, word: ["editor", "notebook.finger"] },
  color: { picture: Palette, word: ["editor", "notebook.style"] },
  pin: { picture: Pin, word: ["editor", "notebook.pin"] },
  follow: { picture: Move, word: ["editor", "notebook.follow"] },
  smaller: { picture: Minus, word: ["editor", "notebook.smaller"] },
  larger: { picture: Plus, word: ["editor", "notebook.larger"] },
  insertInBody: { picture: ArrowDownToLine, word: ["editor", "notebook.insert"] },
  /** 数式の絵は Σ だが、これは SIGMA AI の印 (黒い丸の Σ) の隣に並び、見分けが付かないので、根号にする。 */
  toMath: { picture: Radical, word: ["editor", "notebook.toMath"] },
  grade: { picture: ListChecks, word: ["editor", "notebook.grade"] },
  references: { picture: Link2, word: ["editor", "notebook.references"] },
  copyPlace: { picture: Link, word: ["editor", "notebook.copyPlace"] },
  pastePlace: { picture: ClipboardPaste, word: ["editor", "notebook.pastePlace"] },
  place: { picture: MapPin },
  book: { picture: BookOpen },
  web: { picture: Globe },

  // ページの一覧
  pages: { picture: PanelLeft, word: ["editor", "notebook.panel"] },
  outline: { picture: TableOfContents, word: ["editor", "outline.title"] },
  addPage: { picture: SquarePlus, word: ["editor", "notebook.add"] },
  earlier: { picture: ArrowLeft, word: ["editor", "notebook.earlier"] },
  later: { picture: ArrowRight, word: ["editor", "notebook.later"] },
  split: { picture: Split, word: ["editor", "notebook.split"] },
  merge: { picture: Merge, word: ["editor", "notebook.merge"] },

  // 紙の上に浮く道具の設定を置く所 (iPad)
  dockTop: { picture: PanelTop, word: ["editor", "notebook.dock.top"] },
  dockBottom: { picture: PanelBottom, word: ["editor", "notebook.dock.bottom"] },
  dockLeft: { picture: PanelLeft, word: ["editor", "notebook.dock.left"] },
  dockRight: { picture: PanelRight, word: ["editor", "notebook.dock.right"] },

  // 印
  check: { picture: Check },
  chosen: { picture: CircleCheck },
  notChosen: { picture: Circle },
  less: { picture: Minus },
  plus: { picture: Plus },
  openDown: { picture: ChevronDown },
  openUp: { picture: ChevronUp },
  next: { picture: ChevronRight },
  previous: { picture: ChevronLeft },
  grip: { picture: GripVertical },
  loading: { picture: Loader2 },
  elsewhere: { picture: ExternalLink },
  play: { picture: Play },
  /** 答案に付ける印。○ は正解、点線の ○ は途中まで合っている、△ は答えは合っていて途中に直す所がある、× は間違い。 */
  gradeCorrect: { picture: Circle },
  gradeUnfinished: { picture: CircleDashed },
  gradeGap: { picture: Triangle },
  gradeWrong: { picture: X },
} as const satisfies Record<string, { picture: LucideIcon; filled?: true; word?: Word }>;

export type IconName = keyof typeof ICONS;
/** 名前のある操作。印は入らない。 */
export type NamedIcon = { [Name in IconName]: (typeof ICONS)[Name] extends { word: unknown } ? Name : never }[IconName];

/** 操作の名前を、PC の画面で使っている言葉で返す。 */
export function iconName(name: NamedIcon, locale: AppLocale): string {
  const [namespace, key] = ICONS[name].word;
  return createTranslator(locale, namespace)(key as never);
}
