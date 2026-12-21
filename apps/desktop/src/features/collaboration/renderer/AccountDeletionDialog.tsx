"use client";

import { Loader2, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { Inline, Stack } from "@/components/ui/layout";
import { Checkbox } from "@/components/ui/Checkable";
import { useT } from "@/lib/i18n/react";
import {
  ACCOUNT_DELETION_SUPPORT_CONTACT,
  ACCOUNT_DELETION_SUPPORT_URL,
  accountDeletionNeeds,
  type AccountDeletionFailure,
  type AccountDeletionPreview,
} from "../model/account-deletion";
import type { AccountDeletionBridge } from "../model/bridge";
import styles from "./account-deletion.module.css";

type Phase =
  | { state: "loading" }
  | { state: "ready"; preview: AccountDeletionPreview; changed?: boolean }
  | { state: "deleting"; preview: AccountDeletionPreview }
  | { state: "failed"; failure: AccountDeletionFailure; preview?: AccountDeletionPreview };

/**
 * Confirms deleting the signed-in account: what goes, what stays on this device, and, after an explicit
 * check each, shared materials other people are members of and a subscription that still bills.
 */
export function AccountDeletionDialog({ actorId, bridge, onClose, onDeleted, openExternal }: {
  actorId: string;
  bridge: AccountDeletionBridge;
  onClose: () => void;
  /** The server deleted the account (now or before). The host signs out and returns to the start. */
  onDeleted: () => void | Promise<void>;
  openExternal?: (url: string) => void;
}) {
  const t = useT("chrome");
  const [phase, setPhase] = useState<Phase>({ state: "loading" });
  const [understood, setUnderstood] = useState(false);
  const [sharedAgreed, setSharedAgreed] = useState(false);
  const [subscriptionAgreed, setSubscriptionAgreed] = useState(false);

  // 開いた側が描き直すたびに変わる関数なので、問い合わせのやり直しの理由にしない。
  const onDeletedRef = useRef(onDeleted);
  useEffect(() => { onDeletedRef.current = onDeleted; }, [onDeleted]);
  const request = useCallback(() => {
    void bridge.preview(actorId).then(result => {
      if (result.state === "ready") setPhase({ state: "ready", preview: result.preview });
      else if (result.state === "deleted") void onDeletedRef.current();
      else setPhase({ state: "failed", failure: result });
    }).catch(() => setPhase({ state: "failed", failure: { state: "rejected", code: "UNKNOWN" } }));
  }, [actorId, bridge]);
  useEffect(request, [request]);
  const load = () => { setPhase({ state: "loading" }); request(); };

  const preview = phase.state === "loading" ? undefined : phase.preview;
  const needs = preview ? accountDeletionNeeds(preview) : { sharedMaterials: false, subscription: false };
  const ready = understood && (!needs.sharedMaterials || sharedAgreed) && (!needs.subscription || subscriptionAgreed);
  const busy = phase.state === "loading" || phase.state === "deleting";

  const remove = () => {
    if (!preview || !ready) return;
    setPhase({ state: "deleting", preview });
    void bridge.delete(actorId, { deleteSharedMaterials: sharedAgreed, cancelSubscription: subscriptionAgreed }).then(result => {
      if (result.state === "deleted") return onDeleted();
      if (result.state === "confirm") {
        // The server found more than the preview showed (e.g. someone just joined). Nothing was deleted.
        if (result.reason === "OWNED_SHARED_MATERIALS") setSharedAgreed(false);
        else setSubscriptionAgreed(false);
        setPhase({ state: "ready", preview: result.preview, changed: true });
        return;
      }
      setPhase({ state: "failed", failure: result, preview });
    }).catch(() => setPhase({ state: "failed", failure: { state: "interrupted", retryAfterMs: 0 }, preview }));
  };

  const failure = phase.state === "failed" ? phase.failure : undefined;
  const subscriptionUntil = preview?.subscription.proUntil && Number.isFinite(Date.parse(preview.subscription.proUntil))
    ? new Date(preview.subscription.proUntil).toLocaleDateString()
    : null;

  return (
    <ModalFrame open size="md" onDismiss={() => { if (phase.state !== "deleting") onClose(); }}>
      <ModalHeader title={t("collaboration.accountDeletion.title")} description={t("collaboration.accountDeletion.description")} onClose={onClose} />
      <ModalBody>
        <Stack gap="lg" className={styles.body} data-testid="account-deletion">
          {phase.state === "loading" && <p role="status" className={styles.note}>{t("collaboration.accountDeletion.loading")}</p>}

          {failure && <div role="alert" className={styles.failure} data-failure={failure.state}>
            <p>{t(`collaboration.accountDeletion.failure.${failure.state}`)}</p>
            <p>{t("collaboration.accountDeletion.support", { contact: ACCOUNT_DELETION_SUPPORT_CONTACT })}</p>
            {openExternal && <Button size="sm" tone="ghost" onClick={() => openExternal(ACCOUNT_DELETION_SUPPORT_URL)}>
              {t("collaboration.accountDeletion.openPrivacyPolicy")}
            </Button>}
          </div>}

          {preview && <>
            <section className={styles.section}>
              <h3>{t("collaboration.accountDeletion.deletedHeading")}</h3>
              <ul>
                <li>{t("collaboration.accountDeletion.deleted.sharedMaterials")}</li>
                <li>{t("collaboration.accountDeletion.deleted.membership")}</li>
                <li>{t("collaboration.accountDeletion.deleted.agentTokens")}</li>
                <li>{t("collaboration.accountDeletion.deleted.profile")}</li>
                <li>{t("collaboration.accountDeletion.deleted.subscription")}</li>
              </ul>
            </section>
            <section className={styles.section}>
              <h3>{t("collaboration.accountDeletion.keptHeading")}</h3>
              <ul>
                <li>{t("collaboration.accountDeletion.kept.localMaterials")}</li>
                <li>{t("collaboration.accountDeletion.kept.comments")}</li>
              </ul>
            </section>

            {phase.state === "ready" && phase.changed && <p role="alert" className={styles.changed}>{t("collaboration.accountDeletion.changed")}</p>}

            {needs.sharedMaterials && <section className={styles.attention} data-testid="account-deletion-shared">
              <h3>{t("collaboration.accountDeletion.shared.heading")}</h3>
              <p>{t("collaboration.accountDeletion.shared.description")}</p>
              <ul className={styles.materials}>
                {preview.ownedSharedMaterials.map(item => <li key={item.catalogNodeId}>
                  <span className={styles.materialName}>{item.name || t("collaboration.accountDeletion.shared.untitled")}</span>
                  <span className={styles.materialMeta}>
                    {t(`collaboration.accountDeletion.shared.kind.${item.kind}`)}
                    {" · "}
                    {t("collaboration.accountDeletion.shared.members", { count: item.members })}
                  </span>
                </li>)}
              </ul>
              <label className={styles.check}>
                <Checkbox name="deleteSharedMaterials" checked={sharedAgreed} disabled={busy}
                  onChange={event => setSharedAgreed(event.currentTarget.checked)} />
                {t("collaboration.accountDeletion.shared.confirm")}
              </label>
            </section>}

            {needs.subscription && <section className={styles.attention} data-testid="account-deletion-subscription">
              <h3>{t("collaboration.accountDeletion.subscription.heading")}</h3>
              <p>{subscriptionUntil
                ? t("collaboration.accountDeletion.subscription.descriptionUntil", { date: subscriptionUntil })
                : t("collaboration.accountDeletion.subscription.description")}</p>
              <label className={styles.check}>
                <Checkbox name="cancelSubscription" checked={subscriptionAgreed} disabled={busy}
                  onChange={event => setSubscriptionAgreed(event.currentTarget.checked)} />
                {t("collaboration.accountDeletion.subscription.confirm")}
              </label>
            </section>}

            <label className={styles.check}>
              <Checkbox name="understood" checked={understood} disabled={busy}
                onChange={event => setUnderstood(event.currentTarget.checked)} />
              {t("collaboration.accountDeletion.understood")}
            </label>
          </>}

          <Inline justify="end" gap="sm">
            <Button data-modal-initial-focus tone="secondary" disabled={phase.state === "deleting"} onClick={onClose}>
              {t("collaboration.accountDeletion.cancel")}
            </Button>
            {failure && !preview && failure.state !== "unavailable" && <Button tone="secondary" onClick={load}>
              {t("collaboration.accountDeletion.retry")}
            </Button>}
            {preview && <Button tone="danger-solid" disabled={!ready || busy} onClick={remove}>
              {phase.state === "deleting"
                ? <Loader2 className={styles.spin} size={14} aria-hidden="true" />
                : <Trash2 size={14} aria-hidden="true" />}
              {t(phase.state === "deleting" ? "collaboration.accountDeletion.deleting" : "collaboration.accountDeletion.confirm")}
            </Button>}
          </Inline>
        </Stack>
      </ModalBody>
    </ModalFrame>
  );
}
