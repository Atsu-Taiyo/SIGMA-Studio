"use client";

import { KeyRound, LogIn, LogOut, Sparkles, Trash2, UserPen } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Stack } from "@/components/ui/layout";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { navigateToAppRoute, prepareAppNavigation } from "@/lib/app-navigation";
import { useT } from "@/lib/i18n/react";
import type { CollaborationInfo } from "../model/bridge";
import type { ServerCollaborationCapabilities } from "../model/catalog";
import { collaborationPlanState } from "../model/plan";
import { AccountDeletionDialog } from "./AccountDeletionDialog";
import { AgentTokensDialog } from "./AgentTokensDialog";
import { CollaborationPlanDialog } from "./CollaborationPlanDialog";
import { CollaborationProfileDialog } from "./CollaborationProfileDialog";
import { CollaborationProfileAvatar, collaborationProfileLabel } from "./CollaborationProfileAvatar";
import planStyles from "./plan.module.css";
import styles from "./sharing.module.css";

export function CollaborationAccountControl({ info, refresh }: {
  info: CollaborationInfo;
  refresh: () => Promise<void>;
}) {
  const t = useT("chrome");
  const bridge = getDesktopBridge()?.collaboration;
  const catalog = getDesktopBridge()?.sharedCatalog;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [planStatus, setPlanStatus] = useState<{ actorId: string; capabilities?: ServerCollaborationCapabilities }>();
  const [recovered, setRecovered] = useState<{ saved: number; failed: number } | null>(null);
  const [locked, setLocked] = useState<{ actorId: string; count: number } | null>(null);
  const actorId = info.user?.actorId;
  const capabilities = planStatus && planStatus.actorId === actorId ? planStatus.capabilities : undefined;
  const setCapabilities = useCallback((next?: ServerCollaborationCapabilities) => {
    if (actorId) setPlanStatus({ actorId, capabilities: next });
  }, [actorId]);
  const [planOpen, setPlanOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [agentTokenActor, setAgentTokenActor] = useState<string | null>(null);
  const [deletionActor, setDeletionActor] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const accountButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!catalog || !agentTokenActor) return;
    return catalog.onChange(status => {
      if (status.actorId !== agentTokenActor) setAgentTokenActor(null);
    });
  }, [catalog, agentTokenActor]);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", close);
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        accountButton.current?.focus();
      }
    };
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", escape);
    };
  }, [open]);
  useEffect(() => {
    if (!catalog || !actorId) return;
    let active = true;
    const updatePlan = (status: Awaited<ReturnType<typeof catalog.status>>) => {
      if (active && status.actorId === actorId) setCapabilities(status.state === "ready" ? status.capabilities : undefined);
    };
    const refreshPlan = () => { void catalog.refresh().then(updatePlan).catch(() => { if (active) setCapabilities(undefined); }); };
    window.addEventListener("focus", refreshPlan);
    const unsubscribe = catalog.onChange(updatePlan);
    void catalog.status().then(updatePlan).catch(() => { if (active) setCapabilities(undefined); });
    return () => { active = false; unsubscribe(); window.removeEventListener("focus", refreshPlan); };
  }, [catalog, actorId, setCapabilities]);
  useEffect(() => {
    if (!open || !actorId || !catalog?.lockedDocumentCount) return;
    let generation = 0;
    const update = () => {
      const request = ++generation;
      void catalog.lockedDocumentCount!().then(count => {
        if (request === generation) setLocked({ actorId, count });
      }).catch(() => { if (request === generation) setLocked(null); });
    };
    update();
    const unsubscribe = catalog.onChange(update);
    window.addEventListener("focus", update);
    return () => { generation++; unsubscribe(); window.removeEventListener("focus", update); };
  }, [open, actorId, catalog]);
  if (!bridge || !info.configured) return null;
  if (!info.user) {
    return <div className={styles.accountControl}>
        <Button
          size="sm"
          tone="ghost"
          className={styles.loginButton}
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setError(false);
            void bridge.signInWithGoogle()
              .then(refresh)
              .catch((cause: unknown) => {
                if (!(cause instanceof Error && cause.message.includes("AUTH_CANCELLED"))) setError(true);
              })
              .finally(() => setBusy(false));
          }}
        >
          <LogIn size={15} aria-hidden="true" />
          {busy ? t("collaboration.waitingForGoogle") : t("collaboration.login")}
        </Button>
        {error && <span className={styles.authError} role="alert">{t("collaboration.error")}</span>}
      </div>;
  }
  const name = collaborationProfileLabel(info.user, t("collaboration.googleAccount"));
  // Main has signed out already. Back to the start, after this window saved what it holds.
  const accountDeleted = async () => {
    setDeletionActor(null);
    await refresh().catch(() => {});
    if (await prepareAppNavigation().catch(() => false)) navigateToAppRoute("/workspace");
  };
  const plan = collaborationPlanState(capabilities);
  // Plan display follows the server's hierarchy entitlement; a failed read only hides it.
  const loadPlan = () => {
    if (!catalog) return;
    void catalog.refresh()
      .then((status) => setCapabilities(status.state === "ready" && status.actorId === actorId ? status.capabilities : undefined))
      .catch(() => setCapabilities(undefined));
  };
  return (
    <div className={styles.account} ref={root}>
      <button
        ref={accountButton}
        type="button"
        className={plan === "pro" ? `${styles.accountButton} ${styles.accountButtonPro}` : styles.accountButton}
        title={name}
        aria-label={t("collaboration.accountLabel", { name })}
        aria-expanded={open}
        onClick={() => {
          if (!open) { setLocked(null); setRecovered(null); loadPlan(); }
          setOpen(!open);
        }}
      >
        <CollaborationProfileAvatar profile={info.user} label={name} />
        {plan === "pro" && <span className={styles.accountProBadge}>{t("collaboration.plan.menuLabel.pro")}</span>}
      </button>
      {open && (
        <div className={styles.accountMenu} role="dialog" aria-label={t("collaboration.accountLabel", { name })}>
          <div className={styles.accountNameRow}>
            <strong>{name}</strong>
            {plan === "pro" && <span className={styles.accountMenuProBadge}>{t("collaboration.plan.menuLabel.pro")}</span>}
          </div>
          {capabilities?.paymentWarning && <p role="alert">{t("collaboration.plan.paymentWarning")}</p>}
          {locked && locked.actorId === actorId && locked.count > 0 && <Button tone="ghost" disabled={busy} onClick={() => {
            setBusy(true); setError(false); setRecovered(null);
            void catalog?.recoverLocked().then(async result => {
              setRecovered(result);
              const count = await catalog.lockedDocumentCount?.();
              setLocked(count === undefined || !actorId ? null : { actorId, count });
              await refresh();
            }).catch(() => setError(true)).finally(() => setBusy(false));
          }}>{t("collaboration.plan.recovery")}</Button>}
          {recovered && <p role="status">{t("collaboration.plan.recovered", recovered)}</p>}
          {info.user.email && info.user.email !== name ? <span>{info.user.email}</span> : null}
          {bridge.updateProfile && (
            <Button
              size="sm"
              tone="ghost"
              onClick={() => {
                setOpen(false);
                setProfileOpen(true);
              }}
            >
              <UserPen size={15} aria-hidden="true" />
              {t("collaboration.editProfile")}
            </Button>
          )}
          {bridge.agentTokens && (
            <Button
              size="sm"
              tone="ghost"
              onClick={() => {
                accountButton.current?.focus();
                setOpen(false);
                setAgentTokenActor(actorId ?? null);
              }}
            >
              <KeyRound size={15} aria-hidden="true" />
              {t("collaboration.agentTokens.title")}
            </Button>
          )}
          {plan !== "unavailable" && plan !== "pro" && (
            <Stack gap="xs" className={planStyles.menuPlan}>
              <span>{t(`collaboration.plan.menuLabel.${plan}`)}</span>
              <Button
                size="sm"
                tone="ghost"
                onClick={() => {
                  setOpen(false);
                  setPlanOpen(true);
                }}
              >
                <Sparkles size={15} aria-hidden="true" />
                {t(plan === "free" ? "collaboration.plan.upgrade" : "collaboration.plan.viewPlan")}
              </Button>
            </Stack>
          )}
          <Button
            size="sm"
            tone="ghost"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setError(false);
              void bridge.signOut()
                .then(refresh)
                .then(() => setOpen(false))
                .catch(() => setError(true))
                .finally(() => setBusy(false));
            }}
          >
            <LogOut size={15} aria-hidden="true" />
            {t("collaboration.signOut")}
          </Button>
          {bridge.accountDeletion && (
            <Button
              size="sm"
              tone="danger"
              disabled={busy}
              onClick={() => {
                accountButton.current?.focus();
                setOpen(false);
                setDeletionActor(actorId ?? null);
              }}
            >
              <Trash2 size={15} aria-hidden="true" />
              {t("collaboration.accountDeletion.menu")}
            </Button>
          )}
          {error && <span className={styles.error} role="alert">{t("collaboration.error")}</span>}
        </div>
      )}
      {deletionActor && deletionActor === actorId && bridge.accountDeletion && (
        <AccountDeletionDialog
          actorId={deletionActor}
          bridge={bridge.accountDeletion}
          onClose={() => setDeletionActor(null)}
          onDeleted={accountDeleted}
          openExternal={(url) => { void getDesktopBridge()?.shell.openExternal(url); }}
        />
      )}
      {profileOpen && (
        <CollaborationProfileDialog user={info.user} onClose={() => setProfileOpen(false)} onSaved={refresh} />
      )}
      {agentTokenActor && agentTokenActor === actorId && bridge.agentTokens && (
        <AgentTokensDialog actorId={agentTokenActor} bridge={bridge.agentTokens} onClose={() => setAgentTokenActor(null)} />
      )}
      {planOpen && plan !== "unavailable" && (
        <CollaborationPlanDialog billingAvailable={capabilities?.billingAvailable} plan={plan} onClose={() => setPlanOpen(false)} />
      )}
    </div>
  );
}

/** Workspace-route host backed by the same main-process auth authority as the editor. */
export function WorkspaceCollaborationAccount() {
  const bridge = getDesktopBridge()?.collaboration;
  const [info, setInfo] = useState<CollaborationInfo | null>(null);
  const refresh = useCallback(async () => {
    setInfo(bridge ? await bridge.info() : { configured: false, user: null, sessions: [], restrictedFileIds: [] });
  }, [bridge]);
  useEffect(() => {
    let mounted = true;
    if (!bridge) {
      queueMicrotask(() => { if (mounted) setInfo({ configured: false, user: null, sessions: [], restrictedFileIds: [] }); });
    } else {
      void bridge.info().then((next) => { if (mounted) setInfo(next); });
    }
    return () => { mounted = false; };
  }, [bridge]);
  return info ? <CollaborationAccountControl info={info} refresh={refresh} /> : null;
}
