"use client";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  Check,
  Cloud,
  CloudOff,
  Share2,
  UserRound,
  RefreshCw,
  History,
  LogOut,
  X,
} from "lucide-react";
import { WorkspaceSharingDialog } from "@/components/workspace/WorkspaceSharingDialog";
import { useMemo } from "react";
import { Button, IconButton } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { ModalFrame, ModalHeader, ModalBody } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { Stack, Inline } from "@/components/ui/layout";
import { Shimmer } from "@/components/ui/Shimmer";
import { TextField } from "@/components/ui/TextField";
import { ipcFailureReason } from "@/lib/ipc-failure-reason";
import { useT } from "@/lib/i18n/react";
import { useLasting } from "@/lib/use-lasting";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { resolveDocumentTitle } from "@/lib/document-title";
import type { EditorShellProps } from "@/components/editor/EditorShell";
import type { SigmaDocument } from "@/features/document";
import type { CollaborationBridge, CollaborationInfo, SyncDetail } from "../model/bridge";
import type { MemberRole, SaveState } from "../model/protocol";
import type { ObjectValue } from "../model/value";
import type { RendererDocumentSession } from "./session";
import styles from "./sharing.module.css";
import { CollaborationProfileAvatar, collaborationProfileLabel } from "./CollaborationProfileAvatar";
import { SharedInkStash } from "./SharedInkStash";

const EMPTY_ROSTER: ReturnType<RendererDocumentSession["roster"]> = [];
/** How long the app may take to open a new version of the material by itself before that is said. */
const NEW_VERSION_NOTICE_MS = 1000;
/** What an action failed for, where that can be said. */
const FAILURES = {
  // 接続先がこの教材の形式に対応していないとき。
  NEWER_FORMAT_NOT_SHAREABLE: "collaboration.newerFormatNotShareable",
  NEWER_FORMAT_REQUIRES_UPDATE: "collaboration.epochNeedsUpdate",
} as const;

