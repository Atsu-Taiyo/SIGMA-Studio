import { isDeepStrictEqual } from "node:util";
import { normalizeOverlaySnapshot, type DocumentReference, type InlineNode, type OverlayShape, type SigmaDocument, type TextInlineNode } from "@/features/document";
import { referenceTargetId } from "@/lib/document-reference";
import { tv } from "@/lib/ai/validation-locale";
import { BLOCKS_WITH_RUNS, SHAPES_WITH_RUNS, textShape } from "./inline-fields";

/**
 * Random rewrites of formatted text, and what has to come of them (`judgeRewrite`): by the rule alone, read anew here.
 * What the old and the new text have in common from the start and from the end stayed, and keeps what it had. A
 * reference between stops the rewrite, unless the new text there says what is to be with it. Formatting never does:
 * that which is between and not in the new text is told.
 */

type Block = SigmaDocument["content"][number];
type Format = Partial<Omit<TextInlineNode, "type" | "text">>;
/** A character, or a formula: `$…$`. */
export interface Letter { key: string; format: Format }
/** `stated`: what its writer says of it, `null` for what is to go. */
export interface WrittenLetter { key: string; stated: Record<string, unknown> }
export interface RandomRewrite {
  seed: number;
  /** Sentence by sentence. */
  before: Letter[][];
  /** The new text from a writer who states nothing, everything that its letters had, or this and that. */
  plain: WrittenLetter[][];
  whole: WrittenLetter[][];
  mixed: WrittenLetter[][];
  /** A part of the old text alone is written anew. */
  range: { from: number; to: number; written: WrittenLetter[] };
}

// Words that are in one another, characters that other programs take for the end of a line, and two with a half in common.
const WORDS = ["赤猫", "青猫", "白猫", "猫", "鉄則1", "鉄則11", "最重要", "公式", "ここ", "theorem", "$x^2$", "$y$"];
const REST = ["は速い。", "は遅い。", "は強い。", "を使う ", "を読む ", "😀", "😁", "の"];
export const REFERENCES: DocumentReference[] = ["a", "b"].map((digit) => ({ kind: "document", id: `catalog_${"00000000-0000-4000-8000-000000000000".replaceAll("0", digit)}` }));
const FORMATS: Format[] = [
  { marks: ["bold"] }, { underlineStyle: "wavy" }, { underlineStyle: "dotted" }, { letterSpacingPx: 2 }, { color: "#c00000" }, { fontSize: 18 },
  { reference: REFERENCES[0]! }, { reference: REFERENCES[1]! }, { reference: REFERENCES[0]!, marks: ["bold"] },
];
const TEXT_ONLY = ["reference", "letterSpacingPx", "marks"];
const isFormula = ({ key }: { key: string }) => key.length > 1 && key.startsWith("$");
const fitting = (letter: { key: string }, format: object) => Object.fromEntries(Object.entries(format).filter(([field]) => !isFormula(letter) || !TEXT_ONLY.includes(field)));

/** Mulberry32. */
function createRandom(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  const below = (count: number) => Math.floor(next() * count);
  return { chance: (share: number) => next() < share, below, pick: <T>(items: readonly T[]): T => items[below(items.length)]! };
}

