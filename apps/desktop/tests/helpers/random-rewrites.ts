import { isDeepStrictEqual } from "node:util";
import { normalizeOverlaySnapshot, type DocumentReference, type InlineNode, type OverlayShape, type SigmaDocument, type TextInlineNode } from "@/features/document";
import { referenceTargetId } from "@/lib/document-reference";
import { tv } from "@/lib/ai/validation-locale";
import { BLOCKS_WITH_RUNS, SHAPES_WITH_RUNS, textShape } from "./inline-fields";

/**
 * Rewrites of a formatted text, made word by word, so it is known of every word of the new text whether it is one that
 * stayed, and of every stretch of formatted text what stands in its place now. What a tool makes of the text alone is
 * judged by that, and by nothing of how the tools read a text: a word that stayed has the references and the formatting
 * it had and a stretch that was formatted alike is still there, or the tool says what would go and changes nothing.
 * Formatting that went with its text the tool lets go, and says so.
 */

type Block = SigmaDocument["content"][number];
type Format = Partial<Omit<TextInlineNode, "type" | "text">>;
interface Atom { text?: string; tex?: string; id?: string; format: Format; word: boolean; repeated?: boolean }
/** `mends`: the old word that this one, with a letter changed, is written for. */
interface WrittenAtom { atom: Atom; stayed: boolean; moved: boolean; mends?: Atom; stated?: Record<string, unknown> }

export interface RandomRewrite {
  seed: number;
  before: InlineNode[];
  written: WrittenAtom[];
  /** The new text without any formatting, `$…$` around formulas. */
  text: string;
  /** The part of the old text that is not as it was, and what is written there. */
  range: { from: number; to: number; quote: string; replacement: string };
  /** The new text with what the writer states of some words. */
  runs: unknown[];
  statesNothing: boolean;
  /** The text is as it was: only what is stated of it is new. */
  sameText: boolean;
  /** Nothing went elsewhere, and nothing that is in the old text was written anew. */
  keepsOrder: boolean;
  /** The new text with everything a word that stayed had, as a writer states it who keeps it all. */
  whole: InlineNode[];
  /** `whole` with what some other text had, its reference first, on one more word. */
  added?: InlineNode[];
  /** `added`, and the text that had it has it no more. */
  relocated?: InlineNode[];
  /**
   * What has to go through. The text over the old one, and `whole`: the rewrite changes evenly formatted text only,
   * leaves something in the place of all that was formatted, and can be read in one way; or no reference is there, and
   * no word went elsewhere or was written anew. `plain`, the new text without formatting: no reference is there, and
   * nothing that was formatted stayed. `reformat`: the same from a writer who may format new text as they like.
   */
  hasToPass: { text: boolean; whole: boolean; plain: boolean; reformat: boolean };
  /** Between which characters the new text may be cut into two paragraphs, and the old one where no format goes on. */
  cuts: { before?: number; after: number };
  /** The stretches of old words with one format in common, a formula between two references ending the first. */
  spans: Span[];
  /** Where each old word was. */
  order: Map<Atom, number>;
}
interface Span { aspect: string; field: string; value: string; atoms: Set<Atom> }

const WORDS = ["猫", "犬", "鉄則", "最重要", "公式", "グラフ", "定理", "白い", "速い", "接線の傾き", "theorem", "x1", "これ", "たぶん"];
const NEW_WORDS = ["空", "海辺", "新記録", "テスト", "丸い", "青", "other", "それ", "ゆっくり"];
const JOINTS = ["は", "を", "と", "の", "に", "が", "。", "、", "です。", "を参照"];
export const REFERENCES: DocumentReference[] = ["a", "b"].map((digit) => ({ kind: "document", id: `catalog_${"00000000-0000-4000-8000-000000000000".replaceAll("0", digit)}` }));
const FORMATS: Format[] = [
  { marks: ["bold"] }, { underlineStyle: "wavy" }, { underlineStyle: "dotted" }, { letterSpacingPx: 2 }, { color: "#c00000" }, { fontSize: 18 },
  { reference: REFERENCES[0]! }, { reference: REFERENCES[1]! }, { reference: REFERENCES[0]!, letterSpacingPx: 2 },
];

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
type Random = ReturnType<typeof createRandom>;

