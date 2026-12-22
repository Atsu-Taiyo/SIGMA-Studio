export type NotebookMessage = {
  action: "ready" | "visible" | "open" | "folder" | "share" | "export" | "save" | "pdf" | "imported" | "pick" | "question" | "questionAction" | "tool" | "workspace";
  operation?: "show" | "enter" | "local" | "default" | "create" | "bookmark" | "rename" | "duplicate" | "remove" | "move" | "share" | "close" | "answer" | "copy";
  id?: string;
  /** The folder a note moves to. */
  to?: string;
  /** Where an imported PDF leaves room to write. */
  room?: "none" | "below" | "beside";
  question?: string;
  name?: string;
  folder?: boolean;
  controls?: {x:number; y:number; width:number; height:number}[];
  json?: string;
  report?: string;
  session?: string;
  /** The original file cannot hold this. It stays as it is, and the note goes on in a file of its own. */
  separate?: boolean;
  brush?: string;
  finger?: boolean;
  width?: number;
  color?: string;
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