export function makeRandomRewrite(seed: number): RandomRewrite {
  const random = createRandom(seed);
  const lettersOf = (text: string) => text.startsWith("$") ? [text] : [...text];
  const makeSentence = (): Letter[] => [random.pick(WORDS), random.pick(REST), ...(random.chance(0.3) ? [random.pick(WORDS), random.pick(REST)] : [])]
    .flatMap(lettersOf).map((key) => ({ key, format: {} }));
  const before = Array.from({ length: 1 + random.below(4) }, makeSentence);
  const letters = before.flat();
  for (let count = random.below(4); count > 0; count -= 1) {
    const from = random.below(letters.length);
    const format = random.pick(FORMATS);
    for (const letter of letters.slice(from, from + 1 + random.below(random.chance(0.2) ? letters.length : 6))) letter.format = { ...letter.format, ...fitting(letter, format) };
  }

  // The letters that are the old ones are the same objects.
  let after = before.map((sentence) => [...sentence]);
  for (let count = random.chance(0.1) ? 0 : 1 + random.below(2); count > 0; count -= 1) {
    const at = random.below(after.length);
    const sentence = after[at] ?? [];
    const [from, to] = [random.below(sentence.length + 1), random.below(sentence.length + 1)].sort((one, other) => one - other);
    switch (random.below(6)) {
      case 0: after = [...after.slice(at + 1), ...after.slice(0, at + 1)]; break;
      case 1: after = after.filter((_, index) => index !== at); break;
      case 2: after = [...after.slice(0, at), random.chance(0.5) ? makeSentence() : sentence.map(({ key }) => ({ key, format: {} })), ...after.slice(at)]; break;
      case 3: after = after.map((other) => [...makeSentence().slice(0, random.below(3)), ...other.slice(random.below(3), other.length - random.below(3))]); break;
      case 4: after[at] = [...sentence.slice(0, from), ...sentence.slice(to)]; break;
      default: after[at] = [...sentence.slice(0, from), ...makeSentence().slice(0, 1 + random.below(3)), ...sentence.slice(to)];
    }
  }
  // `$x$$y$` is not two formulas in text.
  after = after.map((sentence) => sentence.flatMap((letter, index) => isFormula(letter) && index > 0 && isFormula(sentence[index - 1]!) ? [{ key: "と", format: {} }, letter] : [letter]))
    .filter((sentence) => sentence.length > 0);
  if (after.length === 0) after = [[{ key: "空", format: {} }]];
  if (after.some((sentence, index) => isFormula(sentence[sentence.length - 1]!) && after[index + 1]?.[0] && isFormula(after[index + 1]![0]!))) after = after.map((sentence) => [...sentence, { key: "。", format: {} }]);

  const write = (state: (letter: Letter) => object) => after.map((sentence) => sentence.map((letter) => ({ key: letter.key, stated: fitting(letter, state(letter)) as Record<string, unknown> })));
  const has = (letter: Letter) => letters.includes(letter);
  let how = 0;
  let given: object = {};
  const mixed = write((letter) => {
    if (random.chance(0.3)) [how, given] = [random.below(4), random.pick(FORMATS)];
    if (how === 0) return {};
    if (how === 1) return has(letter) ? letter.format : {};
    return how === 2 ? given : Object.fromEntries(Object.keys(given).map((field) => [field, field === "marks" ? [] : null]));
  });
  const [from, to] = [random.below(letters.length + 1), random.below(letters.length + 1)].sort((one, other) => one - other) as [number, number];
  const replacement = random.chance(0.2) ? [] : random.chance(0.5) ? makeSentence().slice(0, 4) : [...letters.slice(from, to).slice(0, random.below(to - from + 1)), ...makeSentence().slice(0, random.below(3))];
  const isBesideFormula = [letters[from - 1], letters[to]].some((letter) => letter && isFormula(letter));
  return {
    seed, before, mixed,
    plain: write(() => ({})),
    whole: write((letter) => has(letter) ? letter.format : {}),
    range: { from, to, written: replacement.filter((letter) => !isFormula(letter) || !isBesideFormula).filter((letter, index, all) => !isFormula(letter) || index === 0 || !isFormula(all[index - 1]!)).map(({ key }) => ({ key, stated: {} })) },
  };
}

/** What a format says, the marks one by one; of a reference only where it leads. */
function readFormat(format: object): Record<string, string> {
  return Object.fromEntries(Object.entries(format).flatMap(([field, value]) => {
    if (value === undefined || value === null) return [];
    if (field === "marks") return (value as string[]).map((mark) => [mark, mark]);
    return [[field, field === "reference" ? referenceTargetId((value as DocumentReference).id) : JSON.stringify(value)]];
  }));
}
const fieldOf = (name: string) => name === "bold" ? "marks" : name;

