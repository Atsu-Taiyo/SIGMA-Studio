import type { SigmaDocument } from "@/features/document";
import { createId } from "@/lib/id";
import { settleMergedNotebook } from "@/lib/notebook";
import type { SharedInkState } from "../model/bridge";
import {
  applyInkIntents, emptiedInkChunks, inkIntentBase, inverseInkIntent, isEmptyInkIntent, parseInkIntent, splitInkEdit, withMissingChunks, type InkIntent,
} from "../model/ink-commit";
import { withoutStrokesOfRemovedPages } from "../model/ink-pages";
import { placedChunkIds, splitInkForSharing } from "../model/ink-units";
import { fromBase64, MAX_DOCUMENT_BYTES } from "../model/protocol";
import { SharedDocument } from "../model/shared-document";

/** Only the body is edited by this window. Chunk replicas are read-only and replaced together. */
export class InkView {
  private units = new Map<string, SharedDocument>();
  private states = new Map<string, string>();
  private revisions = new Map<string, number>();
  private pending: InkIntent[] = [];
  readonly saving: InkIntent[] = [];
  saved = 0;
  stashCount = 0;
  ready = false;

  /** False when the handwriting it shows is the same as before. */
  replace(state: SharedInkState): boolean {
    const pending = state.pending.map(parseInkIntent);
    const units = new Map<string, SharedDocument>();
    const leave = (some: Map<string, SharedDocument>, others: Map<string, SharedDocument>) => {
      for (const [id, unit] of some) if (others.get(id) !== unit) unit.destroy();
    };
    try {
      for (const { id, state: text } of state.chunks) {
        // One stroke changes one chunk. The others stay as they were read.
        const known = this.states.get(id) === text && this.units.get(id);
        units.set(id, known || new SharedDocument(fromBase64(text, MAX_DOCUMENT_BYTES)));
      }
    } catch (error) {
      leave(units, this.units);
      throw error;
    }
    const shown = [...this.pending, ...this.saving];
    const same = units.size === this.units.size && [...units].every(([id, unit]) => this.units.get(id) === unit);
    leave(this.units, units);
    this.units = units;
    this.states = new Map(state.chunks.map(chunk => [chunk.id, chunk.state]));
    this.revisions = new Map(state.chunks.map(chunk => [chunk.id, chunk.revision]));
    this.pending = pending;
    this.saving.splice(0, this.saved);
    this.saved = 0;
    this.stashCount = state.stash.length;
    const changed = !this.ready || !same || JSON.stringify(shown) !== JSON.stringify([...pending, ...this.saving]);
    this.ready = true;
    return changed;
  }

  /** Undefined while a chunk that the body places is not here. `partial` shows the others. */
  project(body: SharedDocument, partial = false): SigmaDocument | undefined {
    if (!partial && placedChunkIds(body.project() as unknown as SigmaDocument).some(id => !this.units.has(id))) return;
    const base = inkIntentBase(withMissingChunks({ body, units: this.units }));
    const { document } = applyInkIntents(base, [...this.pending, ...this.saving]);
    return settleMergedNotebook(withoutStrokesOfRemovedPages(document, body));
  }

  split(before: SigmaDocument, after: SigmaDocument) {
    const remaining = new Set(after.content.map(block => block.id));
    const removedPage = before.content.some(block => block.type === "pageSection" && !remaining.has(block.id));
    const { body, intent } = splitInkEdit(before, after, {
      unplace: removedPage ? emptiedInkChunks(before, after) : [], revisions: this.revisions,
    });
    return { before: splitInkForSharing(before).document, after: splitInkForSharing(body).document, intent };
  }

  destroy() {
    for (const unit of this.units.values()) unit.destroy();
    this.units.clear();
    this.states.clear();
  }
}

interface InkStep {
  depth: number;
  body: boolean;
  intent: InkIntent;
}

/** Position ink-only steps between the existing Yjs steps. A mixed step consumes both together. */
export class InkHistory {
  private undo: InkStep[] = [];
  private redo: InkStep[] = [];

  record(depth: number, body: boolean, intent?: InkIntent) {
    this.redo = [];
    if (intent) this.undo.push({ depth, body, intent });
  }

  /**
   * Steps of the body were taken back from among the others: `gone` are their places in its undo stack, and `again` of them can
   * be redone. What was done after them, and what was undone before, comes that much earlier.
   */
  leaveOut(gone: readonly number[], again: number) {
    for (const step of this.undo) step.depth -= gone.filter(place => place < step.depth).length;
    for (const step of this.redo) step.depth -= gone.length - again;
  }

  next(direction: "undo" | "redo", depth: number) {
    const step = this[direction].at(-1);
    return step?.depth === depth ? step : undefined;
  }

  /** The body's step was taken off without a redo: nothing of it was left to take back. What comes after it moves up. */
  dropBody() {
    for (const later of this.redo) later.depth--;
  }

  /** What takes back `step`. */
  inverse(step: InkStep, current: SigmaDocument) {
    const intent = inverseInkIntent(step.intent);
    const removed = new Set(intent.removed.map(item => item.stroke.id));
    // Another writer may have drawn on the layer we created.
    // Undoing a stroke is an erase. Keep its now-empty layer for redo.
    if (!step.body) intent.unplace = [];
    intent.unplace = intent.unplace.filter(({ chunkId }) => !current.ink?.chunks
      .find(chunk => chunk.id === chunkId)?.strokes.some(stroke => !removed.has(stroke.id)));
    return intent;
  }

  reverse(direction: "undo" | "redo", step: InkStep, depth: number, current: SigmaDocument) {
    const intent = this.inverse(step, current);
    // An unplaced layer still owns its strokes. Otherwise a deleted stroke needs a new identity.
    const restored = new Set(intent.placed.map(layer => layer.chunkId));
    const replacements = new Map<string, string>();
    intent.added = intent.added.map(item => {
      if (restored.has(item.chunkId) && step.intent.unplace.some(layer => layer.chunkId === item.chunkId && layer.revision >= 0)) return item;
      const id = createId("stroke");
      replacements.set(item.stroke.id, id);
      return { ...item, stroke: { ...item.stroke, id } };
    });
    this[direction].pop();
    if (isEmptyInkIntent(intent)) return intent;
    for (const other of [...this.undo, ...this.redo]) {
      for (const { stroke } of [...other.intent.added, ...other.intent.removed]) stroke.id = replacements.get(stroke.id) ?? stroke.id;
      for (const { before, after } of other.intent.changed) {
        before.id = replacements.get(before.id) ?? before.id;
        after.id = replacements.get(after.id) ?? after.id;
      }
    }
    this[direction === "undo" ? "redo" : "undo"].push({ body: step.body, depth, intent: structuredClone(intent) });
    return intent;
  }
}