function makeParagraph(random: Random): Atom[] {
  const words = random.chance(0.5) ? [...WORDS].sort(() => random.below(3) - 1) : WORDS.slice(0, 5);
  const atoms: Atom[] = [];
  for (let index = 2 + random.below(6); index >= 0; index -= 1) {
    if (random.chance(0.2)) atoms.push({ tex: random.pick(["x^2", "y", "\\frac{1}{2}"]), id: `m_${atoms.length}`, format: {}, word: true });
    else atoms.push({ text: words.length > 5 ? words[index % words.length]! : random.pick(words), format: {}, word: true });
    if (random.chance(0.85) || /\w$/.test(atoms[atoms.length - 1]!.text ?? "")) atoms.push({ text: random.pick(JOINTS), format: {}, word: false });
  }
  const kind = random.below(7);
  for (let span = kind === 0 ? 0 : kind === 1 ? 1 : 1 + random.below(3); span > 0; span -= 1) {
    const from = kind === 1 ? 0 : random.below(atoms.length);
    const to = kind === 1 ? atoms.length : from + 1 + random.below(3);
    const format = random.pick(FORMATS);
    for (const atom of atoms.slice(from, to)) atom.format = { ...atom.format, ...fitting(atom, format) };
  }
  if (kind === 6) {
    // Two references to one material with a formula between them.
    const at = random.below(atoms.length + 1);
    const [first, second] = [...WORDS].sort(() => random.below(3) - 1);
    atoms.splice(at, 0, ...[
      { text: `${first} `, format: { reference: { ...REFERENCES[0]!, id: `${REFERENCES[0]!.id}#m1` } }, word: true },
      { tex: "k^2", id: "m_between", format: {}, word: true },
      { text: ` ${second}`, format: { reference: { ...REFERENCES[0]!, id: `${REFERENCES[0]!.id}#m2` } }, word: true },
    ] satisfies Atom[]);
  }
  for (const atom of atoms) atom.repeated = atoms.some((other) => other !== atom && nameOf(other) === nameOf(atom));
  return atoms;
}

/** What of a format the atom can have: a formula has no reference, no spacing and no bold. */
function fitting(atom: Atom, { reference, letterSpacingPx, marks, ...format }: Format): Format {
  return atom.tex !== undefined ? format
    : { ...format, ...(reference ? { reference } : {}), ...(letterSpacingPx ? { letterSpacingPx } : {}), ...(marks ? { marks } : {}) };
}
const nameOf = ({ text, tex }: Atom) => tex === undefined ? text! : `$${tex}$`;
const textOf = (atoms: readonly Atom[]) => atoms.map(nameOf).join("");

/** `removesFormatted`: nothing that was formatted stays. */
function edit(random: Random, atoms: Atom[], removesFormatted: boolean): { written: WrittenAtom[]; moves: boolean; copies: boolean } {
  let written = atoms.map((atom): WrittenAtom => ({ atom, stayed: true, moved: false }));
  let moves = false;
  let copies = false;
  const makeNew = () => Array.from({ length: 1 + random.below(2) }, (): WrittenAtom[] => [
    { atom: random.chance(0.15) ? { tex: "z", id: "m_new", format: {}, word: true } : { text: random.pick(NEW_WORDS), format: {}, word: true }, stayed: false, moved: false },
    ...(random.chance(0.7) ? [{ atom: { text: random.pick(JOINTS), format: {}, word: false }, stayed: false, moved: false }] : []),
  ]).flat();
  const replace = (from: number, to: number, by: WrittenAtom[]) => { written = [...written.slice(0, from), ...by, ...written.slice(to)]; };
  for (let count = 1 + random.below(3); count > 0; count -= 1) {
    const from = random.below(written.length + 1);
    const to = Math.min(written.length, from + 1 + random.below(3));
    switch (random.below(7)) {
      case 6: {
        const mended = written[from];
        if (!mended?.stayed || mended.atom.text === undefined || [...mended.atom.text].length < 3) break;
        const letters = [...mended.atom.text];
        letters[1 + random.below(letters.length - 2)] = "直";
        replace(from, from + 1, [{ atom: { ...mended.atom, text: letters.join("") }, stayed: false, moved: false, mends: mended.atom }]);
        break;
      }
      case 0: replace(from, to, []); break;
      case 1: replace(from, to, makeNew()); break;
      case 2: replace(from, from, makeNew()); break;
      case 3: {
        replace(0, random.below(Math.ceil(written.length / 2) + 1), makeNew());
        replace(written.length - random.below(Math.ceil(written.length / 2) + 1), written.length, makeNew());
        break;
      }
      case 4: {
        const part = written.slice(from, to).map((item) => ({ ...item, moved: true }));
        replace(from, to, []);
        const at = random.below(written.length + 1);
        replace(at, at, part);
        moves = true;
        break;
      }
      default: {
        if (!random.chance(0.4)) break;
        replace(from, from, [{ atom: { ...random.pick(atoms), id: "m_copy", format: {} }, stayed: false, moved: false }]);
        copies = true;
      }
    }
  }
  if (removesFormatted) {
    written = written.flatMap((item) => Object.keys((item.mends ?? item.atom).format).length === 0 ? [item] : random.chance(0.5) ? makeNew() : []);
  }
  // `$x$$y$` is not two formulas in text.
  written = written.flatMap((item, index) => item.atom.tex !== undefined && written[index - 1]?.atom.tex !== undefined
    ? [{ atom: { text: random.pick(JOINTS), format: {}, word: false }, stayed: false, moved: false }, item] : [item]);
  return { written, moves, copies };
}