/** A letter, or the end of a paragraph. */
type Cell<Item> = Item | undefined;
const inARow = <Item>(fields: readonly (readonly Item[])[]): Cell<Item>[] => fields.flatMap((field, index) => index === 0 ? [...field] : [undefined, ...field]);

export interface Verdict {
  /** The text of each reference that the rewrite may not take off. Nothing is written when there is one. */
  stops: string[];
  /** What the new text has, letter by letter. */
  formats: Record<string, string>[];
  /** Letters that went with their formatting: by its name, all of them. */
  told: Record<string, string>;
  /** References that are on other text than before, to the same material: the texts they were on, and are on. */
  relinked: { from: string[]; to: string[] }[];
  /** The material is as it was. */
  isSame: boolean;
}

/** `range`: what is around that part of `before`, which is one paragraph then, stays. */
export function judgeRewrite(before: readonly (readonly Letter[])[], written: readonly (readonly WrittenLetter[])[], range?: { from: number; to: number }): Verdict {
  const whole = inARow(before);
  const old = range ? whole.slice(range.from, range.to) : whole;
  const next = inARow(written);
  const least = Math.min(old.length, next.length);
  const isAlike = (some: readonly Cell<{ key: string }>[], others: readonly Cell<{ key: string }>[]) => some.every((cell, index) => cell?.key === others[index]?.key);
  const longest = (fits: (length: number) => boolean) => { for (let length = least; ; length -= 1) if (fits(length)) return length; };
  let start = longest((length) => isAlike(old.slice(0, length), next.slice(0, length)));
  let end = longest((length) => isAlike(old.slice(old.length - length), next.slice(next.length - length)));
  if (start === old.length && start === next.length) end = 0;
  else if (start + end > least) [start, end] = [least - end, least - start];

  const went = old.slice(start, old.length - end);
  const came = next.slice(start, next.length - end);
  const at = (range?.from ?? 0) + start;
  const [prior, following] = [whole[at - 1], whole[at + went.length]];
  const isPutBetween = went.length === 0 && came.every((cell) => cell);
  // The paragraph that it is put in, when that has text on one side only.
  const paragraph = [...whole.slice(whole.lastIndexOf(undefined, at - 1) + 1, at), ...whole.slice(at, whole.indexOf(undefined, at) < 0 ? whole.length : whole.indexOf(undefined, at))];
  const formatOf = (letter: WrittenLetter): Record<string, string> => {
    const isInside = isPutBetween && prior && following;
    const sources = (isInside ? [prior, following] : isPutBetween ? at === 0 || prior || following ? paragraph : [] : went).filter((cell) => cell !== undefined);
    const ofItsKind = isInside ? [] : sources.filter((cell) => isFormula(cell) === isFormula(letter));
    const formats = (ofItsKind.length > 0 ? ofItsKind : sources).map(({ format }) => format);
    const common = Object.entries(formats[0] ?? {}).filter(([field, value]) => (isInside || field !== "reference") && formats.every((other) => isDeepStrictEqual(other[field as keyof Format], value)));
    return readFormat({ ...fitting(letter, Object.fromEntries(common)), ...letter.stated });
  };
  const keep = (letter: Cell<Letter>, stated: object = {}) => letter ? [readFormat({ ...letter.format, ...stated })] : [];
  const now = [
    ...next.slice(0, start).map((cell, index) => keep(old[index], cell?.stated)), ...came.map((cell) => cell ? [formatOf(cell)] : []),
    ...next.slice(next.length - end).map((cell, index) => keep(old[old.length - end + index], cell?.stated)),
  ];
  const formats = [
    ...(range ? whole.slice(0, range.from).flatMap((cell) => keep(cell)) : []), ...now.flat(), ...(range ? whole.slice(range.to).flatMap((cell) => keep(cell)) : []),
  ];

  // Stretches of neighbours with the same, in what went and in what came for it.
  const stretches = (items: readonly (Record<string, string> | undefined)[], name: string, value: string) => items.filter((item, index) => item?.[name] === value && items[index - 1]?.[name] !== value).length;
  const wentFormats = went.map((cell) => cell && readFormat(cell.format));
  const lost = new Map<string, { name: string; text: string[] }>();
  wentFormats.forEach((format) => {
    for (const [name, value] of Object.entries(format ?? {})) {
      const states = (index: number) => next[index]?.stated[fieldOf(name)] !== undefined;
      // The rest of a stretch that stayed counts as in its place when its writer says again what it has.
      const goesOn = (cell: Cell<Letter>, edge: Cell<Letter>, index: number) => cell !== undefined && readFormat(cell.format)[name] === value && edge !== undefined && readFormat(edge.format)[name] === value && states(index) ? now[index]![0] : undefined;
      const inPlace = [
        start > 0 ? goesOn(went[0], old[start - 1], start - 1) : undefined, ...now.slice(start, start + came.length).map(([item]) => item),
        end > 0 ? goesOn(went[went.length - 1], old[old.length - end], next.length - end) : undefined,
      ];
      const isSaidOfAll = came.some((cell) => cell) && came.every((cell, index) => !cell || states(start + index));
      if (stretches(inPlace, name, value) < stretches(wentFormats, name, value) && !isSaidOfAll) lost.set(`${name} ${value}`, { name, text: [] });
    }
  });
  const linksTo = (target: string, cells: readonly Cell<{ key: string; format: Record<string, string> }>[], from: number, to: number) => {
    const links: { text: string; from: number; to: number }[] = [];
    cells.forEach((cell, index) => {
      if (cell?.format.reference !== target) return;
      const last = links[links.length - 1];
      if (last?.to === index) Object.assign(last, { text: last.text + cell.key, to: index + 1 });
      else links.push({ text: cell.key, from: index, to: index + 1 });
    });
    return links.filter((link) => link.from < to && link.to > from).map(({ text }) => text);
  };
  const cellsBefore = whole.map((cell) => cell && { key: cell.key, format: readFormat(cell.format) });
  let letter = 0;
  const text = range ? [...whole.slice(0, range.from), ...next, ...whole.slice(range.to)] : next;
  const cellsAfter = text.map((cell) => { if (!cell) return undefined; letter += 1; return { key: cell.key, format: formats[letter - 1]! }; });
  const relinked: Verdict["relinked"] = [];
  for (const target of new Set(wentFormats.flatMap((format) => format?.reference ?? []))) {
    if (lost.has(`reference ${target}`)) continue;
    // A reference that its writer states again beside what went is one that came, too.
    const isAgain = (cell: Cell<Letter>, index: number, one: Cell<Letter>) => cell !== undefined && one !== undefined
      && readFormat(cell.format).reference === target && readFormat(one.format).reference === target && now[index]![0]!.reference === target && next[index]!.stated.reference !== undefined;
    const first = start > 0 && isAgain(old[start - 1], start - 1, went[0]) ? at - 1 : at;
    const after = at + came.length;
    const last = end > 0 && isAgain(old[old.length - end], next.length - end, went[went.length - 1]) ? after + 1 : after;
    const [from, to] = [linksTo(target, cellsBefore, at, at + went.length), linksTo(target, cellsAfter, first, last)];
    const count = (texts: string[], text: string) => texts.filter((other) => other === text).length;
    const without = (texts: string[], others: string[]) => texts.filter((text, index) => count(texts.slice(0, index + 1), text) > count(others, text));
    const change = { from: without(from, to), to: without(to, from) };
    if (change.from.length > 0 && change.to.length > 0) relinked.push(change);
  }

  const told: Record<string, string> = {};
  const stops: string[] = [];
  wentFormats.forEach((format, index) => {
    for (const [name, value] of Object.entries(format ?? {})) {
      if (!lost.has(`${name} ${value}`)) continue;
      if (name !== "reference") told[name] = `${told[name] ?? ""}${went[index]!.key}`;
      else if (wentFormats[index - 1]?.reference === value) stops[stops.length - 1] += went[index]!.key;
      else stops.push(went[index]!.key);
    }
  });
  const isSame = isAlike(old, next) && old.length === next.length && isDeepStrictEqual(formats, whole.flatMap((cell) => keep(cell)));
  return { stops, formats, told: stops.length > 0 ? {} : told, relinked: stops.length > 0 ? [] : relinked, isSame };
}

