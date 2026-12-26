"use client";

import { Plus } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Inline, Inset, Stack } from "@/components/ui/layout";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { SearchField } from "@/components/ui/SearchField";
import { TextField } from "@/components/ui/TextField";
import { Checkbox, Radio } from "@/components/ui/Checkable";
import { useAppLocale, useT } from "@/lib/i18n/react";
import {
  AGENT_TOKEN_DEFAULT_DAYS,
  AGENT_TOKEN_MAX_DAYS,
  AGENT_TOKEN_MAX_NODES,
  hasVisibleAgentTokenName,
  isAgentTokenLabel,
  isAgentTokenLifetime,
  type AgentToken,
  type AgentTokenAccess,
  type AgentTokenBridge,
  type AgentTokenList,
  type AgentTokenTarget,
  type CreatedAgentToken,
  type CreateAgentToken,
} from "../model/agent-tokens";
import styles from "./agent-tokens.module.css";
import sharingStyles from "./sharing.module.css";

type RequestState<T> = { value: T } | { error: unknown } | null;
type OperationError = "loginRequired" | "limit" | "unsupported" | "loadError" | "createError" | "revokeError" | "targetsError";

function tokenStatus(token: AgentToken, now: number) {
  if (token.revokedAt !== null) return "revoked";
  return Date.parse(token.expiresAt) <= now ? "expired" : "active";
}

function errorKey(error: unknown, fallback: OperationError) {
  const message = error instanceof Error ? error.message : "";
  if (/\b(?:AUTH_REQUIRED|ACCOUNT_CHANGED|HTTP_401)\b/.test(message)) return "collaboration.agentTokens.loginRequired" as const;
  if (/\bAGENT_TOKEN_LIMIT\b/.test(message)) return "collaboration.agentTokens.limit" as const;
  if (/\bCOLLABORATION_NOT_CONFIGURED\b/.test(message)) return "collaboration.unconfigured" as const;
  // A sharing server from before agent tokens has no such route and answers the list with 404.
  if (fallback === "loadError" && /\b(?:NOT_FOUND|HTTP_404)\b/.test(message)) return "collaboration.agentTokens.unsupported" as const;
  return `collaboration.agentTokens.${fallback}` as const;
}

function targetPath(target: AgentTokenTarget, targets: Map<string, AgentTokenTarget>): string {
  const names = [target.name];
  const seen = new Set([target.id]);
  let parentId = target.parentId;
  while (parentId && !seen.has(parentId)) {
    const parent = targets.get(parentId);
    if (!parent) break;
    seen.add(parent.id);
    names.unshift(parent.name);
    parentId = parent.parentId;
  }
  return names.join(" / ");
}

