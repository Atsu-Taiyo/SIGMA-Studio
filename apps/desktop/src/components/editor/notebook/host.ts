import { blobToBase64, downloadGeneratedFile } from "@/lib/download-file";

export type NotebookMessage = {
  /** `restart`: the page cannot go on. The app loads it again, with the notes and the strokes as it has them. */
  action: "ready" | "visible" | "restart" | "open" | "folder" | "save" | "pageOutput" | "imported" | "question" | "questionAction" | "tool" | "straight" | "workspace" | "ink" | "dragmap" | "inkLog" | "photo" | "pull" | "reference" | "video" | "tabs" | "picture" | "field" | "file";
  operation?: "show" | "enter" | "local" | "default" | "create" | "bookmark" | "rename"
    /** The name typed so far for a note or folder of the library, kept until the dialog closes. Without a name, none is. */
    | "naming" | "duplicate" | "remove" | "move" | "share" | "close" | "answer" | "copy" | "add" | "taken" | "drop" | "undo" | "switch" | "new" | "order" | "others" | "shared" | "ended" | "refresh"
    /** `reference`: open a web page in the browser, or another note of this iPad by its `docId`. */
    | "link" | "note"
    /** `video`: the player over the frame. */
    | "play" | "stop" | "open";
  output?: { format: "png" | "pdf"; pages: number[]; surface: string; revision: number };
  id?: string;
  /** What the message of the last move or import takes back. */
  token?: string;
  /** Where the library shows its notes, folders and the path above, so that the app can drag them and drop on them. */
  items?: { id: string; kind: "note" | "folder" | "crumb"; rect: { x: number; y: number; width: number; height: number }; selected: boolean; name: string; cover: string }[];
  /** The list itself, which takes a drop for the folder it shows. */
  area?: { x: number; y: number; width: number; height: number };
  here?: string;
  /** The player of a video, built from its id (`embedUrl`), or the page of a video or a link (`watchUrl`). */
  url?: string;
  link?: string;
  /** The folder a note moves to. */
  to?: string;
  /** A shared material which is open, by its shared id, and the account it is opened for. */
  shared?: string;
  actor?: string;
  /** Where photos come from: the library, the camera, the scanner of documents, or picture files. */
  source?: "library" | "camera" | "scan" | "file";
  /** `field`: the field with the focus holds a formula, so that its keyboard opens with the letters of English. */
  formula?: boolean;
  question?: string;
  /** `question`: the picture is only for this, and no question is asked about it. */
  purpose?: "grade";
  name?: string;
  folder?: boolean;
  json?: string;
  /** `file`: what a file made on the page holds, in base64. It goes to the share sheet as `name`. */
  data?: string;
  /** Strokes by their ids, or notes and folders of the library moved together. */
  ids?: string[];
  report?: string;
  session?: string;
  /** The original file cannot hold this. It stays as it is, and the note goes on in a file of its own. */
  separate?: boolean;
  finger?: boolean;
  /** Scribble may turn the pencil into text. Only the text tool allows it. */
  scribble?: boolean;
  /**
   * `tool`: the view goes from page to page, and past the end of the last one, where the next sheet comes up.
   * `picture`: the pages it is of ("3", or "3-4").
   */
  pages?: boolean | string;
  /** `pull`: the next sheet has come up far enough to stay, or is going back again. */
  armed?: boolean;
  polygon?: { x: number; y: number }[];
  rect?: { x: number; y: number; width: number; height: number };
  /** How wide a picture is made, in pixels. */
  width?: number;
};
export function notebookHost() {
  const host = window as Window & { webkit?: { messageHandlers?: { notebook?: { postMessage(message: NotebookMessage): void } } } };
  return host.webkit?.messageHandlers?.notebook;
}
export function sendToTablet(message: NotebookMessage) {
  notebookHost()?.postMessage(message);
}
/** The app around a note shows this for a moment. The tools of a note have no line for the state of its file. */
export function tellApp(message: string) {
  window.dispatchEvent(new CustomEvent("sigma-status", { detail: message }));
}
/** This stays until it is closed, as it is to be read. */
export function noticeInApp(title: string, message: string) {
  window.dispatchEvent(new CustomEvent("sigma-notice", { detail: { title, message } }));
}
/** A file made on the page goes to the share sheet of the iPad, or is downloaded in a browser. */
export async function shareFile(blob: Blob, name: string) {
  if (notebookHost()) sendToTablet({ action: "file", name, data: await blobToBase64(blob) }); else await downloadGeneratedFile(blob, name);
}
