import {
  FLOW_EPS,
  type FlowBand,
  type FlowBlank,
  type FlowItem,
  type FlowLine,
  type FlowModel,
  type FlowPlacement,
  type PageGeometry,
  type PlacedBlankPiece,
  type PlacedLine,
  type PlacementSegment,
  type Region,
  type BalancedTail,
} from "./model";
import {
  BandColumnStream,
  FullWidthStream,
  PageColumnStream,
  RegionAllocator,
  firstPageStartingAtOrBelow,
  normalizePageGeometry,
  pageContentTop,
  type NormalizedPageGeometry,
  type RegionStream,
} from "./regions";

/**
 * 行モデルを紙面へ詰める唯一のエンジン。
 *
 * 規則は 1 つだけ: **収まる限り今の領域 (ページ / 段) に置き、収まらない行だけを次の領域へ送る**。
 * 容器 (問題・枠・箱・引用・段組) ごとの特例は持たない。容器の見える縁は行に接着済み
 * (開き側は `top`、閉じ側は `fitBottom`) なので、ここでは行と空白と改ページしか見ない。
 *
 * - 領域の途中では自然配置の間隔を保つ。送った先 (手動改ページ以外) では段落間の margin を詰める。
 * - 空白 (解答欄の予約) は任意の位置で分割する。
 * - 領域より背の高い 1 行は領域の頭に置いてはみ出させ、後続はその下端より下の領域から始める。
 * - 段組の後に全幅の区間が来るときは、最後のページの段組部分を左右の高さが揃うよう詰め直す。
 * - ページの途中から始まる段組の区間は、どの段も最初の行と同じ高さから始める。
 * - 独立段組 (band) の各列は別々に流れ、後続は最も遅く終わった列の後から始める。
 */
export function placeFlow(model: FlowModel, geometry: PageGeometry): FlowPlacement {
  const g = normalizePageGeometry(geometry);
  const allocator = new RegionAllocator();
  const sink = createSink();
  const tallLines: string[] = [];
  const ignoredBreaks: string[] = [];
  const balanced: string[] = [];
  const balancedTails: BalancedTail[] = [];
  const unplacedFixedLines: string[] = [];
  const context: FillContext = { g, allocator, tallLines, ignoredBreaks, unplacedFixedLines };

  let page = 0;
  let startTop: number | null = null;
  let prevBottom: number | null = null;
  let maxBottom = 0;
  let freshPaper = false;

  model.sections.forEach((section, sectionIndex) => {
    if (section.items.length === 0) return;
    const multiColumn = section.span === "column" && g.columnCount > 1;
    // ページの途中から始まる段組みの区間は、どの段も最初の行と同じ高さから始める
    // (全幅の区間との間の自然な隙間を段の上端に含める。2 段目だけ詰まって行がずれない)。
    const firstItem = section.items[0];
    const alignedTop = multiColumn && !freshPaper && startTop !== null && prevBottom !== null && firstItem.kind !== "break"
      ? startTop + Math.max(0, firstItem.top - prevBottom)
      : null;
    const topOfSection = alignedTop ?? startTop ?? pageContentTop(g, page);
    const stream: RegionStream = multiColumn
      ? new PageColumnStream(allocator, g, page, topOfSection, null)
      : new FullWidthStream(allocator, g, page, topOfSection);
    const beforeRegions = allocator.regions.length;
    const flowStart: FlowStart = startTop === null
      ? { kind: "document" }
      : alignedTop !== null
        ? { kind: "continue", y: alignedTop, prevBottom: null }
        : { kind: "continue", y: startTop, prevBottom, freshPaper };
    const result = fillFlow(section.items, "root", stream, flowStart, context, sink);
    if (!result) return;
    let end = result;

    const nextSection = model.sections[sectionIndex + 1];
    if (multiColumn && nextSection?.span === "full" && !startsPaper(nextSection.items[0])) {
      const balancedEnd = balanceTail(section.items, sink, beforeRegions, end, context, section.key, balancedTails, flowStart.kind === "document");
      if (balancedEnd) {
        end = balancedEnd;
        balanced.push(section.key);
      }
    }

    page = end.page;
    startTop = end.pageBottomUsed;
    prevBottom = end.prevBottom;
    maxBottom = Math.max(maxBottom, end.maxBottom);
    freshPaper = end.freshPaper;
  });

  let lastPage = 0;
  for (const line of sink.lines.values()) {
    lastPage = Math.max(lastPage, allocator.regions[line.regionIndex]?.page ?? 0);
  }
  for (const piece of sink.blanks) {
    lastPage = Math.max(lastPage, allocator.regions[piece.regionIndex]?.page ?? 0);
  }
  if (maxBottom > 0) {
    // 背の高い行のはみ出しも紙面として数える (内容を消さない)。
    lastPage = Math.max(lastPage, Math.max(0, Math.ceil((maxBottom - FLOW_EPS - g.contentTop - g.contentHeight) / g.stride)));
  }

  return {
    regions: allocator.regions,
    segments: sink.segments,
    lines: sink.lines,
    blanks: sink.blanks,
    pageCount: lastPage + 1,
    // 均等化は最後のページの尾を置き直すので、同じ行が 2 回数えられうる。
    diagnostics: {
      tallLines: [...new Set(tallLines)],
      balanced,
      balancedTails,
      ignoredBreaks: [...new Set(ignoredBreaks)],
      ...(unplacedFixedLines.length > 0 ? { unplacedFixedLines: [...new Set(unplacedFixedLines)] } : {}),
    },
  };
}

