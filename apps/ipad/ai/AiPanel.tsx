import { useId, useLayoutEffect, useRef, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { SigmaAiMark } from "@/components/branding/provider-logos";
import { setBottomSheet } from "@/components/editor/notebook/bottom-room";
import { IconButton } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { useT } from "@/lib/i18n/react";
import { useStableCallback } from "@/lib/react/use-stable-callback";

/** What closes the panel which is open. There is room for one of them beside the page. */
let closesOpen: (() => void) | undefined;

/**
 * What SIGMA AI says about something on the page, beside the page: a panel on the right in landscape, a sheet from the
 * bottom in portrait, so what it is about stays in view. It never blocks the page and closes without a trace. One which
 * opens takes the place of the other.
 */
export function AiPanel({ title, menu, body, footer, beside, close, children }: {
  title: string;
  /** Stands before the button which closes it. */
  menu?: ReactNode;
  /** What is scrolled. */
  body?: Ref<HTMLDivElement>;
  /** Stays in sight below that. */
  footer?: ReactNode;
  /** In landscape the paper makes room for it (`tablet.css`), as one goes on writing there. */
  beside?: boolean;
  close(): void; children: ReactNode;
}) {
  const t = useT("workspace"), id = useId(), panel = useRef<HTMLElement>(null), closeThis = useStableCallback(close);
  useLayoutEffect(() => {
    // After this one is drawn: what closes may draw at once.
    if (closesOpen) queueMicrotask(closesOpen);
    closesOpen = closeThis;
    return () => { if (closesOpen === closeThis) closesOpen = undefined; };
  }, [closeThis]);

  useLayoutEffect(() => {
    const sheet = window.matchMedia("(orientation:portrait)");
    const tell = () => setBottomSheet(sheet.matches ? window.innerHeight - panel.current!.getBoundingClientRect().top : 0);
    tell();
    const observer = new ResizeObserver(tell);
    observer.observe(panel.current!);
    return () => { observer.disconnect(); setBottomSheet(0); };
  }, []);

  return createPortal(<aside ref={panel} className="tablet-ask" role="dialog" aria-modal="false" aria-labelledby={id} data-beside={beside || undefined}>
    <header className="tablet-ask-head">
      <SigmaAiMark size={18}/>
      <h2 id={id}>{title}</h2>
      {menu}
      <IconButton tone="ghost" label={t("ipadAi.close")} onClick={close}><Icon name="close"/></IconButton>
    </header>
    <div className="tablet-ask-body" ref={body}>{children}</div>
    {footer && <footer className="tablet-ask-compose">{footer}</footer>}
  </aside>, document.body);
}
