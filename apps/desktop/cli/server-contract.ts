import { z } from "zod";
import { COLLABORATION_PROTOCOL } from "@/features/collaboration/model/protocol";

/**
 * Whether this CLI may edit shared materials on the server it reached.
 *
 * The server checks and applies edits with a copy of this app's files, and reports the content hash of
 * each file it runs at `GET /contract` (the app's release compares the same list,
 * `scripts/check-collaboration-server.mjs`). A server behind this CLI would accept an edit and silently
 * drop the fields it does not know, so what decides is the content of those files, never the commit the
 * server was deployed from. `docs/sigma-cli.md` describes the reply.
 */

/** The content hash of this app's files when `sigma.cjs` was built (`scripts/build-sigma-cli.mjs`). */
declare const __SIGMA_CLI_CONTRACT_FILES__: Readonly<Record<string, string>> | undefined;

/** The git blob hash of a file. */
const ContentHash = z.string().regex(/^[0-9a-f]{40}$/u);

export const ServerContractSchema = z.object({
  /** The public commit the server's copy was taken from. Only shown, never compared. */
  publicCommit: z.string().regex(/^[0-9a-f]{7,64}$/u).optional(),
  protocol: z.number().int().positive().optional(),
  /** Every file the server runs. An empty list would pass every CLI. */
  files: z.record(z.string().min(1), ContentHash).refine((files) => Object.keys(files).length > 0),
  /**
   * Earlier contents of those files the server still takes edits from; null: a CLI from before the file
   * existed. A server that does not declare any (2026-12-13 and earlier) takes only its own contents.
   */
  accepts: z.record(z.string().min(1), z.array(ContentHash.nullable())).optional(),
});
export type ServerContract = z.infer<typeof ServerContractSchema>;

export type ContractComparison =
  /** `updated`: the files the server has moved on from, and still accepts as this CLI has them. */
  | { compatible: true; files: number; updated: number }
  /** `older`: the side known to be behind, where the reply tells. */
  | { compatible: false; older?: "cli" | "server"; protocol: number }
  | { compatible: false; older?: "cli" | "server"; differing: string[] };

/** Undefined when the CLI runs from source, without the build that records it. */
export function cliContractFiles(): Readonly<Record<string, string>> | undefined {
  return typeof __SIGMA_CLI_CONTRACT_FILES__ === "object" ? __SIGMA_CLI_CONTRACT_FILES__ : undefined;
}

export function compareServerContract(
  server: ServerContract,
  own: Readonly<Record<string, string>>,
): ContractComparison {
  if (server.protocol !== undefined && server.protocol !== COLLABORATION_PROTOCOL) {
    return { compatible: false, older: server.protocol > COLLABORATION_PROTOCOL ? "cli" : "server", protocol: server.protocol };
  }
  const differing: string[] = [];
  let updated = 0;
  for (const [file, current] of Object.entries(server.files)) {
    const mine = Object.hasOwn(own, file) ? own[file] : null;
    if (mine === current) continue;
    const accepted = server.accepts && Object.hasOwn(server.accepts, file) ? server.accepts[file] : [];
    if (accepted.includes(mine)) updated += 1;
    else differing.push(file);
  }
  if (differing.length === 0) return { compatible: true, files: Object.keys(server.files).length, updated };
  // A content the server remembers as its past shows a CLI behind it. Without one, a CLI too old to be
  // accepted and a CLI ahead of the server look the same.
  return { compatible: false, ...(updated > 0 ? { older: "cli" as const } : {}), differing };
}
