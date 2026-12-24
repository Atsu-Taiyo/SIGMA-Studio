import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { BrowserSharedClient } from "@/features/collaboration/browser/client";
import type { CatalogNode, SharedTargetRef } from "@/features/collaboration/model/catalog";
import type { SigmaDocument } from "@/features/document";
import { useT } from "@/lib/i18n/react";
import { callNative, nativeLinks, nativeRequest, nativeStore, sharedChannel, type AccountState } from "./native";
import { ownNote } from "./draft";
import { codeOf, SharedMaterial, type Notice } from "./material";
import { ownNoteOf, readNote, type NotePlace } from "./sharing";
import { sendToTablet } from "@/components/editor/notebook/host";

/** The screen of a shared material among the tabs. A note's screen is a session id of the app. */
export const sharedScreen = (id: string) => "shared:" + id;

const unsettled = (error: unknown) => console.warn("The share which was begun waits for the next try", codeOf(error));

/**
 * The SIGMA account of this iPad and the shared materials it can open. Signing in is never required.
 * Shared materials open in tabs beside the notes: the one in front and the one shown before it keep their screens.
 * The one behind is not connected: what was written there is sent when it goes behind, and it catches up with
 * the others' changes when it comes to the front again.
 */
export function useShared({ notice, shown, opening: loading, ended }: { notice(notice: Notice): void; shown?(id: string): void;
  /** A material is on its way to a new screen, or it does not come. */
  opening?(on: boolean): void; ended?(id: string, note?: string): void }) {
  const t = useT("workspace");
  const [account, setAccount] = useState<AccountState>({ configured: false, user: null });
  const [connection, setClient] = useState<BrowserSharedClient | null>(null);
  const client = connection?.user.actorId === account.user?.actorId ? connection : null;
  const [catalog, setCatalog] = useState<{ client: BrowserSharedClient; nodes: CatalogNode[] }>();
  const nodes = catalog && catalog.client === client ? catalog.nodes : undefined;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** The materials which have a screen, and the one in front, by its shared id. */
  const [materials, setMaterials] = useState<SharedMaterial[]>([]);
  const [front, setFront] = useState<string>();
  const materialsRef = useRef(materials);
  materialsRef.current = materials;
  // Never one of the account which was signed in before.
  const opened = client ? materials.find(material => material.id === front && material.actorId === client.user.actorId) : undefined;
  const app = useRef({ shown, loading, ended });
  app.current = { shown, loading, ended };
  const currentClient = useRef(client);
  useLayoutEffect(() => { currentClient.current = client; }, [client]);
  /** Sending what earlier visits left unsent. Opening a material waits for it, so that one journal has one writer. */
  const sending = useRef<Promise<void>>(Promise.resolve());
  /** Materials on their way to a screen, and those whose screen is gone, until their journals are free. */
  const opening = useRef(new Map<string, Promise<void>>());
  const leaving = useRef(new Map<string, Promise<void>>());
  /** A material the app asked to open before the account was ready. */
  const asked = useRef<{ shared: string; actor: string; name: string }>(undefined);
  /** The material which is to come to the front. */
  const wanted = useRef<string>(undefined);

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
    // The app looks whether the name or the picture has changed each time it is asked, and tells of it (`changed`).
    const ask = () => { void callNative<AccountState>("account").then(value => { if (initial) setAccount(value); }, () => {}); };
    window.addEventListener("sigma-revoked", revoked);
    window.addEventListener("sigma-account", changed);
    window.addEventListener("online", ask);
    ask();
    return () => {
      initial = false;
      window.removeEventListener("sigma-account", changed); window.removeEventListener("sigma-revoked", revoked); window.removeEventListener("online", ask);
    };
  }, []);

  const actor = account.user?.actorId;
  const tell = useRef({ notice, t });
  useLayoutEffect(() => { tell.current = { notice, t }; }, [notice, t]);
  useEffect(() => {
    const user = account.user;
    if (!user) return;
    const next = new BrowserSharedClient(user, { ...nativeStore(),
      // This iPad's version of a material, when the service went on without what was written here.
      async keepCopy(document) {
        const { t, notice } = tell.current, note = ownNote(document, t("duplicatedTitle", { title: document.metadata.title }));
        const title = await callNative<string>("noteKeep", { actorId: user.actorId, name: note.metadata.title, json: JSON.stringify(note) });
        notice({ kind: "warning", message: t("ipadShared.keptCopy", { title }), note: note.docId });
      },
    }, nativeRequest(user.actorId), nativeLinks(user.actorId));
    setClient(next);
    setCatalog(undefined);
    const sendPending = async () => {
      await next.settleStart().catch(unsettled);
      // Edits made before, offline or by this account before a sign-out, go out now without opening anything.
      const ids = await callNative<string[]>("journalList", { actorId: user.actorId }).catch(() => []);
      for (const id of ids) {
        if (materialsRef.current.some(material => material.id === id) || !await next.unsent(id).catch(() => false)) continue;
        try {
          const info = await next.open(id);
          try { await next.flush(info.binding.localFileId, true); }
          finally { await next.release(info.binding.localFileId); }
        } catch (error) { console.warn("Unsent shared edits wait for the next try", codeOf(error)); }
      }
    };
    const run = () => { sending.current = sending.current.then(sendPending, sendPending); };
    run();
    window.addEventListener("online", run);
    return () => {
      window.removeEventListener("online", run);
      // Another account, or none: what was open closes. Its unsent edits stay in this account's journal.
      const current = materialsRef.current;
      setMaterials([]); setFront(undefined); setClient(null); setCatalog(undefined);
      void (async () => {
        // What was written is in the journal, or it is gone with the account.
        for (const material of current) await material.close(false).catch(() => {});
        await next.close();
      })();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- A new client for another account only, not for a new name.
  }, [actor]);

  /** `tell`: the list of shared materials shows its own errors. What starts elsewhere says so where the person is. */
  const run = useCallback(async (action: () => Promise<void>, failed = "webShared.actionFailed", tell: (notice: Notice) => void = ({ message }) => setError(message)) => {
    setBusy(true); setError("");
    try { await action(); }
    catch (error) {
      const reason = codeOf(error);
      if (reason === "AUTH_CANCELLED") return;
      console.error("Shared request failed", reason);
      tell({ message: t(reason === "DOCUMENT_ALREADY_OPEN" ? "ipadShared.alreadyOpen" : failed as "webShared.actionFailed") });
    } finally { setBusy(false); }
  }, [t]);

  const refresh = useCallback(() => run(async () => {
    if (!client) return;
    const nodes = await client.catalog();
    if (currentClient.current === client) setCatalog({ client, nodes });
  }, "webShared.loadFailed"), [client, run]);
  const signIn = useCallback(() => run(async () => { setAccount(await callNative<AccountState>("signIn")); }, "ipadShared.signInFailed", notice), [notice, run]);
  /** The app says which screens it keeps. A material whose tab closed, or which is no longer kept behind, writes its journal first. */
  const keep = useCallback((live: string[]) => {
    for (const material of materialsRef.current) {
      const { id } = material;
      if (live.includes(sharedScreen(id)) || leaving.current.has(id)) continue;
      // Its tools hand over the last strokes as they go away.
      flushSync(() => setMaterials(list => list.filter(item => item !== material)));
      leaving.current.set(id, material.close(true).catch(() => {}).finally(() => { leaving.current.delete(id); }));
    }
  }, []);
  const signOut = useCallback(() => run(async () => {
    // What was written reaches the journal first. It is sent if it can be, and kept for this account if not.
    for (const material of materialsRef.current) await material.flush();
    setAccount(await callNative<AccountState>("signOut"));
  }, undefined, notice), [notice, run]);
  const accountDeleted = useCallback(async () => {
    setAccount(await callNative<AccountState>("account").catch(() => ({ configured: true, user: null })));
  }, []);

  /** Opens a material in a tab, or brings its tab to the front. `tell` says where a failure shows. */
  const openShared = useCallback((id: string, name: string, tell?: (notice: Notice) => void) => run(async () => {
    if (!client || !actor) return;
    wanted.current = id;
    const load = async () => {
      await sending.current;
      await leaving.current.get(id);
      // Someone else signed in while it was waiting.
      if (client !== currentClient.current) return;
      const material = await SharedMaterial.open(client, id, name, { native: callNative, notice });
      if (client !== currentClient.current || wanted.current !== id) { void material.close(false).catch(() => {}); return; }
      materialsRef.current = [...materialsRef.current, material];
      setMaterials(materialsRef.current);
    };
    if (!materialsRef.current.some(material => material.id === id)) {
      app.current.loading?.(true);
      if (!opening.current.has(id)) opening.current.set(id, load().finally(() => { opening.current.delete(id); }));
      try { await opening.current.get(id); }
      catch (error) {
        if (wanted.current !== id) return;
        app.current.loading?.(false);
        throw error;
      }
      // The person did not wait for it, or chose another one meanwhile.
      if (wanted.current !== id) return;
      if (client !== currentClient.current) { app.current.loading?.(false); return; }
    }
    setFront(id);
    app.current.shown?.(id);
    sendToTablet({ action: "tabs", operation: "shared", shared: id, actor, name });
    void callNative("sharedVisit", { actorId: actor, id }).catch(() => {});
  }, undefined, tell), [actor, client, notice, run]);
  const open = useCallback((node: CatalogNode) => node.sharedDocumentId ? openShared(node.sharedDocumentId, node.name) : Promise.resolve(),
    [openShared]);
  /** The person goes back to the library instead of waiting for a material. */
  const giveUp = useCallback(() => { wanted.current = asked.current = undefined; setBusy(false); }, []);
  /** A note of this iPad becomes a shared material (`browser/start.ts`). One on a screen opens in its place. */
  const start = useCallback(async (place: NotePlace) => {
    if (!client || !actor) throw new Error("AUTH_REQUIRED");
    const note = await readNote(actor, place);
    const { sharedDocumentId: id, localFileId } = (await client.start(note)).binding;
    await client.release(localFileId);
    await refresh();
    if ("session" in place) {
      await openShared(id, note.document.metadata.title, notice);
      // The tab of the note is gone.
      if (!materialsRef.current.some(material => material.id === id)) sendToTablet({ action: "workspace" });
    }
    return id;
  }, [actor, client, notice, openShared, refresh]);
  /** The person does not try again what could not be shared: the service lets go of what it has of it. */
  const settle = useCallback(() => { void client?.settleStart().catch(unsettled); }, [client]);
  /** The note which was written before the service was asked to end the sharing. A second try does not write the same again. */
  const kept = useRef<string>(undefined);
  /** The sharing of a material ends. One which goes from the service is a note of this iPad first. */
  const end = useCallback(async ({ catalogNodeId, sharedDocumentId: id }: SharedTargetRef, action: "stop" | "delete" | "leave") => {
    if (!client || !actor || !id) throw new Error("AUTH_REQUIRED");
    await sending.current;
    await leaving.current.get(id);
    const screen = materialsRef.current.find(material => material.id === id);
    await screen?.flush();
    const request = nativeRequest(actor), node = `/catalog/nodes/${catalogNodeId}`;
    let note: SigmaDocument | undefined;
    if (action === "leave") await request(`${node}/leave`, {});
    else {
      const info = await client.open(id);
      try {
        note = await ownNoteOf(client, info);
        const json = JSON.stringify(note);
        if (kept.current !== json) await callNative("noteKeep", { actorId: actor, name: note.metadata.title, json });
        kept.current = json;
        await request(`${node}/stop`, { delete: action === "delete" });
      } finally { if (!screen) await client.release(info.binding.localFileId); }
    }
    // A draft beside it could not be opened any more.
    if (await callNative("draftGet", { actorId: actor, id })) {
      await callNative("draftKeep", { actorId: actor, id, name: t("ipadShared.draftTitle", { title: screen?.name ?? note?.metadata.title ?? "" }) });
    }
    app.current.ended?.(id, note?.docId);
    await refresh();
  }, [actor, client, refresh, t]);
  /** Which material is on the screen, if one is. */
  const show = useCallback((id: string | undefined) => setFront(id), []);
  // The app brings a tab to the front whose material has no screen yet: after a launch, or one which was let go.
  useEffect(() => {
    const ask = (event: Event) => {
      const detail = (event as CustomEvent<{ shared: string; actor: string; name: string }>).detail;
      // A tab of another account is never opened for this one.
      if (actor && detail.actor !== actor) return;
      if (client) void openShared(detail.shared, detail.name, notice);
      else { asked.current = detail; app.current.loading?.(true); }
    };
    window.addEventListener("sigma-shared-open", ask);
    const waiting = asked.current;
    if (client && waiting) {
      asked.current = undefined;
      if (waiting.actor === actor) void openShared(waiting.shared, waiting.name, notice); else app.current.loading?.(false);
    }
    return () => window.removeEventListener("sigma-shared-open", ask);
  }, [actor, client, notice, openShared]);
  const openDraft = useCallback((id: string) => run(async () => {
    if (!actor) return;
    // The draft opens in a tab of its own; the material stays behind it.
    await callNative("draftOpen", { actorId: actor, id });
  }, undefined, notice), [actor, notice, run]);

  // The one which goes behind sends what was written on it, and is not connected until it is in front again.
  useEffect(() => opened?.front(), [opened]);

  return useMemo(() => ({ account, client, nodes, busy, error, opened, materials, refresh, signIn, signOut, accountDeleted, open, giveUp, show, keep, openDraft,
    start, settle, end, clearError: () => setError("") }),
  [account, client, nodes, busy, error, opened, materials, refresh, signIn, signOut, accountDeleted, open, giveUp, show, keep, openDraft, start, settle, end]);
}
export type Shared = ReturnType<typeof useShared>;
