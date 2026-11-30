import { isObject, type ObjectValue, type Value } from "./value";

export interface ShareableIdRepair {
  /** 直した写し。直す所が無ければ、渡された値そのもの。 */
  document: ObjectValue;
  /** 拡張データの中で、`id` を `refId` に改めた行の数。 */
  references: number;
  /** 振り直した、図形の中の ID (表の列・行・セル、図形の中の段落や数式) の数。 */
  renamedIds: number;
}

/** 図形の中の本文 (段落とその中身) へ入る鍵。ここから先の ID は、ほかから参照されない。 */
const RICH_CONTENT_KEYS = new Set(["content", "blocks", "children", "label"]);

/**
 * 共有の文書モデルは `id` を持つ値をすべて 1 つの実体として扱うので、教材の中で `id` が重なると
 * 共有を始められない (`SharedDocument` の `DUPLICATE_ID`)。問題ライブラリから
 * 取り込んだ教材は、次の 2 通りで重なる。
 *
 * - 拡張データ (`extensions`) の行が、指している問題や数式と同じ `id` を持つ。行は実体ではなく参照なので、
 *   鍵を `refId` に改める。同じ並びの行は、重なっていないものも揃えて改める。
 * - 図形の中の ID が、ほかの図形やその中身と同じ。表の列・行・セルは `column_0` のように表ごとに同じで、
 *   表の中の段落や数式が別の図形と同じ番号を持つこともある。後から現れた方を、持ち主の図形の ID を頭に
 *   付けて振り直す。表の列・行は、その表のセル・罫線・連動するグラフの参照も合わせる。
 *
 * 本文のブロックと図形そのものの ID は変えない。図形の中でも、参照のたどり方が分からないもの (グラフの
 * 曲線など) は変えず、重なりが残れば共有は今までどおり始まらない。
 *
 * 新しい ID は元の値だけから決まる。main が共有を始める時と、その間に画面で起きた編集を送る時とで、
 * 同じ教材から同じ結果になる。
 */
export function repairIdsForSharing(source: ObjectValue): ShareableIdRepair {
  if (!hasDuplicateIds(source)) return { document: source, references: 0, renamedIds: 0 };
  const document = structuredClone(source);
  const references = rekeyExtensionReferences(document);
  const renamedIds = renameIdsInsideShapes(document);
  return { document, references, renamedIds };
}

function walk(value: Value, visit: (object: ObjectValue) => void): void {
  if (Array.isArray(value)) {
    for (const child of value) walk(child, visit);
  } else if (isObject(value)) {
    visit(value);
    for (const child of Object.values(value)) walk(child, visit);
  }
}

function countIds(document: ObjectValue): Map<string, number> {
  const count = new Map<string, number>();
  walk(document, (object) => {
    if (typeof object.id === "string") count.set(object.id, (count.get(object.id) ?? 0) + 1);
  });
  return count;
}

function hasDuplicateIds(document: ObjectValue): boolean {
  for (const count of countIds(document).values()) if (count > 1) return true;
  return false;
}

function objects(value: Value | undefined): ObjectValue[] {
  return Array.isArray(value) ? value.filter(isObject) : [];
}

function rekeyExtensionReferences(document: ObjectValue): number {
  const count = countIds(document);
  let rekeyed = 0;
  const repeats = (value: Value): value is ObjectValue =>
    isObject(value) && typeof value.id === "string" && !("refId" in value) && (count.get(value.id) ?? 0) > 1;
  // Keep the key where it was: only its name changes.
  const rekey = (row: ObjectValue): ObjectValue => {
    rekeyed += 1;
    return Object.fromEntries(Object.entries(row).map(([key, value]) => [key === "id" ? "refId" : key, value]));
  };
  const visit = (value: Value): Value => {
    if (Array.isArray(value)) {
      const all = value.some(repeats);
      return value.map((row) => visit(all && isObject(row) && typeof row.id === "string" && !("refId" in row) ? rekey(row) : row));
    }
    if (!isObject(value)) return value;
    const next = repeats(value) ? rekey(value) : value;
    for (const [key, child] of Object.entries(next)) next[key] = visit(child);
    return next;
  };
  walk(document, (object) => {
    if (isObject(object.extensions)) object.extensions = visit(object.extensions);
  });
  return rekeyed;
}

