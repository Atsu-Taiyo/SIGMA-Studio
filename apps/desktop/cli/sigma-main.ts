import { runSigma } from "./sigma";
import { AgentCliError, redactAgentSecrets } from "./agent-client";
import { CollaborationHttpError } from "@/features/collaboration/client/transport";

const args = process.argv.slice(2);
runSigma(args).then((result) => {
  if (!result) return; // stdout belongs to the MCP transport
  if (typeof result.output === "string") process.stdout.write(redactAgentSecrets(result.output));
  else process.stdout.write(redactAgentSecrets(JSON.stringify(result.output)) + "\n");
  process.exitCode = result.exitCode ?? 0;
}).catch((error: unknown) => {
  const stream = args.includes("mcp") ? process.stderr : process.stdout;
  const message = error instanceof Error ? error.message : String(error);
  const code = error instanceof AgentCliError ? error.code : error instanceof CollaborationHttpError ? error.message : "CLI_FAILED";
  stream.write(redactAgentSecrets(JSON.stringify({ ok: false, error: { code, message } })) + "\n");
  process.exitCode = 1;
});
