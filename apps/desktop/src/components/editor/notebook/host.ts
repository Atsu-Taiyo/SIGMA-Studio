export type NotebookMessage = {
  action: "ready" | "visible" | "open" | "folder" | "share" | "export" | "save" | "pageOutput" | "pdf" | "imported" | "pick" | "question" | "questionAction" | "tool" | "straight" | "workspace" | "ink" | "dragmap" | "inkLog" | "photo" | "pull" | "reference" | "video" | "tabs" | "picture" | "field";
  operation?: "show" | "enter" | "local" | "default" | "create" | "bookmark" | "rename"
    /** The name typed so far for a note or folder of the library, kept until the dialog closes. Without a name, none is. */
    | "naming" | "duplicate" | "remove" | "move" | "share" | "close" | "answer" | "copy" | "add" | "taken" | "drop" | "undo" | "switch" | "new" | "order" | "others" | "shared"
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
  /** Where an imported PDF leaves room to write. */
  room?: "none" | "below" | "beside";
  /** Where photos come from: the library, the camera, the scanner of documents, or picture files. */
  source?: "library" | "camera" | "scan" | "file";
  /** `field`: the field with the focus holds a formula, so that its keyboard opens with the letters of English. */
  formula?: boolean;
  question?: string;
  name?: string;
  folder?: boolean;
  json?: string;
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
   * `tool`: the view goes from page to page, and the end of the last one can be pulled to add a page.
   * `picture`: the pages it is of ("3", or "3-4").
   */
  pages?: boolean | string;
  /** A pull past the end has gone far enough that letting go adds a page. */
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