export function makeRandomRewrite(seed: number): RandomRewrite {
  const random = createRandom(seed);
  const atoms = makeParagraph(random);
  const isAsBefore = (items: WrittenAtom[]) => isDeepStrictEqual(items.map(({ atom }) => nameOf(atom)), atoms.map(nameOf));
  const onlyStates = random.chance(0.1);
  const { written, moves, copies } = onlyStates ? { written: atoms.map((atom): WrittenAtom => ({ atom, stayed: true, moved: false })), moves: false, copies: false } : edit(random, atoms, seed % 5 === 4);
  // Something is always written, and changes the text or what is stated of it.
  if (written.length === 0 || (!onlyStates && isAsBefore(written))) written.push({ atom: { text: "空", format: {}, word: true }, stayed: false, moved: false });
  if (onlyStates || random.chance(0.4)) {
    const known = atoms.map(({ format }) => format).filter((format) => Object.keys(format).length > 0);
    for (const item of written) {
      if (!random.chance(0.3)) continue;
      const stated = fitting(item.atom, known.length > 0 && random.chance(0.5) ? random.pick(known) : random.pick(FORMATS));
      item.stated = random.chance(0.6) ? stated : Object.fromEntries(Object.keys(stated).map((field) => [field, field === "marks" ? [] : null]));
    }
  }
  const spans = spansOf(atoms);
  const nodeOf = ({ text, tex, id }: Atom, format: object) => (tex === undefined ? { type: "text", text, ...format } : { type: "mathInline", id, tex, display: "inline", ...format }) as InlineNode;
  const runOf = ({ atom, stated }: WrittenAtom) => atom.tex !== undefined ? { type: "math", tex: atom.tex, ...stated } : stated ? { type: "text", text: atom.text, ...stated } : atom.text!;
  const makeWhole = (formatOfItem: (item: WrittenAtom) => Format) => mergeText(written.map((item, index) => (
    nodeOf(item.atom.tex !== undefined && !item.stayed ? { ...item.atom, id: `m_${index}_new` } : item.atom, formatOfItem(item))
  )));
  const keptFormat = ({ atom, stayed, mends }: WrittenAtom) => stayed ? atom.format : mends?.format ?? {};
  const { added, relocated } = relocate(random, written, spans, keptFormat);

  // The old words between two that stayed, and what is written there. A single character that stayed divides nothing.
  const stretches: { old: Atom[]; now: WrittenAtom[] }[] = [];
  let [old, now] = [0, 0];
  for (const item of [...written.filter((other) => other.stayed && !other.moved && isWord(other.atom)), undefined]) {
    const end = item ? { old: atoms.indexOf(item.atom), now: written.indexOf(item) } : { old: atoms.length, now: written.length };
    stretches.push({ old: atoms.slice(old, end.old), now: written.slice(now, end.now) });
    [old, now] = [end.old + 1, end.now + 1];
  }
  const isEven = (items: Atom[]) => items.every(({ format }) => isDeepStrictEqual(format, items[0]!.format));
  const stays = (atom: Atom) => isWord(atom) && written.some((item) => item.stayed && !item.moved && item.atom === atom);
  const isKept = (span: Span) => [...span.atoms].some((atom) => stays(atom) && saysItOf(span.atoms, atom));
  const isFormatted = ({ format }: Atom) => Object.keys(format).length > 0;
  const canSay = (items: WrittenAtom[], span: Span) => items.some(({ atom, stayed }) => (!stayed || saysItOf(span.atoms, atom)) && (!FIELDS_OF_TEXT.has(span.field) || atom.text !== undefined));
  const isLeft = (span: Span) => isKept(span) || stretches.some(({ old, now }) => old.some((atom) => span.atoms.has(atom)) && canSay(now, span));
  // Two that read alike and are not presented alike, or old text that is written anew as well: which is which cannot be told.
  const isInNewText = (atom: Atom) => written.some((item) => !item.stayed && !item.mends && [...nameOf(item.atom)].some((character) => nameOf(atom).includes(character)));
  // Two words in letters, side by side, are another word.
  const areOneWord = (item: WrittenAtom, index: number) => /^\w/.test(nameOf(item.atom)) && /\w$/.test(index > 0 ? nameOf(written[index - 1]!.atom) : "");
  const isClear = !moves && !copies && !atoms.some(isInNewText) && !written.some(areOneWord) && atoms.every((atom) => (
    !(atom.repeated && (atom.word || isWord(atom))) && atoms.every((other) => !nameOf(other).includes(nameOf(atom)) || isDeepStrictEqual(other.format, atom.format))
  ));
  const lengthOf = (items: readonly Atom[]) => items.reduce((length, atom) => length + (atom.tex === undefined ? [...atom.text!].length : 1), 0);
  const ends = atoms.flatMap((_, index) => index === 0 || spans.some(({ atoms: held }) => held.has(atoms[index - 1]!) && held.has(atoms[index]!)) ? [] : [lengthOf(atoms.slice(0, index))]);
  const hasReference = atoms.some(({ format }) => format.reference);
  const isFree = !hasReference && !moves && !copies && !atoms.some(isInNewText);
  return {
    seed,
    before: mergeText(atoms.map((atom) => nodeOf(atom, atom.format))),
    written,
    text: written.map(({ atom }) => nameOf(atom)).join(""),
    range: rangeOf(atoms, written),
    runs: written.map(runOf),
    statesNothing: written.every(({ stated }) => !stated),
    sameText: isAsBefore(written),
    keepsOrder: !moves && !copies && !written.some((item) => !item.stayed && atoms.some((atom) => nameOf(atom) === nameOf(item.atom))),
    whole: makeWhole(keptFormat),
    ...(added ? { added: makeWhole((item) => added.get(item)!) } : {}),
    ...(relocated ? { relocated: makeWhole((item) => relocated.get(item)!) } : {}),
    hasToPass: {
      text: isFree || ((isEven(atoms) || (isClear && stretches.every(({ old }) => isEven(old)))) && spans.every(isLeft)),
      // What is new in the place of formatted text is plain in `whole`, unless it is the old word mended.
      whole: isFree || (isClear && spans.every(isKept) && stretches.every(({ old, now }) => !old.some(isFormatted) || now.every((item) => item.stayed))),
      plain: !atoms.some(isFormatted) || (isFree && !written.some((item) => [item.stayed ? item.atom : undefined, item.mends].some((atom) => atom && isFormatted(atom)))),
      reformat: !hasReference && !isAsBefore(written),
    },
    cuts: { ...(ends.length > 0 ? { before: random.pick(ends) } : {}), after: lengthOf(written.slice(0, random.below(written.length + 1)).map(({ atom }) => atom)) },
    spans,
    order: new Map(atoms.map((atom, index) => [atom, index])),
  };
}