const lettersOf = (nodes: readonly InlineNode[]): Letter[] => nodes.flatMap((node) => {
  const { type: _type, ...rest } = node;
  const { id: _id, tex: _tex, display: _display, semanticRole: _role, text: _text, ...format } = rest as Record<string, unknown>;
  void [_type, _id, _tex, _display, _role, _text];
  return node.type === "mathInline" ? [{ key: `$${node.tex}$`, format }] : [...node.text].map((key) => ({ key, format }));
});

/** What is wrong with the text that an accepted rewrite left, sentence by sentence or in one. */
export function findWrongText(verdict: Verdict, written: readonly (readonly { key: string }[])[], now: readonly (readonly InlineNode[])[]): string[] {
  const cells = now.map(lettersOf);
  const [text, expected] = [cells, written].map((fields) => fields.map((field) => field.map(({ key }) => key).join("")));
  if (!isDeepStrictEqual(text, expected)) return [`wrote ${JSON.stringify(text)} for ${JSON.stringify(expected)}`];
  return cells.flat().flatMap(({ key, format }, index) => (
    isDeepStrictEqual(readFormat(format), verdict.formats[index]) ? [] : [`${index} ${key}: ${JSON.stringify(readFormat(format))}, not ${JSON.stringify(verdict.formats[index])}`]
  ));
}