interface FillContext {
  g: NormalizedPageGeometry;
  allocator: RegionAllocator;
  tallLines: string[];
  ignoredBreaks: string[];
  unplacedFixedLines: string[];
}

interface Sink {
  lines: Map<string, PlacedLine>;
  blanks: PlacedBlankPiece[];
  segments: PlacementSegment[];
}

function createSink(): Sink {
  return { lines: new Map(), blanks: [], segments: [] };
}

type FlowStart =
  | { kind: "document" }
  | { kind: "continue"; y: number; prevBottom: number | null; freshPaper?: boolean };

interface FillEnd {
  region: Region;
  page: number;
  y: number;
  prevBottom: number | null;
  /** そのページで使った最も下の位置 (段組なら全段の最大)。次の区間はここから始まる。 */
  pageBottomUsed: number;
  maxBottom: number;
  /** ページごとの使用済み下端 (独立段組の列を親の流れへ合成するため)。 */
  pageBottomUsedByPage: Map<number, number>;
  /** 区間の開始で改めた紙に、まだ何も置いていない。 */
  freshPaper: boolean;
}

/** 区間の開始 (SigmaDoc 2.1 `pageSection`)。いつも新しい紙から始まる。 */
const startsPaper = (item: FlowItem | undefined): boolean => item?.kind === "break" && !!item.sectionStart;

interface Cursor {
  region: Region;
  y: number;
  prevBottom: number | null;
  placedInRegion: boolean;
  forced: boolean;
  /** 背の高い行がはみ出した下端。後続はこれより下の領域から始める。 */
  clearY: number | null;
  documentStart: boolean;
}

/**
 * 1 つの流れ (本文、または独立段組の 1 列) を詰める。`stream` が null を返した
 * (均等化の試行で高さが足りない) ときは null を返す。
 */
