import { runSigma } from "./sigma";
import { AgentCliError, redactAgentSecrets, stringifyAgentOutput } from "./agent-client";
import { CollaborationHttpError } from "@/features/collaboration/client/transport";

const args = process.argv.slice(2);
let redact = redactAgentSecrets;
runSigma(args, (redactor) => { redact = redactor; }).then((result) => {
  if (!result) return; // stdout belongs to the MCP transport
  if (typeof result.output === "string") process.stdout.write(redact(result.output));
  else process.stdout.write(stringifyAgentOutput(result.output, redact) + "\n");
  process.exitCode = result.exitCode ?? 0;
}).catch((error: unknown) => {
  const stream = args.includes("mcp") ? process.stderr : process.stdout;
  const message = error instanceof Error ? error.message : String(error);
  const code = error instanceof AgentCliError ? error.code : error instanceof CollaborationHttpError ? error.message : "CLI_FAILED";
  stream.write(stringifyAgentOutput({ ok: false, error: { code, message } }, redact) + "\n");
  process.exitCode = 1;
});