interface Props {
  context: Parameters<
    NonNullable<EditorShellProps["renderDocumentActions"]>
  >[0];
  info: CollaborationInfo;
  session?: RendererDocumentSession;
  refresh: () => Promise<void>;
}
export function SharingControls({ context, info, session, refresh }: Props) {
  const t = useT("chrome");
  const tw = useT("workspace");
  const bridge = getDesktopBridge()?.collaboration;
  const catalog = getDesktopBridge()?.sharedCatalog;
  const [catalogOpen, setCatalogOpen] = useState(false);
  const target = useMemo(() => ({ source: "local" as const, local: { kind: "document" as const, fileId: context.fileId } }), [context.fileId]);
  const [open, setOpen] = useState(false);
  const [confirmUpgrade, setConfirmUpgrade] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"collaboration.error" | (typeof FAILURES)[keyof typeof FAILURES] | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [invite, setInvite] = useState("");
  const [inviteHash, setInviteHash] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [copied, setCopied] = useState(false);
  /** What was said of the copy this device's version was kept in, after following the server's version. */
  const [kept, setKept] = useState<string | null>(null);
  const [joined, setJoined] = useState(false);
  const [role, setRole] = useState<"editor" | "viewer">("editor");
  const [members, setMembers] = useState<
    { user_id: string; role: MemberRole; email: string }[]
  >([]);
  const [removing, setRemoving] = useState<{
    user_id: string;
    email: string;
  } | null>(null);
  const [ending, setEnding] = useState<"stop" | "delete" | "leave" | null>(
    null,
  );
  const status = useSyncExternalStore<SaveState>(
    (listener) => session?.subscribeStatus(listener) ?? (() => {}),
    () => session?.status ?? "saved",
    () => "saved",
  );
  const detail = useSyncExternalStore<SyncDetail | undefined>(
    (listener) => session?.subscribeStatus(listener) ?? (() => {}),
    () => session?.syncDetail,
    () => undefined,
  );
  // The material went on to another version, and the app opens it by itself in a moment. Words are for when that takes
  // longer, and for when this device has edits that are not in it (MISS.md R44).
  const moved = status === "epoch-error", held = Boolean(detail?.held);
  const ended = useLasting(moved, NEW_VERSION_NOTICE_MS) || (moved && held);
  const shown = moved && !ended ? "syncing" : status;
  const roster = useSyncExternalStore(
    (listener) => session?.subscribePresence(listener) ?? (() => {}),
    () => session?.roster() ?? EMPTY_ROSTER,
    () => EMPTY_ROSTER,
  );
  const run = async (action: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await refresh();
    } catch (cause) {
      const code = ipcFailureReason(cause);
      if (code === "AUTH_CANCELLED") return;
      setError(FAILURES[code as keyof typeof FAILURES] ?? "collaboration.error");
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => () => { void bridge?.cancelSignIn(); }, [bridge]);
  const readMembers = async () => {
    if (bridge && session) setMembers(await bridge.members(context.fileId));
  };
  useEffect(() => {
    if (open && session && bridge)
      void bridge
        .members(context.fileId)
        .then(setMembers)
        .catch(() => setError("collaboration.error"));
  }, [open, session, context.fileId, bridge]);
  if (!bridge) return null;
  const followServer = bridge.keepCopyAndFollowServer ? () => void run(async () => {
    // The editor's last edits reach this device's record first, so the copy has them.
    const saved = await context.flush();
    if (saved && typeof saved === "object" && "ok" in saved && saved.ok === false) throw new Error("SAVE_FAILED");
    const { title } = await bridge.keepCopyAndFollowServer!(context.fileId, tw("duplicatedTitle", { title: resolveDocumentTitle(context.document) }));
    setKept(t(ended ? "collaboration.epochKeptCopy" : "collaboration.sync.keptCopy", { title }));
  }) : undefined;
  // Edits that could not be sent are out of sight once the material is open as it is now. A copy with them comes first,
  // also while the app has not found out yet that it is there.
  const keepsCopy = ended && Boolean(followServer && (held || detail?.pendingOperations || detail?.pendingAssets));
  const roleOptions = [
    { value: "editor", label: t("collaboration.editor") },
    { value: "viewer", label: t("collaboration.viewer") },
  ];
  const close = () => {
    if (!busy) {
      setOpen(false);
      setConfirmUpgrade(false);
      setEnding(null);
      setRemoving(null);
      setKept(null);
    }
  };
  return (
    <>
      <SharedInkStash session={session} />
      <Inline gap="sm">
        {roster.length > 0 && (
          <span className={styles.roster} role="group" aria-label={t("collaboration.viewers", { count: roster.length })}>
            {roster.slice(0, 3).map((participant) => {
              const name = collaborationProfileLabel(participant.profile, t("collaboration.googleAccount"));
              const label = t("collaboration.clientLabel", { name, client: participant.clientId.slice(0, 6) });
              return <CollaborationProfileAvatar key={participant.clientId} profile={participant.profile} label={label} size="sm" />;
            })}
            {roster.length > 3 && (
              <span className={`${styles.avatar} ${styles.avatar_sm} ${styles.rosterMore}`} title={t("collaboration.moreViewers", { count: roster.length - 3 })} aria-label={t("collaboration.moreViewers", { count: roster.length - 3 })}>
                +{roster.length - 3}
              </span>
            )}
          </span>
        )}
        {session && (() => {
          const indicator = (
            <span
              className={styles.status}
              title={t(`collaboration.status.${shown}`)}
              aria-label={t(`collaboration.status.${shown}`)}
              role="status"
            >
              {shown === "saved" ? (
                <Cloud size={16} />
              ) : shown === "offline" ||
                shown === "sync-rejected" ||
                shown === "needs-recovery" ||
                shown === "permission-error" ||
                shown === "save-error" ||
                shown === "epoch-error" ? (
                <CloudOff size={16} />
              ) : (
                <Shimmer>{<Cloud size={16} />}</Shimmer>
              )}
            </span>
          );
          // Editing stops here until the new version is open. Say so in words where the status is, and open the
          // details that hold "新しい版を開く" and the copy.
          if (ended) return (
            <button type="button" className={styles.statusAlert} onClick={() => setOpen(true)}>
              {indicator}
              <span aria-hidden="true">{t("collaboration.status.epoch-error")}</span>
            </button>
          );
          // What stops syncing needs the user (#251, MISS.md R21): the status opens where it is named.
          const opensDetails = status === "needs-recovery" || (status === "sync-rejected" && detail?.refusal);
          return opensDetails ? (
            <button type="button" className={styles.statusButton} onClick={() => setOpen(true)}
              aria-label={t(status === "needs-recovery" ? "collaboration.sync.openRecovery" : "collaboration.sync.openRefusal")}>
              {indicator}
            </button>
          ) : indicator;
        })()}
        <Button tone="primary" size="sm" onClick={() => catalog ? setCatalogOpen(true) : setOpen(true)}>
          <Share2 size={14} aria-hidden="true" />
          {t("collaboration.share")}
        </Button>
      </Inline>
      {catalogOpen && catalog && <WorkspaceSharingDialog target={target} name={context.document.metadata.title}
        onClose={() => setCatalogOpen(false)} onChanged={() => void refresh()}
        onOpenDetails={session ? () => { setCatalogOpen(false); setOpen(true); } : undefined}
        startTarget={async () => {
          const saved = await context.flush();
          if (saved && typeof saved === "object" && "ok" in saved && saved.ok === false) throw new Error("SAVE_FAILED");
          const before = context.getDocument();
          await catalog.start(target.local);
          const current = context.getDocument();
          if (current !== before) await writeLateEdits(bridge, context.fileId, current);
        }} />}
      <ModalFrame open={open} onDismiss={close} size="sm">
        <ModalHeader
          title={
            removing
              ? t("collaboration.confirmRemove")
              : ending
                ? t("collaboration.confirmEnd")
                : t(catalog ? "collaboration.detailsTitle" : "collaboration.title")
          }
          onClose={close}
        />
        <ModalBody>
          <Stack gap="lg">
            {removing ? (
              <>
                <p>{removing.email}</p>
                <Inline gap="sm">
                  <Button disabled={busy} onClick={() => setRemoving(null)}>
                    {t("collaboration.cancel")}
                  </Button>
                  <Button
                    tone="danger-solid"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await bridge.changeMember(
                          context.fileId,
                          removing.user_id,
                          null,
                        );
                        await readMembers();
                        setRemoving(null);
                      })
                    }
                  >
                    {t("collaboration.remove")}
                  </Button>
                </Inline>
              </>
            ) : ending ? (
              <>
                <p>{t("collaboration.endDescription")}</p>
                <Inline gap="sm">
                  <Button onClick={() => setEnding(null)} disabled={busy}>
                    {t("collaboration.cancel")}
                  </Button>
                  <Button
                    tone="danger-solid"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await bridge.end(context.fileId, ending);
                        setEnding(null);
                      })
                    }
                  >
                    {t(`collaboration.${ending}`)}
                  </Button>
                </Inline>
              </>
            ) : !info.configured ? (
              <p>{t("collaboration.unconfigured")}</p>
            ) : !info.user ? (
              <>
                <Button
                  size="lg"
                  className={styles.googleButton}
                  disabled={busy}
                  onClick={() => {
                    setSigningIn(true);
                    void run(() => bridge.signInWithGoogle()).finally(() => setSigningIn(false));
                  }}
                >
                  <span className={styles.googleMark} aria-hidden="true" />
                  {signingIn ? t("collaboration.waitingForGoogle") : t("collaboration.signInWithGoogle")}
                </Button>
                {signingIn && (
                  <Button onClick={() => void bridge.cancelSignIn()}>
                    {t("collaboration.cancel")}
                  </Button>
                )}
              </>
            ) : session ? (
              <>
                <Inline gap="sm" className={styles.syncRow}>
                  <Cloud size={16} aria-hidden="true" />
                  <span className={styles.member}>{t(`collaboration.status.${shown}`)}</span>
                  <IconButton
                    label={t("collaboration.retry")}
                    tone="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void run(() => bridge.flush(context.fileId, true))
                    }
                  >
                    <RefreshCw size={14} />
                  </IconButton>
                </Inline>
                {ended && (
                  // The way out of the stopped editor, so it comes first and is the main action here.
                  <Stack gap="sm">
                    <p>{t(keepsCopy ? "collaboration.epochHeldDescription" : "collaboration.epochDescription")}</p>
                    {keepsCopy && (
                      <Button tone="primary" disabled={busy} onClick={followServer}>
                        {t("collaboration.epochKeepCopy")}
                      </Button>
                    )}
                    <Button
                      tone={keepsCopy ? "secondary" : "primary"}
                      disabled={busy}
                      onClick={() =>
                        void run(() => bridge.reload(context.fileId))
                      }
                    >
                      {t("collaboration.reload")}
                    </Button>
                  </Stack>
                )}
                {detail && (detail.pendingOperations > 0 || detail.pendingAssets > 0 || detail.recovery || detail.refusal) && (
                  <SyncDetailSection
                    // Nothing of it can be sent any more, so why it was not is of no use.
                    detail={ended ? { pendingOperations: detail.pendingOperations, pendingAssets: detail.pendingAssets } : detail}
                    busy={busy}
                    onReplace={bridge.replaceMissingImages ? () => void run(() => bridge.replaceMissingImages!(context.fileId)) : undefined}
                    onFollowServer={followServer}
                  />
                )}
                {kept && (
                  <p className={styles.caption} role="status" data-kept-copy="">{kept}</p>
                )}
                {!catalog && <Stack gap="sm">
                  <span className={styles.caption}>
                    {t("collaboration.members")}
                  </span>
                  {members.map((member) => (
                    <Inline key={member.user_id} gap="sm">
                      <UserRound size={16} />
                      <span className={styles.member}>
                        {member.user_id === info.user?.actorId
                          ? t("collaboration.me")
                          : member.email}
                      </span>
                      {session.role === "owner" && member.role !== "owner" ? (
                        <Select
                          className={styles.roleSelect}
                          menuWidth="auto"
                          value={member.role}
                          disabled={busy}
                          aria-label={t("collaboration.members")}
                          options={[
                            ...roleOptions,
                            {
                              value: "remove",
                              label: t("collaboration.remove"),
                            },
                          ]}
                          onChange={(value) => {
                            if (value === "remove") {
                              setRemoving(member);
                              return;
                            }
                            void run(async () => {
                              await bridge.changeMember(
                                context.fileId,
                                member.user_id,
                                value as "editor" | "viewer",
                              );
                              await readMembers();
                            });
                          }}
                        />
                      ) : (
                        <span className={styles.caption}>
                          {t(`collaboration.${member.role}`)}
                        </span>
                      )}
                    </Inline>
                  ))}
                </Stack>}
                {!catalog && session.role === "owner" && (
                  <Stack gap="sm">
                    <Inline gap="sm">
                      <Select
                        className={styles.roleField}
                        menuWidth="auto"
                        aria-label={t("collaboration.inviteRole")}
                        value={role}
                        options={roleOptions}
                        onChange={(value) =>
                          setRole(value as "editor" | "viewer")
                        }
                      />
                      <Button
                        disabled={busy || status !== "saved"}
                        onClick={() =>
                          void run(async () => {
                            const result = await bridge.invite(
                              context.fileId,
                              role,
                            );
                            setInvite(result.token);
                            setInviteHash(result.tokenHash);
                            setCopied(false);
                          })
                        }
                      >
                        {t("collaboration.createInvitation")}
                      </Button>
                    </Inline>
                    {invite && (
                      <>
                        <Inline gap="sm">
                          <TextField
                            className={styles.code}
                            aria-label={t("collaboration.invitation")}
                            readOnly
                            value={invite}
                          />
                          <IconButton
                            label={t(
                              copied
                                ? "collaboration.copied"
                                : "collaboration.copyInvitation",
                            )}
                            onClick={() =>
                              void run(async () => {
                                await navigator.clipboard.writeText(invite);
                                setCopied(true);
                              })
                            }
                          >
                            {copied ? <Check size={16} /> : <Icon name="copy" />}
                          </IconButton>
                        </Inline>
                        <Inline gap="sm">
                          <span className={styles.caption}>
                            {t("collaboration.expires")}
                          </span>
                          <IconButton
                            label={t("collaboration.revokeInvitation")}
                            tone="ghost"
                            disabled={busy}
                            onClick={() =>
                              void run(async () => {
                                await bridge.revokeInvitation(
                                  context.fileId,
                                  inviteHash,
                                );
                                setInvite("");
                              })
                            }
                          >
                            <X size={14} />
                          </IconButton>
                        </Inline>
                      </>
                    )}
                  </Stack>
                )}
                <DetailsDisclosure collapsible={!catalog} summary={t("collaboration.details")}>
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void run(() => bridge.copy(context.fileId))
                      }
                    >
                      {t("collaboration.localCopy")}
                    </Button>
                    {bridge.upgradePaper && session.role !== "viewer" && context.document.version !== "2.2" && (
                      confirmUpgrade ? (
                        <Stack gap="sm">
                          <p className={styles.caption}>{t("collaboration.upgradePaperNotice")}</p>
                          <Inline gap="sm">
                            <Button disabled={busy} onClick={() => setConfirmUpgrade(false)}>{t("collaboration.cancel")}</Button>
                            <Button tone="primary" disabled={busy || status !== "saved"} onClick={() => void run(async () => {
                              await bridge.upgradePaper!(context.fileId);
                              setConfirmUpgrade(false);
                            })}>{t("collaboration.upgradePaper")}</Button>
                          </Inline>
                        </Stack>
                      ) : (
                        <Button disabled={busy || status !== "saved"} onClick={() => setConfirmUpgrade(true)}>
                          {t("collaboration.upgradePaper")}
                        </Button>
                      )
                    )}
                    {session.role === "owner" && (
                      // 保存した版は自動の版と同じく「過去の版」で中身を見てから戻す (#244)。
                      <Inline gap="sm" justify="between" className={styles.syncRow}>
                        <span className={styles.caption}>{t("collaboration.backupsInHistory")}</span>
                        <Button
                          size="sm"
                          disabled={busy || status !== "saved"}
                          onClick={() => void run(() => bridge.backup(context.fileId))}
                        >
                          <History size={14} />
                          {t("collaboration.backup")}
                        </Button>
                      </Inline>
                    )}
                    {!catalog && <Inline gap="sm">
                      {session.role === "owner" ? (
                        <>
                          <Button
                            tone="danger"
                            disabled={busy}
                            onClick={() => setEnding("stop")}
                          >
                            {t("collaboration.stop")}
                          </Button>
                          <Button
                            tone="danger"
                            disabled={busy}
                            onClick={() => setEnding("delete")}
                          >
                            {t("collaboration.delete")}
                          </Button>
                        </>
                      ) : (
                        <Button
                          tone="danger"
                          disabled={busy}
                          onClick={() => setEnding("leave")}
                        >
                          {t("collaboration.leave")}
                        </Button>
                      )}
                    </Inline>}
                </DetailsDisclosure>
              </>
            ) : (
              <>
                <p>{t("collaboration.description")}</p>
                <Button
                  tone="primary"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await context.flush();
                      const before = context.getDocument();
                      await bridge.start(context.fileId, before);
                      const current = context.getDocument();
                      if (current !== before) await writeLateEdits(bridge, context.fileId, current);
                    })
                  }
                >
                  {t("collaboration.start")}
                </Button>
                <label className={styles.field}>
                  {t("collaboration.invitation")}
                  <TextField
                    value={joinCode}
                    onChange={(event) => setJoinCode(event.target.value.trim())}
                  />
                </label>
                <Button
                  disabled={busy || !joinCode}
                  onClick={() =>
                    void run(async () => {
                      if (catalog) await catalog.join(joinCode); else await bridge.join(joinCode);
                      setJoined(true);
                    })
                  }
                >
                  {t("collaboration.join")}
                </Button>
                {joined && (
                  <span role="status">{t("collaboration.ready")}</span>
                )}
              </>
            )}
            {!catalog && info.user && !ending && (
              <Inline gap="sm">
                <span className={styles.member}>{collaborationProfileLabel(info.user, t("collaboration.googleAccount"))}</span>
                <IconButton
                  label={t("collaboration.signOut")}
                  tone="ghost"
                  disabled={busy}
                  onClick={() => void run(() => bridge.signOut())}
                >
                  <LogOut size={14} />
                </IconButton>
              </Inline>
            )}
            {busy && <Shimmer>{t("collaboration.working")}</Shimmer>}
            {error && (
              <p role="alert" className={styles.error}>
                {t(error)}
              </p>
            )}
          </Stack>
        </ModalBody>
      </ModalFrame>
    </>
  );
}