export function AgentTokensDialog({ actorId, bridge, onClose }: {
  actorId: string;
  bridge: AgentTokenBridge;
  onClose: () => void;
}) {
  const t = useT("chrome");
  const common = useT("common");
  const locale = useAppLocale();
  const [tokens, setTokens] = useState<RequestState<AgentTokenList>>(null);
  const [targets, setTargets] = useState<RequestState<AgentTokenTarget[]>>(null);
  const [listAttempt, setListAttempt] = useState(0);
  const [targetAttempt, setTargetAttempt] = useState(0);
  const [issueOpen, setIssueOpen] = useState(false);
  const [revoking, setRevoking] = useState<AgentToken | "all" | null>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let active = true;
    void bridge.list(actorId).then(
      value => { if (active) setTokens({ value }); },
      error => { if (active) setTokens({ error }); },
    );
    return () => { active = false; };
  }, [actorId, bridge, listAttempt]);
  useEffect(() => {
    let active = true;
    void bridge.targets(actorId).then(
      value => { if (active) setTargets({ value }); },
      error => { if (active) setTargets({ error }); },
    );
    return () => { active = false; };
  }, [actorId, bridge, targetAttempt]);
  useEffect(() => {
    // Keep expiry labels current while the manager stays open.
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const reloadList = () => {
    setTokens(null);
    setListAttempt(attempt => attempt + 1);
  };
  const updateToken = (updated: AgentToken) => {
    setNow(Date.now());
    setTokens(current => ({ value: {
      tokens: [updated, ...(current && "value" in current ? current.value.tokens.filter(token => token.id !== updated.id) : [])],
      unreadable: current && "value" in current ? current.value.unreadable : 0,
    } }));
  };
  const targetMap = new Map(targets && "value" in targets ? targets.value.map(target => [target.id, target]) : []);
  const nameFor = (id: string) => {
    const target = targetMap.get(id);
    return target ? targetPath(target, targetMap) : t("collaboration.agentTokens.unavailableItem");
  };
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const listed = tokens && "value" in tokens ? tokens.value : undefined;
  // Tokens the list could not read may be active: revoking all covers them.
  const canRevokeAll = Boolean(listed && (listed.unreadable > 0 || listed.tokens.some(token => tokenStatus(token, now) === "active")));
  const tokenName = (token: AgentToken) => hasVisibleAgentTokenName(token.label) ? token.label : t("collaboration.agentTokens.unnamed");

  return (
    <>
      <ModalFrame open onDismiss={onClose}>
        <ModalHeader
          title={t("collaboration.agentTokens.title")}
          description={t("collaboration.agentTokens.description")}
          onClose={onClose}
          actions={<Button tone="primary" size="sm" disabled={!tokens || "error" in tokens} onClick={() => setIssueOpen(true)}>
            <Plus size={14} aria-hidden="true" />
            {t("collaboration.agentTokens.newToken")}
          </Button>}
        />
        <ModalBody>
          <Stack gap="md">
            {canRevokeAll && <Inline justify="end">
              <Button tone="danger" size="sm" onClick={() => setRevoking("all")}>{t("collaboration.agentTokens.revokeAll")}</Button>
            </Inline>}
            {!tokens && <p role="status" className={styles.note}>{t("collaboration.agentTokens.loading")}</p>}
            {tokens && "error" in tokens && (
              <Inline gap="md" wrap>
                <p className={sharingStyles.error} role="alert">{t(errorKey(tokens.error, "loadError"))}</p>
                <Button size="sm" onClick={reloadList}>{common("actions.reload")}</Button>
              </Inline>
            )}
            {listed && listed.unreadable > 0 && (
              <p className={styles.note} role="status">{t("collaboration.agentTokens.unreadable", { count: listed.unreadable })}</p>
            )}
            {listed && (listed.tokens.length === 0
              ? listed.unreadable === 0 && <p className={styles.note}>{t("collaboration.agentTokens.empty")}</p>
              : <Stack as="ul" gap="sm" className={styles.list}>
                  {listed.tokens.toSorted((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).map(token => {
                    const status = tokenStatus(token, now);
                    return (
                      <li key={token.id}>
                        <Inset className={styles.tokenRow}>
                          <Stack gap="sm">
                            <Inline justify="between" gap="md" wrap>
                              <Inline gap="sm" wrap>
                                <strong>{tokenName(token)}</strong>
                                <span className={styles.status} data-status={status}>{t(`collaboration.agentTokens.${status}`)}</span>
                              </Inline>
                              {status !== "revoked" && <Button tone="danger" size="sm" onClick={() => setRevoking(token)}
                                aria-label={t("collaboration.agentTokens.revokeLabel", { name: tokenName(token) })}>
                                {t("collaboration.agentTokens.revoke")}
                              </Button>}
                            </Inline>
                            <dl className={styles.details}>
                              <TokenDetail label={t("collaboration.agentTokens.access")} value={token.access === "write" && token.canCreate
                                ? t("collaboration.agentTokens.writeCreate") : t(`collaboration.agentTokens.${token.access}`)} />
                              <TokenDetail label={t("collaboration.agentTokens.scope")} value={token.nodeIds === null
                                ? t("collaboration.agentTokens.all")
                                : targets && "value" in targets
                                  ? token.nodeIds.map(nameFor).join("、")
                                  : t("collaboration.agentTokens.selectedCount", { count: token.nodeIds.length })} />
                            </dl>
                            <dl className={styles.details}>
                              <TokenDetail label={t("collaboration.agentTokens.createdAt")} value={dateFormat.format(new Date(token.createdAt))} />
                              <TokenDetail label={t("collaboration.agentTokens.lastUsedAt")} value={token.lastUsedAt
                                ? dateFormat.format(new Date(token.lastUsedAt)) : t("collaboration.agentTokens.unused")} />
                              <TokenDetail label={t("collaboration.agentTokens.expiresAt")} value={dateFormat.format(new Date(token.expiresAt))} />
                            </dl>
                          </Stack>
                        </Inset>
                      </li>
                    );
                  })}
                </Stack>)}
            {targets && "value" in targets && targets.value.length === 0 && (
              <p className={styles.note}>{t("collaboration.agentTokens.noSharedItems")}</p>
            )}
          </Stack>
        </ModalBody>
      </ModalFrame>
      {issueOpen && <IssueAgentTokenDialog
        targets={targets}
        retryTargets={() => { setTargets(null); setTargetAttempt(attempt => attempt + 1); }}
        create={input => bridge.create(actorId, input)}
        onCreated={updateToken}
        onClose={checkList => { setIssueOpen(false); if (checkList) reloadList(); }}
      />}
      {revoking && <RevokeAgentTokenDialog
        target={revoking}
        name={revoking === "all" ? "" : tokenName(revoking)}
        revoke={async () => {
          if (revoking === "all") {
            const value = await bridge.revokeAll(actorId);
            setTokens({ value });
          } else {
            updateToken(await bridge.revoke(actorId, revoking.id));
          }
          setRevoking(null);
        }}
        onClose={() => setRevoking(null)}
      />}
    </>
  );
}

function TokenDetail({ label, value }: { label: string; value: string }) {
  return <div><dt>{label}</dt><dd>{value}</dd></div>;
}

const BOT_NAMES = ["Grok Bot", "dots", "Claude Duet", "Muse"];

function IssueAgentTokenDialog({ targets, retryTargets, create, onCreated, onClose }: {
  targets: RequestState<AgentTokenTarget[]>;
  retryTargets: () => void;
  create: (input: CreateAgentToken) => Promise<CreatedAgentToken>;
  onCreated: (token: AgentToken) => void;
  onClose: (checkList: boolean) => void;
}) {
  const t = useT("chrome");
  const common = useT("common");
  const locale = useAppLocale();
  const fieldId = useId();
  const [name, setName] = useState("");
  const [access, setAccess] = useState<AgentTokenAccess>("write");
  const [canCreate, setCanCreate] = useState(false);
  const [scope, setScope] = useState<"all" | "selected">("all");
  const [checked, setChecked] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [days, setDays] = useState(String(AGENT_TOKEN_DEFAULT_DAYS));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ReturnType<typeof errorKey>>();
  const [issued, setIssued] = useState<CreatedAgentToken>();
  const secret = issued?.secret;
  const [copy, setCopy] = useState<"ready" | "copied" | "error">("ready");
  const copyButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (secret) copyButton.current?.focus();
  }, [secret]);
  const close = () => { if (!busy) onClose(failure === "collaboration.agentTokens.createError"); };
  const targetMap = new Map(targets && "value" in targets ? targets.value.map(target => [target.id, target]) : []);
  const nodeIds = checked.filter(id => targetMap.has(id));
  const atScopeLimit = nodeIds.length >= AGENT_TOKEN_MAX_NODES;
  const expiresInDays = Number(days);
  const validLabel = isAgentTokenLabel(name.trim());
  const invalidLabel = Boolean(name.trim()) && !validLabel;
  const valid = validLabel && isAgentTokenLifetime(expiresInDays) && (scope === "all" || nodeIds.length > 0);
  const filtered = Array.from(targetMap.values(), target => ({ ...target, path: targetPath(target, targetMap) }))
    .filter(target => target.path.toLocaleLowerCase(locale).includes(search.trim().toLocaleLowerCase(locale)))
    .sort((a, b) => a.path.localeCompare(b.path, locale));

  return (
    <ModalFrame open layer="nested" size="sm" onDismiss={close}>
      <ModalHeader title={t(secret ? "collaboration.agentTokens.issuedTitle" : "collaboration.agentTokens.newToken")}
        onClose={close} hideCloseButton={busy || Boolean(secret)} />
      <ModalBody>
        {secret ? (
          <Stack gap="md">
            {canCreate && !issued.token.canCreate && (
              <p role="alert" className={sharingStyles.error}>{t("collaboration.agentTokens.creationUnavailable")}</p>
            )}
            <p className={styles.note}>{t("collaboration.agentTokens.secretHint")}</p>
            <Inline gap="sm">
              <TextField type="text" readOnly aria-label={t("collaboration.agentTokens.secretLabel")}
                value={secret} onFocus={event => event.currentTarget.select()} className={sharingStyles.code} />
              <Button ref={copyButton} tone="primary" onClick={() => {
                void navigator.clipboard.writeText(secret).then(() => setCopy("copied"), () => setCopy("error"));
              }}>
                <Icon name="copy" size={14} />
                {t("collaboration.agentTokens.copy")}
              </Button>
            </Inline>
            {copy === "copied" && <p role="status" className={styles.note}>{t("collaboration.agentTokens.copied")}</p>}
            {copy === "error" && <p role="alert" className={sharingStyles.error}>{t("collaboration.agentTokens.copyFailed")}</p>}
            <p className={styles.note}>{t("collaboration.agentTokens.setupHint")}</p>
            <Inline justify="end"><Button onClick={close}>{common("actions.close")}</Button></Inline>
          </Stack>
        ) : (
          <form aria-busy={busy} onSubmit={event => {
            event.preventDefault();
            if (!valid || busy || failure) return;
            setBusy(true);
            void create({ label: name.trim(), access, ...(access === "write" && canCreate ? { canCreate: true } : {}),
              nodeIds: scope === "all" ? null : nodeIds, expiresInDays }).then(
              result => { onCreated(result.token); setIssued(result); },
              error => setFailure(errorKey(error, "createError")),
            ).finally(() => setBusy(false));
          }}>
            <Stack gap="lg">
              <Stack gap="xs">
                <label className={sharingStyles.field}>
                  <span>{t("collaboration.agentTokens.name")}</span>
                  <TextField value={name} onChange={event => setName(event.target.value)} disabled={busy} aria-invalid={invalidLabel}
                    aria-describedby={invalidLabel ? `${fieldId}-name-error` : undefined}
                    placeholder={t("collaboration.agentTokens.namePlaceholder")} data-modal-initial-focus="" />
                </label>
                {invalidLabel && <p id={`${fieldId}-name-error`} className={sharingStyles.error}>{t("collaboration.agentTokens.nameTooLong")}</p>}
                <Inline wrap>
                  {BOT_NAMES.map(bot => <Button key={bot} size="sm" disabled={busy} onClick={() => setName(bot)}>{bot}</Button>)}
                </Inline>
              </Stack>
              <fieldset className={styles.fieldset} disabled={busy}>
                <legend>{t("collaboration.agentTokens.access")}</legend>
                <Inline wrap>
                  {(["read", "write"] as const).map(value => <label key={value}>
                    <Radio name={`${fieldId}-access`} checked={access === value} onChange={() => { setAccess(value); setCanCreate(false); }} />
                    {t(`collaboration.agentTokens.${value}`)}
                  </label>)}
                </Inline>
                {access === "write" && <p className={styles.note}>{t("collaboration.agentTokens.writeHint")}</p>}
                {access === "write" && <label>
                  <Checkbox name="canCreate" checked={canCreate} onChange={event => setCanCreate(event.currentTarget.checked)} />
                  {t("collaboration.agentTokens.canCreate")}
                </label>}
              </fieldset>
              <fieldset className={styles.fieldset} disabled={busy}>
                <legend>{t("collaboration.agentTokens.scope")}</legend>
                <Inline wrap>
                  {(["all", "selected"] as const).map(value => <label key={value}>
                    <Radio name={`${fieldId}-scope`} checked={scope === value} onChange={() => setScope(value)} />
                    {t(`collaboration.agentTokens.${value}`)}
                  </label>)}
                </Inline>
                {scope === "all" ? <p className={styles.note}>{t("collaboration.agentTokens.allHint")}</p> : (
                  <Stack gap="sm">
                    {!targets && <p role="status" className={styles.note}>{t("collaboration.agentTokens.targetsLoading")}</p>}
                    {targets && "error" in targets && <Inline wrap>
                      <p role="alert" className={sharingStyles.error}>{t(errorKey(targets.error, "targetsError"))}</p>
                      <Button size="sm" onClick={retryTargets}>{common("actions.reload")}</Button>
                    </Inline>}
                    {targets && "value" in targets && (targetMap.size === 0
                      ? <p className={styles.note}>{t("collaboration.agentTokens.noSharedItems")}</p>
                      : <>
                          <p className={styles.note}>{t("collaboration.agentTokens.selectedHint")}</p>
                          <SearchField size="sm" aria-label={t("collaboration.agentTokens.searchTargets")}
                            placeholder={t("collaboration.agentTokens.searchTargets")} value={search} onChange={setSearch} disabled={busy} />
                          {filtered.length ? (
                            <Stack as="ul" gap="xs" className={`${styles.list} ${styles.targets}`}>
                              {filtered.map(target => {
                                const selected = nodeIds.includes(target.id);
                                return <li key={target.id}>
                                  <label className={styles.target}>
                                    <Checkbox checked={selected} disabled={atScopeLimit && !selected}
                                      onChange={event => {
                                        const enabled = event.currentTarget.checked;
                                        setChecked(previous => {
                                          if (!enabled) return previous.filter(id => id !== target.id);
                                          return previous.length < AGENT_TOKEN_MAX_NODES ? [...previous, target.id] : previous;
                                        });
                                      }} />
                                    <Stack gap="none">
                                      <span>{target.path}</span>
                                      <small className={styles.note}>{t(`collaboration.targetKind.${target.kind}`)}</small>
                                    </Stack>
                                  </label>
                                </li>;
                              })}
                            </Stack>
                          ) : <p className={styles.note}>{t("collaboration.agentTokens.noMatch")}</p>}
                          <p className={styles.note}>{t("collaboration.agentTokens.selectedCount", { count: nodeIds.length })}</p>
                          {atScopeLimit && <p className={styles.note} role="status">
                            {t("collaboration.agentTokens.scopeLimit", { limit: AGENT_TOKEN_MAX_NODES })}
                          </p>}
                        </>)}
                  </Stack>
                )}
              </fieldset>
              <label className={`${sharingStyles.field} ${styles.days}`}>
                <span>{t("collaboration.agentTokens.expiresInDays")}</span>
                <TextField type="number" min={1} max={AGENT_TOKEN_MAX_DAYS} step={1} value={days} required
                  disabled={busy} aria-describedby={`${fieldId}-days`} onChange={event => setDays(event.target.value)} />
                <small id={`${fieldId}-days`} className={styles.note}>{t("collaboration.agentTokens.daysHint")}</small>
              </label>
              {failure && <p role="alert" className={sharingStyles.error}>{t(failure)}</p>}
              <Inline justify="end" wrap>
                <Button onClick={close} disabled={busy}>{common("actions.cancel")}</Button>
                <Button type="submit" tone="primary" disabled={!valid || busy || Boolean(failure)}>
                  {t(busy ? "collaboration.agentTokens.issuing" : "collaboration.agentTokens.newToken")}
                </Button>
              </Inline>
            </Stack>
          </form>
        )}
      </ModalBody>
    </ModalFrame>
  );
}

