/** The app's side of an import (`Import.swift`): it picks the file, draws the pages of a PDF, reads RTF, and writes the notes. */
export const converter = () => (window as Window & { webkit?: { messageHandlers?: { convert?: { postMessage(message: object): Promise<unknown> } } } }).webkit?.messageHandlers?.convert;

export const bytesOf = (base64: string) => Uint8Array.from(atob(base64), letter => letter.charCodeAt(0));

/** What the progress shows. Without a name it is over. */
export interface ImportProgress { name: string; done?: number; total?: number }
export const howFar = ({ done, total }: Omit<ImportProgress, "name">) => total ? `${done} / ${total} ページ` : done ? `${done}冊目` : "取り込んでいます";
