import type { CatalogNode, CatalogNodeId, SharedDocumentId } from "../../src/features/collaboration/model/catalog";
import { fromBase64, MAX_DOCUMENT_BYTES } from "../../src/features/collaboration/model/protocol";
import { SharedDocument } from "../../src/features/collaboration/model/shared-document";
import { createBlankDocument } from "../../src/lib/blank-document";
import { parseSigmaDocument } from "../../src/lib/sigma-doc-schema";
import { InkRoom, type Person, type RoomAnswer } from "./ink-room";

const capabilities = (role: string) => { const owner = role === "owner", edits = owner || role === "editor"; return { read: true, editDocument: edits, createChildren: false, rename: edits, move: false,
  deleteDescendants: false, invite: owner, manageEditorViewer: owner, appointAdmin: false, stopRootShare: owner, deleteRootShare: owner, restoreDocument: owner, startHierarchyShare: false }; };
interface Material { id: string; node: string; operationId: string; owner: string; room: InkRoom; first?: string; state: "initializing" | "active" | "stopped" | "deleted" }

/**
 * 共有サービスの役: 教材の置き場所を作り、最初の本文を受け取り、一覧に出し、参加者を数え、止める (1つの教材の中は `InkRoom`)。端末は
 * `actors` の番号で数える。同じ操作には同じ置き場所を返し、最初の本文は同じ操作の同じバイトだけをもう一度受け取る。
 */
export class ShareService {
  readonly materials: Material[] = [];
  readonly offline = new Set<number>();
  /** 答えた要求 (`<番号> <経路>`)。 */
  readonly asked: string[] = [];
  readonly invitations = new Map<string, { node: string; role: string }>();
  readonly members = new Map<string, { userId: string; role: string }[]>();
  /** 名前とアイコン。画像は持たず、何回目のものかだけを数える。 */
  readonly people = new Map<string, Person>();
  private avatars = 0;
  /** 1人が同時に共有できる教材の数。始まる途中のものも数える。 */
  limit = Infinity;
  versions: string[] | undefined = ["2.0", "2.1", "2.2"];

  constructor(readonly actors: readonly string[]) {}

  room(id: string): InkRoom {
    const material = this.materials.find(material => material.id === id);
    if (!material) throw new Error("NOT_FOUND");
    return material.room;
  }
  /** 一覧に出ている教材。 */
  get active() { return this.materials.filter(({ state }) => state === "active"); }
  private holding(owner: string) { return this.materials.filter(material => material.owner === owner && ["initializing", "active"].includes(material.state)); }