/** Edits made while the material was being shared (its images take a while) are written after what was shared. */
async function writeLateEdits(bridge: CollaborationBridge, fileId: string, edited: SigmaDocument): Promise<void> {
  const snapshot = (await bridge.info()).sessions.find((item) => item.binding.localFileId === fileId);
  if (!snapshot) return;
  const { RendererDocumentSession } = await import("./session");
  const { repairIdsForSharing } = await import("../model/shareable-ids");
  const session = new RendererDocumentSession(snapshot, bridge);
  try {
    // Sharing made repeated IDs unique. The edits typed meanwhile still carry the old ones.
    const next = repairIdsForSharing(JSON.parse(JSON.stringify(edited)) as ObjectValue).document as unknown as SigmaDocument;
    session.change(session.project(), next);
    await session.flush();
  } finally {
    session.destroy();
  }
}

/** The legacy dialog folds rare actions away; the catalog details dialog is already "details". */
function DetailsDisclosure({ collapsible, summary, children }: { collapsible: boolean; summary: string; children: ReactNode }) {
  if (!collapsible) return <Stack gap="md">{children}</Stack>;
  return (
    <details className={styles.details}>
      <summary>{summary}</summary>
      <Stack gap="md">{children}</Stack>
    </details>
  );
}

/**
 * What waits on this device (#251), told apart: edits saved here but not synced, images not sent yet,
 * and images that keep the edits from syncing — named, with how to get the edits through.
 */
