import { useEffect, type ReactNode } from "react";
import { AppErrorBoundary } from "@/components/AppErrorBoundary";
import { sendToTablet } from "@/components/editor/notebook/host";
import { APP_READY_EVENT } from "@/components/StartupSplash";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/react";

/**
 * A part of the screen which goes away alone when it cannot be drawn any more. Without it React takes down everything, and what is
 * left is a white screen: the app only sees when the process of the page ends, and an error does not end it. `library`: the list of
 * the notes still works, and leads on.
 */
export function ScreenGuard({ library, children }: { library?: boolean; children: ReactNode }) {
  return <AppErrorBoundary fallback={<Stopped library={library}/>}>{children}</AppErrorBoundary>;
}

function Stopped({ library }: { library?: boolean }) {
  const t = useT("error"), notes = useT("editor");
  // The logo of a note which is being opened, and the launch screen of the app, wait for a screen. This is the one there is.
  useEffect(() => {
    window.dispatchEvent(new Event(APP_READY_EVENT));
    sendToTablet({ action: "visible" });
  }, []);
  return <div className="tablet-empty" role="alert">
    <strong>{t("rendererCrash.title")}</strong>
    {t("rendererCrash.kept")}
    <Button tone="primary" onClick={() => sendToTablet({ action: "restart" })}>{t("rendererCrash.reopen")}</Button>
    {library && <Button onClick={() => sendToTablet({ action: "workspace" })}>{notes("notebook.hints.home")}</Button>}
  </div>;
}