/** The fields a formula cannot have. */
const FIELDS_OF_TEXT = new Set(["reference", "letterSpacingPx", "marks"]);
/** More than kana and punctuation, which most sentences have. */
const saysMore = (atom: Atom) => /[^\p{Script=Hiragana}\p{P}\s]/u.test(nameOf(atom));
/** The particle or the full stop behind a word that went is not what was formatted. */
const saysItOf = (atoms: Set<Atom>, atom: Atom) => saysMore(atom) || ![...atoms].some(saysMore);
const isWord = (atom: Atom) => [...nameOf(atom)].length > 1;
/** One character may be in another text by chance. */
const saysLittle = (atom: Atom) => atom.tex === undefined && [...atom.text!.replace(/\p{Script=Hiragana}/gu, "").trim()].length < 2;

/** What `nodes` or a format says, by name and the marks one by one; of a reference only where it leads. */
function aspectsOf(format: object): Map<string, { field: string; value: string }> {
  return new Map(Object.entries(format).flatMap(([field, value]): [string, { field: string; value: string }][] => {
    if (["type", "text", "id", "tex", "display", "semanticRole"].includes(field) || value === undefined || value === null) return [];
    if (field === "marks") return (value as string[]).map((mark) => [mark, { field, value: mark }]);
    return [[field, { field, value: field === "reference" ? referenceTargetId((value as DocumentReference).id) : JSON.stringify(value) }]];
  }));
}

function spansOf(atoms: Atom[]): Span[] {
  const spans: Span[] = [];
  let open = new Map<string, Span>();
  for (const atom of atoms) {
    open = new Map([...aspectsOf(atom.format)].map(([aspect, { field, value }]) => {
      const last = open.get(aspect);
      const span = last?.value === value ? last : { aspect, field, value, atoms: new Set<Atom>() };
      if (span !== last) spans.push(span);
      span.atoms.add(atom);
      return [aspect, span];
    }));
  }
  return spans;
}

/** The format of each written word when one more has what a span has, and when that span has it no more. */
function relocate(random: Random, written: WrittenAtom[], spans: Span[], formatOfItem: (item: WrittenAtom) => Format) {
  const inPlace = spans.filter((span) => written.some((item) => item.stayed && span.atoms.has(item.atom)));
  const references = inPlace.filter(({ field }) => field === "reference");
  if (inPlace.length === 0) return {};
  const span = random.pick(references.length > 0 && random.chance(0.8) ? references : inPlace);
  const value = [...span.atoms][0]!.format[span.field as keyof Format];
  const others = written.filter((item) => item.atom.text !== undefined && !span.atoms.has(item.atom) && !(item.mends && span.atoms.has(item.mends)) && !(span.field in formatOfItem(item)));
  if (others.length === 0) return {};
  const other = random.pick(others);
  const added = new Map(written.map((item) => [item, item === other ? { ...formatOfItem(item), [span.field]: value } as Format : formatOfItem(item)]));
  const relocated = new Map([...added].map(([item, format]) => {
    if (item === other || !span.atoms.has(item.mends ?? item.atom)) return [item, format];
    const rest = { ...format };
    delete rest[span.field as keyof Format];
    return [item, rest];
  }));
  return { added, relocated };
}

function rangeOf(atoms: Atom[], written: WrittenAtom[]): RandomRewrite["range"] {
  const least = Math.min(atoms.length, written.length);
  let start = 0;
  while (start < least && written[start]!.atom === atoms[start]) start += 1;
  let end = 0;
  while (end < least - start && written[written.length - 1 - end]!.atom === atoms[atoms.length - 1 - end]) end += 1;
  const from = textOf(atoms.slice(0, start)).length;
  const quote = textOf(atoms.slice(start, atoms.length - end));
  return { from, to: from + quote.length, quote, replacement: textOf(written.slice(start, written.length - end).map(({ atom }) => atom)) };
}

