"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { useT } from "@/lib/i18n/react";
import { CollaborationProfileAvatar, collaborationProfileLabel } from "./CollaborationProfileAvatar";
import type { RendererDocumentSession } from "./session";
import styles from "./sharing.module.css";

const EMPTY_ROSTER: ReturnType<RendererDocumentSession["roster"]> = [];

/** 同じ教材をいま開いているほかの人。3人まで並べ、残りは数で出す。誰もいなければ `children` を出す。 */
export function CollaborationRoster({ session, initials, children }: {
  session?: Pick<RendererDocumentSession, "subscribePresence" | "roster">;
  initials?: boolean;
  children?: ReactNode;
}) {
  const t = useT("chrome");
  const roster = useSyncExternalStore(
    (listener) => session?.subscribePresence(listener) ?? (() => {}),
    () => session?.roster() ?? EMPTY_ROSTER,
    () => EMPTY_ROSTER,
  );
  if (roster.length === 0) return children;
  return (
    <span className={styles.roster} role="group" aria-label={t("collaboration.viewers", { count: roster.length })}>
      {roster.slice(0, 3).map((participant) => {
        const name = collaborationProfileLabel(participant.profile, t("collaboration.googleAccount"));
        const label = t("collaboration.clientLabel", { name, client: participant.clientId.slice(0, 6) });
        return <CollaborationProfileAvatar key={participant.clientId} profile={participant.profile} label={label} size="sm" initials={initials} />;
      })}
      {roster.length > 3 && (
        <span className={`${styles.avatar} ${styles.avatar_sm} ${styles.rosterMore}`} title={t("collaboration.moreViewers", { count: roster.length - 3 })} aria-label={t("collaboration.moreViewers", { count: roster.length - 3 })}>
          +{roster.length - 3}
        </span>
      )}
    </span>
  );
}
