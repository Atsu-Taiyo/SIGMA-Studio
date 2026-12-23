import { ipcMain } from "../trusted-ipc";
import { z } from "zod";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { CollaborationSessions } from "./sessions";
import { AVATAR_UPLOAD_TYPES, MAX_AVATAR_UPLOAD_BYTES } from "./profiles";
import type { SharedApproval } from "../../src/features/collaboration/model/approval";
import { AGENT_TOKEN_MAX_NODES, isAgentTokenLabel, isAgentTokenLifetime } from "@/features/collaboration/model/agent-tokens";
import { isRemoteId } from "./response-validation";
import {
  MAX_PRESENCE_MESSAGE_BYTES,
  MAX_PRESENCE_PREVIEW_SHAPES,
  MAX_PRESENCE_SHAPE_IDS,
} from "../../src/features/collaboration/model/presence";
import { parseInkIntent } from "../../src/features/collaboration/model/ink-commit";

const fileId = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9_-]+$/);
const uuid = z.string().uuid();
const presenceId = z.string().min(1).max(200);
const agentTokenId = z.string().refine(isRemoteId);
const createAgentTokenInput = z.object({
  canCreate: z.boolean().optional(),
  label: z.string().trim().refine(isAgentTokenLabel),
  access: z.enum(["read", "write"]),
  nodeIds: z.array(agentTokenId).max(AGENT_TOKEN_MAX_NODES).nullable().optional(),
  expiresInDays: z.number().refine(isAgentTokenLifetime).optional(),
}).refine(input => !input.canCreate || input.access === "write");
export function registerCollaborationIpc(
  sessions: CollaborationSessions,
  catalog?: import("./catalog").DesktopSharedCatalog,
): void {
  const windows = new Set<number>();
  const handleFrom = (name: string, fn: (window: number | undefined, ...args: unknown[]) => unknown): void => {
    ipcMain.handle(`collaboration:${name}`, (event, ...args: unknown[]) => {
      if (event.senderFrame !== event.sender.mainFrame)
        throw new Error("MAIN_FRAME_REQUIRED");
      // A window that reaches the shared sessions may write to them: a switch of a record waits for it
      // to stop and save what it took (`pauseInput`). A closed window writes nothing more.
      const window: number | undefined = typeof event.sender.id === "number" ? event.sender.id : undefined;
      if (window !== undefined && !windows.has(window)) {
        windows.add(window);
        sessions.addWriter(window);
        event.sender.once("destroyed", () => {
          windows.delete(window);
          sessions.removeWriter(window);
          catalog?.windowGone(window);
        });
        // Reloaded or crashed, the page takes its title fields along without leaving them.
        event.sender.on("did-navigate", () => catalog?.windowGone(window));
        event.sender.on("render-process-gone", () => catalog?.windowGone(window));
      }
      return fn(window, ...args);
    });
  };
  const handle = (name: string, fn: (...args: unknown[]) => unknown): void =>
    handleFrom(name, (_window, ...args) => fn(...args));
  handle("info", async () => { await catalog?.status(); return sessions.info(); });
  handle("sign-in-google", async () => {
    if (!sessions.auth) throw new Error("COLLABORATION_NOT_CONFIGURED");
    await sessions.auth.signInWithGoogle();
    await catalog?.refresh();
    await catalog?.recoverPending();
  });
  handle("cancel-sign-in", () => {
    sessions.auth?.cancelSignIn();
  });
  handle("sign-out", async () => { const pending = sessions.signOut(); await catalog?.status(); await pending; });
  const checkSignedInAccount = (actorId: unknown) => {
    if (!sessions.auth) throw new Error("COLLABORATION_NOT_CONFIGURED");
    const current = sessions.actorId();
    if (!current) throw new Error("AUTH_REQUIRED");
    if (current !== actorId) throw new Error("ACCOUNT_CHANGED");
    return current;
  };
  const accountDeletionConsent = z.object({ deleteSharedMaterials: z.boolean(), cancelSubscription: z.boolean() }).strict();
  handle("account-deletion-preview", async actorId => {
    checkSignedInAccount(actorId);
    const result = await sessions.previewAccountDeletion();
    if (result.state === "deleted") await catalog?.status();
    return result;
  });
  handle("delete-account", async (actorId, consent) => {
    checkSignedInAccount(actorId);
    const parsed = accountDeletionConsent.safeParse(consent);
    if (!parsed.success) throw new Error("INVALID_ACCOUNT_DELETION_INPUT");
    const result = await sessions.deleteAccount(parsed.data);
    if (result.state === "deleted") await catalog?.status();
    return result;
  });
  handle("agent-tokens-list", actorId => {
    checkSignedInAccount(actorId);
    return sessions.listAgentTokens();
  });
  handle("agent-tokens-create", (actorId, input) => {
    checkSignedInAccount(actorId);
    const parsed = createAgentTokenInput.safeParse(input);
    if (!parsed.success) throw new Error("INVALID_AGENT_TOKEN_INPUT");
    return sessions.createAgentToken(parsed.data);
  });
  handle("agent-tokens-revoke", (actorId, id) => {
    checkSignedInAccount(actorId);
    const parsed = agentTokenId.safeParse(id);
    if (!parsed.success) throw new Error("INVALID_AGENT_TOKEN_INPUT");
    return sessions.revokeAgentToken(parsed.data);
  });
  handle("agent-tokens-revoke-all", actorId => {
    checkSignedInAccount(actorId);
    return sessions.revokeAllAgentTokens();
  });
  handle("agent-tokens-targets", actorId => {
    const current = checkSignedInAccount(actorId);
    if (!catalog) throw new Error("COLLABORATION_NOT_CONFIGURED");
    return catalog.listAgentTokenTargets(current);
  });
  handle("start", async (id, document) => {
    const file = fileId.parse(id);
    const result = await sessions.start(file, parseSigmaDocument(document));
    if (catalog) { await sessions.flush(file, true); await catalog.refresh(); }
    return result;
  });
  handle("join", async token => {
    const value = z.string().regex(/^[A-Za-z0-9_-]{43}$/).parse(token);
    if (!catalog) return sessions.join(value);
    const result = await catalog.join(value);
    if (!result.fileId) throw new Error("TARGET_KIND_REQUIRED");
    return { fileId: result.fileId };
  });
  handle("update", (id, update, operationId, kind, epoch, journal, pairedInk) =>
    sessions.update(
      fileId.parse(id),
      z.string().max(3_000_000).parse(update),
      uuid.parse(operationId),
      z.enum(["manual", "undo", "redo"]).parse(kind),
      z.number().int().positive().parse(epoch),
      fileId.optional().parse(journal),
      pairedInk === undefined ? undefined : parseInkIntent(pairedInk),
    ),
  );
  handleFrom("title-editing", (window, id, visit, editing) => {
    if (window !== undefined) catalog?.titleEditing(window, fileId.parse(id), uuid.parse(visit), z.boolean().parse(editing));
  });
  handle("repair", (id, update, operationId, epoch, journal) =>
    sessions.repair(
      fileId.parse(id),
      z.string().max(3_000_000).parse(update),
      uuid.parse(operationId),
      z.number().int().positive().parse(epoch),
      fileId.optional().parse(journal),
    ),
  );
  // From the renderer, an online flush is the user's retry: edits waiting for repaired images are
  // sent again too (#251).
  handle("flush", (id, online) => {
    const value = z.boolean().optional().parse(online);
    return sessions.flush(fileId.parse(id), value, value === true);
  });
  handle("replace-missing-images", (id) => sessions.replaceMissingImages(fileId.parse(id)));
  handle("keep-copy-follow-server", (id, title) =>
    sessions.keepCopyAndFollowServer(fileId.parse(id), z.string().trim().min(1).max(500).parse(title)));
  handleFrom("input-paused", (window, id, pauseId, saved) => {
    if (window !== undefined) sessions.inputPaused(window, fileId.parse(id), uuid.parse(pauseId), z.boolean().parse(saved));
  });
  handle("approve", (id, input) => {
    const value = z
      .object({
        operationId: uuid,
        preconditions: z
          .array(
            z.object({ id: z.string().max(200), hash: z.string().length(64) }),
          )
          .max(10_000),
        changes: z
          .array(
            z.object({
              id: z.string().max(200),
              value: z.record(z.string(), z.unknown()).nullable(),
            }),
          )
          .max(1000),
      })
      .parse(input);
    return sessions.approve(fileId.parse(id), value as SharedApproval);
  });
  handle("members", (id) => sessions.action(fileId.parse(id), "members"));
  handle("profile", () => sessions.profiles.current({ fresh: true }));
  handle("update-profile", (input) =>
    sessions.profiles.setDisplayName(
      z.object({ displayName: z.string().max(200).nullable() }).parse(input).displayName,
    ),
  );
  handle("set-avatar", (bytes, type) =>
    sessions.profiles.setAvatar(
      z.instanceof(Uint8Array).refine((value) => value.byteLength <= MAX_AVATAR_UPLOAD_BYTES).parse(bytes),
      z.enum(AVATAR_UPLOAD_TYPES).parse(type),
    ),
  );
  handle("clear-avatar", () => sessions.profiles.clearAvatar());
  handle("profiles", (ids) => sessions.profiles.lookup(z.array(uuid).max(200).parse(ids)));
  handle("invite", (id, role) =>
    sessions.action(fileId.parse(id), "invitations", {
      role: z.enum(["editor", "viewer"]).parse(role),
    }),
  );
  handle("change-member", (id, userId, role) =>
    sessions.action(fileId.parse(id), "members", {
      userId: uuid.parse(userId),
      role: z.enum(["editor", "viewer"]).nullable().parse(role),
    }),
  );
  handle("revoke-invitation", (id, tokenHash) =>
    sessions.action(fileId.parse(id), "invitations/revoke", {
      tokenHash: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .parse(tokenHash),
    }),
  );
  handle("backups", (id) => sessions.backups(fileId.parse(id)));
  handle("cached-backups", (id) => sessions.cachedBackups(fileId.parse(id)));
  handle("version", (id, backupId) =>
    sessions.version(fileId.parse(id), uuid.parse(backupId)),
  );
  handle("backup", (id) => sessions.backup(fileId.parse(id)));
  handle("upgrade-paper", (id) => sessions.upgradePaper(fileId.parse(id)));
  handle("restore", (id, backupId) =>
    sessions.restore(fileId.parse(id), uuid.parse(backupId)),
  );
  handle("queue-ink", (id, intent, options) =>
    sessions.queueInk(
      fileId.parse(id),
      parseInkIntent(intent),
      z.object({ kind: z.enum(["manual", "undo", "redo"]).optional(), pairedBody: uuid.optional() }).strict().optional().parse(options) ?? {},
    ),
  );
  handle("ink-state", (id) => sessions.inkState(fileId.parse(id)));
  handle("take-ink-stash", (id) => sessions.takeInkStash(fileId.parse(id)));
  handle("reload", (id) => sessions.reload(fileId.parse(id)));
  handle("visible-files", (ids) => sessions.visibleFiles(z.array(fileId).max(3).parse(ids)));
  handle("view", (id) => sessions.view(fileId.nullable().parse(id)));
  handle("presence", (id, state) =>
    sessions.presence(
      fileId.parse(id),
      z
        .object({
          pageId: fileId.optional(),
          blockId: fileId.optional(),
          selection: z
            .object({
              anchor: z.string().max(2048),
              head: z.string().max(2048),
              anchorBlockId: presenceId,
              headBlockId: presenceId,
            })
            .optional(),
          overlay: z
            .object({
              selectedShapeIds: z.array(presenceId).max(MAX_PRESENCE_SHAPE_IDS),
              preview: z.object({
                kind: z.enum(["move", "resize", "rotate", "crop"]),
                shapes: z.array(z.object({
                  id: presenceId,
                  x: z.number().finite(),
                  y: z.number().finite(),
                  w: z.number().finite().nonnegative(),
                  h: z.number().finite().nonnegative(),
                  rotation: z.number().finite().optional(),
                  pivot: z.object({ x: z.number().finite(), y: z.number().finite() }).optional(),
                })).max(MAX_PRESENCE_PREVIEW_SHAPES),
              }).optional(),
            })
            .optional(),
        })
        .nullable()
        .refine(
          (value) => new TextEncoder().encode(JSON.stringify({ type: "awareness", state: value })).byteLength <= MAX_PRESENCE_MESSAGE_BYTES,
          "PRESENCE_PAYLOAD_LIMIT",
        )
        .parse(state),
    ),
  );
  handle("end", (id, action) =>
    sessions.end(
      fileId.parse(id),
      z.enum(["stop", "delete", "leave"]).parse(action),
    ),
  );
  handle("copy", (id) => sessions.copy(fileId.parse(id)));
  handle("asset", (id, assetId, source) =>
    sessions.asset(
      fileId.parse(id),
      fileId.parse(assetId),
      z.string().max(28_000_000).optional().parse(source),
    ),
  );
}
