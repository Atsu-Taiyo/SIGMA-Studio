import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { callChatGptAppTool, createChatGptAppTools, type SigmaChatGptContext } from "./tools";

/**
 * The Sigma Studio app for ChatGPT: the tools its remote MCP server publishes.
 *
 * This is the entry the Internal Worker (`apps/chatgpt-mcp`) vendors: `scripts/sync-public-worker-sources.mjs`
 * copies every file it imports from `apps/desktop/src`. It uses no Node API and keeps no state between
 * calls, so the Worker can make one MCP server per request. `docs/chatgpt-app.md` describes the tools.
 */
export { callChatGptAppTool, createChatGptAppTools } from "./tools";
export type { ChatGptAppTool, SigmaChatGptContext, ToolAnnotations, ToolResult } from "./tools";
export { describeServerFailure, SigmaToolError } from "./server";
export type { SigmaCollaboration } from "./server";
export { refusalMessage, type AppLocale } from "./messages";

/** Registers the six tools, with their annotations and output schemas, on one MCP server. */
export function registerSigmaChatGptTools(server: McpServer, context: SigmaChatGptContext): void {
  for (const tool of createChatGptAppTools(context)) {
    server.registerTool(tool.name, {
      title: tool.title,
      description: tool.description,
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema,
      annotations: { title: tool.title, ...tool.annotations },
    }, (input: unknown) => callChatGptAppTool(tool, input, context.locale));
  }
}