function renameIdsInsideShapes(document: ObjectValue): number {
  // Everything outside a shape's props, and every shape itself, keeps its ID.
  const primary = new Set<string>();
  // Inside a shape: IDs whose references are unknown here also stay, and the rest yield to them.
  const kept = new Set<string>();
  const taken = new Set<string>();
  const tables: { ownerId: string; table: ObjectValue }[] = [];
  const tableSpecs = new Set<ObjectValue>();
  const rich: { object: ObjectValue; ownerId: string }[] = [];
  const charts: ObjectValue[] = [];

  const visit = (value: Value, ownerId: string | undefined, inRichContent: boolean, isTrack: boolean): void => {
    if (Array.isArray(value)) {
      for (const child of value) visit(child, ownerId, inRichContent, isTrack);
      return;
    }
    if (!isObject(value)) return;
    const props = typeof value.id === "string" && isObject(value.props) ? value.props : undefined;
    if (typeof value.id === "string") {
      taken.add(value.id);
      if (ownerId === undefined || props) primary.add(value.id);
      else if (isTrack) { /* Claimed below, together with its table's references. */ }
      else if (inRichContent) rich.push({ object: value, ownerId });
      else kept.add(value.id);
    }
    if (props) {
      if (typeof props.sourceTableShapeId === "string") charts.push(props);
      if (isObject(props.table) && isTableSpec(props.table)) {
        tables.push({ ownerId: value.id as string, table: props.table });
        tableSpecs.add(props.table);
      }
    }
    const table = tableSpecs.has(value);
    for (const [key, child] of Object.entries(value)) {
      // Extension rows are references, handled before this; they are not entities.
      if (key === "extensions") continue;
      if (props && key === "props") visit(child, value.id as string, false, false);
      else visit(child, ownerId, inRichContent || (ownerId !== undefined && RICH_CONTENT_KEYS.has(key)), table && (key === "columns" || key === "rows" || key === "cells"));
    }
  };
  visit(document, undefined, false, false);

  let renamed = 0;
  const claim = (id: string, ownerId: string): string => {
    if (!primary.has(id) && !kept.has(id)) {
      kept.add(id);
      return id;
    }
    let next = `${ownerId}_${id}`;
    for (let suffix = 2; taken.has(next); suffix += 1) next = `${ownerId}_${id}_${suffix}`;
    taken.add(next);
    renamed += 1;
    return next;
  };

  for (const { ownerId, table } of tables) {
    const claimTracks = (tracks: ObjectValue[]) => {
      const map = new Map<string, string>();
      for (const track of tracks) {
        if (typeof track.id !== "string") continue;
        const next = claim(track.id, ownerId);
        if (next !== track.id) map.set(track.id, next);
        track.id = next;
      }
      return map;
    };
    const columnIds = claimTracks(objects(table.columns));
    const rowIds = claimTracks(objects(table.rows));
    const follow = (owner: ObjectValue, key: string, map: Map<string, string>) => {
      const id = owner[key];
      if (typeof id === "string") owner[key] = map.get(id) ?? id;
    };
    for (const cell of objects(table.cells)) {
      if (typeof cell.id === "string") cell.id = claim(cell.id, ownerId);
      follow(cell, "rowId", rowIds);
      follow(cell, "columnId", columnIds);
    }
    for (const override of isObject(table.grid) ? objects(table.grid.lineOverrides) : []) {
      follow(override, "beforeRowId", rowIds);
      follow(override, "beforeColumnId", columnIds);
    }
    if (!columnIds.size && !rowIds.size) continue;
    // Which axis carries a chart's series depends on its orientation; the IDs are unique across both.
    const trackIds = new Map([...rowIds, ...columnIds]);
    for (const chart of charts) if (chart.sourceTableShapeId === ownerId) followChart(chart, trackIds);
  }
  for (const { object, ownerId } of rich) object.id = claim(object.id as string, ownerId);
  return renamed;
}

function isTableSpec(value: ObjectValue): boolean {
  return Array.isArray(value.columns) && Array.isArray(value.rows) && Array.isArray(value.cells);
}

/** A linked chart keys its series and their colours on the table's row and column IDs. */
function followChart(chart: ObjectValue, trackIds: Map<string, string>): void {
  if (isObject(chart.spec) && isObject(chart.spec.seriesColors)) {
    chart.spec.seriesColors = Object.fromEntries(Object.entries(chart.spec.seriesColors).map(([key, color]) => {
      // A pie slice is keyed `<trackId>:<label>`.
      const separator = key.indexOf(":");
      const prefix = separator > 0 ? trackIds.get(key.slice(0, separator)) : undefined;
      return [trackIds.get(key) ?? (prefix ? `${prefix}${key.slice(separator)}` : key), color];
    }));
  }
  for (const series of isObject(chart.dataSnapshot) ? objects(chart.dataSnapshot.series) : []) {
    if (typeof series.id === "string") series.id = trackIds.get(series.id) ?? series.id;
  }
}