  answer(from: number, route: string, body: Record<string, unknown> = {}): RoomAnswer | undefined {
    const reply = (value: unknown, status = 200): RoomAnswer => ({ status, body: value }), refuse = (error: string, status = 409) => reply({ error }, status);
    if (this.offline.has(from)) return reply({ error: "OFFLINE" }, 503);
    this.asked.push(`${from} ${route}`);
    const owner = this.actors[from];
    if (route === "/contract") return reply({ protocol: 1, ...(this.versions ? { sigmaDocVersions: this.versions } : {}) });
    if (route === "/profiles/lookup") return reply((body.userIds as string[]).filter(id => this.people.has(id)).map(id => this.person(id)));
    if (route.startsWith("/profile")) {
      // 本文が無いのは、`/profile` では読むこと、`/profile/avatar` では自分の画像をやめること。
      const change = route === "/profile/avatar" ? { avatarVersion: 0 } : "displayName" in body ? { displayName: body.displayName as string || undefined } : {};
      this.people.set(owner, { ...this.people.get(owner), ...change });
      return reply(this.person(owner));
    }
    if (route === "/catalog/capabilities") {
      const free = this.holding(owner).length < this.limit;
      return reply({ hierarchySharingEnabled: true, canStartDocumentShare: free, documentShareSource: free ? "free" : "none", billingAvailable: true, plan: "free", participantLimit: 1,
        trialEligible: true, canStartHierarchyShare: false, hierarchyShareSource: "none" });
    }
    if (route === "/catalog/invitations/revoke") { for (const [token] of this.invitations) if ("hash_" + token === body.tokenHash) this.invitations.delete(token); return reply({}); }
    if (route === "/documents") {
      const known = this.materials.find(material => material.operationId === body.operationId && material.owner === owner);
      if (known) return ["initializing", "active"].includes(known.state) ? reply({ id: known.id, epoch: 1 }) : refuse("DOCUMENT_UNAVAILABLE", 410);
      if (this.holding(owner).length >= this.limit) return refuse("FREE_DOCUMENT_LIMIT");
      const id = crypto.randomUUID();
      this.materials.push({ id, node: crypto.randomUUID(), operationId: String(body.operationId), owner, state: "initializing", room: new InkRoom(createBlankDocument(""), id, this.actors, this.people) });
      return reply({ id, epoch: 1 });
    }
    if (route === "/catalog/delta") return reply({ revision: 1, tombstones: [], nodes: this.active.filter(material => this.roleOf(material, owner)).map(material => this.node(material, owner)) });
    const [, , target, action] = /^\/(documents|catalog\/nodes)\/([^/]+)\/(.+)$/.exec(route) ?? [];
    const material = this.materials.find(({ id, node }) => id === target || node === target);
    if (!material || !this.roleOf(material, owner)) return refuse("NOT_FOUND", 404);
    if (route.startsWith("/catalog/")) return this.manage(material, owner, action, body, reply);
    if (["stopped", "deleted"].includes(material.state)) return refuse("DOCUMENT_UNAVAILABLE", 410);
    if (action !== "initialize") return material.state === "active" ? material.room.answer(from, route, body) : refuse("DOCUMENT_INITIALIZING");
    if (material.first !== undefined) return material.first === body.state && material.operationId === body.operationId ? reply({}) : refuse("IDEMPOTENCY_CONFLICT");
    const first = new SharedDocument(fromBase64(String(body.state), MAX_DOCUMENT_BYTES));
    const identity = first.identity(), document = parseSigmaDocument(first.project());
    if (identity.sharedDocumentId !== material.id || identity.epoch !== 1) return refuse("INVALID_REQUEST", 400);
    if (document.version !== "2.0" && !this.versions?.includes(document.version)) return refuse("SCHEMA_MISMATCH", 400);
    const missing = [...JSON.stringify(document).matchAll(/sigma-doc-storage:\/\/([A-Za-z0-9_-]+)/g)].map(match => match[1]).filter(image => !material.room.assets.has(image));
    if (missing.length || JSON.stringify(document).includes('"data:image')) return reply({ error: "INVALID_ASSET_REFERENCE", missingAssetIds: missing }, 400);
    material.first = String(body.state);
    material.state = "active";
    return material.room.answer(from, route, body);
  }

  private person(userId: string) { return { userId, avatarVersion: 0, ...this.people.get(userId) }; }
  /** 自分で選んだ画像を受け取る。 */
  avatar(from: number): RoomAnswer {
    const owner = this.actors[from];
    this.people.set(owner, { ...this.people.get(owner), avatarVersion: ++this.avatars });
    return { status: 200, body: this.person(owner) };
  }
  private roleOf(material: Material, actor: string) { return material.owner === actor ? "owner" : this.members.get(material.id)?.find(({ userId }) => userId === actor)?.role; }
  private node(material: Material, actor: string): CatalogNode {
    const role = this.roleOf(material, actor)!;
    return { id: material.node as CatalogNodeId, kind: "document", parentId: null, isShareRoot: true, ownerId: material.owner, createdBy: material.owner,
      name: material.room.document().metadata.title, sharedDocumentId: material.id as SharedDocumentId, state: material.state, role: role as CatalogNode["role"],
      capabilities: capabilities(role), titleVersion: 1, revision: 1 };
  }
  private manage(material: Material, actor: string, action: string, body: Record<string, unknown>, reply: (value: unknown, status?: number) => RoomAnswer): RoomAnswer {
    const members = this.members.get(material.id) ?? [], can = capabilities(this.roleOf(material, actor)!);
    if (action === "stop") {
      if (!can.stopRootShare) return reply({ error: "FORBIDDEN" }, 403);
      material.state = body.delete ? "deleted" : "stopped";
      for (const socket of [...material.room.sockets.keys()]) socket.end(4403);
      return reply({});
    }
    if (action === "leave") { this.members.set(material.id, members.filter(({ userId }) => userId !== actor)); return reply({}); }
    if (action === "invitations") {
      const token = "token_" + (this.invitations.size + 1);
      this.invitations.set(token, { node: material.id, role: String(body.role) });
      return reply({ token, tokenHash: "hash_" + token, expiresIn: 604_800 });
    }
    if (action !== "members") return reply({ error: "NOT_FOUND" }, 404);
    if (body.userId) {
      const rest = members.filter(({ userId }) => userId !== body.userId);
      this.members.set(material.id, body.role ? [...rest, { userId: String(body.userId), role: String(body.role) }] : rest);
      return reply({});
    }
    return reply([{ userId: material.owner, role: "owner" }, ...members].map(({ userId, role }) => ({ userId, role, email: userId + "@example.test", direct: true, directRole: role,
      inheritanceSources: [], hasHiddenInheritance: false })));
  }
}
