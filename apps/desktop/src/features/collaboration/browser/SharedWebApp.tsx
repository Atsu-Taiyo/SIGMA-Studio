"use client";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { Search } from "lucide-react";
import { EditorShell } from "@/components/editor/EditorShell";
import { FLUSH_OVERLAY_CHANGES_EVENT } from "@/components/editor/page-overlay-types";
import { commitAllInlineMathDrafts } from "@/components/tiptap/inline-math-draft-commit";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { APP_READY_EVENT } from "@/components/StartupSplash";
import type { SigmaDocument } from "@/features/document";
import { resolveDocumentTitle } from "@/lib/document-title";
import { useT } from "@/lib/i18n/react";
import { isQuotaExceeded } from "@/lib/runtime/browser/browser-library";
import type { DocumentSessionHost } from "@/features/document-session/contracts";
import type { CollaborationProfile, SessionInfo } from "../model/bridge";
import type { CatalogNode } from "../model/catalog";
import { AccountDeletionDialog } from "../renderer/AccountDeletionDialog";
import { RendererDocumentSession } from "../renderer/session";
import { BrowserSharedClient, webRequest } from "./client";
import { createSharedBrowserStore } from "./journal";
import { CopyNotKept, KeptCopies, type KeptCopy } from "./kept-copies";
import { KeptCopyList, SaveCopyButton } from "./KeptCopyList";
import styles from "./SharedWebApp.module.css";

function locationName(node: CatalogNode, nodes: CatalogNode[]): string {
  const result: string[] = [], seen = new Set([node.id]);
  let parent = node.parentId;
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const item = nodes.find(item => item.id === parent);
    if (!item) break;
    result.unshift(item.name); parent = item.parentId;
  }
  return result.join(" / ");
}

/** A figure that was grabbed in the text moves only after it is let go, some renders later (`useOverlayPreviewHandoff`). */
const DRAG_END_MS = 100;

/**
 * Tells the editor's session what the client says. What the window still holds is written before the editor stops for another version
 * (MISS.md R44, as `stopInput` of `DesktopEditor`): the drag that is being made, a formula in an open field, a moved shape. The version
 * that it was written on takes it (`BrowserSharedClient`), so that it is in the copy.
 */
function listen(client: BrowserSharedClient, session: RendererDocumentSession): () => void {
  const pressed = new Set<number>();
  let stop: (() => void) | undefined;
  // Counted from when the window has done what it is busy with.
  const stopSoon = () => setTimeout(() => setTimeout(() => { if (!pressed.size) stop?.(); }, DRAG_END_MS));
  const press = (event: PointerEvent) => { if (event.target instanceof Element && event.target.closest(".page-canvas")) pressed.add(event.pointerId); };
  const release = (event: PointerEvent) => { if (pressed.delete(event.pointerId)) stopSoon(); };
  window.addEventListener("pointerdown", press, true); window.addEventListener("pointerup", release, true); window.addEventListener("pointercancel", release, true);
  const unsubscribe = client.bridge.onEvent(event => {
    if (event.type !== "status" || event.status !== "epoch-error") return session.receive(event);
    stop = () => {
      stop = undefined;
      try {
        if (session.writable) {
          flushSync(commitAllInlineMathDrafts);
          window.dispatchEvent(new CustomEvent(FLUSH_OVERLAY_CHANGES_EVENT));
        }
      } finally {
        // `held`: here the next version opens with a button only, so the editor does not wait for it.
        session.receive({ ...event, detail: { pendingOperations: 0, pendingAssets: 0, ...event.detail, held: true } });
      }
    };
    stopSoon();
  });
  return () => {
    stop = undefined; unsubscribe();
    window.removeEventListener("pointerdown", press, true); window.removeEventListener("pointerup", release, true); window.removeEventListener("pointercancel", release, true);
  };
}

