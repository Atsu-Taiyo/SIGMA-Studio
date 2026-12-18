import type { Session } from "../harness";

/** Scene groups by name (`group` in the manifest). Each takes every picture of its group with `session.shot`. */
export type Scenes = Record<string, (session: Session) => Promise<void>>;
