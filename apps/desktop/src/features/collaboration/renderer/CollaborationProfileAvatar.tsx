"use client";

import { UserRound } from "lucide-react";
import { useState, type ReactNode } from "react";
import { getAuthorInitials } from "@/lib/author-initials";
import type { CollaborationProfile } from "../model/bridge";
import { collaborationAvatarSource } from "../model/profile-avatar";
import styles from "./sharing.module.css";

export function collaborationProfileLabel(profile: CollaborationProfile, fallback?: string): string {
  return profile.displayName || profile.email || fallback || profile.actorId;
}

export { collaborationAvatarSource };

export function CollaborationProfileAvatar({
  profile,
  label,
  size = "md",
  initials = false,
}: {
  profile: CollaborationProfile;
  label?: string;
  size?: "sm" | "md";
  /** 画像が無いとき・届くまでの間に、人の印の代わりに名前の頭文字を出す (iPad)。 */
  initials?: boolean;
}) {
  const source = collaborationAvatarSource(profile);
  const accessibleLabel = label ?? collaborationProfileLabel(profile);
  const letters = initials ? getAuthorInitials(collaborationProfileLabel(profile)) : "";
  const initial = letters ? <span aria-hidden="true" data-initials={letters.length}>{letters}</span> : undefined;
  return (
    <span className={`${styles.avatar} ${styles[`avatar_${size}`]}`} title={accessibleLabel} aria-label={accessibleLabel}>
      {source ? <ProfileImage key={source} source={source} initial={initial} /> : initial ?? <UserRound aria-hidden="true" />}
    </span>
  );
}

function ProfileImage({ source, initial }: { source: string; initial?: ReactNode }) {
  const [state, setState] = useState<"loading" | "shown" | "failed">("loading");
  if (state === "failed") return initial ?? <UserRound aria-hidden="true" />;
  const waiting = state === "loading" && initial;
  return <>
    {waiting}
    {/* Custom protocol URLs are already bounded and cached by the app around the page; Next Image cannot load them. */}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src={source} alt="" hidden={Boolean(waiting)} referrerPolicy="no-referrer" onLoad={() => setState("shown")} onError={() => setState("failed")} />
  </>;
}
