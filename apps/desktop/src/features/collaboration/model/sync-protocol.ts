/**
 * The moves of shared-document sync, as the protocol model in `formal/shared-sync` names them.
 *
 * `formal/shared-sync/SharedSync/Model.lean` writes the sync of one shared material as a state machine (`Action`,
 * `step`) and proves, for every state it can reach, that no edit is lost and that the updated time a device lists
 * covers the edits it has seen. The app reports the moves it makes (`CollaborationSessions.protocolTrace`), and
 * `electron/collaboration/sync-trace.test.ts` replays what two devices did through the same `step`
 * (`lake exe check-trace`). `sync-protocol.test.ts` keeps this list and the model's `actionNames` the same.
 */
export const SYNC_PROTOCOL_ACTIONS = [
  "tick",
  "edit",
  "accept",
  "ack",
  "refuse",
  "release",
  "connect",
  "disconnect",
  "push",
  "sync",
  "poll",
  "restart",
] as const;
export type SyncProtocolAction = (typeof SYNC_PROTOCOL_ACTIONS)[number];

/** The moves a device makes. The server's (`accept`, `poll`) and the passing of time (`tick`) are not the app's. */
export type DeviceProtocolAction = Exclude<SyncProtocolAction, "tick" | "accept" | "poll">;

/** One move of a device, as `CollaborationSessions` reports it. */
export interface DeviceProtocolMove {
  action: DeviceProtocolAction;
  /** The material. None for `restart`, which is the whole app's. */
  fileId?: string;
  /** The edit, for `edit`, `ack` and `push`. */
  operationId?: string;
  /** When it happened (ms). For `edit` and `push`, the time the device records as the material's change. */
  at: number;
}

/** The rules a trace was made under (`Rules` in the model). */
export interface SyncProtocolRules {
  /** The device records when it edited, or received an edit live (this repository). */
  recordEditTime: boolean;
  /** The server moves the catalog's updated time when it accepts an edit (a change to the sharing server). */
  serverTouch: boolean;
  /** The server moves it at most once in this many ms. */
  throttle: number;
}

/** One line of a trace file, as `check-trace` reads it. `listed`: the updated time a device's list showed. */
export interface SyncProtocolTraceEvent {
  at: number;
  action: SyncProtocolAction | "listed";
  device: string;
  op?: string;
  value?: number;
}
