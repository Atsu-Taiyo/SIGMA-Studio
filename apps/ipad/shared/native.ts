import type { CollaborationProfile, CollaborationProfileRecord } from "@/features/collaboration/model/bridge";
import { readAccountDeletionFetchResponse } from "@/features/collaboration/model/account-deletion";
import { profileLookupIds } from "@/features/collaboration/model/profile-avatar";
import { readResponseJson, responseError } from "@/features/collaboration/client/transport";
import type { SharedLinks, SharedPeople, SharedSocketLike } from "@/features/collaboration/browser/client";
import type { BrowserSharedRecord, SharedBrowserStore } from "@/features/collaboration/browser/journal";
import type { StartedShare } from "@/features/collaboration/browser/start";

/**
 * The iPad's native side holds the sign-in and talks to the shared service. The page names a route and the
 * account it acts for, and gets the answer back. It never sees a token or the service's address.
 */
type Channel = { postMessage(message: Record<string, unknown>): Promise<unknown> };
export function sharedChannel(): Channel | undefined {
  return (window as Window & { webkit?: { messageHandlers?: { sigmaShared?: Channel } } }).webkit?.messageHandlers?.sigmaShared;
}
/** A refusal carries a machine code only (`ACCOUNT_CHANGED`, `AUTH_CANCELLED`, …). */
export async function callNative<T>(method: string, params: Record<string, unknown> = {}, channel = sharedChannel()): Promise<T> {
  if (!channel) throw new Error("COLLABORATION_NOT_CONFIGURED");
  try { return await channel.postMessage({ method, ...params }) as T; }
  catch (error) {
    const code = error instanceof Error ? error.message : String(error);
    throw new Error(/^[A-Z][A-Z0-9_]*$/.test(code) ? code : "SHARED_REQUEST_FAILED");
  }
}

/** Only the app may write to the clipboard, not its page. */
export const copyText = (text: string) => callNative<void>("copy", { text });

/** `ai`: this build can reach SIGMA AI's gateway. */
export interface AccountState { configured: boolean; ai?: boolean; user: CollaborationProfile | null }

interface NativeReply { status: number; type?: string; body?: string; data?: string; retryAfter?: string }
/** The native answer as a fetch Response, so the web client's own checks read it the same way. */
export function replyResponse(reply: NativeReply): Response {
  const empty = [101, 204, 205, 304].includes(reply.status);
  return new Response(empty ? null : reply.body ?? "", { status: reply.status,
    headers: { ...(reply.type ? { "content-type": reply.type } : {}), ...(reply.retryAfter ? { "retry-after": reply.retryAfter } : {}) } });
}

export function nativeRequest(actorId: string, channel = sharedChannel()) {
  return async <T>(route: string, body?: unknown, httpMethod = body === undefined ? "GET" : "POST"): Promise<T> => {
    const response = replyResponse(await callNative<NativeReply>("request",
      { route, actorId, httpMethod, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, channel));
    if (!response.ok) throw await responseError(response);
    // Several parts of a written page come in one answer (`SharedRoutes.maxResponse`).
    return readResponseJson<T>(response, (route.endsWith("/chunks") ? 32 : 24) * 1024 * 1024);
  };
}

/** Beside the journals of the materials, whose names are ids: the share which this iPad has begun. */
const STARTED = "started-share";
/**
 * Journals are files of the app, per account (`Application Support/Shared/<account>/<material>.json`). The handwriting of a material
 * is in a folder beside its journal, one file for each text (`SharedInkFiles.swift`).
 */
export function nativeStore(channel = sharedChannel()): SharedBrowserStore {
  return {
    async get(actorId, id) {
      const text = await callNative<string | null>("journalGet", { actorId, id }, channel);
      return text ? JSON.parse(text) as BrowserSharedRecord : undefined;
    },
    async put(record) {
      await callNative("journalPut", { actorId: record.actorId, id: record.sharedDocumentId, json: JSON.stringify(record) }, channel);
    },
    async acquire(actorId, id) {
      await callNative("journalAcquire", { actorId, id }, channel);
      return () => { void callNative("journalRelease", { actorId, id }, channel).catch(() => {}); };
    },
    ink(actorId, id, epoch) {
      const files = <T>(method: string, rest: Record<string, unknown> = {}) => callNative<T>(method, { actorId, id, epoch, ...rest }, channel);
      return {
        names: () => files<string[]>("inkNames"),
        read: async name => await files<string | null>("inkRead", { name }) ?? undefined,
        write: (name, text) => files<void>("inkWrite", { name, text }),
        remove: name => files<void>("inkRemove", { name }),
      };
    },
    starts: actorId => ({
      async read() {
        const text = await callNative<string | null>("journalGet", { actorId, id: STARTED }, channel);
        return text ? JSON.parse(text) as StartedShare | null ?? undefined : undefined;
      },
      async write(share) { await callNative("journalPut", { actorId, id: STARTED, json: JSON.stringify(share ?? null) }, channel); },
      letGo: ({ id, mark }) => callNative<boolean>("noteShared", { actorId, id, mark }, channel),
    }),
  };
}

type SocketEvent = { id: string; event: "open" | "message" | "close"; data?: string; code?: number };
const sockets = new Map<string, NativeSocket>();
/** Events which came before the page learned the socket's id. */
const early = new Map<string, SocketEvent[]>();
/** Sockets the page has closed. The native side may still have sent something of them. */
const gone = new Set<string>();
let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  window.addEventListener("sigma-shared-socket", event => {
    const detail = (event as CustomEvent<SocketEvent>).detail;
    const socket = sockets.get(detail.id);
    // None is left out: what follows a stroke which was not heard would be read as if it had been.
    if (socket) socket.deliver(detail);
    else if (!gone.has(detail.id)) early.set(detail.id, [...early.get(detail.id) ?? [], detail]);
  });
}

