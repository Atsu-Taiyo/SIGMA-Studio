import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { BrowserSharedClient } from "@/features/collaboration/browser/client";
import type { CatalogNode } from "@/features/collaboration/model/catalog";
import type { SessionInfo } from "@/features/collaboration/model/bridge";
import { RendererDocumentSession } from "@/features/collaboration/renderer/session";
import type { DocumentSession } from "@/features/document-session/contracts";
import type { CommentMentionCandidate } from "@/components/editor/comment-mentions";
import { useT } from "@/lib/i18n/react";
import { callNative, nativeLinks, nativeRequest, nativeStore, sharedChannel, type AccountState } from "./native";
import { draftKeeper, guardSharedSession } from "./draft";
import { sendToTablet } from "@/components/editor/notebook/host";

export interface OpenedShared {
  info: SessionInfo;
  name: string;
  /** What the editor writes to: the material, with handwriting kept out of it. */
  session: DocumentSession;
  renderer: RendererDocumentSession;
}
/** The screen of a shared material among the tabs. A note's screen is a session id of the app. */
export const sharedScreen = (id: string) => "shared:" + id;
const idOf = (material: OpenedShared) => material.info.binding.sharedDocumentId;
/** A machine code only. Catalog data, routes and credentials never go to the log. */
const code = (error: unknown) => error instanceof Error && /^[A-Z][A-Z0-9_]*$/.test(error.message) ? error.message : "UNKNOWN_ERROR";

/**
 * The SIGMA account of this iPad and the shared materials it can open. Signing in is never required.
 * Shared materials open in tabs beside the notes: the one in front and the one shown before it keep their screens.
 * The one behind is not connected: what was written there is sent when it goes behind, and it catches up with
 * the others' changes when it comes to the front again.
 */