function mergeText(nodes: InlineNode[]): InlineNode[] {
  return nodes.reduce<InlineNode[]>((merged, node) => {
    const last = merged[merged.length - 1];
    if (last?.type === "text" && node.type === "text" && isDeepStrictEqual({ ...last, text: "" }, { ...node, text: "" })) last.text += node.text;
    else merged.push({ ...node });
    return merged;
  }, []);
}

/**
 * How the new text was written: as `text` or as `runs` over the old text, or as a paragraph that states all it has in
 * place of the old one, `restated` under its id and `replaced` under another.
 */
export type RewriteWriter = "text" | "runs" | "restated" | "replaced";

const charactersOf = (nodes: readonly InlineNode[]) => nodes.flatMap((node): { key: string; node: InlineNode }[] => (
  node.type === "mathInline" ? [{ key: `$${node.tex}$`, node }] : [...node.text].map((key) => ({ key, node }))
));

/** `nodes` as two paragraphs, cut behind as many characters as `at`. */
export function cutInTwo(nodes: readonly InlineNode[], at: number): [InlineNode[], InlineNode[]] {
  const characters = charactersOf(nodes).map(({ key, node }): InlineNode => node.type === "text" ? { ...node, text: key } : node);
  return [mergeText(characters.slice(0, at)), mergeText(characters.slice(at))];
}

/** Whether a tool said of text that its formatting went with it. Of `marks`, `aspect` is the one that went. */
export type IsTold = (text: string, aspect: string) => boolean;

export const isToldIn = (gone: readonly { text: string; fields: readonly string[] }[]): IsTold => (text, aspect) => (
  gone.some((part) => part.fields.includes(aspect) && (part.text.includes(text) || text.includes(part.text)))
);

/**
 * What is wrong with `after`, the runs that an accepted rewrite left. Formatting may go when that `isTold`: that of a
 * word that went elsewhere, or is gone, and with `mayReformat` that of any word.
 */