function forget(id: string) { sockets.delete(id); early.delete(id); gone.add(id); }

/** A WebSocket which the native side opened with this device's sign-in, relayed frame by frame. */
export class NativeSocket implements SharedSocketLike {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((message: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  private id?: string;
  constructor(actorId: string, sharedDocumentId: string, private readonly channel = sharedChannel()) {
    listen();
    void callNative<string>("socketOpen", { actorId, sharedDocumentId }, channel).then(id => {
      if (this.readyState === 3) { forget(id); void callNative("socketClose", { id }, channel).catch(() => {}); return; }
      this.id = id;
      sockets.set(id, this);
      for (const event of early.get(id) ?? []) this.deliver(event);
      early.delete(id);
    }, () => this.deliver({ id: "", event: "close", code: 1006 }));
  }
  deliver(event: SocketEvent) {
    if (this.readyState === 3) return;
    if (event.event === "open") { this.readyState = 1; this.onopen?.(); }
    else if (event.event === "message") this.onmessage?.({ data: event.data });
    else {
      this.readyState = 3;
      if (this.id) forget(this.id);
      if (event.code === 1006) this.onerror?.();
      this.onclose?.({ code: event.code ?? 1006 });
    }
  }
  send(data: string) {
    if (this.readyState !== 1 || !this.id) return;
    void callNative("socketSend", { id: this.id, data }, this.channel).catch(() => this.deliver({ id: this.id!, event: "close", code: 1006 }));
  }
  ping() { if (this.readyState === 1 && this.id) void callNative("socketPing", { id: this.id }, this.channel).catch(() => {}); }
  close(code?: number) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    if (this.id) { forget(this.id); void callNative("socketClose", { id: this.id, ...(code ? { code } : {}) }, this.channel).catch(() => {}); }
  }
}

const base64 = (bytes: Uint8Array) => { let text = ""; for (const byte of bytes) text += String.fromCharCode(byte); return btoa(text); };

/** Names and pictures. The page gets the address of no photo: the app keeps the pictures and gives them out (`People.swift`). */
function nativePeople(actorId: string, channel = sharedChannel()): SharedPeople {
  const request = nativeRequest(actorId, channel);
  return {
    profile: () => request<CollaborationProfileRecord>("/profile"),
    updateProfile: change => request<CollaborationProfileRecord>("/profile", change, "PATCH"),
    async setAvatar(bytes, type) {
      const response = replyResponse(await callNative<NativeReply>("asset", { route: "/profile/avatar", actorId, data: base64(bytes), type }, channel));
      if (!response.ok) throw await responseError(response);
      return readResponseJson<CollaborationProfileRecord>(response, 64 * 1024);
    },
    clearAvatar: () => request<CollaborationProfileRecord>("/profile/avatar", undefined, "DELETE"),
    profiles: async ids => {
      const userIds = profileLookupIds(ids);
      return userIds.length ? request<CollaborationProfileRecord[]>("/profiles/lookup", { userIds }) : [];
    },
  };
}

const IMAGE = /^data:(image\/(?:png|jpeg|webp|gif|svg\+xml))(;base64)?,([\s\S]*)$/i;
export function nativeLinks(actorId: string, channel = sharedChannel()): SharedLinks {
  const route = (shared: string, id: string) => `/documents/${shared}/assets/${id}`;
  return {
    socket: shared => new NativeSocket(actorId, shared, channel),
    async getAsset(shared, id) {
      const reply = await callNative<NativeReply>("asset", { route: route(shared, id), actorId }, channel);
      if (reply.status < 200 || reply.status > 299 || !reply.data) throw await responseError(replyResponse(reply));
      const type = reply.type?.split(";", 1)[0].trim().toLowerCase() ?? "";
      if (!/^image\/(png|jpeg|webp|gif|svg\+xml)$/.test(type)) throw new Error("INVALID_ASSET");
      return `data:${type};base64,${reply.data}`;
    },
    async putAsset(shared, id, source) {
      const match = IMAGE.exec(source);
      if (!match) throw new Error("INVALID_ASSET");
      // An SVG may come as text. Its bytes go as they are.
      const data = match[2] ? match[3] : base64(new TextEncoder().encode(decodeURIComponent(match[3])));
      const reply = await callNative<NativeReply>("asset", { route: route(shared, id), actorId, data, type: match[1] }, channel);
      if (reply.status < 200 || reply.status > 299) throw await responseError(replyResponse(reply));
    },
    people: nativePeople(actorId, channel),
    // No `assetUrl`: the page cannot load the service's images by address, so the client fetches them here.
    account: actor => async ({ method, route, body }) => readAccountDeletionFetchResponse(replyResponse(
      await callNative<NativeReply>("request", { route, actorId: actor, httpMethod: method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, channel))),
  };
}
