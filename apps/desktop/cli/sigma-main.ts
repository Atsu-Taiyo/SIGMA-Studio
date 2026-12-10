import { runSigma } from "./sigma";
import { redactAgentSecrets, stringifyAgentOutput } from "./agent-client";
import { describeFailure } from "./server-failure";

function isMcpInvocation(argv: string[]): boolean {
  const valueFlags = new Set(["--profile", "--state-dir"]);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--") return argv[i + 1] === "mcp";
    if (valueFlags.has(arg)) {
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) continue;
    return arg === "mcp";
  }
  return false;
}

const args = process.argv.slice(2);
const mcpMode = isMcpInvocation(args);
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