export function findLosses(
  rewrite: RandomRewrite, after: readonly InlineNode[], writer: RewriteWriter, isTold: IsTold = () => false, mayReformat = false,
): string[] {
  const characters = charactersOf(after);
  const text = characters.map(({ key }) => key).join("");
  if (text !== rewrite.text) return [`text: ${text}`];
  const names = rewrite.written.map(({ atom }) => nameOf(atom));
  const overText = writer === "text" || writer === "runs";
  const old = [...rewrite.order.keys()];
  const losses = new Set<string>();
  let at = 0;
  const items = rewrite.written.map((item) => {
    const start = at;
    at += item.atom.tex === undefined ? [...item.atom.text!].length : 1;
    return { ...item, start, end: at, now: characters.slice(start, at).map(({ node }) => aspectsOf(node)) };
  });
  // Which one of several a word is, or a word of kana, only its writer knows when one went elsewhere or was written anew.
  const isOneOfMany = (atom: Atom) => atom.repeated || names.filter((name) => name.trim() === nameOf(atom).trim()).length > 1;
  const isKnown = (atom: Atom) => rewrite.keepsOrder || !(isOneOfMany(atom) || /^\p{Script=Hiragana}+$/u.test(nameOf(atom)));

  // Nor can it be told from the same text that was formatted otherwise and went, or the other way round.
  const isLikeAnother = (atom: Atom, aspect: string) => old.some((other) => {
    const [name, beside] = [nameOf(atom).trim(), nameOf(other).trim()];
    return other !== atom && (beside.includes(name) || name.includes(beside)) && aspectsOf(other.format).get(aspect)?.value !== aspectsOf(atom.format).get(aspect)?.value;
  });

  // Beside another word in letters it is a part of a new word, and when words went elsewhere one that stood beside
  // another may have been a part of one.
  const isPartOfAnother = ({ atom, start, end }: typeof items[number]) => {
    const index = old.indexOf(atom);
    const [beside, was] = [[characters[start - 1]?.key, characters[end]?.key], [old[index - 1]?.text?.at(-1), old[index + 1]?.text?.at(0)]];
    return (/^\w/.test(nameOf(atom).trim()) && [...beside, ...was].some((key) => key && /^\w$/.test(key)))
      || (!rewrite.keepsOrder && was.some((key) => key && /[^\p{Script=Hiragana}\p{P}\s]/u.test(key)));
  };

  for (const item of items) {
    const { atom, stayed, stated, now } = item;
    if (!stayed || !atom.word || !isKnown(atom) || isPartOfAnother(item)) continue;
    // In another paragraph, one letter or a word of kana does not make it the same text.
    if ((writer === "replaced" || (writer === "restated" && !rewrite.keepsOrder)) && (atom.tex ?? atom.text!.replace(/\p{Script=Hiragana}/gu, "")).length < 2) continue;
    const was = aspectsOf(atom.format);
    for (const is of now) {
      for (const aspect of new Set([...was.keys(), ...is.keys()])) {
        const [before, held] = [was.get(aspect), is.get(aspect)];
        if (isLikeAnother(atom, aspect)) continue;
        const { field } = (before ?? held)!;
        const isRight = overText
          ? before?.value === held?.value || (writer === "runs" && stated?.[field] !== undefined)
          : !before || held !== undefined;
        // What is written where other text was may be formatted as that was.
        const mayGo = field !== "reference" && (item.moved || !rewrite.keepsOrder || isOneOfMany(atom) || mayReformat || saysLittle(atom))
          && (before ? isTold(nameOf(atom), field === "marks" ? `marks ${before.value}` : field) : !rewrite.keepsOrder);
        if (!isRight && !mayGo) losses.add(`${nameOf(atom)}: ${aspect} ${before?.value} → ${held?.value}`);
      }
    }
  }

  // All that was formatted has something in its place: a word of it, or what is written between the words that stayed
  // around it. What has its formatting elsewhere is in no one's place, unless the text does not tell who moved.
  for (const { aspect, field, value, atoms } of rewrite.spans) {
    const held = [...atoms];
    if (!held.every((atom) => isKnown(atom) && !isLikeAnother(atom, aspect)) || items.some(({ atom, stayed, moved }) => stayed && !moved && atoms.has(atom))) continue;
    // What is left of a longer one that reads like it may be what is left of it.
    const longer = rewrite.spans.filter((other) => other.aspect === aspect && other.value === value && textOf([...other.atoms]).length > textOf(held).length);
    if (longer.some((other) => [textOf(held), ...held.filter(isWord).map(nameOf)].some((name) => textOf([...other.atoms]).includes(name.trim())))) continue;
    const isInPlace = (item: typeof items[number]) => item.stayed && !item.moved && isWord(item.atom) && !isPartOfAnother(item);
    // Of two that read alike, either may be the one that bounds the place.
    const bounds = (item: typeof items[number]) => isInPlace(item) && !isOneOfMany(item.atom);
    const order = rewrite.order;
    const before = items.findLastIndex((item) => bounds(item) && order.get(item.atom)! < order.get(held[0]!)!);
    const behind = items.findIndex((item) => bounds(item) && order.get(item.atom)! > order.get(held[0]!)!);
    const place = items.slice(before + 1, behind === -1 ? items.length : behind).filter((item) => !isInPlace(item) || !isKnown(item.atom));
    // What stood there and is written anew elsewhere may be what the text is to be read by.
    const around = old.slice(before === -1 ? 0 : order.get(items[before]!.atom)! + 1, behind === -1 ? old.length : order.get(items[behind]!.atom)!);
    if (!rewrite.keepsOrder && items.some((item) => (!item.stayed || item.moved) && !place.includes(item) && around.some((atom) => isWord(atom) && nameOf(atom) === nameOf(item.atom)))) continue;
    const isSaid = place.some(({ now, stated }) => now.some((is) => is.get(aspect)?.value === value || (!overText && is.has(aspect))) || (writer === "runs" && stated?.[field] !== undefined));
    const hasMoved = !rewrite.keepsOrder && items.some(({ atom, mends, now, stated }) => held.some((other) => other === mends || nameOf(other) === nameOf(atom)) && (
      now.every((is) => is.get(aspect)?.value === value) || (writer === "runs" && stated?.[field] !== undefined)
    ));
    const mayGo = field !== "reference" && isTold(textOf(held), field === "marks" ? `marks ${value}` : field);
    if (!isSaid && !hasMoved && !mayGo) losses.add(`${textOf(held)}: nothing is left of ${aspect} ${value}`);
  }
  return [...losses];
}

/** Reads what a tool's answer says of formatting that went: 「太字・文字色の「鉄則」」, or 「「鉄則」 (bold, color)」. */
function isToldInAnswer(message: string): IsTold {
  const names = new Map(["bold", "underlineStyle", "letterSpacingPx", "color", "fontSize"].map((name) => [tv(`tools.formatNames.${name}`), name === "bold" ? "marks bold" : name]));
  const told = [
    ...[...message.matchAll(/([\p{L}・]+)の「([^」]*)」/gu)].map(([, formats, text]) => ({ text, formats: formats!.split("・") })),
    ...[...message.matchAll(/「([^」]*)」 \(([^)]*)\)/gu)].map(([, text, formats]) => ({ text, formats: formats!.split(", ") })),
  ].map(({ text, formats }) => ({ text: text!.replace(/…$/, ""), fields: formats.map((name) => names.get(name) ?? name) }));
  // Of many texts, the answer names the first ones.
  return (text, aspect) => isToldIn(told)(text, aspect) || /[、,] ?…/.test(message);
}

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

const PROPERTIES = Object.keys(BLOCKS_WITH_RUNS) as (keyof typeof BLOCKS_WITH_RUNS)[];

