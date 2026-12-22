import { useEffect, useMemo, useRef, useState } from "react";
import { PagedRenderSurface, type PagedRenderStateSnapshot } from "@/components/print/paged-render/PagedRenderSurface";
import type { SigmaDocument } from "@/features/document";
import { forTapeExport } from "@/lib/notebook-ink";
import { useStableCallback } from "@/lib/react/use-stable-callback";
import { sendToTablet } from "./host";

export type PaperOutput = { format: "png" | "pdf"; pages: number[]; count: number; doc: SigmaDocument };

/** Paginate the original note so page numbers, references and protected tape match Print. */
export function PageOutput({ output, omitTape, done }: {
  output: PaperOutput; omitTape: boolean; done(failed: boolean): void;
}) {
  const printable = useMemo(() => forTapeExport(output.doc, omitTape ? "omit" : "cover"), [output, omitTape]);
  const [render, update] = useState<PagedRenderStateSnapshot>();
  const finish = useStableCallback(done);
  const sent = useRef(false);
  useEffect(() => {
    if (!render) return;
    const { state, pageCount, surfaceId, revision } = render;
    if (state === "stalled") { finish(true); return; }
    if (state !== "ready" || sent.current) return;
    const timer = window.setTimeout(() => {
      if (pageCount !== output.count) { finish(true); return; }
      sent.current = true;
      sendToTablet({ action: "pageOutput", output: { pages: output.pages, format: output.format, surface: surfaceId, revision } });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [finish, output, render]);
  useEffect(() => {
    const completed = (e: Event) => {
      if (render && (e as CustomEvent<string>).detail === render.surfaceId) finish(false);
    };
    window.addEventListener("sigma-page-output", completed);
    return () => window.removeEventListener("sigma-page-output", completed);
  }, [finish, render]);
  return <div className="notebook-page-output" inert>
    <PagedRenderSurface document={printable} profile="teacher" onRenderStateChange={update}/>
  </div>;
}