/** The nodes of `letters`, one for neighbours that are written alike. */
export function nodesOf(letters: readonly { key: string; format: object }[], id: string): InlineNode[] {
  return letters.reduce<InlineNode[]>((nodes, letter, index) => {
    const last = nodes[nodes.length - 1];
    if (isFormula(letter)) nodes.push({ type: "mathInline", id: `${id}_m${index}`, tex: letter.key.slice(1, -1), display: "inline", ...letter.format } as InlineNode);
    else if (last?.type === "text" && isDeepStrictEqual({ ...last, text: "" }, { type: "text", text: "", ...letter.format })) last.text += letter.key;
    else nodes.push({ type: "text", text: letter.key, ...letter.format } as InlineNode);
    return nodes;
  }, []);
}
export const asWritten = (letters: readonly WrittenLetter[]) => letters.map(({ key, stated }) => ({ key, format: stated }));
const textOf = (letters: readonly { key: string }[]) => letters.map(({ key }) => key).join("");

/** A rewrite as one tool writes it, over a block or a figure of a material that is there for it alone. */
export interface ToolRewrite<Holder> {
  name: string;
  holder: Holder;
  /** The tool as it is published, and the one behind it that makes the AI's proposals. */
  tool: { name: string; args: Record<string, unknown> };
  draftTool: { name: string; args: Record<string, unknown> };
  /** What is wrong with what the tool answered and left of the material; empty when nothing is. `message`: what it says of the write. */
  check: (result: { ok: boolean; message: string }, before: SigmaDocument, after: SigmaDocument) => string[];
}

