export type NotebookMessage = {
  action: "ready" | "visible" | "open" | "folder" | "share" | "export" | "save" | "pdf" | "imported" | "pick" | "question" | "questionAction" | "tool" | "straight" | "workspace" | "ink" | "tabs";
  operation?: "show" | "enter" | "local" | "default" | "create" | "bookmark" | "rename" | "duplicate" | "remove" | "move" | "share" | "close" | "answer" | "copy" | "add" | "taken" | "drop" | "switch" | "new" | "order" | "others" | "shared";
  id?: string;
  /** The folder a note moves to. */
  to?: string;
  /** A shared material which is open, by its shared id, and the account it is opened for. */
  shared?: string;
  actor?: string;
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
