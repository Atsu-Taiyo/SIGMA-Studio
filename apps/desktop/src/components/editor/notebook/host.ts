export type NotebookMessage = {
  action: "ready" | "visible" | "open" | "folder" | "share" | "new" | "export" | "save" | "pdf" | "imported" | "question" | "questionAction" | "tool" | "workspace";
  operation?: "show" | "enter" | "local" | "default" | "create" | "bookmark" | "share" | "close" | "answer" | "copy";
  id?: string;
  question?: string;
  name?: string;
  open?: boolean;
  folder?: boolean;
  controls?: {x:number; y:number; width:number; height:number}[];
  json?: string;
  report?: string;
  session?: string;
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
