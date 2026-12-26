import type * as Y from "yjs";
import type { SharedDocument } from "./shared-document";

/**
 * 共有の 2.1 の教材の取り消し (docs/sigma-doc-schema.md「共有」)。本文と手書きのまとまりは別の共有の文書なので、
 * 1 つの操作で書いた文書をまとめて 1 歩にし、取り消しはその文書をそろって戻す。それぞれの文書の取り消しは
 * `SharedDocument.createUndoManager` のもので、自分の書き込みだけを戻す (他の人が足した線は残る)。
 */
export class SharedNotebookHistory {
  private readonly managers = new Map<SharedDocument, Y.UndoManager>();
  private readonly undoSteps: SharedDocument[][] = [];
  private readonly redoSteps: SharedDocument[][] = [];

  private manager(document: SharedDocument): Y.UndoManager {
    let manager = this.managers.get(document);
    if (!manager) this.managers.set(document, manager = document.createUndoManager());
    return manager;
  }

  /** 1 つの操作の書き込み。`write` が書いた文書を返し、そのうち実際に変わったものを 1 歩にする。 */
  step(write: () => readonly SharedDocument[]): void {
    for (const manager of this.managers.values()) manager.stopCapturing();
    const before = new Map([...this.managers].map(([document, manager]) => [document, manager.undoStack.length]));
    const written = write();
    const changed = [...new Set(written)].filter((document) => {
      const manager = this.manager(document);
      // 書いた後に作った取り消しは、この書き込みを知らない: 書いた文書の取り消しは書く前に用意しておく (`track`)。
      return manager.undoStack.length > (before.get(document) ?? 0);
    });
    for (const document of changed) this.manager(document).stopCapturing();
    if (!changed.length) return;
    this.undoSteps.push(changed);
    this.redoSteps.length = 0;
  }

  /** 書く前に、その文書の取り消しを用意する (新しいまとまりは、作ってすぐ、最初の線を書く前に)。 */
  track(document: SharedDocument): void {
    this.manager(document);
  }

  canUndo(): boolean { return this.undoSteps.length > 0; }
  canRedo(): boolean { return this.redoSteps.length > 0; }

  undo(): void { this.move(this.undoSteps, this.redoSteps, "undo"); }
  redo(): void { this.move(this.redoSteps, this.undoSteps, "redo"); }

  private move(from: SharedDocument[][], to: SharedDocument[][], direction: "undo" | "redo"): void {
    const step = from.pop();
    if (!step) return;
    for (const document of step) this.manager(document)[direction]();
    to.push(step);
  }

  destroy(): void {
    for (const manager of this.managers.values()) manager.destroy();
    this.managers.clear();
  }
}
