import { createHash } from "node:crypto";

/**
 * The port of a test server. Every checkout has its own, so tests which run in two of them at the same time never open
 * each other's build. `server` tells the servers of one checkout apart.
 */
export function testPort(server: string): number {
  return 20_000 + createHash("sha256").update(`${__dirname}\n${server}`).digest().readUInt32BE() % 10_000;
}
