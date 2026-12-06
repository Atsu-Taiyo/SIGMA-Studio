import os from "node:os";
import path from "node:path";

/** Same profile convention as Electron's appData/Sigma Studio. */
export function resolveSigmaStudioUserDataPath(env: NodeJS.ProcessEnv = process.env): string {
  const directDataDir = env.SIGMA_STUDIO_DATA_DIR?.trim();
  if (directDataDir) return path.dirname(path.resolve(directDataDir));
  const explicit = env.SIGMA_STUDIO_USER_DATA_DIR?.trim();
  if (explicit) return path.resolve(explicit);

  const home = os.homedir();
  const appData = process.platform === "darwin"
    ? path.join(home, "Library", "Application Support")
    : process.platform === "win32"
      ? env.APPDATA ?? path.join(home, "AppData", "Roaming")
      : env.XDG_CONFIG_HOME ?? path.join(home, ".config");
  return path.join(appData, "Sigma Studio");
}
