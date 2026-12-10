import { isatty } from "node:tty";
import { isMcpCommand, runSigma } from "./sigma";
import { redactAgentSecrets, redactUrlCredentials, stringifyAgentOutput } from "./agent-client";
import { interruptedExitCode, terminalHungUp } from "./interruption";
import { describeFailure } from "./server-failure";

const args = process.argv.slice(2);
const mcpMode = isMcpCommand(args);
const terminal = { stdout: isatty(1), stderr: isatty(2) };
let redact = redactAgentSecrets;
// A failure's message, details and nextAction may quote a mirror, proxy or registry URL; its credentials stay hidden.
const redactFailure = (text: string) => redactUrlCredentials(redact(text));

function handleOutputError(error: unknown): void {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code !== "EIO" && code !== "EPIPE") throw error;
}

function writeOutput(channel: keyof typeof terminal, text: string): void {
  // Node opens stdio streams on first access. A terminal that sent SIGHUP may already be gone.
  if (terminal[channel] && terminalHungUp()) return;
  try {
    const stream = process[channel];
    stream.once("error", handleOutputError);
    stream.write(text);
  } catch (error) {
    handleOutputError(error);
  }
}

runSigma(args, (redactor) => { redact = redactor; }).then((result) => {
  if (!result) return; // stdout belongs to the MCP transport
  const exitCode = result.exitCode ?? 0;
  const channel = mcpMode && exitCode !== 0 ? "stderr" : "stdout";
  const redactOutput = exitCode === 0 ? redact : redactFailure;
  process.exitCode = interruptedExitCode() ?? exitCode;
  writeOutput(channel, typeof result.output === "string"
    ? redactOutput(result.output)
    : stringifyAgentOutput(result.output, redactOutput) + "\n");
}).catch((error: unknown) => {
  process.exitCode = interruptedExitCode() ?? 1;
  writeOutput(mcpMode ? "stderr" : "stdout", stringifyAgentOutput({ ok: false, error: describeFailure(error) }, redactFailure) + "\n");
});
