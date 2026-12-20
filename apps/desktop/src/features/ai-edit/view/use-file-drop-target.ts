import { useEffect, useRef, useState, type RefObject } from "react";

/** AI の面のうち、ファイルを落とせる範囲。入力欄だけでなく、会話の上に落としても添付できる。 */
const DROP_AREA_SELECTOR = ".ai-edit-panel";

/**
 * AI の欄へファイルをドラッグしたら、ファイル選択と同じ添付にする。
 * ブロックやタブなど、アプリの中のドラッグ (ファイルではないもの) には触らない。
 */
export function useFileDropTarget(anchorRef: RefObject<HTMLElement | null>, onFiles: (files: FileList) => void): boolean {
  const [active, setActive] = useState(false);
  const onFilesRef = useRef(onFiles);
  useEffect(() => {
    onFilesRef.current = onFiles;
  });

  useEffect(() => {
    const area = anchorRef.current?.closest<HTMLElement>(DROP_AREA_SELECTOR) ?? anchorRef.current;
    if (!area) return;
    const controller = new AbortController();
    const { signal } = controller;
    const accept = (event: DragEvent): DataTransfer | null => {
      if (!event.dataTransfer?.types.includes("Files")) return null;
      event.preventDefault();
      event.stopPropagation();
      return event.dataTransfer;
    };
    const onDragOver = (event: DragEvent) => {
      const transfer = accept(event);
      if (!transfer) return;
      transfer.dropEffect = "copy";
      setActive(true);
    };
    area.addEventListener("dragenter", onDragOver, { signal });
    area.addEventListener("dragover", onDragOver, { signal });
    area.addEventListener("dragleave", (event) => {
      if (!(event.relatedTarget instanceof Node && area.contains(event.relatedTarget))) setActive(false);
    }, { signal });
    area.addEventListener("drop", (event) => {
      const transfer = accept(event);
      setActive(false);
      if (transfer && transfer.files.length > 0) onFilesRef.current(transfer.files);
    }, { signal });
    return () => controller.abort();
  }, [anchorRef]);

  return active;
}