function RevokeAgentTokenDialog({ target, name, revoke, onClose }: {
  target: AgentToken | "all";
  name: string;
  revoke: () => Promise<void>;
  onClose: () => void;
}) {
  const t = useT("chrome");
  const common = useT("common");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReturnType<typeof errorKey>>();
  const close = () => { if (!busy) onClose(); };
  const all = target === "all";
  return (
    <ModalFrame open layer="nested" size="sm" onDismiss={close}>
      <ModalHeader
        title={all ? t("collaboration.agentTokens.revokeAllTitle") : t("collaboration.agentTokens.revokeTitle", { name })}
        description={t(all ? "collaboration.agentTokens.revokeAllDescription" : "collaboration.agentTokens.revokeDescription")}
        onClose={close} hideCloseButton={busy} />
      <ModalBody aria-busy={busy}>
        <Stack gap="md">
          {error && <p className={sharingStyles.error} role="alert">{t(error)}</p>}
          <Inline gap="sm" justify="end">
            <Button onClick={close} disabled={busy} data-modal-initial-focus="">{common("actions.cancel")}</Button>
            <Button tone="danger-solid" disabled={busy} onClick={() => {
              setBusy(true);
              setError(undefined);
              void revoke().catch(cause => setError(errorKey(cause, "revokeError"))).finally(() => setBusy(false));
            }}>{t(all ? "collaboration.agentTokens.revokeAll" : "collaboration.agentTokens.revoke")}</Button>
          </Inline>
        </Stack>
      </ModalBody>
    </ModalFrame>
  );
}