/** What an answer says went: 「太字・文字色の「鉄則」」, or 「「鉄則」 (bold, color)」. */
function readTold(message: string): Record<string, string> {
  const names = new Map(["bold", "underlineStyle", "letterSpacingPx", "color", "fontSize"].map((name) => [tv(`tools.formatNames.${name}`), name]));
  const told: Record<string, string> = {};
  const add = (formats: string[], text: string) => { for (const format of formats) told[names.get(format) ?? format] = `${told[names.get(format) ?? format] ?? ""}${text}`; };
  for (const [, formats, text] of message.matchAll(/([\p{L}・]+)の「([^」]*)」/gu)) add(formats!.split("・"), text!);
  for (const [, text, formats] of message.matchAll(/「([^」]*)」 \(([^){]*)\)/gu)) add(formats!.split(", "), text!);
  return told;
}

function checkWith(
  judged: { before: readonly (readonly Letter[])[]; written: readonly (readonly WrittenLetter[])[]; range?: { from: number; to: number } },
  read: (document: SigmaDocument) => readonly (readonly InlineNode[])[],
): ToolRewrite<unknown>["check"] {
  return ({ ok, message }, before, after) => {
    const { before: old, written, range } = judged;
    const verdict = judgeRewrite(old, written, range);
    if (!ok) {
      const isRight = verdict.stops.length > 0
        ? verdict.stops.slice(0, 8).every((text) => message.includes(`「${[...text].length > 30 ? [...text].slice(0, 20).join("") : `${text}」`}`)) && /教材は変えていません|The material was not changed/u.test(message)
        : verdict.isSame && /変わるところがありません/.test(message);
      return [...(isRight ? [] : [`stopped, for ${JSON.stringify(verdict.stops)}: ${message}`]), ...(isDeepStrictEqual(before, after) ? [] : ["changed the material"])];
    }
    if (verdict.stops.length > 0) return [`took references off: ${JSON.stringify(verdict.stops)}`];
    const text = range ? [[...old[0]!.slice(0, range.from), ...written[0]!, ...old[0]!.slice(range.to)]] : written;
    // Of many texts the answer names the first, and of a long one the start.
    const isTold = /…/.test(message) ? Object.keys(verdict.told).length > 0 : isDeepStrictEqual(readTold(message), verdict.told);
    const relinked = verdict.relinked.map(({ from, to }) => `${from.map((each) => `「${each}」`).join("")}→${to.map((each) => `「${each}」`).join("")}`).join("、");
    const isRelinkTold = /…/.test(message) || (/(?:リンクを付け替えました|Links that are on other text now): ([^]*?」)(?=[。.])/u.exec(message)?.[1] ?? "").replaceAll("」, 「", "」、「") === relinked;
    return [...findWrongText(verdict, text, read(after)), ...(isRelinkTold ? [] : [`does not say ${relinked}: ${message}`]), ...(isTold ? [] : [`says ${JSON.stringify(readTold(message))}, not ${JSON.stringify(verdict.told)}`])];
  };
}

const PROPERTIES = Object.keys(BLOCKS_WITH_RUNS) as (keyof typeof BLOCKS_WITH_RUNS)[];
/** The runs that the example of `property` has its nodes in. */
function runsOf(property: keyof typeof BLOCKS_WITH_RUNS, block: Block | undefined): readonly InlineNode[] {
  if (property === "ListItemNode.children") return (block?.type === "list" && block.items[1]?.children) || [];
  if (property === "BoxBlockNode.title") return (block?.type === "boxBlock" && block.title) || [];
  if (property === "BoxBlockNode.subtitle") return (block?.type === "boxBlock" && block.subtitle) || [];
  return block && "children" in block ? block.children as InlineNode[] : [];
}

