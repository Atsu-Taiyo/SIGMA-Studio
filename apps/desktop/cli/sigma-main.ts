import { runSigma } from "./sigma";

const args = process.argv.slice(2);
runSigma(args).then((result) => {
  if (!result) return; // stdout belongs to the MCP transport
  if (typeof result.output === "string") process.stdout.write(result.output);
  else process.stdout.write(JSON.stringify(result.output) + "\n");
  process.exitCode = result.exitCode ?? 0;
}).catch((error: unknown) => {
  const stream = args.includes("mcp") ? process.stderr : process.stdout;
  const message = error instanceof Error ? error.message : String(error);
  stream.write(JSON.stringify({ ok: false, error: { code: "CLI_FAILED", message } }) + "\n");
  process.exitCode = 1;
});