/** Why the editor stopped, with the way on. After that, where the edits are that did not come along. `failed`: they could not be kept. */
function VersionNotice({ session, kept, failed, busy, onOpen }: { session: RendererDocumentSession; kept: KeptCopy | null; failed: boolean; busy: boolean; onOpen: () => void }) {
  const t = useT("workspace"), tc = useT("chrome");
  const subscribe = (listener: () => void) => session.subscribeStatus(listener);
  const moved = useSyncExternalStore(subscribe, () => session.status, () => session.status) === "epoch-error";
  const unsent = useSyncExternalStore(subscribe, () => session.syncDetail, () => session.syncDetail)?.pendingOperations;
  if (moved) return <>
    <span role="alert"><strong>{tc("collaboration.status.epoch-error")}</strong>{unsent && !failed ? <> {t("webShared.kept.unsentNote")}</> : null}</span>
    <Button size="sm" tone="primary" onClick={onOpen} disabled={busy}>{tc("collaboration.reload")}</Button>
  </>;
  return kept && <>
    <span role="status">{t("webShared.kept.made", { title: resolveDocumentTitle(kept.document) })}</span>
    <SaveCopyButton document={kept.document} />
  </>;
}

export function SharedWebApp() {
  const t = useT("workspace");
  const tc = useT("chrome");
  const [client, setClient] = useState<BrowserSharedClient | null>(null);
  const clientRef = useRef<BrowserSharedClient | null>(null);
  const [nodes, setNodes] = useState<CatalogNode[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  /** `view`: every opening is a new editor. `kept`: what could not be sent before it, and is in a copy now. */
  const [opened, setOpened] = useState<{ info: SessionInfo; session: RendererDocumentSession; view: number; kept: KeptCopy | null } | null>(null);
  const views = useRef(0);
  const [copies, setCopies] = useState<KeptCopy[]>([]);
  const copiesRef = useRef<KeptCopies | null>(null);
  const madeCopy = useRef<KeptCopy | null>(null);
  /** What could be neither sent nor kept. It is still in the journal, and can go into a file from here. */
  const [notKept, setNotKept] = useState<SigmaDocument | null>(null);
  const [deleting, setDeleting] = useState(false);
  const openedRef = useRef(opened);
  useEffect(() => { openedRef.current = opened; }, [opened]);

  useEffect(() => {
    let active = true;
    void webRequest<{ user: CollaborationProfile }>("/api/auth/session").then(async result => {
      if (!active) return;
      const kept = copiesRef.current = new KeptCopies(result.user.actorId);
      const next = new BrowserSharedClient(result.user, { ...createSharedBrowserStore(), async keepCopy(document) {
        const copy = madeCopy.current = await kept.keep(document);
        setCopies(copies => [copy, ...copies.filter(({ id }) => id !== copy.id)]);
      } });
      clientRef.current = next; setClient(next);
      void kept.list().then(copies => { if (active) setCopies(copies); }, () => { if (active) setError(t("webShared.kept.loadFailed")); });
      try { const catalog = await next.catalog(); if (active) setNodes(catalog); }
      catch (error) {
        // Report only a machine code/type, never catalog data or credentials.
        console.error("Shared catalog request failed", error instanceof Error && /^[A-Z][A-Z0-9_]*$/.test(error.message) ? error.message : error instanceof Error ? error.name : "UNKNOWN_ERROR");
        if (active) setError(t("webShared.loadFailed"));
      }
    }).catch((error: unknown) => {
      if (active && !(error instanceof Error && error.message === "AUTH_REQUIRED"))
        setError(t(error instanceof Error && error.message === "WEB_NOT_CONFIGURED" ? "webShared.notConfigured" : "webShared.loadFailed"));
    }).finally(() => { if (active) { setBusy(false); window.dispatchEvent(new Event(APP_READY_EVENT)); } });
    return () => {
      active = false;
      const session = openedRef.current?.session, current = clientRef.current;
      clientRef.current = null;
      current?.visible(null);
      void (async () => {
        try { await session?.flush(); }
        finally { session?.destroy(); await current?.close(); }
      })().catch(() => {});
    };
  }, [t]);
  const run = useCallback(async (action: () => Promise<void>) => {
    setBusy(true); setError(null); setNotKept(null);
    try { await action(); }
    catch (error) {
      const full = error instanceof Error && isQuotaExceeded(error.cause);
      if (error instanceof CopyNotKept) {
        setNotKept(error.document);
        setError(t(full ? "webShared.kept.noRoom" : "webShared.kept.failed"));
      } else if (full) setError(t("webShared.noRoom"));
      else setError(t(error instanceof Error && error.message === "DOCUMENT_ALREADY_OPEN" ? "webShared.alreadyOpen" : "webShared.actionFailed"));
    }
    finally { setBusy(false); }
  }, [t]);
  const refresh = () => void run(async () => { if (client) setNodes(await client.catalog()); });
  const login = () => void run(async () => {
    const result = await webRequest<{ url: string }>("/api/auth/login", {}), url = new URL(result.url);
    if (url.pathname !== "/auth/v1/authorize" || url.username || url.password || !["https:", "http:"].includes(url.protocol)) throw new Error("INVALID_AUTH_URL");
    location.assign(url.href);
  });
  const leave = () => void run(async () => {
    if (!client || !opened) return;
    await opened.session.flush(); client.visible(null); opened.session.destroy(); await client.release(opened.info.binding.localFileId); setOpened(null); setNodes(await client.catalog());
  });
  const logout = () => void run(async () => {
    if (opened) { await opened.session.flush(); await client?.flush(opened.info.binding.localFileId, true); }
    await webRequest("/api/auth/logout", {});
    opened?.session.destroy(); await client?.close(); clientRef.current = null;
    setOpened(null); setClient(null); setNodes([]);
  });
  // The server has deleted the account and the web server dropped this browser's session: back to sign-in.
  const accountDeleted = async () => {
    setDeleting(false);
    await client?.close().catch(() => {}); clientRef.current = null;
    setOpened(null); setClient(null); setNodes([]);
  };
  const show = async (client: BrowserSharedClient, opening: Promise<SessionInfo>, former?: RendererDocumentSession) => {
    madeCopy.current = null;
    const info = await opening;
    former?.destroy();
    setOpened({ info, session: new RendererDocumentSession(info, client.bridge), view: ++views.current, kept: madeCopy.current });
  };
  const open = (node: CatalogNode) => void run(async () => {
    if (client && node.sharedDocumentId) await show(client, client.open(node.sharedDocumentId));
  });
  /** Opens the version that the material went on to. All that was written here has reached the journal first, and what was not sent a copy. */
  const openNewVersion = () => void run(async () => {
    if (!client || !opened) return;
    await opened.session.flush();
    await show(client, client.follow(opened.info.binding.localFileId), opened.session);
  });
  const removeCopy = (copy: KeptCopy) => void copiesRef.current?.remove(copy.id).then(
    () => setCopies(copies => copies.filter(({ id }) => id !== copy.id)), () => setError(t("webShared.kept.removeFailed")));
  useEffect(() => {
    if (!client || !opened) return;
    return listen(client, opened.session);
  }, [client, opened]);
  useEffect(() => {
    if (!client) return;
    const visible = () => client.visible(document.visibilityState === "hidden" ? null : opened?.info.binding.localFileId ?? null);
    const hide = () => client.visible(null);
    const compositionStart = () => opened?.session.composition(true);
    const compositionEnd = () => opened?.session.composition(false);
    document.addEventListener("visibilitychange", visible); window.addEventListener("online", visible); window.addEventListener("pagehide", hide);
    window.addEventListener("compositionstart", compositionStart, true); window.addEventListener("compositionend", compositionEnd, true);
    visible();
    return () => {
      client.visible(null); document.removeEventListener("visibilitychange", visible); window.removeEventListener("online", visible); window.removeEventListener("pagehide", hide);
      window.removeEventListener("compositionstart", compositionStart, true); window.removeEventListener("compositionend", compositionEnd, true);
    };
  }, [client, opened]);
  const host = useMemo<DocumentSessionHost>(() => ({
    get: file => opened?.info.binding.localFileId === file ? opened.session : undefined,
    isReadOnly: file => opened?.info.binding.localFileId !== file,
  }), [opened]);
  const initialDocument = useMemo(() => opened?.session.project(), [opened]);
  const files = nodes.filter(node => node.kind === "document" && `${node.name} ${locationName(node, nodes)}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  if (opened && client) return <div className={styles.editor}>
    <div className={styles.editorNavigation}><Button size="sm" onClick={leave} disabled={busy}><Icon name="back" size={14} />{t("webShared.back")}</Button>
      <VersionNotice session={opened.session} kept={opened.kept} failed={Boolean(notKept)} busy={busy} onOpen={openNewVersion} />
      {error && <span role="alert">{error}</span>}{notKept && <SaveCopyButton document={notKept} />}</div>
    <EditorShell key={opened.view} sessionHost={host}
      embeddedHost={{ document: initialDocument!, onChange: () => {}, onSave: () => opened.session.flush() }}
      commentIdentity={{ userId: client.user.actorId, name: client.user.displayName || client.user.email || client.user.actorId }} />
  </div>;
  return <main className={styles.page}>
    <header className={styles.header}><div><div className={styles.brand}>Σ Studio</div><h1>{t("webShared.title")}</h1></div>
      {client && <div className={styles.actions}><span>{client.user.displayName || client.user.email}</span>
        <Button onClick={refresh} disabled={busy}><Icon name="refresh" />{t("webShared.refresh")}</Button>
        <Button onClick={logout} disabled={busy}><Icon name="signOut" />{t("webShared.logout")}</Button>
        {client.bridge.accountDeletion && <Button tone="danger" onClick={() => setDeleting(true)} disabled={busy}><Icon name="delete" />{tc("collaboration.accountDeletion.menu")}</Button>}</div>}</header>
    {deleting && client?.bridge.accountDeletion && <AccountDeletionDialog actorId={client.user.actorId} bridge={client.bridge.accountDeletion}
      onClose={() => setDeleting(false)} onDeleted={accountDeleted} openExternal={url => { window.open(url, "_blank", "noopener,noreferrer"); }} />}
    {error && <div className={styles.error}><span role="alert">{error}</span>{notKept && <SaveCopyButton document={notKept} />}</div>}
    {!client ? <section className={styles.login}><p>{t("webShared.loginHelp")}</p><Button tone="primary" onClick={login} disabled={busy}>{t(busy ? "webShared.loading" : "webShared.login")}</Button></section> : <>
      {copies.length > 0 && <KeptCopyList copies={copies} onRemove={removeCopy} />}
      <label className={styles.search}><Search size={16} /><input type="search" aria-label={t("webShared.search")} placeholder={t("webShared.search")} value={query} onChange={event => setQuery(event.target.value)} /></label>
      <p className={styles.help}>{t("webShared.help")}</p>
      {busy ? <div className={styles.skeleton} aria-label={t("webShared.loading")} /> : files.length ?
        <table className={styles.table}><thead><tr><th>{t("webShared.name")}</th><th>{t("webShared.location")}</th><th>{t("webShared.permission")}</th></tr></thead>
          <tbody>{files.map(node => <tr key={node.id}><td><button type="button" onClick={() => open(node)}>{node.name}</button></td><td>{locationName(node, nodes)}</td><td>{t(node.role === "viewer" ? "webShared.viewer" : "webShared.editor")}</td></tr>)}</tbody></table>
        : <p className={styles.help}>{t("webShared.empty")}</p>}
    </>}
  </main>;
}