/** `rewrite` through every tool that can write it over the body, over one paragraph and over several. */
export function writeWithEveryTool({ seed, before, plain, whole, mixed, range }: RandomRewrite): ToolRewrite<Block>[] {
  const id = (name: string) => `r${seed}_${name}`;
  const ofBefore = (name: string) => nodesOf(before.flat(), id(name));
  const runs = (letters: readonly WrittenLetter[]) => nodesOf(asWritten(letters), "w").map((node) => node.type === "mathInline" ? { ...node, type: "math", id: undefined } : node);

  const overText = (name: string, judged: { written: WrittenLetter[][]; range?: RandomRewrite["range"] }, write: (blockId: string) => Pick<ToolRewrite<Block>, "tool" | "draftTool">): ToolRewrite<Block> => {
    const property = seed % 2 === 0 ? "ParagraphNode.children" : "HeadingNode.children";
    const holder = BLOCKS_WITH_RUNS[property](id(name), ofBefore(name));
    return {
      name: `${seed} ${name}`, holder, ...write(holder.id),
      check: checkWith({ before: [before.flat()], ...judged }, ({ content }) => [runsOf(property, content.find((block) => block.id === holder.id))]),
    };
  };
  const update = (content: object) => (blockId: string) => ({
    tool: { name: "edit_text", args: { edit: { action: "update", blockId, ...content } } },
    draftTool: { name: "draft_update_rich_content", args: { targetId: blockId, ...content } },
  });
  const replace = (name: string, make: (blockId: string, isNew: boolean) => Block, judged: Parameters<typeof checkWith>[0], read: (block: Block | undefined) => readonly (readonly InlineNode[])[]): ToolRewrite<Block> => {
    const block = make(id(name), true);
    return {
      name: `${seed} ${name}`, holder: make(id(name), false),
      tool: { name: "edit_text", args: { edit: { action: "replace_structure", blockId: block.id, block } } },
      draftTool: { name: "draft_replace_block", args: { targetId: block.id, block } },
      check: checkWith(judged, ({ content }) => read(content.find((other) => other.id === block.id))),
    };
  };
  const structure = (name: string, written: WrittenLetter[][], at: number) => {
    const property = PROPERTIES[(seed + at) % PROPERTIES.length]!;
    return replace(`${name}_${property}`, (blockId, isNew) => BLOCKS_WITH_RUNS[property](blockId, isNew ? nodesOf(asWritten(written.flat()), `${blockId}_w`) : nodesOf(before.flat(), blockId)),
      { before: [before.flat()], written: [written.flat()] }, (block) => [runsOf(property, block)]);
  };
  const list = (name: string, written: WrittenLetter[][]) => replace(name, (blockId, isNew) => ({
    type: "list", id: blockId, listType: "bullet",
    items: (isNew ? written.map(asWritten) : before).map((letters, index) => ({ type: "listItem", id: `${blockId}_i${index}`, children: nodesOf(letters, `${blockId}_i${index}${isNew ? "w" : ""}`) })),
  }) as Block, { before, written }, (block) => block?.type === "list" ? block.items.map(({ children }) => children) : []);
  const solution = (name: string, written: WrittenLetter[][], content: unknown[]): ToolRewrite<Block> => {
    const targetId = id(name);
    return {
      name: `${seed} ${name}`,
      holder: {
        type: "problem", id: targetId, tags: [], lead: [], prompt: [{ type: "paragraph", id: `${targetId}_q`, children: [{ type: "text", text: "問" }] }], hints: [],
        solution: before.map((letters, index) => ({ type: "paragraph", id: `${targetId}_p${index}`, children: nodesOf(letters, `${targetId}_p${index}`) })),
      } as Block,
      tool: { name: "edit_problem", args: { edit: { action: "update", targetId, solution: content } } },
      draftTool: { name: "draft_update_problem_content", args: { targetId, solution: content } },
      check: checkWith({ before, written }, (document) => {
        const problem = document.content.find((block) => block.id === targetId);
        return problem?.type === "problem" ? problem.solution.map((block) => runsOf("ParagraphNode.children", block as Block)) : [];
      }),
    };
  };
  const solutionOf = (written: WrittenLetter[][]) => written.map((letters) => ({ type: "paragraph", runs: runs(letters) }));
  const inserted = (): ToolRewrite<Block> => {
    const targetId = id("insert");
    const blocks = [{ type: "paragraph", runs: runs(mixed.flat()) }];
    return {
      name: `${seed} insert`, holder: BLOCKS_WITH_RUNS["ParagraphNode.children"](targetId, ofBefore("insert")),
      tool: { name: "insert_content", args: { targetId, content: { format: "blocks", blocks } } },
      draftTool: { name: "draft_insert_body_content", args: { targetId, blocks } },
      check: checkWith({ before: [], written: [mixed.flat()] }, ({ content }) => [runsOf("ParagraphNode.children", content[content.findIndex((block) => block.id === targetId) + 1])]),
    };
  };

  const quote = textOf(before.flat().slice(range.from, range.to));
  const offset = textOf(before.flat().slice(0, range.from)).length;
  const target = { from: offset, to: offset + quote.length, quote };
  return [
    overText("patch", { written: [range.written], range }, (blockId) => ({
      tool: { name: "edit_text", args: { edit: { action: "patch", operations: [{ op: "replace_text", target: { type: "range", blockId, ...target }, replacement: textOf(range.written) }] } } },
      draftTool: { name: "draft_replace_inline_text", args: { targetId: blockId, ...target, replacement: textOf(range.written) } },
    })),
    overText("text", { written: [plain.flat()] }, update({ text: textOf(plain.flat()) })),
    overText("runs", { written: [mixed.flat()] }, update({ runs: runs(mixed.flat()) })),
    structure("structure", plain, 0), structure("whole_structure", whole, 1), list("list", plain), list("whole_list", whole),
    solution("solution", plain, plain.map(textOf)), solution("whole_solution", whole, solutionOf(whole)), solution("mixed_solution", mixed, solutionOf(mixed)),
    inserted(),
  ];
}

