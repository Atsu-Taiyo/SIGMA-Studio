import { isMcpCommand, runSigma } from "./sigma";
import { redactAgentSecrets, redactUrlCredentials, stringifyAgentOutput } from "./agent-client";
import { interruptedExitCode } from "./interruption";
import { describeFailure } from "./server-failure";

const args = process.argv.slice(2);
const mcpMode = isMcpCommand(args);
let redact = redactAgentSecrets;
// A failure's message, details and nextAction may quote a mirror, proxy or registry URL; its credentials stay hidden.
const redactFailure = (text: string) => redactUrlCredentials(redact(text));
runSigma(args, (redactor) => { redact = redactor; }).then((result) => {
  if (!result) return; // stdout belongs to the MCP transport
  const exitCode = result.exitCode ?? 0;
  const stream = mcpMode && exitCode !== 0 ? process.stderr : process.stdout;
  const redactOutput = exitCode === 0 ? redact : redactFailure;
  if (typeof result.output === "string") stream.write(redactOutput(result.output));
  else stream.write(stringifyAgentOutput(result.output, redactOutput) + "\n");
  // An export a signal stopped ends with the signal's status (130 / 143), as the shell reports one.
  process.exitCode = interruptedExitCode() ?? exitCode;
}).catch((error: unknown) => {
  const stream = mcpMode ? process.stderr : process.stdout;
  stream.write(stringifyAgentOutput({ ok: false, error: describeFailure(error) }, redactFailure) + "\n");
  process.exitCode = interruptedExitCode() ?? 1;
});
