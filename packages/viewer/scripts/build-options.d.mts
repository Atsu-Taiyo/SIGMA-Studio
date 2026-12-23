import type { BuildOptions } from "esbuild";

export function createBuildOptions(): BuildOptions;
export const runtimeAliases: Record<string, string>;
/** File name in `dist` → the MathLive build it is copied from. */
export const mathLiveFiles: Record<string, string>;
