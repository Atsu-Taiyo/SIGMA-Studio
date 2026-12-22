export type NotebookMessage = {
  action: "ready" | "visible" | "open" | "folder" | "share" | "export" | "save" | "pdf" | "imported" | "pick" | "question" | "questionAction" | "tool" | "straight" | "pull" | "workspace" | "ink";
  operation?: "show" | "enter" | "local" | "default" | "create" | "bookmark" | "rename" | "duplicate" | "remove" | "move" | "share" | "close" | "answer" | "copy" | "add" | "taken" | "drop";
  id?: string;
  /** The folder a note moves to. */
  to?: string;
  /** Where an imported PDF leaves room to write. */
  room?: "none" | "below" | "beside";
  question?: string;
  name?: string;
  folder?: boolean;
  json?: string;
  /** Strokes, by their ids. */
  ids?: string[];
  report?: string;
  session?: string;
  /** The original file cannot hold this. It stays as it is, and the note goes on in a file of its own. */
  separate?: boolean;
  finger?: boolean;
  /** Scribble may turn the pencil into text. Only the text tool allows it. */
  scribble?: boolean;
  /** The view goes from page to page, and the end of the last one can be pulled to add a page. */
  pages?: boolean;
  /** A pull past the end has gone far enough that letting go adds a page. */
  armed?: boolean;
  polygon?: { x: number; y: number }[];
  rect?: { x: number; y: number; width: number; height: number };
};
export function notebookHost() {
  const host = window as Window & { webkit?: { messageHandlers?: { notebook?: { postMessage(message: NotebookMessage): void } } } };
  return host.webkit?.messageHandlers?.notebook;
}
export function sendToTablet(message: NotebookMessage) {
  notebookHost()?.postMessage(message);
}