/** The runs that the example of `property` has `nodes` in. */
function runsOf(property: keyof typeof BLOCKS_WITH_RUNS, block: Block | undefined): readonly InlineNode[] {
  if (!block) return [];
  if (property === "ListItemNode.children") return (block.type === "list" && block.items[1]?.children) || [];
  if (property === "BoxBlockNode.title") return (block.type === "boxBlock" && block.title) || [];
  if (property === "BoxBlockNode.subtitle") return (block.type === "boxBlock" && block.subtitle) || [];
  return "children" in block ? block.children as InlineNode[] : [];
}

const publicRuns = (nodes: readonly InlineNode[]) => nodes.map((node) => node.type === "mathInline" ? { ...node, type: "math" } : node);
/** The ids of formulas are of the material, and it holds each rewrite's. */
const withOwnIds = (id: string, nodes: readonly InlineNode[]) => nodes.map((node) => node.type === "mathInline" ? { ...node, id: `${id}_${node.id}` } : node);
const withoutFormat = (nodes: readonly InlineNode[]) => mergeText(charactersOf(nodes).map(({ key, node }): InlineNode => (
  node.type === "mathInline" ? { type: "mathInline", id: node.id, tex: node.tex, display: "inline" } : { type: "text", text: key }
)));

function checkWith(
  rewrite: RandomRewrite,
  read: (document: SigmaDocument) => readonly InlineNode[],
  { writer, passes, expected, mayReformat }: { writer: RewriteWriter | "elsewhere"; passes: boolean; expected?: InlineNode[]; mayReformat?: boolean },
): ToolRewrite<unknown>["check"] {
  return ({ ok, message }, before, after) => {
    if (!ok) {
      if (rewrite.sameText && isDeepStrictEqual(before, after) && /変わるところがありません/.test(message)) return [];
      return [
        ...(passes ? [`stopped: ${message}`] : []),
        ...(/「.+」/u.test(message) && /教材は変えていません|The material was not changed/u.test(message) ? [] : [`does not say what it would lose: ${message}`]),
        ...(isDeepStrictEqual(before, after) ? [] : ["changed the material"]),
      ];
    }
    const now = read(after);
    const present = (nodes: readonly InlineNode[]) => charactersOf(nodes).map(({ key, node }) => ({ key, ...Object.fromEntries(aspectsOf(node)) }));
    return [
      ...(writer === "elsewhere" ? [] : findLosses(rewrite, now, writer, isToldInAnswer(message), mayReformat)),
      ...(expected && !isDeepStrictEqual(present(now), present(expected)) ? [`wrote ${JSON.stringify(now)}`] : []),
    ];
  };
}

/**
 * `rewrite` through every tool that can write it over the body: as text, as runs, and as a whole that keeps all, states
 * nothing, or has the formatting elsewhere. A whole block is written with the text in each property that holds runs.
 */
