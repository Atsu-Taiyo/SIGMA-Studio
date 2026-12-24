"use client";

import { ArrowRight, Info, Laptop, PenLine, RefreshCw, RotateCcw, ShieldCheck, Trash2, Undo2, Users } from "lucide-react";
import { useEffect, useState } from "react";
import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Disclosure } from "@/components/ui/Disclosure";
import { Icon } from "@/components/ui/Icon";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { Shimmer } from "@/components/ui/Shimmer";
import { Inline, Stack } from "@/components/ui/layout";
import { SettingsRow, SettingsSection, SettingsStatus, Switch } from "@/components/ui/settings";
import { TextArea } from "@/components/ui/TextField";
import {
  AUTHORING_STYLE_LEARNED_LIMIT, AUTHORING_STYLE_NOTE_LIMIT, AUTHORING_STYLE_SECTIONS,
  type AuthoringStyleAPI, type AuthoringStyleItemView, type AuthoringStyleOutcomes, type AuthoringStyleProfile,
} from "@/lib/ai/authoring-style";
import type { Translate as TranslateIn } from "@/lib/i18n";
import { useT } from "@/lib/i18n/react";
import { ExtensionItemMenu, type ExtensionItemAction } from "./extensions/ExtensionItemMenu";
import styles from "./AiAuthoringStylePane.module.css";

type Translate = TranslateIn<"settings">;

/** A memo line as the list shows it: without the Markdown bullet the memo file puts before it. */
const plain = (text: string) => text.replace(/^- /, "");
/** The same line as a label is read out: without the backticks that mark code. */
const spoken = (text: string) => plain(text).replaceAll("`", "");
const day = (iso: string) => {
  const date = new Date(iso);
  return iso && !Number.isNaN(date.getTime()) ? date.toLocaleDateString() : null;
};

