import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrowserSharedClient } from "@/features/collaboration/browser/client";
import type { CatalogNode } from "@/features/collaboration/model/catalog";
import type { SessionInfo } from "@/features/collaboration/model/bridge";
import { RendererDocumentSession } from "@/features/collaboration/renderer/session";
import type { DocumentSession } from "@/features/document-session/contracts";
import type { CommentMentionCandidate } from "@/components/editor/comment-mentions";
import { useT } from "@/lib/i18n/react";
import { callNative, nativeLinks, nativeRequest, nativeStore, sharedChannel, type AccountState } from "./native";
import { draftKeeper, guardSharedSession } from "./draft";

export interface OpenedShared {
  info: SessionInfo;
  name: string;
  /** What the editor writes to: the material, with handwriting kept out of it. */
  session: DocumentSession;
  renderer: RendererDocumentSession;
}
/** A machine code only. Catalog data, routes and credentials never go to the log. */
const code = (error: unknown) => error instanceof Error && /^[A-Z][A-Z0-9_]*$/.test(error.message) ? error.message : "UNKNOWN_ERROR";

/** The SIGMA account of this iPad and the shared materials it can open. Signing in is never required. */
export function useShared({ notice }: { notice(message: string, draft?: string): void }) {
  const t = useT("workspace");
  const [account, setAccount] = useState<AccountState>({ configured: false, user: null });
  const [client, setClient] = useState<BrowserSharedClient | null>(null);
  const [nodes, setNodes] = useState<CatalogNode[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [opened, setOpened] = useState<OpenedShared>();
  const openedRef = useRef(opened);
  openedRef.current = opened;
  /** Sending what earlier visits left unsent. Opening a material waits for it, so that one journal has one writer. */
  const sending = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    if (!sharedChannel()) return;
    const changed = (event: Event) => setAccount((event as CustomEvent<AccountState>).detail);
    window.addEventListener("sigma-account", changed);
    void callNative<AccountState>("account").then(setAccount, () => {});
    return () => window.removeEventListener("sigma-account", changed);
  }, []);

  const actor = account.user?.actorId;
  useEffect(() => {
    const user = account.user;
    if (!user) return;
    const next = new BrowserSharedClient(user, nativeStore(), nativeRequest(user.actorId), nativeLinks(user.actorId));
    setClient(next);
    setNodes(undefined);
    const sendPending = async () => {
      // Edits made before, offline or by this account before a sign-out, go out now without opening anything.
      const ids = await callNative<string[]>("journalList", { actorId: user.actorId }).catch(() => []);
      for (const id of ids) {
        if (openedRef.current?.info.binding.sharedDocumentId === id) continue;
        const record = await nativeStore().get(user.actorId, id).catch(() => undefined);
        if (!record?.outbox.length) continue;
        try {
          const info = await next.open(id);
          try { await next.flush(info.binding.localFileId, true); }
          finally { await next.release(info.binding.localFileId); }
        } catch (error) { console.warn("Unsent shared edits wait for the next try", code(error)); }
      }
    };
    const run = () => { sending.current = sending.current.then(sendPending, sendPending); };
    run();
    window.addEventListener("online", run);
    return () => {
      window.removeEventListener("online", run);
      // Another account, or none: what was open closes. Its unsent edits stay in this account's journal.
      const current = openedRef.current;
      setOpened(undefined); setClient(null); setNodes(undefined);
      void (async () => {
        try { await current?.renderer.flush(); } catch { /* It is in the journal or it is gone with the account. */ }
        current?.renderer.destroy();
        await next.close();
      })();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- A new client for another account only, not for a new name.
  }, [actor]);

  /** `tell`: the list of shared materials shows its own errors. What starts elsewhere says so where the person is. */
  const run = useCallback(async (action: () => Promise<void>, failed = "webShared.actionFailed", tell: (message: string) => void = setError) => {
    setBusy(true); setError("");
    try { await action(); }
    catch (error) {
      const reason = code(error);
      if (reason === "AUTH_CANCELLED") return;
      console.error("Shared request failed", reason);
      tell(t(reason === "DOCUMENT_ALREADY_OPEN" ? "ipadShared.alreadyOpen" : /EPOCH/.test(reason) ? "webShared.epochChanged" : failed as "webShared.actionFailed"));
    } finally { setBusy(false); }
  }, [t]);

  const refresh = useCallback(() => run(async () => { if (client) setNodes(await client.catalog()); }, "webShared.loadFailed"), [client, run]);
  const signIn = useCallback(() => run(async () => { setAccount(await callNative<AccountState>("signIn")); }, "ipadShared.signInFailed", notice), [notice, run]);
  const close = useCallback(async () => {
    const current = openedRef.current;
    if (!current || !client) return;
    setOpened(undefined);
    try { await current.renderer.flush(); } finally {
      client.visible(null); current.renderer.destroy();
      await client.release(current.info.binding.localFileId).catch(() => {});
    }
  }, [client]);
  const signOut = useCallback(() => run(async () => {
    const current = openedRef.current;
    // What was written reaches the journal first. It is sent if it can be, and kept for this account if not.
    if (current && client) {
      await current.renderer.flush();
      await client.flush(current.info.binding.localFileId, true).catch(() => {});
    }
    setAccount(await callNative<AccountState>("signOut"));
  }, undefined, notice), [client, notice, run]);
  const accountDeleted = useCallback(async () => {
    setAccount(await callNative<AccountState>("account").catch(() => ({ configured: true, user: null })));
  }, []);

  const open = useCallback((node: CatalogNode) => run(async () => {
    if (!client || !node.sharedDocumentId || !actor) return;
    await sending.current;
    await close();
    const info = await client.open(node.sharedDocumentId);
    const renderer = new RendererDocumentSession(info, client.bridge);
    const draftId = node.sharedDocumentId;
    const draftName = t("ipadShared.draftTitle", { title: node.name });
    const keeper = draftKeeper(
      () => callNative<string | null>("draftGet", { actorId: actor, id: draftId }),
      json => callNative("draftPut", { actorId: actor, id: draftId, json }),
      () => draftName,
      () => notice(t("ipadShared.draftFailed")),
    );
    const session = guardSharedSession(renderer, { keep: async (before, after) => {
      await keeper.keep(before, after);
      notice(t("ipadShared.inkRefused"), draftId);
    } }, () => t("ipadShared.inkRefused"));
    setOpened({ info, name: node.name, session, renderer });
  }), [actor, client, close, notice, run, t]);
  const openDraft = useCallback((id: string) => run(async () => {
    if (!actor) return;
    await close();
    await callNative("draftOpen", { actorId: actor, id });
  }, undefined, notice), [actor, close, notice, run]);

  // Remote edits, the socket while the material is on screen, and the journal before the app goes away.
  useEffect(() => {
    if (!client || !opened) return;
    const file = opened.info.binding.localFileId;
    const unsubscribe = client.bridge.onEvent(event => opened.renderer.receive(event));
    const visible = () => client.visible(document.visibilityState === "hidden" ? null : file);
    const away = () => { void opened.renderer.flush().catch(() => {}); client.visible(null); };
    const compositionStart = () => opened.renderer.composition(true);
    const compositionEnd = () => opened.renderer.composition(false);
    document.addEventListener("visibilitychange", visible); window.addEventListener("online", visible);
    window.addEventListener("sigma-background", away); window.addEventListener("pagehide", away);
    window.addEventListener("compositionstart", compositionStart, true); window.addEventListener("compositionend", compositionEnd, true);
    visible();
    return () => {
      unsubscribe(); client.visible(null);
      document.removeEventListener("visibilitychange", visible); window.removeEventListener("online", visible);
      window.removeEventListener("sigma-background", away); window.removeEventListener("pagehide", away);
      window.removeEventListener("compositionstart", compositionStart, true); window.removeEventListener("compositionend", compositionEnd, true);
    };
  }, [client, opened]);

  const mentionCandidates = useCallback(async (): Promise<CommentMentionCandidate[]> => {
    const current = openedRef.current;
    if (!client || !current) return [];
    const members = await client.bridge.members(current.info.binding.localFileId);
    return members.filter(member => member.user_id !== actor)
      .map(member => ({ userId: member.user_id, name: member.email || member.user_id, ...(member.email ? { email: member.email } : {}) }));
  }, [actor, client]);

  return useMemo(() => ({ account, client, nodes, busy, error, opened, refresh, signIn, signOut, accountDeleted, open, close, openDraft, mentionCandidates,
    clearError: () => setError("") }),
  [account, client, nodes, busy, error, opened, refresh, signIn, signOut, accountDeleted, open, close, openDraft, mentionCandidates]);
}
export type Shared = ReturnType<typeof useShared>;