function SyncDetailSection({ detail, busy, onReplace, onFollowServer }: {
  detail: SyncDetail; busy: boolean; onReplace?: () => void; onFollowServer?: () => void;
}) {
  const t = useT("chrome");
  const images = detail.recovery?.images ?? [];
  const shown = images.slice(0, 5);
  const refusal = detail.refusal;
  return (
    <Stack gap="sm" className={styles.syncDetail} data-sync-detail="">
      {detail.pendingOperations > 0 && (
        <span className={styles.caption}>{t("collaboration.sync.pendingOperations", { count: detail.pendingOperations })}</span>
      )}
      {detail.pendingAssets > 0 && (
        <span className={styles.caption}>{t("collaboration.sync.pendingAssets", { count: detail.pendingAssets })}</span>
      )}
      {images.length > 0 && (
        <>
          <p className={styles.recoveryText}>{t("collaboration.sync.recoveryDescription")}</p>
          <ul className={styles.recoveryList}>
            {shown.map((image) => (
              <li key={image.assetId}>
                <span className={styles.member}>{image.name ?? t("collaboration.sync.unnamedImage")}</span>
                <span className={styles.caption}>{t(`collaboration.sync.reason.${image.reason}`)}</span>
              </li>
            ))}
            {images.length > shown.length && (
              <li><span className={styles.caption}>{t("collaboration.sync.moreImages", { count: images.length - shown.length })}</span></li>
            )}
          </ul>
          <p className={styles.caption}>{t("collaboration.sync.recoveryHint")}</p>
          {onReplace && (
            <Button disabled={busy} onClick={onReplace}>
              {t("collaboration.sync.replaceMissingImages")}
            </Button>
          )}
        </>
      )}
      {refusal && (
        <Stack gap="sm" data-sync-refusal="">
          <p className={styles.recoveryText}>{t("collaboration.sync.refusedDescription")}</p>
          <span className={`${styles.caption} ${styles.refusalReply}`}>
            {t("collaboration.sync.refusedReply", {
              reply: refusal.reason === "UNDRAWABLE_FORMULA"
                ? t("collaboration.sync.undrawableFormula")
                : refusal.reason ? t("collaboration.sync.replyWithReason", { code: refusal.code, reason: refusal.reason }) : refusal.code,
            })}
          </span>
          {refusal.position !== undefined && (
            <span className={styles.caption}>
              {t("collaboration.sync.refusedPosition", { position: refusal.position, count: detail.pendingOperations })}
            </span>
          )}
          <p className={styles.caption}>{t("collaboration.sync.refusedHint")}</p>
          {onFollowServer && (
            <Button disabled={busy} onClick={onFollowServer}>
              {t("collaboration.sync.keepCopyAndFollowServer")}
            </Button>
          )}
        </Stack>
      )}
    </Stack>
  );
}