export function useShared({ notice, shown }: { notice(message: string, draft?: string): void; shown?(id: string): void }) {
  const t = useT("workspace");
  const [account, setAccount] = useState<AccountState>({ configured: false, user: null });
  const [connection, setClient] = useState<BrowserSharedClient | null>(null);
  const client = connection?.user.actorId === account.user?.actorId ? connection : null;
  const [catalog, setCatalog] = useState<{ client: BrowserSharedClient; nodes: CatalogNode[] }>();
  const nodes = catalog && catalog.client === client ? catalog.nodes : undefined;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** The materials which have a screen, and the one in front, by its shared id. */
  const [materials, setMaterials] = useState<OpenedShared[]>([]);
  const [front, setFront] = useState<string>();
  const materialsRef = useRef(materials);
  materialsRef.current = materials;
  // Never one of the account which was signed in before.
  const opened = client ? materials.find(material => idOf(material) === front && material.info.actorId === client.user.actorId) : undefined;
  const openedRef = useRef(opened);
  openedRef.current = opened;
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const currentClient = useRef(client);
  useLayoutEffect(() => { currentClient.current = client; }, [client]);
  /** Sending what earlier visits left unsent. Opening a material waits for it, so that one journal has one writer. */
  const sending = useRef<Promise<void>>(Promise.resolve());
  /** A material the app asked to open before the account was ready. */
  const asked = useRef<{ shared: string; actor: string; name: string }>(undefined);

  useEffect(() => {
    if (!sharedChannel()) return;
    let initial = true;
    const changed = (event: Event) => {
      initial = false;
      flushSync(() => setAccount((event as CustomEvent<AccountState>).detail));
    };
    const revoked = (event: Event) => {
      const {actorId, id} = (event as CustomEvent<{actorId:string; id:string}>).detail;
      setCatalog(old => old?.client.user.actorId === actorId && old
        ? { ...old, nodes: old.nodes.filter(node => node.sharedDocumentId !== id) } : old);
    };
    window.addEventListener("sigma-revoked", revoked);
    window.addEventListener("sigma-account", changed);
    void callNative<AccountState>("account").then(value => { if (initial) setAccount(value); }, () => {});
    return () => { initial = false; window.removeEventListener("sigma-account", changed); window.removeEventListener("sigma-revoked", revoked); };
  }, []);

  const actor = account.user?.actorId;
  useEffect(() => {
    const user = account.user;
    if (!user) return;
    const next = new BrowserSharedClient(user, nativeStore(), nativeRequest(user.actorId), nativeLinks(user.actorId));
    setClient(next);
    setCatalog(undefined);
    const sendPending = async () => {
      // Edits made before, offline or by this account before a sign-out, go out now without opening anything.
      const ids = await callNative<string[]>("journalList", { actorId: user.actorId }).catch(() => []);
      for (const id of ids) {
        if (materialsRef.current.some(material => idOf(material) === id)) continue;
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
    // Every screen of a material hears what the service says of it.
    const unsubscribe = next.bridge.onEvent(event => materialsRef.current.forEach(material => material.renderer.receive(event)));
    return () => {
      window.removeEventListener("online", run);
      unsubscribe();
      // Another account, or none: what was open closes. Its unsent edits stay in this account's journal.
      const current = materialsRef.current;
      setMaterials([]); setFront(undefined); setClient(null); setCatalog(undefined);
      void (async () => {
        for (const material of current) {
          try { await material.renderer.flush(); } catch { /* It is in the journal or it is gone with the account. */ }
          material.renderer.destroy();
        }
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

  const refresh = useCallback(() => run(async () => {
    if (!client) return;
    const nodes = await client.catalog();
    if (currentClient.current === client) setCatalog({ client, nodes });
  }, "webShared.loadFailed"), [client, run]);
  const signIn = useCallback(() => run(async () => { setAccount(await callNative<AccountState>("signIn")); }, "ipadShared.signInFailed", notice), [notice, run]);
  /** A material whose tab closed, or which is no longer kept behind: what was written goes to its journal first. */
  const letGo = useCallback(async (material: OpenedShared) => {
    if (!client) return;
    setMaterials(list => list.filter(item => item !== material));
    try { await material.renderer.flush(); } finally {
      material.renderer.destroy();
      await client.release(material.info.binding.localFileId).catch(() => {});
    }
  }, [client]);
  /** The app says which screens it keeps. */
  const keep = useCallback((live: string[]) => {
    for (const material of materialsRef.current) if (!live.includes(sharedScreen(idOf(material)))) void letGo(material);
  }, [letGo]);
  const signOut = useCallback(() => run(async () => {
    // What was written reaches the journal first. It is sent if it can be, and kept for this account if not.
    if (client) for (const material of materialsRef.current) {
      await material.renderer.flush();
      await client.flush(material.info.binding.localFileId, true).catch(() => {});
    }
    setAccount(await callNative<AccountState>("signOut"));
  }, undefined, notice), [client, notice, run]);
  const accountDeleted = useCallback(async () => {
    setAccount(await callNative<AccountState>("account").catch(() => ({ configured: true, user: null })));
  }, []);

  /** Opens a material in a tab, or brings its tab to the front. `tell` says where a failure shows. */
  const openShared = useCallback((id: string, name: string, tell?: (message: string) => void) => run(async () => {
    if (!client || !actor) return;
    if (!materialsRef.current.some(material => idOf(material) === id)) {
      await sending.current;
      // Someone else signed in while it was waiting.
      if (client !== currentClient.current) return;
      const info = await client.open(id);
      if (client !== currentClient.current) return;
      const renderer = new RendererDocumentSession(info, client.bridge);
      const draftName = t("ipadShared.draftTitle", { title: name });
      const keeper = draftKeeper(
        () => callNative<string | null>("draftGet", { actorId: actor, id }),
        json => callNative("draftPut", { actorId: actor, id, json }),
        () => draftName,
        () => notice(t("ipadShared.draftFailed")),
      );
      const session = guardSharedSession(renderer, { keep: async (before, after) => {
        await keeper.keep(before, after);
        notice(t("ipadShared.inkRefused"), id);
      } }, () => t("ipadShared.inkRefused"));
      const material = { info, name, session, renderer };
      setMaterials(list => [...list.filter(item => idOf(item) !== id), material]);
    }
    setFront(id);
    shownRef.current?.(id);
    sendToTablet({ action: "tabs", operation: "shared", shared: id, actor, name });
    void callNative("sharedVisit", { actorId: actor, id }).catch(() => {});
  }, undefined, tell), [actor, client, notice, run, t]);
  const open = useCallback((node: CatalogNode) => node.sharedDocumentId ? openShared(node.sharedDocumentId, node.name) : Promise.resolve(),
    [openShared]);
  /** Which material is on the screen, if one is. */
  const show = useCallback((id: string | undefined) => setFront(id), []);
  // The app brings a tab to the front whose material has no screen yet: after a launch, or one which was let go.
  useEffect(() => {
    const ask = (event: Event) => {
      const detail = (event as CustomEvent<{ shared: string; actor: string; name: string }>).detail;
      // A tab of another account is never opened for this one.
      if (actor && detail.actor !== actor) return;
      asked.current = detail;
      if (client) { asked.current = undefined; void openShared(detail.shared, detail.name, notice); }
    };
    window.addEventListener("sigma-shared-open", ask);
    const waiting = asked.current;
    if (client && waiting && waiting.actor === actor) { asked.current = undefined; void openShared(waiting.shared, waiting.name, notice); }
    return () => window.removeEventListener("sigma-shared-open", ask);
  }, [actor, client, notice, openShared]);
  const openDraft = useCallback((id: string) => run(async () => {
    if (!actor) return;
    // The draft opens in a tab of its own; the material stays behind it.
    await callNative("draftOpen", { actorId: actor, id });
  }, undefined, notice), [actor, notice, run]);

  // The material in front: the socket, the composition of text, and the journal before the app goes away. One which
  // goes behind sends what was written on it, and is not connected until it is in front again.
  useEffect(() => {
    if (!client) return;
    const current = opened;
    const file = current?.info.binding.localFileId ?? null;
    const visible = () => client.visible(document.visibilityState === "hidden" ? null : file);
    visible();
    if (!current || !file) return;
    const away = () => { void current.renderer.flush().catch(() => {}); client.visible(null); };
    const compositionStart = () => current.renderer.composition(true);
    const compositionEnd = () => current.renderer.composition(false);
    document.addEventListener("visibilitychange", visible); window.addEventListener("online", visible);
    window.addEventListener("sigma-background", away); window.addEventListener("pagehide", away);
    window.addEventListener("compositionstart", compositionStart, true); window.addEventListener("compositionend", compositionEnd, true);
    return () => {
      client.visible(null);
      document.removeEventListener("visibilitychange", visible); window.removeEventListener("online", visible);
      window.removeEventListener("sigma-background", away); window.removeEventListener("pagehide", away);
      window.removeEventListener("compositionstart", compositionStart, true); window.removeEventListener("compositionend", compositionEnd, true);
      void current.renderer.flush().then(() => client.flush(file)).catch(() => {});
    };
  }, [client, opened]);

  const mentionCandidates = useCallback(async (): Promise<CommentMentionCandidate[]> => {
    const current = openedRef.current;
    if (!client || !current) return [];
    const members = await client.bridge.members(current.info.binding.localFileId);
    return members.filter(member => member.user_id !== actor)
      .map(member => ({ userId: member.user_id, name: member.email || member.user_id, ...(member.email ? { email: member.email } : {}) }));
  }, [actor, client]);

  return useMemo(() => ({ account, client, nodes, busy, error, opened, materials, refresh, signIn, signOut, accountDeleted, open, show, keep, openDraft,
    mentionCandidates, clearError: () => setError("") }),
  [account, client, nodes, busy, error, opened, materials, refresh, signIn, signOut, accountDeleted, open, show, keep, openDraft, mentionCandidates]);
}
export type Shared = ReturnType<typeof useShared>;
