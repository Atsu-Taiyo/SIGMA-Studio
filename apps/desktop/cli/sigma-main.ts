import { runSigma } from "./sigma";
import { redactAgentSecrets, stringifyAgentOutput } from "./agent-client";
import { describeFailure } from "./server-failure";

const args = process.argv.slice(2);
let redact = redactAgentSecrets;
runSigma(args, (redactor) => { redact = redactor; }).then((result) => {
  if (!result) return; // stdout belongs to the MCP transport
  if (typeof result.output === "string") process.stdout.write(redact(result.output));
  else process.stdout.write(stringifyAgentOutput(result.output, redact) + "\n");
  process.exitCode = result.exitCode ?? 0;
}).catch((error: unknown) => {
  const stream = args.includes("mcp") ? process.stderr : process.stdout;
  stream.write(stringifyAgentOutput({ ok: false, error: describeFailure(error) }, redact) + "\n");
  process.exitCode = 1;
});