export function writeWithEveryTool(rewrite: RandomRewrite): ToolRewrite<Block>[] {
  const { range, text, runs, whole, added, relocated, hasToPass, seed, sameText } = rewrite;
  const plain = withoutFormat(whole);
  const id = (name: string) => `r${seed}_${name}`;

  const overText = (name: string, writer: RewriteWriter, passes: boolean, write: (blockId: string) => Pick<ToolRewrite<Block>, "tool" | "draftTool">): ToolRewrite<Block> => {
    const property = seed % 2 === 0 ? "ParagraphNode.children" : "HeadingNode.children";
    const holder = BLOCKS_WITH_RUNS[property](id(name), withOwnIds(id(name), rewrite.before));
    return {
      name: `${seed} ${name}`, holder, ...write(holder.id),
      check: checkWith(rewrite, ({ content }) => runsOf(property, content.find((block) => block.id === holder.id)), { writer, passes }),
    };
  };
  const update = (content: object) => (blockId: string) => ({
    tool: { name: "edit_text", args: { edit: { action: "update", blockId, ...content } } },
    draftTool: { name: "draft_update_rich_content", args: { targetId: blockId, ...content } },
  });
  const structure = (name: string, nodes: InlineNode[], passes: boolean, at: number): ToolRewrite<Block> => {
    const property = PROPERTIES[(seed + at) % PROPERTIES.length]!;
    const make = (held: InlineNode[]) => BLOCKS_WITH_RUNS[property](id(name), withOwnIds(id(name), held));
    const block = make(nodes);
    return {
      name: `${seed} ${name} ${property}`, holder: make(rewrite.before),
      tool: { name: "edit_text", args: { edit: { action: "replace_structure", blockId: block.id, block } } },
      draftTool: { name: "draft_replace_block", args: { targetId: block.id, block } },
      check: checkWith(rewrite, ({ content }) => runsOf(property, content.find((other) => other.id === block.id)), { writer: "restated", passes: passes || hasToPass.reformat, expected: nodes, mayReformat: !sameText }),
    };
  };
  const solution = (name: string, written: unknown[], expected: InlineNode[], passes: boolean): ToolRewrite<Block> => {
    const targetId = id(name);
    return {
      name: `${seed} ${name}`,
      holder: {
        type: "problem", id: targetId, tags: [], lead: [], prompt: [{ type: "paragraph", id: `${targetId}_q`, children: [{ type: "text", text: "問" }] }],
        solution: [{ type: "paragraph", id: `${targetId}_p`, children: withOwnIds(targetId, rewrite.before) }], hints: [],
      } as Block,
      tool: { name: "edit_problem", args: { edit: { action: "update", targetId, solution: written } } },
      draftTool: { name: "draft_update_problem_content", args: { targetId, solution: written } },
      check: checkWith(rewrite, ({ content }) => {
        const problem = content.find((block) => block.id === targetId);
        return runsOf("ParagraphNode.children", problem?.type === "problem" ? problem.solution[0] as Block : undefined);
      }, { writer: "replaced", passes, expected }),
    };
  };
  const solutionOf = (nodes: InlineNode[]) => [{ type: "paragraph", runs: publicRuns(nodes) }];
  const inserted = (): ToolRewrite<Block> => {
    const targetId = id("insert");
    const blocks = solutionOf(rewrite.before);
    return {
      name: `${seed} insert`, holder: BLOCKS_WITH_RUNS["ParagraphNode.children"](targetId, withOwnIds(targetId, rewrite.before)),
      tool: { name: "insert_content", args: { targetId, content: { format: "blocks", blocks } } },
      draftTool: { name: "draft_insert_body_content", args: { targetId, blocks } },
      check: checkWith(rewrite, ({ content }) => runsOf("ParagraphNode.children", content[content.findIndex((block) => block.id === targetId) + 1]), { writer: "elsewhere", passes: true, expected: rewrite.before }),
    };
  };

  return [
    // A tool that is asked to change nothing says so, and is no rewrite.
    ...(sameText ? [] : [
      overText("patch", "text", hasToPass.text, (blockId) => {
        const { replacement, ...target } = range;
        return {
          tool: { name: "edit_text", args: { edit: { action: "patch", operations: [{ op: "replace_text", target: { type: "range", blockId, ...target }, replacement }] } } },
          draftTool: { name: "draft_replace_inline_text", args: { targetId: blockId, ...target, replacement } },
        };
      }),
      overText("text", "text", hasToPass.text, update({ text })),
      structure("whole_structure", whole, hasToPass.whole, 0),
      solution("solution", [text], plain, hasToPass.plain),
      solution("whole_solution", solutionOf(whole), whole, hasToPass.whole),
      structure("structure", plain, hasToPass.plain, 1),
    ]),
    ...(sameText && rewrite.statesNothing ? [] : [overText("runs", "runs", hasToPass.text && rewrite.statesNothing, update({ runs }))]),
    ...(added ? [structure("added_structure", added, hasToPass.whole, 2), solution("added_solution", solutionOf(added), added, hasToPass.whole)] : []),
    ...(relocated ? [structure("relocated_structure", relocated, false, 3), solution("relocated_solution", solutionOf(relocated), relocated, false)] : []),
    inserted(),
  ];
}

/** `rewrite` as text over the text of a figure and of a table's cell, and as a table that is made anew. */
export function writeWithFigureTools(rewrite: RandomRewrite): ToolRewrite<OverlayShape>[] {
  if (rewrite.sameText) return [];
  const make = (name: string, make: (id: string, nodes: InlineNode[]) => OverlayShape, tool: string, args: object, writer: RewriteWriter, passes: boolean): ToolRewrite<OverlayShape> => {
    const shapeId = `r${rewrite.seed}_${name}`;
    const call = { name: tool, args: { shapeId, ...args } };
    const holder = make(shapeId, withOwnIds(shapeId, rewrite.before));
    // The store keeps no references in a text or a callout, so there is none to lose there.
    const isHeld = (problem: string) => holder.type === "tableShape" || !/reference catalog_/.test(problem);
    const check = checkWith(rewrite, ({ pageLayout }) => {
      const shape = normalizeOverlaySnapshot(pageLayout?.overlay?.overlaySnapshot).shapes.find((other) => other.id === shapeId);
      const held = shape?.type === "tableShape" ? shape.props.table.cells[0]?.content : shape?.type === "text" || shape?.type === "callout" ? shape.props.blocks : undefined;
      return held?.[0] && "children" in held[0] ? held[0].children as InlineNode[] : [];
    }, { writer, passes });
    return { name: `${rewrite.seed} ${name}`, holder, tool: call, draftTool: call, check: (...result) => check(...result).filter(isHeld) };
  };
  const { text, hasToPass } = rewrite;
  return [
    make("shape", (id, nodes) => textShape("text", id, nodes), "update_shape", { text }, "text", hasToPass.text),
    make("callout", (id, nodes) => textShape("callout", id, nodes), "update_shape", { text }, "text", hasToPass.text),
    make("cell", SHAPES_WITH_RUNS["SigmaTableCellParagraph.children"], "update_table", { cellPatches: [{ row: 0, col: 0, content: { text } }] }, "text", hasToPass.text),
    make("table", SHAPES_WITH_RUNS["SigmaTableCellParagraph.children"], "update_table", { cells: [[{ text }, { text: "隣" }]] }, "replaced", hasToPass.plain),
  ];
}
