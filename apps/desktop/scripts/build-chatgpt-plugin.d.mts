/** Types of `build-chatgpt-plugin.mjs` for its tests: only the parts they read are spelled out. */
export interface PluginManifest {
  [key: string]: unknown;
  name: string;
  author: { name: string; url?: string };
  extensions: {
    "com.openai": {
      interface: { [key: string]: unknown; defaultPrompt: string[] };
      review: {
        test_cases: { positive: Record<string, string>[]; negative: Record<string, string>[] };
        demo_recording_url?: string;
      };
    };
  };
}
export interface PluginSource {
  manifest: PluginManifest;
  mcp: { [key: string]: unknown; mcpServers: Record<string, { [key: string]: unknown; url: string }> };
  skills: Record<string, string>;
  logo: Uint8Array;
}
export const PLUGIN_SOURCE: string;
export const CATEGORIES: string[];
export function publishedToolNames(): Promise<string[]>;
export function readPluginSource(root?: string): Promise<PluginSource>;
export function validatePlugin(source: PluginSource, options: { release?: boolean; toolNames: string[] }): string[];
export function packPlugin(source: PluginSource): Promise<Uint8Array>;