function fillFlow(
  items: readonly FlowItem[],
  flowKey: string,
  stream: RegionStream,
  start: FlowStart,
  context: FillContext,
  sink: Sink,
): FillEnd | null {
  const { g } = context;
  const first = stream.first();
  const cursor: Cursor = {
    region: first,
    y: start.kind === "continue" ? start.y : first.top,
    prevBottom: start.kind === "continue" ? start.prevBottom : null,
    placedInRegion: false,
    forced: false,
    clearY: null,
    documentStart: start.kind === "document",
  };
  let maxBottom = 0;
  const pageBottoms = new Map<number, number>();
  const noteBottom = (region: Region, bottom: number) => {
    pageBottoms.set(region.page, Math.max(pageBottoms.get(region.page) ?? region.top, bottom));
    maxBottom = Math.max(maxBottom, bottom);
  };

  const regionAtPageTop = (region: Region) => region.top <= pageContentTop(g, region.page) + FLOW_EPS;
  const advance = (toNextPage: boolean): boolean => {
    const next = toNextPage ? stream.nextPage(cursor.region) : stream.next(cursor.region);
    if (!next) return false;
    cursor.region = next;
    cursor.y = next.top;
    cursor.prevBottom = null;
    cursor.placedInRegion = false;
    cursor.documentStart = false;
    return true;
  };
  const clearTallOverflow = (): boolean => {
    if (cursor.clearY === null) return true;
    const clearY = cursor.clearY;
    cursor.clearY = null;
    const targetPage = firstPageStartingAtOrBelow(g, clearY, FLOW_EPS);
    for (let guard = 0; guard < 10_000 && cursor.region.top < clearY - FLOW_EPS; guard += 1) {
      const next = cursor.region.page < targetPage ? stream.nextPage(cursor.region) : stream.next(cursor.region);
      if (!next) return false;
      cursor.region = next;
      cursor.y = next.top;
      cursor.prevBottom = null;
      cursor.placedInRegion = false;
      cursor.documentStart = false;
    }
    return true;
  };
  /** 領域が空で、かつページ (段) の頭にある = ここに収まらない行はどこにも収まらない。 */
  const atFreshTop = () => !cursor.placedInRegion && regionAtPageTop(cursor.region);
  const startY = (top: number, leadingSpace: number): number => {
    // 自然な隙間が負 (重なり) でも、領域の上端より上には置かない。
    if (cursor.prevBottom !== null) return Math.max(cursor.region.top, cursor.y + (top - cursor.prevBottom));
    if (cursor.documentStart) return Math.max(cursor.region.top, top);
    return cursor.y + (cursor.forced ? leadingSpace : 0);
  };

  /** 固定行の単位を下へ送っている間の、その単位と送る量。 */
  let push: { group: string; dy: number } | null = null;
  /**
   * 元の位置にない中身 (普通に流れた行・送った固定行) の下端を、問題ごとに持つ。次の固定行がほかの問題の
   * これより上にあれば送る。自分の問題の行 (問題番号・空の欄) には押されない。
   */
  /** 段組では段ごとに y が上から始まるので、同じ領域 (ページ・段) の中身だけを比べる。 */
  let displaced: { group: string | undefined; regionIndex: number; bottom: number }[] = [];
  const displacedBottomFor = (group: string | undefined, regionIndex: number): number => {
    let bottom = -Infinity;
    for (const entry of displaced) {
      if (entry.regionIndex === regionIndex && (entry.group === undefined || entry.group !== group)) bottom = Math.max(bottom, entry.bottom);
    }
    return bottom;
  };
  const noteDisplaced = (group: string | undefined, regionIndex: number, bottom: number) => {
    displaced.push({ group, regionIndex, bottom });
  };

  const pushSegment = (item: { top: number; bottom: number }, region: Region, dy: number) => {
    const last = findLastSegment(sink.segments, flowKey);
    if (last && last.regionIndex === region.index && Math.abs(last.dy - dy) < 0.01) {
      last.to = Math.max(last.to, item.bottom);
      last.visibleTo = Math.max(last.visibleTo, item.bottom);
      return;
    }
    sink.segments.push({
      flowKey,
      from: last ? last.to : item.top,
      to: item.bottom,
      visibleFrom: item.top,
      visibleTo: item.bottom,
      regionIndex: region.index,
      dx: region.dx,
      dy,
    });
  };

  /**
   * 固定行: 指定のページ・段まで領域を進め、基準線が指定の位置に来るように置く。収まるかは見ない
   * (紙面の計算がページ割りを決めている)。中身の背が高くても位置は動かない。元の紙面どうしの
   * 重なりもそのまま残す。
   *
   * 編集で固定が外れた行 (普通に流した行) や、下へ送った固定行が、次の固定行に届いたら、その固定行の
   * 単位 (`fixed.group`、問題) を中の並びを保ったまま同じ量だけ下へ送る。送った先がページ (段) から
   * はみ出す行は次のページ (段) の頭へ送り、その単位の残りも同じだけ送る。
   *
   * 指定のページ・段をもう過ぎていたら置けないので、普通の行として流す。
   * 戻り値: 置いたら true、置けなかったら null (普通の行として流す)、領域が尽きたら false。
   */
  const placeFixedLine = (line: FlowLine): boolean | null => {
    const fixed = line.fixed!;
    const pushing = push !== null && fixed.group !== undefined && push.group === fixed.group;
    if (!pushing) {
      const behind = () => cursor.region.page < fixed.page
        || (cursor.region.page === fixed.page && cursor.region.column >= 0 && cursor.region.column < fixed.column);
      for (let guard = 0; guard < 10_000 && behind(); guard += 1) {
        if (!advance(cursor.region.page < fixed.page)) return false;
      }
      const region = cursor.region;
      if (region.page !== fixed.page || (region.column >= 0 && region.column !== fixed.column)) {
        context.unplacedFixedLines.push(line.key);
        return null;
      }
    }
    cursor.clearY = null;
    const height = Math.max(line.fitBottom, line.bottom) - line.top;
    const fitHeight = Math.max(0, line.fitBottom - line.top);
    const planned = pageContentTop(g, fixed.page) + snapFixedBaseline(g, fixed.page, fixed.baselinePx) - (fixed.naturalBaseline - line.top);
    let shift = pushing ? push!.dy : 0;
    if (!pushing) {
      push = null;
      const displacedBottom = displacedBottomFor(fixed.group, cursor.region.index);
      if (displacedBottom > planned + FLOW_EPS && fixed.group !== undefined) {
        // 自然な流れと同じ行間を空けて、直前の中身の後ろへ。
        const after = cursor.prevBottom !== null ? startY(line.top, line.leadingSpace) : displacedBottom;
        shift = Math.max(displacedBottom, after) - planned;
        push = { group: fixed.group, dy: shift };
      }
    }
    let y = planned + shift;
    if (push !== null && push.group === fixed.group) {
      // 送った行は、その位置を含む領域へ。はみ出すなら次の領域の頭へ送り、残りも同じだけ送る。
      for (let guard = 0; guard < 10_000; guard += 1) {
        if (y < cursor.region.bottom - FLOW_EPS && (y + fitHeight <= cursor.region.bottom + FLOW_EPS || y <= cursor.region.top + FLOW_EPS)) break;
        if (!advance(false)) return false;
        if (y < cursor.region.top) {
          push.dy += cursor.region.top - y;
          y = cursor.region.top;
        }
      }
    }
    // 描くときの変位は 1/64px にそろう (`plan-render.ts`)。そろえる向きを指定の側にして、整数 px に
    // 寄せた基準線が指定から 0.5px を超えて離れないようにする (印刷で寄る整数 px は変わらない)。
    const exact = y - planned + pageContentTop(g, fixed.page) + fixed.baselinePx - (fixed.naturalBaseline - line.top);
    const lower = Math.floor((y - line.top) * 64) / 64;
    const upper = Math.ceil((y - line.top) * 64) / 64;
    y = line.top + (Math.abs(line.top + lower - exact) <= Math.abs(line.top + upper - exact) ? lower : upper);
    const region = cursor.region;
    const dy = y - line.top;
    sink.lines.set(line.key, { key: line.key, regionIndex: region.index, y, dx: region.dx, dy });
    pushSegment(line, region, dy);
    cursor.y = Math.max(cursor.y, y + (line.bottom - line.top));
    cursor.prevBottom = line.bottom;
    cursor.placedInRegion = true;
    cursor.forced = false;
    cursor.documentStart = false;
    noteBottom(region, y + height);
    // 元の位置に置いた固定行の後ろは、改めて流れた中身だけが次の単位を押す。
    if (push !== null && push.group === fixed.group) noteDisplaced(fixed.group, region.index, y + height);
    else displaced = [];
    return true;
  };

  const placeLine = (line: FlowLine): boolean => {
    if (line.fixed) {
      const placed = placeFixedLine(line);
      if (placed !== null) return placed;
    }
    if (!clearTallOverflow()) return false;
    const fitHeight = Math.max(0, line.fitBottom - line.top);
    let y = startY(line.top, line.leadingSpace);
    // 次の領域も途中から始まる (ページの途中から始まる段組みの 2 段目など) ことがあるので、
    // ページ・段の頭の空の領域に着くまで送り続ける。そこにも収まらない行だけが「背の高い行」。
    while (y + fitHeight > cursor.region.bottom + FLOW_EPS && !atFreshTop()) {
      if (!advance(false)) return false;
      y = cursor.y + (cursor.forced ? line.leadingSpace : 0);
    }
    const region = cursor.region;
    if (y + fitHeight > region.bottom + FLOW_EPS) {
      // 領域より背の高い 1 行。頭に置いてはみ出させる (消さない・縮めない)。
      context.tallLines.push(line.key);
      y = region.top;
      cursor.clearY = y + Math.max(fitHeight, line.bottom - line.top);
    }
    const dy = y - line.top;
    sink.lines.set(line.key, { key: line.key, regionIndex: region.index, y, dx: region.dx, dy });
    pushSegment(line, region, dy);
    // 固定行の後ろに普通に流れた行は、次の固定行の単位を押しうる (編集で固定が外れた行など)。
    noteDisplaced(line.group, region.index, y + Math.max(fitHeight, line.bottom - line.top));
    cursor.y = y + (line.bottom - line.top);
    cursor.prevBottom = line.bottom;
    cursor.placedInRegion = true;
    cursor.forced = false;
    cursor.documentStart = false;
    noteBottom(region, y + Math.max(fitHeight, line.bottom - line.top));
    return true;
  };

  const placeBlank = (blank: FlowBlank): boolean => {
    if (!clearTallOverflow()) return false;
    const closing = Math.max(0, blank.closingChrome ?? 0);
    let y = startY(blank.top, 0);
    let rest = Math.max(0, blank.height);
    for (let guard = 0; guard < 10_000; guard += 1) {
      const room = cursor.region.bottom - y;
      if (rest + closing <= room + FLOW_EPS) break;
      // 最後の片と閉じ側の縁は同じ領域に置く。
      const take = Math.max(0, Math.min(rest, room - closing));
      if (take > FLOW_EPS) {
        sink.blanks.push({ key: blank.key, ownerId: blank.ownerId, regionIndex: cursor.region.index, y, height: take });
        noteBottom(cursor.region, y + take);
        rest -= take;
      }
      if (!advance(false)) return false;
      y = cursor.region.top;
    }
    if (rest > FLOW_EPS || closing > 0 || blank.sectionStart) {
      sink.blanks.push({ key: blank.key, ownerId: blank.ownerId, regionIndex: cursor.region.index, y, height: rest });
    }
    noteBottom(cursor.region, y + rest + closing);
    cursor.y = y + rest + closing;
    cursor.prevBottom = blank.top + (blank.virtual ? 0 : blank.height) + closing;
    if (!blank.sectionStart) cursor.placedInRegion = true;
    cursor.forced = false;
    cursor.documentStart = false;
    return true;
  };

  const placeBand = (band: FlowBand): boolean => {
    if (!clearTallOverflow()) return false;
    const y0 = startY(band.top, 0);
    const parentRegion = cursor.region;
    let latest: FillEnd | null = null;
    let latestOrder = -1;
    for (const column of band.columns) {
      const columnStream = new BandColumnStream(context.allocator, stream, parentRegion, y0, column);
      const end = fillFlow(
        column.items.filter((item) => {
          if (item.kind === "break") {
            context.ignoredBreaks.push(item.key);
            return false;
          }
          return true;
        }),
        column.key,
        columnStream,
        { kind: "continue", y: y0, prevBottom: band.top },
        context,
        sink,
      );
      if (!end) return false;
      const parentIndex = end.region.parentIndex ?? end.region.index;
      const order = parentIndex * 1e7 + end.y;
      if (!latest || order > latestOrder) {
        latest = end;
        latestOrder = order;
      }
      for (const [page, bottom] of end.pageBottomUsedByPage) {
        pageBottoms.set(page, Math.max(pageBottoms.get(page) ?? 0, bottom));
      }
      maxBottom = Math.max(maxBottom, end.maxBottom);
    }
    if (latest) {
      cursor.region = context.allocator.regions[latest.region.parentIndex ?? latest.region.index];
      cursor.y = latest.y;
    } else {
      cursor.y = y0 + (band.bottom - band.top);
    }
    cursor.prevBottom = band.bottom;
    cursor.placedInRegion = true;
    cursor.forced = false;
    cursor.documentStart = false;
    return true;
  };

  let freshPaper = start.kind === "continue" && !!start.freshPaper;
  for (const item of items) {
    if (item.kind === "break" && item.sectionStart) {
      if (cursor.documentStart) continue;
      if (!advance(true)) return null;
      cursor.forced = true;
      continue;
    }
    if (item.kind === "break") {
      const hasContent = cursor.placedInRegion
        || !regionAtPageTop(cursor.region)
        || (item.target === "page" && cursor.region.column > 0);
      if (!hasContent) {
        // 2.0 から変換した区間の先頭に残る改ページ。紙は増やさず、改ページの印が取る高さも紙の頭に入れない。
        if (freshPaper && cursor.region.page > 0) {
          cursor.prevBottom = null;
          cursor.forced = true;
        }
        continue;
      }
      if (!advance(item.target === "page")) return null;
      cursor.forced = true;
      continue;
    }
    const ok = item.kind === "line"
      ? placeLine(item)
      : item.kind === "blank"
        ? placeBlank(item)
        : placeBand(item);
    if (!ok) return null;
    freshPaper = item.kind === "blank" && !!item.sectionStart;
  }

  const endRegion = cursor.region;
  const endPage = endRegion.page;
  const clearY = cursor.clearY;
  const endY = clearY !== null ? Math.max(cursor.y, clearY) : cursor.y;
  return {
    region: endRegion,
    page: clearY !== null ? Math.max(endPage, firstPageStartingAtOrBelow(g, clearY, FLOW_EPS) - 1) : endPage,
    y: endY,
    prevBottom: cursor.prevBottom,
    pageBottomUsed: Math.max(pageBottoms.get(endPage) ?? endY, endY),
    maxBottom,
    pageBottomUsedByPage: pageBottoms,
    freshPaper,
  };
}

