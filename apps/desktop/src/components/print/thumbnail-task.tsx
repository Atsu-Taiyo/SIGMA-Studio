"use client";

import { useEffect, useState } from "react";

import { PagedThumbnailRenderer } from "@/components/print/paged-render/PagedThumbnailRenderer";
import type { OutputProfileName, SigmaDocument } from "@/features/document";
import { MathEnvironmentProvider } from "@/features/rendering/adapters/react";

declare global {
  interface Window {
    /**
     * Called by the main process (`drawTemplateThumbnail`) once per picture: reads the page's document
     * again and resolves with the thumbnail's PNG data URL, or `null`.
     */
    __sigmaDrawThumbnail?: (profile: OutputProfileName) => Promise<string | null>;
  }
}

interface ThumbnailJob {
  id: number;
  document: SigmaDocument;
  profile: OutputProfileName;
  settle: (dataUrl: string | null) => void;
}

/**
 * The template gallery's thumbnails, drawn in a hidden window of the print page so the app's window stays
 * responsive. The main process keeps this page open while the gallery draws and swaps the page's one
 * document between pictures. The picture comes from the same component the browser draws in its own page.
 */
export function PrintThumbnailTask({ renderId }: { renderId: string }) {
  const [job, setJob] = useState<ThumbnailJob | null>(null);

  useEffect(() => {
    let nextId = 0;
    window.__sigmaDrawThumbnail = async (profile) => {
      const document = (await window.sigmaPreviewAPI?.getRenderDocument(renderId).catch(() => null)) ?? null;
      if (!document) return null;
      return new Promise<string | null>((resolve) => {
        nextId += 1;
        setJob({ id: nextId, document, profile, settle: resolve });
      });
    };
    return () => {
      delete window.__sigmaDrawThumbnail;
    };
  }, [renderId]);

  if (!job) return null;
  const finish = (dataUrl: string | null) => {
    job.settle(dataUrl);
    // Unmount the page canvas; the window stays open for the next picture.
    setJob((current) => (current === job ? null : current));
  };
  return (
    <MathEnvironmentProvider mathFractionSizing={job.document.metadata.mathFractionSizing} preamble={job.document.metadata.texPreamble}>
      <PagedThumbnailRenderer
        key={job.id}
        document={job.document}
        profile={job.profile}
        onRendered={finish}
        onFailed={() => finish(null)}
      />
    </MathEnvironmentProvider>
  );
}