/** `rewrite` as text over the text of a figure and of a table's cell, and as a table that is made anew. */
export function writeWithFigureTools({ seed, before, plain }: RandomRewrite): ToolRewrite<OverlayShape>[] {
  const text = textOf(plain.flat());
  const make = (name: string, make: (id: string, nodes: InlineNode[]) => OverlayShape, tool: string, args: object, holdsReferences: boolean): ToolRewrite<OverlayShape> => {
    const shapeId = `r${seed}_${name}`;
    const call = { name: tool, args: { shapeId, ...args } };
    // The store keeps no references in a text or a callout, so there is none to lose there.
    const letters = before.flat().map(({ key, format: { reference, ...format } }) => ({ key, format: holdsReferences && reference ? { ...format, reference } : format }));
    const check = checkWith({ before: [letters], written: [plain.flat()] }, ({ pageLayout }) => {
      const shape = normalizeOverlaySnapshot(pageLayout?.overlay?.overlaySnapshot).shapes.find((other) => other.id === shapeId);
      const held = shape?.type === "tableShape" ? shape.props.table.cells[0]?.content : shape?.type === "text" || shape?.type === "callout" ? shape.props.blocks : undefined;
      return (held ?? []).map((item) => "children" in item ? item.children as InlineNode[] : []);
    });
    return { name: `${seed} ${name}`, holder: make(shapeId, nodesOf(letters, shapeId)), tool: call, draftTool: call, check };
  };
  return [
    make("shape", (id, nodes) => textShape("text", id, nodes), "update_shape", { text }, false),
    make("callout", (id, nodes) => textShape("callout", id, nodes), "update_shape", { text }, false),
    make("cell", SHAPES_WITH_RUNS["SigmaTableCellParagraph.children"], "update_table", { cellPatches: [{ row: 0, col: 0, content: { text } }] }, true),
    make("table", SHAPES_WITH_RUNS["SigmaTableCellParagraph.children"], "update_table", { cells: [[{ text }, { text: "隣" }]] }, true),
  ];
}