/** Backticked parts of a habit (TeX commands such as `\dfrac`) read as code; everything else as text. */
function InlineText({ text }: { text: string }) {
  return <>{text.split(/(`[^`\n]+`)/).map((part, index) => part.startsWith("`") && part.endsWith("`") && part.length > 2
    ? <code key={index}>{part.slice(1, -1)}</code> : part)}</>;
}

/** A titled part of the pane. The title, a count and what it is measured by on the left; its actions on the right. */
function Block({ title, titleFor, count, meta, actions, children, ...props }: Omit<HTMLAttributes<HTMLElement>, "title"> & {
  title: ReactNode; titleFor?: string; count?: number; meta?: ReactNode; actions?: ReactNode;
}) {
  return (
    <section {...props} className={styles.block}>
      <header className={styles.blockHeader}>
        <Inline gap="sm" wrap className={styles.blockHeading}>
          <h4 className={styles.blockTitle}>{titleFor ? <label htmlFor={titleFor}>{title}</label> : title}</h4>
          {count !== undefined && <span className={styles.count}>{count}</span>}
          {meta}
        </Inline>
        {actions && <Inline gap="xs" wrap justify="end">{actions}</Inline>}
      </header>
      {children}
    </section>
  );
}

function Notice({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return <p className={styles.notice}>{icon}<span>{children}</span></p>;
}

function Usage({ characters, limit, t }: { characters: number; limit: number; t: Translate }) {
  const ratio = limit > 0 ? Math.min(1, characters / limit) : 0;
  return (
    <span className={styles.usage} data-level={ratio >= 0.9 ? "full" : undefined}>
      <span className={styles.meter} aria-hidden="true"><span style={{ width: `${ratio * 100}%` }} /></span>
      {t("authoringStyle.usage", { characters: characters.toLocaleString(), limit: limit.toLocaleString() })}
    </span>
  );
}

/** What became of the AI's accepted text, as one bar, and how many proposals were rejected outright. */
function Outcomes({ outcomes, t }: { outcomes: AuthoringStyleOutcomes; t: Translate }) {
  const parts = (["kept", "edited", "reverted"] as const).map(part => ({ part, count: outcomes[part] }));
  const total = parts.reduce((sum, { count }) => sum + count, 0);
  return (
    <div className={styles.outcomes}>
      <span className={styles.statLabel}>{t("authoringStyle.stats.outcomes")}</span>
      <div className={styles.outcomeBar} role="img" aria-label={t("authoringStyle.outcomes", { ...outcomes })}>
        {total > 0 && parts.map(({ part, count }) => count > 0 && <span key={part} data-part={part} style={{ flexGrow: count }} />)}
      </div>
      <Inline as="ul" gap="md" wrap className={styles.legend}>
        {parts.map(({ part, count }) => <li key={part}><i data-part={part} aria-hidden="true" />{t(`authoringStyle.outcomeParts.${part}`)} <strong>{count}</strong></li>)}
        <li data-separate="true">{t("authoringStyle.outcomeParts.rejected")} <strong>{outcomes.rejected}</strong></li>
      </Inline>
    </div>
  );
}

/** One proposed or applied change: its kind, the sentence before and after it, and what it rests on. */
function ChangeRow({ kind, before, after, meta, actions, t }: {
  kind: "add" | "rewrite" | "remove"; before: string; after: string; meta?: ReactNode; actions: ReactNode; t: Translate;
}) {
  return (
    <li className={styles.row}>
      <span className={styles.kind} data-kind={kind}>{t(`authoringStyle.changeKind.${kind}`)}</span>
      <div className={styles.rowMain}>
        <span className={styles.change}>
          {kind !== "add" && <span className={styles.itemText} data-struck={kind === "remove" || undefined} data-before={kind === "rewrite" || undefined}><InlineText text={before} /></span>}
          {kind === "rewrite" && <ArrowRight size={14} className={styles.arrow} aria-hidden="true" />}
          {kind !== "remove" && <span className={styles.itemText}><InlineText text={after} /></span>}
        </span>
        {meta && <span className={styles.meta}>{meta}</span>}
      </div>
      <Inline gap="xs" className={styles.rowActions}>{actions}</Inline>
    </li>
  );
}

function ConfirmModal({ open, title, message, onCancel, onConfirm }: { open: boolean; title: string; message: string; onCancel: () => void; onConfirm: () => void }) {
  const tCommon = useT("common");
  return (
    <ModalFrame open={open} onDismiss={onCancel} size="sm" layer="nested" ariaLabel={title}>
      <ModalHeader title={title} onClose={onCancel} />
      <ModalBody padding="lg">
        <Stack gap="lg">
          <p className={styles.confirmMessage}>{message}</p>
          <Inline as="footer" gap="sm" justify="end">
            <Button tone="secondary" onClick={onCancel}>{tCommon("actions.cancel")}</Button>
            <Button tone="danger-solid" onClick={onConfirm}>{title}</Button>
          </Inline>
        </Stack>
      </ModalBody>
    </ModalFrame>
  );
}

function PaneSkeleton({ label }: { label: string }) {
  return (
    <Stack gap="xl" role="status" aria-label={label} aria-busy="true">
      <Shimmer variant="surface" className={`${styles.skeleton} ${styles.skeletonGroup}`} />
      <Shimmer variant="surface" className={`${styles.skeleton} ${styles.skeletonStats}`} />
      <Shimmer variant="surface" className={`${styles.skeleton} ${styles.skeletonList}`} />
    </Stack>
  );
}

export function AiAuthoringStylePane({ api, workspaceId, id }: { id: string; api: AuthoringStyleAPI; workspaceId: string | null }) {
  const t = useT("settings");
  const tCommon = useT("common");
  const [profile, setProfile] = useState<AuthoringStyleProfile | null>(null);
  const [content, setContent] = useState("");
  const [draftRevision, setDraftRevision] = useState("");
  const [learned, setLearned] = useState("");
  const [learnedRevision, setLearnedRevision] = useState("");
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [confirm, setConfirm] = useState<"reset" | "delete" | null>(null);
  const adoptNote = (value: AuthoringStyleProfile) => { setContent(value.userContent); setDraftRevision(value.revision); };
  const adoptLearned = (value: AuthoringStyleProfile) => { setLearned(value.generatedContent); setLearnedRevision(value.generatedRevision); };
  useEffect(() => {
    let cancelled = false;
    void api.read(workspaceId).then(value => {
      if (!cancelled) { setProfile(value); adoptNote(value); adoptLearned(value); }
    }).catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [api, workspaceId]);

  // A draft the user is typing is never replaced by the result of another action.
  const run = async (action: () => Promise<AuthoringStyleProfile>, replace: "none" | "note" | "learned" | "all" = "none") => {
    setBusy(true); setError(false);
    try {
      const value = await action();
      const learnedUntouched = profile !== null && learned === profile.generatedContent;
      setProfile(value);
      if (replace === "note" || replace === "all") adoptNote(value);
      if (replace === "learned" || replace === "all" || learnedUntouched) adoptLearned(value);
      return true;
    } catch { setError(true); return false; }
    finally { setBusy(false); }
  };
  const dirty = profile !== null && content !== profile.userContent;
  const learnedDirty = profile !== null && learned !== profile.generatedContent;
  const startEditing = () => { if (profile && !learnedDirty) adoptLearned(profile); setEditing(true); };
  const stopEditing = () => { if (profile) adoptLearned(profile); setEditing(false); };
  const saveLearned = () => void run(() => api.saveLearned({ workspaceId: workspaceId!, content: learned, expectedRevision: learnedRevision }), "learned")
    .then(saved => { if (saved) setEditing(false); });
  const review = async () => {
    setReviewing(true);
    try { await run(() => api.review(workspaceId!)); } finally { setReviewing(false); }
  };
  const evidence = (item: AuthoringStyleItemView) => item.origin === "user" ? t("authoringStyle.evidenceUser")
    : item.basis === "summary" ? t("authoringStyle.evidenceSummary", { documents: item.documents })
      : t(item.basis === "corrections" ? "authoringStyle.evidenceCorrections" : "authoringStyle.evidenceWriting", { count: item.support, documents: item.documents });
  const aiAdded = (item: AuthoringStyleItemView) => item.origin === "auto" && item.basis === "summary";
  // In a shared workspace the switches that hold for everyone, and the reset, are its owner's and admins'.
  const wide = profile?.sync.wide ?? null;
  const manage = profile?.sync.manage ?? true;
  const heldOff = (name: "enabled" | "aiSummary") => !manage && wide !== null && !wide[name];
  const waiting = (profile?.memberEntries ?? []).filter(entry => !entry.declined);
  const declined = (profile?.memberEntries ?? []).filter(entry => entry.declined);
  const decide = (ids: string[], approve: boolean) => void run(() => api.resolveMemberEntries({ workspaceId: workspaceId!, ids, approve }));
  const enabledLabel = t(workspaceId ? "authoringStyle.workspaceEnabled" : "authoringStyle.enabled");
  const showSync = !workspaceId && Boolean(profile?.sync.available);

  const switches = profile && (
    <Stack gap="sm">
      <div className={styles.group}>
        <SettingsRow className={styles.groupRow} label={enabledLabel} control={
          <Switch label={enabledLabel} checked={profile.enabled} disabled={busy || (heldOff("enabled") && !profile.enabled)} onCheckedChange={enabled => void run(() => api.setEnabled(workspaceId, enabled))} />} />
        <SettingsRow className={styles.groupRow} label={t("authoringStyle.aiSummary")} description={t("authoringStyle.aiSummaryShort")} control={
          <Switch label={t("authoringStyle.aiSummary")} checked={profile.aiSummary} disabled={busy || !profile.enabled || (heldOff("aiSummary") && !profile.aiSummary)} onCheckedChange={enabled => void run(() => api.setAiSummary(workspaceId, enabled))} />} />
        <SettingsRow className={styles.groupRow} label={t("authoringStyle.autoApply")} description={t("authoringStyle.autoApplyShort")} control={
          <Switch label={t("authoringStyle.autoApply")} checked={profile.autoApply} disabled={busy || !profile.enabled} onCheckedChange={enabled => void run(() => api.setAutoApply(workspaceId, enabled))} />} />
      </div>
      <Disclosure label={t("authoringStyle.detailsLabel")} summary={t("authoringStyle.details")}>
        <div className={styles.details}>
          {([["learning", "description"], ["aiSummary", "aiSummaryDescription"], ["autoApply", "autoApplyDescription"], ...(showSync ? [["sync", "syncDescription"] as const] : [])] as const)
            .map(([heading, text]) => <div key={heading}><h5>{t(`authoringStyle.detailsHeadings.${heading}`)}</h5><p>{t(`authoringStyle.${text}`)}</p></div>)}
        </div>
      </Disclosure>
    </Stack>
  );

  const sync = profile && showSync && (
    <div className={styles.group}>
      <SettingsRow className={styles.groupRow} label={t("authoringStyle.sync")} description={t("authoringStyle.syncShort")} control={
        <Switch label={t("authoringStyle.sync")} checked={profile.sync.enabled} disabled={busy || (!profile.sync.enabled && (!profile.sync.signedIn || profile.sync.pro === false))} onCheckedChange={enabled => void run(() => api.setSync(workspaceId, enabled), "all")} />} />
      <div className={styles.groupFooter}>
        <p className={styles.inlineStatus} role="status" data-tone={["error", "limit", "other-account"].includes(profile.sync.state) ? "error" : undefined}>
          {t(`authoringStyle.syncState.${profile.sync.state}`)}{profile.sync.enabled && profile.sync.pro !== false && profile.sync.lastSyncedAt ? ` ${t("authoringStyle.syncedAt", { at: new Date(profile.sync.lastSyncedAt).toLocaleString() })}` : ""}
        </p>
        {profile.sync.enabled && <Inline gap="xs" wrap>
          {profile.sync.state === "other-account"
            ? <Button size="sm" disabled={busy || dirty} onClick={() => void run(() => api.relinkSync(workspaceId), "all")}>{t("authoringStyle.syncRelink")}</Button>
            : <Button tone="ghost" size="sm" disabled={busy || dirty || !profile.sync.signedIn || profile.sync.pro === false} onClick={() => void run(() => api.syncNow(workspaceId), "all")}>{t("authoringStyle.syncNow")}</Button>}
          <Button tone="danger" size="sm" disabled={busy || !profile.sync.signedIn || profile.sync.state === "other-account"} onClick={() => setConfirm("delete")}>{t("authoringStyle.syncDelete")}</Button>
        </Inline>}
      </div>
    </div>
  );

  const notices = profile && [
    workspaceId && profile.sync.available && profile.sync.scope !== "account"
      && <Notice key="scope" icon={profile.sync.scope === "device" ? <Laptop size={14} aria-hidden="true" /> : <Users size={14} aria-hidden="true" />}>{t(`authoringStyle.syncScope.${profile.sync.scope}`)}</Notice>,
    workspaceId && wide !== null && <Notice key="manage" icon={<ShieldCheck size={14} aria-hidden="true" />}>{t(manage ? "authoringStyle.manageManager" : "authoringStyle.manageMember")}</Notice>,
    (heldOff("enabled") || heldOff("aiSummary")) && <Notice key="wide" icon={<Info size={14} aria-hidden="true" />}>
      {t("authoringStyle.wideOff", { names: (["enabled", "aiSummary"] as const).filter(heldOff).map(name => t(`authoringStyle.wideName.${name}`)).join(" / ") })}</Notice>,
    !workspaceId && <Notice key="global" icon={<Info size={14} aria-hidden="true" />}>{t("authoringStyle.globalLearnedHint")}</Notice>,
  ].filter(Boolean);

  const reviewedAt = profile?.lastReviewedAt ? day(profile.lastReviewedAt) : null;
  const statCount = workspaceId ? 3 : 1;
  const overview = profile && (
    <Stack gap="xs">
      <div className={styles.stats} style={{ "--stat-count": statCount } as CSSProperties}>
        {workspaceId && <div className={styles.stat}><span className={styles.statLabel}>{t("authoringStyle.stats.items")}</span><span className={styles.statValue}>{profile.items.length}</span></div>}
        <div className={styles.stat}><span className={styles.statLabel}>{t("authoringStyle.stats.examples")}</span><span className={styles.statValue}>{profile.exampleCount}</span></div>
        {workspaceId && <div className={styles.stat}>
          <span className={styles.statLabel}>{t("authoringStyle.stats.reviewed")}</span>
          <span className={styles.statValue}>{reviewedAt ?? t("authoringStyle.stats.never")}</span>
          {reviewedAt && <span className={styles.statMeta}>{t("authoringStyle.stats.documents", { documents: profile.reviewedDocuments })}</span>}
        </div>}
        <Outcomes outcomes={profile.outcomes} t={t} />
      </div>
      {profile.lastUpdate && <p className={styles.hint}>{t("authoringStyle.updated", { rewritten: 0, removed: 0, ...profile.lastUpdate })}</p>}
    </Stack>
  );

  const pending = profile && profile.pending.length > 0 && (
    <Block title={t("authoringStyle.pendingTitle")} count={profile.pending.length}>
      <ul className={styles.list}>
        {profile.pending.map(change => (
          <ChangeRow key={change.id} t={t} kind={change.kind} before={change.currentText} after={change.proposedText}
            meta={[change.kind === "remove" ? t("authoringStyle.pendingNote.remove") : change.kind === "add" ? t("authoringStyle.pendingNote.add") : null,
              change.kind !== "remove" ? t("authoringStyle.pendingSupport", { count: change.support }) : null].filter(Boolean).join(" · ")}
            actions={<>
              <Button tone="ghost" size="sm" disabled={busy || learnedDirty} onClick={() => void run(() => api.resolvePending({ workspaceId: workspaceId!, id: change.id, approve: false }))}>{t("authoringStyle.dismiss")}</Button>
              <Button size="sm" disabled={busy || learnedDirty} onClick={() => void run(() => api.resolvePending({ workspaceId: workspaceId!, id: change.id, approve: true }))}>{t("authoringStyle.approve")}</Button>
            </>} />
        ))}
      </ul>
    </Block>
  );

  const members = profile && (waiting.length > 0 || declined.length > 0) && (
    <Block data-testid="authoring-style-member-entries" title={t("authoringStyle.memberTitle", { count: waiting.length })}
      actions={waiting.length > 1 && <Button tone="ghost" size="sm" disabled={busy} onClick={() => decide(waiting.map(entry => entry.id), true)}>{t("authoringStyle.memberApproveAll")}</Button>}>
      <p className={styles.hint}>{t("authoringStyle.memberHint")}</p>
      {waiting.length > 0 && <ul className={styles.list}>
        {waiting.map(entry => (
          <li key={entry.id} className={styles.row}>
            <span className={styles.kind}>{t(`authoringStyle.memberKind.${entry.kind}`)}</span>
            <div className={styles.rowMain}><span className={styles.itemText}><InlineText text={entry.text} /></span></div>
            <Inline gap="xs" className={styles.rowActions}>
              <Button tone="ghost" size="sm" aria-label={t("authoringStyle.memberDeclineLabel", { text: entry.text })} disabled={busy} onClick={() => decide([entry.id], false)}>{t("authoringStyle.memberDecline")}</Button>
              <Button size="sm" aria-label={t("authoringStyle.memberApproveLabel", { text: entry.text })} disabled={busy} onClick={() => decide([entry.id], true)}>{t("authoringStyle.memberApprove")}</Button>
            </Inline>
          </li>
        ))}
      </ul>}
      {declined.length > 0 && <Disclosure label={t("authoringStyle.memberDeclinedTitle", { count: declined.length })} summary={t("authoringStyle.memberDeclinedTitle", { count: declined.length })}>
        <ul className={styles.list}>
          {declined.map(entry => (
            <li key={entry.id} className={styles.row}>
              <span className={styles.kind}>{t(`authoringStyle.memberKind.${entry.kind}`)}</span>
              <div className={styles.rowMain}><span className={styles.itemText} data-muted="true"><InlineText text={entry.text} /></span></div>
              <Inline gap="xs" className={styles.rowActions}>
                <Button tone="ghost" size="sm" aria-label={t("authoringStyle.memberApproveLabel", { text: entry.text })} disabled={busy} onClick={() => decide([entry.id], true)}>{t("authoringStyle.memberApprove")}</Button>
              </Inline>
            </li>
          ))}
        </ul>
      </Disclosure>}
    </Block>
  );

  // Where a memo is kept is for those who edit it outside the app: it waits in the menu, not on the page.
  const fileMenu = (name: string, file: string, extra: ExtensionItemAction[] = []) => file && (
    <ExtensionItemMenu label={t("authoringStyle.fileMenu", { name })} disabled={busy}
      details={[{ label: t("authoringStyle.fileLocation"), value: file, mono: true }]}
      actions={[...extra, { key: "copy", label: t("authoringStyle.copyPath"), icon: <Icon name="copy" size={14} />, onSelect: () => void navigator.clipboard?.writeText(file).catch(() => {}) }]} />
  );

  const itemRow = (item: AuthoringStyleItemView) => {
    const text = plain(item.text);
    const dates = [[t("authoringStyle.itemFirstSeen"), day(item.firstSeenAt)], [t("authoringStyle.itemLastConfirmed"), day(item.lastConfirmedAt)]] as const;
    return (
      <li key={item.id} className={styles.row}>
        <div className={styles.rowMain}>
          <span className={styles.itemText}><InlineText text={text} /></span>
          <span className={styles.meta}>
            {aiAdded(item) && <span className={styles.badge} title={t("authoringStyle.aiAddedHint")}>{t("authoringStyle.aiAddedBadge")}</span>}
            <span>{evidence(item)}</span>
          </span>
        </div>
        <ExtensionItemMenu label={t("authoringStyle.itemMenu", { text: spoken(text) })} disabled={busy || learnedDirty}
          details={[{ label: t("authoringStyle.itemEvidence"), value: evidence(item) },
            ...dates.flatMap(([label, value]) => item.origin === "auto" && value ? [{ label, value }] : [])]}
          actions={item.origin === "auto"
            ? [{ key: "remove", label: t("authoringStyle.itemRemove"), icon: <Trash2 size={14} />, tone: "danger", onSelect: () => void run(() => api.removeItem({ workspaceId: workspaceId!, id: item.id }), "learned") }]
            : [{ key: "edit", label: t("authoringStyle.editLearned"), icon: <Icon name="edit" size={14} />, onSelect: startEditing }]} />
      </li>
    );
  };

  const learnedBlock = profile && workspaceId && (
    <Block title={t("authoringStyle.learned")} count={editing ? undefined : profile.items.length}
      meta={<Usage characters={editing ? learned.length : profile.usage.characters} limit={editing ? AUTHORING_STYLE_LEARNED_LIMIT : profile.usage.limit} t={t} />}
      actions={<>
        {!editing && <>
          <Button tone="ghost" size="sm" disabled={busy} onClick={startEditing}><Icon name="edit" size={14} />{t("authoringStyle.editLearned")}</Button>
          <Button tone="ghost" size="sm" disabled={busy || learnedDirty || !profile.canUndo} onClick={() => void run(() => api.undo(workspaceId))}><Undo2 size={14} aria-hidden="true" />{t("authoringStyle.undo")}</Button>
        </>}
        {fileMenu(t("authoringStyle.learned"), profile.generatedPath)}
      </>}>
      {editing ? (
        <Stack gap="sm">
          {/* The memo is edited as the Markdown file it is kept in; saving goes through the same adoption as an external edit. */}
          <TextArea id="authoring-style-learned" aria-label={t("authoringStyle.learned")} className={`ai-settings-textarea ${styles.textarea}`} rows={14}
            value={learned} maxLength={AUTHORING_STYLE_LEARNED_LIMIT} disabled={busy} placeholder={t("authoringStyle.empty")} autoFocus onChange={event => setLearned(event.target.value)} />
          <div className={styles.editorFooter}>
            <p className={styles.hint}>{t("authoringStyle.learnedHint")}</p>
            <Inline gap="sm">
              <Button tone="secondary" size="sm" disabled={busy} onClick={stopEditing}>{tCommon("actions.cancel")}</Button>
              <Button tone="primary" size="sm" disabled={busy || !learnedDirty} onClick={saveLearned}>{t("authoringStyle.saveLearned")}</Button>
            </Inline>
          </div>
        </Stack>
      ) : profile.items.length === 0 ? (
        <div className={styles.empty}><PenLine size={18} aria-hidden="true" /><span>{t("authoringStyle.empty")}</span></div>
      ) : (
        <Stack gap="lg">
          {AUTHORING_STYLE_SECTIONS.map(section => {
            const items = profile.items.filter(item => item.section === section);
            return items.length > 0 && (
              <Stack key={section} gap="xs">
                <h5 className={styles.sectionLabel}>{t(`authoringStyle.sections.${section}`)}<span>{items.length}</span></h5>
                <ul className={styles.list}>{items.map(itemRow)}</ul>
              </Stack>
            );
          })}
        </Stack>
      )}
    </Block>
  );

  const autoChanges = profile && profile.autoChanges.length > 0 && (
    <Disclosure data-testid="authoring-style-auto-changes" label={t("authoringStyle.autoChangesTitle", { count: profile.autoChanges.length })} summary={t("authoringStyle.autoChangesTitle", { count: profile.autoChanges.length })}>
      <Stack gap="sm">
        <p className={styles.hint}>{t("authoringStyle.autoChangesHint")}</p>
        <ul className={styles.list}>
          {/* Newest first. */}
          {[...profile.autoChanges].reverse().map(change => (
            <ChangeRow key={change.id} t={t} kind={change.kind} before={change.before} after={change.after}
              meta={[t(`authoringStyle.autoChangeReason.${change.reason}`), day(change.at)].filter(Boolean).join(" · ")}
              actions={<Button tone="ghost" size="sm" aria-label={t("authoringStyle.autoChangeRevertLabel", { text: change.before })} disabled={busy || learnedDirty}
                onClick={() => void run(() => api.revertAutoChange({ workspaceId: workspaceId!, id: change.id }), "learned")}><Undo2 size={14} aria-hidden="true" />{t("authoringStyle.autoChangeRevert")}</Button>} />
          ))}
        </ul>
      </Stack>
    </Disclosure>
  );

  const note = profile && (
    <Block title={t("authoringStyle.manual")} titleFor="authoring-style-note" meta={<Usage characters={content.length} limit={AUTHORING_STYLE_NOTE_LIMIT} t={t} />}
      actions={fileMenu(t("authoringStyle.manual"), profile.userPath, [{ key: "reload", label: t("authoringStyle.reload"), icon: <RotateCcw size={14} />, onSelect: () => void run(() => api.read(workspaceId), "all") }])}>
      <TextArea id="authoring-style-note" className={`ai-settings-textarea ${styles.noteTextarea}`} rows={5} value={content} maxLength={AUTHORING_STYLE_NOTE_LIMIT} disabled={busy} onChange={event => setContent(event.target.value)} />
      <Inline gap="sm" justify="end">
        <Button tone="primary" size="sm" disabled={busy || !dirty} onClick={() => void run(() => api.save({ workspaceId, content, expectedRevision: draftRevision }), "note")}>{t("authoringStyle.save")}</Button>
      </Inline>
    </Block>
  );

  return (
    <SettingsSection id={id} className="ai-settings-pane" title={t("authoringStyle.title")} description={t("authoringStyle.summary")}
      actions={profile && workspaceId && (
        <Button size="sm" disabled={busy || learnedDirty || !profile.enabled} onClick={() => void review()}>
          <RefreshCw size={14} className={reviewing ? styles.spin : undefined} aria-hidden="true" />{t(reviewing ? "authoringStyle.reviewing" : "authoringStyle.review")}
        </Button>
      )}>
      {error && <SettingsStatus tone="error">{t("authoringStyle.error")}</SettingsStatus>}
      {!profile ? <PaneSkeleton label={t("ai.loading")} /> : <Stack gap="xl">
        {switches}
        {sync}
        {notices && notices.length > 0 && <Stack gap="xs">{notices}</Stack>}
        {profile.blockedLines > 0 && <SettingsStatus tone="error">{t("authoringStyle.blocked", { count: profile.blockedLines })}</SettingsStatus>}
        {overview}
        {pending}
        {members}
        {learnedBlock}
        {autoChanges}
        {note}
        <div className={styles.dangerZone}>
          <Button tone="danger" size="sm" disabled={busy || dirty || learnedDirty || !manage} onClick={() => setConfirm("reset")}>{t("authoringStyle.reset")}</Button>
          <p className={styles.hint}>{t(workspaceId ? "authoringStyle.resetWorkspace" : "authoringStyle.resetGlobalShort")}</p>
        </div>
      </Stack>}
      <ConfirmModal open={confirm === "delete"} title={t("authoringStyle.syncDelete")} message={t("authoringStyle.syncDeleteConfirm")}
        onCancel={() => setConfirm(null)} onConfirm={() => { setConfirm(null); void run(() => api.deleteSynced(workspaceId), "all"); }} />
      <ConfirmModal open={confirm === "reset"} title={t("authoringStyle.reset")} message={t(workspaceId ? "authoringStyle.resetWorkspace" : "authoringStyle.resetGlobal")}
        onCancel={() => setConfirm(null)} onConfirm={() => { setConfirm(null); void run(() => api.reset(workspaceId), "all"); }} />
    </SettingsSection>
  );
}