function findLastSegment(segments: readonly PlacementSegment[], flowKey: string): PlacementSegment | undefined {
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    if (segments[index].flowKey === flowKey) return segments[index];
  }
  return undefined;
}

/**
 * 全幅の区間の直前: 最後のページの段組部分を、左右の段の高さが揃う最小の高さで詰め直す
 * (Word の「現在の位置から新しいセクション」と同じ)。行・空白・独立段組のどれでも詰め直す。
 * 最後のページに手動改ページがあるとき、または前のページから続く空白・独立段組の途中で
 * 始まるときは詰め直さない (単純な順送りのまま)。
 */
function balanceTail(
  items: readonly FlowItem[],
  sink: Sink,
  firstRegionIndex: number,
  end: FillEnd,
  context: FillContext,
  sectionKey: string,
  balancedTails: BalancedTail[],
  sectionStartsDocument: boolean,
): FillEnd | null {
  const { g, allocator } = context;
  if (g.columnCount <= 1) return null;
  const endPage = end.page;
  const pageOfRegion = (index: number) => allocator.regions[index]?.page;
  /** 項目が置かれたページ (最初と最後)。置かれていなければ null。 */
  const pagesOf = (item: FlowItem): { first: number; last: number } | null => {
    const pages: number[] = [];
    const visit = (entry: FlowItem) => {
      if (entry.kind === "line") {
        const placed = sink.lines.get(entry.key);
        const page = placed ? pageOfRegion(placed.regionIndex) : undefined;
        if (page !== undefined) pages.push(page);
      } else if (entry.kind === "blank") {
        for (const piece of sink.blanks) {
          if (piece.key !== entry.key) continue;
          const page = pageOfRegion(piece.regionIndex);
          if (page !== undefined) pages.push(page);
        }
      } else if (entry.kind === "band") {
        for (const column of entry.columns) column.items.forEach(visit);
      }
    };
    visit(item);
    return pages.length > 0 ? { first: Math.min(...pages), last: Math.max(...pages) } : null;
  };
  const tailStart = items.findIndex((item) => pagesOf(item)?.first === endPage);
  if (tailStart < 0) return null;
  const tail = items.slice(tailStart);
  if (tail.some((item) => item.kind === "break")) return null;
  // 前のページから続く空白・独立段組の途中で始まる尾は扱わない。
  for (let index = tailStart - 1; index >= 0; index -= 1) {
    const pages = pagesOf(items[index]);
    if (!pages) continue;
    if (pages.last === endPage) return null;
    break;
  }
  const firstPlacement = (() => {
    const first = tail[0];
    if (first.kind === "line") return sink.lines.get(first.key)?.regionIndex;
    if (first.kind === "blank") return sink.blanks.find((piece) => piece.key === first.key)?.regionIndex;
    return undefined;
  })();
  const firstRegion = allocator.regions[firstPlacement ?? -1]
    ?? allocator.regions.find((region, index) => index >= firstRegionIndex && region.page === endPage && region.flowKey === "root");
  if (!firstRegion || firstRegion.column !== 0) return null;
  const tailTop = firstRegion.top;
  const pageBottom = pageContentTop(g, endPage) + g.contentHeight;
  const tallest = (item: FlowItem): number => {
    if (item.kind === "line") return Math.max(item.fitBottom, item.bottom) - item.top;
    if (item.kind === "band") return Math.max(0, ...item.columns.flatMap((column) => column.items.map(tallest)));
    return 0;
  };
  const maxLine = Math.max(0, ...tail.map(tallest));

  const attempt = (height: number): { sink: Sink; end: FillEnd } | null => {
    const trialSink = createSink();
    const mark = allocator.regions.length;
    const stream = new PageColumnStream(allocator, g, endPage, tailTop, { page: endPage, bottom: tailTop + height });
    // 文書の先頭から始まる尾は、先頭の行の自然な位置を保つ (元の配置と同じ規則)。
    const start: FlowStart = sectionStartsDocument && tailStart === 0
      ? { kind: "document" }
      : { kind: "continue", y: tailTop, prevBottom: null };
    const trialEnd = fillFlow(tail, "root", stream, start, context, trialSink);
    if (!trialEnd) {
      allocator.truncate(mark);
      return null;
    }
    return { sink: trialSink, end: trialEnd };
  };

  let low = Math.max(0.5, maxLine);
  let high = pageBottom - tailTop;
  if (high < low) return null;
  const mark = allocator.regions.length;
  const tallLinesBefore = context.tallLines.length;
  const ignoredBefore = context.ignoredBreaks.length;
  for (let guard = 0; guard < 64 && high - low > 0.5; guard += 1) {
    const mid = Math.round(((low + high) / 2) * 2) / 2;
    const trial = attempt(mid);
    allocator.truncate(mark);
    context.tallLines.length = tallLinesBefore;
    context.ignoredBreaks.length = ignoredBefore;
    if (trial) high = mid;
    else low = mid + 0.5;
  }
  const finalTrial = attempt(high);
  if (!finalTrial) {
    allocator.truncate(mark);
    context.tallLines.length = tallLinesBefore;
    context.ignoredBreaks.length = ignoredBefore;
    return null;
  }
  // 元の尾の配置 (最後のページの、この区間の領域にあるもの) を差し替える。
  const replaced = (regionIndex: number) => regionIndex >= firstRegionIndex && regionIndex < mark && pageOfRegion(regionIndex) === endPage;
  for (const [key, placed] of [...sink.lines]) {
    if (replaced(placed.regionIndex)) sink.lines.delete(key);
  }
  const keptBlanks = sink.blanks.filter((piece) => !replaced(piece.regionIndex));
  sink.blanks.length = 0;
  sink.blanks.push(...keptBlanks);
  const keptSegments = sink.segments.filter((segment) => !replaced(segment.regionIndex));
  sink.segments.length = 0;
  sink.segments.push(...keptSegments);
  for (const [key, placed] of finalTrial.sink.lines) sink.lines.set(key, placed);
  sink.blanks.push(...finalTrial.sink.blanks);
  sink.segments.push(...finalTrial.sink.segments);
  balancedTails.push({ sectionKey, page: endPage, top: tailTop, height: high });
  return {
    ...finalTrial.end,
    page: endPage,
    pageBottomUsed: finalTrial.end.pageBottomUsedByPage.get(endPage) ?? finalTrial.end.pageBottomUsed,
  };
}

/**
 * 固定行の基準線を、印刷で文字が載る位置にそろえる (本文上端からの値で返す)。
 *
 * Chromium の印刷 (PDF) は、ページを隙間なく積んだ座標で各行の基準線を整数 px に寄せる。
 * 編集画面だけ指定どおりに置くと、PDF では最大 0.5px ずれる。そこで編集画面も同じ整数 px に
 * 置き、両方を同じ位置にする (指定からのずれは 0.5px 以内)。ページの高さが整数でないとき
 * (A4 = 1122.52px)、寄せる量はページごとに違う。
 */
export function snapFixedBaseline(geometry: NormalizedPageGeometry, page: number, baselinePx: number): number {
  const pageTop = page * geometry.pageHeight;
  const printed = pageTop + geometry.contentTop + baselinePx;
  return Math.round(printed) - pageTop - geometry.contentTop;
}
