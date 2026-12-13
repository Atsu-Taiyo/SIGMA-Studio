import { isDeepStrictEqual } from "node:util";
import type { DocumentReference, InlineNode, SigmaDocument, TextInlineNode } from "@/features/document";
import { referenceTargetId } from "@/lib/document-reference";

/**
 * Rewrites of a formatted paragraph, made word by word, so it is known of every word of the new text whether it is
 * one that stayed. What a tool makes of the text alone is judged by that: a word that stayed has the references and
 * the formatting it had, or the tool says what it cannot keep and changes nothing.
 */

type Block = SigmaDocument["content"][number];
type Format = Partial<Omit<TextInlineNode, "type" | "text">>;
interface Atom { text?: string; tex?: string; id?: string; format: Format; word: boolean; repeated?: boolean }
interface WrittenAtom { atom: Atom; stayed: boolean; moved: boolean; stated?: Record<string, unknown> }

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
  /** Nothing went elsewhere, and nothing that is in the old text was written anew. */
  keepsOrder: boolean;
  /** The new text with everything a word that stayed had, as a writer states it who keeps it all. */
  whole: InlineNode[];
  /**
   * The text over the old one, and `whole`, have to go through: the rewrite changes evenly formatted text only, loses no
   * reference and can be read in one way. `plain`: there is nothing to lose.
   */
  hasToPass: { text: boolean; whole: boolean; plain: boolean };
}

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
  const kind = random.below(6);
  for (let span = kind === 0 ? 0 : kind === 1 ? 1 : 1 + random.below(3); span > 0; span -= 1) {
    const from = kind === 1 ? 0 : random.below(atoms.length);
    const to = kind === 1 ? atoms.length : from + 1 + random.below(3);
    const format = random.pick(FORMATS);
    for (const atom of atoms.slice(from, to)) atom.format = { ...atom.format, ...fitting(atom, format) };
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

function edit(random: Random, atoms: Atom[]): { written: WrittenAtom[]; moves: boolean; copies: boolean } {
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
    switch (random.below(6)) {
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
  // `$x$$y$` is not two formulas in text.
  written = written.flatMap((item, index) => item.atom.tex !== undefined && written[index - 1]?.atom.tex !== undefined
    ? [{ atom: { text: random.pick(JOINTS), format: {}, word: false }, stayed: false, moved: false }, item] : [item]);
  return { written, moves, copies };
}

export function makeRandomRewrite(seed: number): RandomRewrite {
  const random = createRandom(seed);
  const atoms = makeParagraph(random);
  const { written, moves, copies } = edit(random, atoms);
  // Something is always written, and changes the text.
  if (isDeepStrictEqual(written.map(({ atom }) => nameOf(atom)), atoms.map(nameOf)) || written.length === 0) written.push({ atom: { text: "空", format: {}, word: true }, stayed: false, moved: false });
  if (random.chance(0.3)) {
    for (const item of written) {
      if (!random.chance(0.3)) continue;
      const stated = fitting(item.atom, random.pick(FORMATS));
      item.stated = random.chance(0.5) ? stated : Object.fromEntries(Object.keys(stated).map((field) => [field, field === "marks" ? [] : null]));
    }
  }
  const nodeOf = ({ text, tex, id }: Atom, format: object) => (tex === undefined ? { type: "text", text, ...format } : { type: "mathInline", id, tex, display: "inline", ...format }) as InlineNode;
  const runOf = ({ atom, stated }: WrittenAtom) => atom.tex !== undefined ? { type: "math", tex: atom.tex, ...stated } : stated ? { type: "text", text: atom.text, ...stated } : atom.text!;
  const stayed = new Set(written.filter((item) => item.stayed).map(({ atom }) => atom));
  // The stretches of old text that are written anew. A single character that stayed does not divide them.
  const gone: Atom[][] = [[]];
  for (const atom of atoms) {
    if (stayed.has(atom) && [...nameOf(atom)].length > 1) gone.push([]);
    else gone[gone.length - 1]!.push(atom);
  }
  const isEven = (items: Atom[]) => items.every(({ format }) => isDeepStrictEqual(format, items[0]!.format));
  const groups = groupsOf(atoms.map(({ format }) => format));
  const losesReference = groups.some(({ from, to }) => !atoms.slice(from, to).some((atom) => stayed.has(atom)));
  // Two that read alike and are not presented alike, or old text that is written anew as well: which is which cannot be told.
  const isInNewText = (atom: Atom) => written.some((item) => !item.stayed && [...nameOf(item.atom)].some((character) => nameOf(atom).includes(character)));
  const isClear = !losesReference && new Set(groups.map(({ target }) => target)).size === groups.length && !moves && !copies && !atoms.some(isInNewText) && atoms.every((atom) => (
    (!atom.word || !atom.repeated) && atoms.every((other) => !nameOf(other).includes(nameOf(atom)) || isDeepStrictEqual(other.format, atom.format))
  ));
  return {
    seed,
    before: mergeText(atoms.map((atom) => nodeOf(atom, atom.format))),
    written,
    text: written.map(({ atom }) => nameOf(atom)).join(""),
    range: rangeOf(atoms, written),
    runs: written.map(runOf),
    statesNothing: written.every(({ stated }) => !stated),
    keepsOrder: !moves && !copies && !written.some((item) => !item.stayed && atoms.some((atom) => nameOf(atom) === nameOf(item.atom))),
    whole: mergeText(written.map(({ atom, stayed: isOld }, index) => nodeOf(atom.tex !== undefined && !isOld ? { ...atom, id: `m_${index}_new` } : atom, isOld ? atom.format : {}))),
    hasToPass: {
      text: !losesReference && isEven(atoms) || isClear && gone.every(isEven),
      whole: isClear,
      plain: atoms.every(({ format }) => Object.keys(format).length === 0),
    },
  };
}

function rangeOf(atoms: Atom[], written: WrittenAtom[]): RandomRewrite["range"] {
  const least = Math.min(atoms.length, written.length);
  let start = 0;
  while (start < least && written[start]!.atom === atoms[start]) start += 1;
  let end = 0;
  while (end < least - start && written[written.length - 1 - end]!.atom === atoms[atoms.length - 1 - end]) end += 1;
  const textOf = (items: Atom[]) => items.map(nameOf).join("");
  const from = textOf(atoms.slice(0, start)).length;
  const quote = textOf(atoms.slice(start, atoms.length - end));
  return { from, to: from + quote.length, quote, replacement: textOf(written.slice(start, written.length - end).map(({ atom }) => atom)) };
}

function groupsOf(formats: Format[]): { target: string; from: number; to: number }[] {
  const groups: { target: string; from: number; to: number }[] = [];
  formats.forEach(({ reference }, index) => {
    if (!reference) return;
    const target = referenceTargetId(reference.id);
    const last = groups[groups.length - 1];
    if (last?.to === index && last.target === target) last.to = index + 1;
    else groups.push({ target, from: index, to: index + 1 });
  });
  return groups;
}

function mergeText(nodes: InlineNode[]): InlineNode[] {
  return nodes.reduce<InlineNode[]>((merged, node) => {
    const last = merged[merged.length - 1];
    if (last?.type === "text" && node.type === "text" && isDeepStrictEqual({ ...last, text: "" }, { ...node, text: "" })) last.text += node.text;
    else merged.push({ ...node });
    return merged;
  }, []);
}

const formatOf = (node: InlineNode | Format): Record<string, string | undefined> => Object.fromEntries(Object.entries(node).filter(([field]) => !["type", "text", "id", "tex", "display", "semanticRole"].includes(field)).map(([field, value]) => (
  [field, field === "reference" ? referenceTargetId((value as DocumentReference).id) : JSON.stringify(value)]
)));

/**
 * How the new text was written: as `text` or as `runs` over the old text, or as a paragraph that states all it has in
 * place of the old one, `restated` under its id and `replaced` under another.
 */
export type RewriteWriter = "text" | "runs" | "restated" | "replaced";

const charactersOf = (nodes: readonly InlineNode[]) => nodes.flatMap((node): { key: string; node: InlineNode }[] => (
  node.type === "mathInline" ? [{ key: `$${node.tex}$`, node }] : [...node.text].map((key) => ({ key, node }))
));
const targetsIn = (nodes: readonly InlineNode[]) => new Set(nodes.flatMap((node) => node.type === "text" && node.reference ? [referenceTargetId(node.reference.id)] : []));

/** What is wrong with `after`, the paragraph that an accepted rewrite left. */
export function findLosses(rewrite: RandomRewrite, after: readonly InlineNode[], writer: RewriteWriter): string[] {
  const characters = charactersOf(after);
  const text = characters.map(({ key }) => key).join("");
  if (text !== rewrite.text) return [`text: ${text}`];
  const names = rewrite.written.map(({ atom }) => nameOf(atom));
  const losses = new Set<string>();
  let at = 0;
  for (const { atom, stayed, moved, stated } of rewrite.written) {
    const start = at;
    at += atom.tex === undefined ? [...atom.text!].length : 1;
    if (!stayed || !atom.word) continue;
    if (!rewrite.keepsOrder) {
      // Which one of several a word is, or a word of kana, only its writer knows when one went elsewhere or was written anew.
      const isOneOfMany = atom.repeated || names.filter((name) => name === nameOf(atom)).length > 1;
      if (isOneOfMany || /^\p{Script=Hiragana}+$/u.test(nameOf(atom))) continue;
    }
    // Beside another word in letters it is a part of a new word.
    if (/^\w/.test(nameOf(atom)) && [characters[start - 1], characters[at]].some((beside) => beside && /^\w$/.test(beside.key))) continue;
    // In another paragraph, one letter or a word of kana does not make it the same text.
    if ((writer === "replaced" || (writer === "restated" && moved)) && (atom.tex ?? atom.text!.replace(/\p{Script=Hiragana}/gu, "")).length < 2) continue;
    const was = formatOf(atom.format);
    for (const { node } of characters.slice(start, at)) {
      const is = formatOf(node);
      for (const field of new Set([...Object.keys(was), ...Object.keys(is)])) {
        const isRight = writer === "text" || writer === "runs"
          ? was[field] === is[field] || (writer === "runs" && stated?.[field] !== undefined)
          : was[field] === undefined || is[field] !== undefined || field === "reference";
        if (!isRight) losses.add(`${nameOf(atom)}: ${field} ${was[field]} → ${is[field]}`);
      }
    }
  }
  if (writer !== "runs" || rewrite.statesNothing) {
    for (const target of targetsIn(rewrite.before)) if (!targetsIn(after).has(target)) losses.add(`reference to ${target}`);
  }
  return [...losses];
}

/** A rewrite as one tool writes it, over a block of a material that is there for it alone. */
export interface ToolRewrite {
  name: string;
  block: Block;
  /** The tool as it is published, and the one behind it that makes the AI's proposals. */
  tool: { name: string; args: Record<string, unknown> };
  draftTool: { name: string; args: Record<string, unknown> };
  /** What is wrong with what the tool answered and left of the material; empty when nothing is. */
  check: (result: { ok: boolean; message: string }, before: SigmaDocument, after: SigmaDocument) => string[];
}

/** `rewrite` through every tool that can write it, as text, as runs, and as a whole that keeps all or states nothing. */
export function writeWithEveryTool(rewrite: RandomRewrite): ToolRewrite[] {
  const { range, text, runs, whole, hasToPass, seed } = rewrite;
  const plain = charactersOf(whole).map(({ key, node }): InlineNode => node.type === "mathInline" ? { type: "mathInline", id: node.id, tex: node.tex, display: "inline" } : { type: "text", text: key });
  const make = (
    name: string,
    writer: RewriteWriter,
    passes: boolean,
    expected: InlineNode[] | undefined,
    write: (block: Block & { id: string }, own: (nodes: InlineNode[]) => InlineNode[]) => Pick<ToolRewrite, "tool" | "draftTool">,
    place: "paragraph" | "solution" | "after" = "paragraph",
  ): ToolRewrite => {
    const id = `r${seed}_${name}`;
    const own = (nodes: InlineNode[]) => nodes.map((node) => node.type === "mathInline" ? { ...node, id: `${id}_${node.id}` } : node);
    const paragraph = { type: "paragraph", id: `${id}_p`, children: own(rewrite.before) } as const;
    const block = place === "solution"
      ? { type: "problem", id, tags: [], lead: [], prompt: [{ type: "paragraph", id: `${id}_q`, children: [{ type: "text", text: "問" }] }], solution: [paragraph], hints: [] } as Block
      : paragraph as Block;
    const read = ({ content }: SigmaDocument): readonly InlineNode[] => {
      const index = content.findIndex((other) => other.id === block.id);
      const found = content[place === "after" ? index + 1 : index];
      const holder = found?.type === "problem" ? found.solution[0] : found;
      return holder?.type === "paragraph" ? holder.children : [];
    };
    return {
      name: `${seed} ${name}`,
      block,
      ...write(block as Block & { id: string }, own),
      check: ({ ok, message }, before, after) => {
        if (!ok) {
          return [
            ...(passes ? [`stopped: ${message}`] : []),
            ...(/「.+」/u.test(message) && /教材は変えていません|The material was not changed/u.test(message) ? [] : [`does not say what it would lose: ${message}`]),
            ...(isDeepStrictEqual(before, after) ? [] : ["changed the material"]),
          ];
        }
        const now = read(after);
        const present = (nodes: readonly InlineNode[]) => charactersOf(nodes).map(({ key, node }) => ({ key, ...formatOf(node) }));
        return [
          ...(place === "after" ? [] : findLosses(rewrite, now, writer)),
          ...(expected && !isDeepStrictEqual(present(now), present(expected)) ? [`wrote ${JSON.stringify(now)}`] : []),
        ];
      },
    };
  };
  const publicRuns = (nodes: InlineNode[]) => nodes.map(({ ...node }) => node.type === "mathInline" ? { ...node, type: "math" } : node);
  const update = (content: object) => (block: { id: string }) => ({
    tool: { name: "edit_text", args: { edit: { action: "update", blockId: block.id, ...content } } },
    draftTool: { name: "draft_update_rich_content", args: { targetId: block.id, ...content } },
  });
  const replace = (nodes: InlineNode[]) => (block: { id: string }, own: (nodes: InlineNode[]) => InlineNode[]) => {
    const next = { type: "paragraph", id: block.id, children: own(nodes) };
    return {
      tool: { name: "edit_text", args: { edit: { action: "replace_structure", blockId: block.id, block: next } } },
      draftTool: { name: "draft_replace_block", args: { targetId: block.id, block: next } },
    };
  };
  const solve = (solution: unknown[]) => (block: { id: string }) => ({
    tool: { name: "edit_problem", args: { edit: { action: "update", targetId: block.id, solution } } },
    draftTool: { name: "draft_update_problem_content", args: { targetId: block.id, solution } },
  });
  return [
    make("patch", "text", hasToPass.text, undefined, ({ id }) => {
      const { replacement, ...target } = range;
      return {
        tool: { name: "edit_text", args: { edit: { action: "patch", operations: [{ op: "replace_text", target: { type: "range", blockId: id, ...target }, replacement }] } } },
        draftTool: { name: "draft_replace_inline_text", args: { targetId: id, ...target, replacement } },
      };
    }),
    make("text", "text", hasToPass.text, undefined, update({ text })),
    make("runs", "runs", hasToPass.text && rewrite.statesNothing, undefined, update({ runs })),
    make("structure", "restated", hasToPass.plain, plain, replace(plain)),
    make("whole_structure", "restated", hasToPass.whole, whole, replace(whole)),
    make("solution", "replaced", hasToPass.plain, plain, solve([text]), "solution"),
    make("whole_solution", "replaced", hasToPass.whole, whole, solve([{ type: "paragraph", runs: publicRuns(whole) }]), "solution"),
    make("insert", "replaced", true, rewrite.before, ({ id }) => {
      const blocks = [{ type: "paragraph", runs: publicRuns(rewrite.before) }];
      return {
        tool: { name: "insert_content", args: { targetId: id, content: { format: "blocks", blocks } } },
        draftTool: { name: "draft_insert_body_content", args: { targetId: id, blocks } },
      };
    }, "after"),
  ];
}
