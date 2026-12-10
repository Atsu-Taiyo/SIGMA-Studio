import { isMcpCommand, runSigma } from "./sigma";
import { redactAgentSecrets, stringifyAgentOutput } from "./agent-client";
import { describeFailure } from "./server-failure";

const args = process.argv.slice(2);
const mcpMode = isMcpCommand(args);
let redact = redactAgentSecrets;
runSigma(args, (redactor) => { redact = redactor; }).then((result) => {
  if (!result) return; // stdout belongs to the MCP transport
  const exitCode = result.exitCode ?? 0;
  const stream = mcpMode && exitCode !== 0 ? process.stderr : process.stdout;
  if (typeof result.output === "string") stream.write(redact(result.output));
  else stream.write(stringifyAgentOutput(result.output, redact) + "\n");
  process.exitCode = exitCode;
}).catch((error: unknown) => {
  const stream = mcpMode ? process.stderr : process.stdout;
  stream.write(stringifyAgentOutput({ ok: false, error: describeFailure(error) }, redact) + "\n");
  process.exitCode = 1;
});
