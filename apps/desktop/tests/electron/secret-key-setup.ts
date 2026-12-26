import { _electron as electron } from "@playwright/test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(__dirname, "../..");

/**
 * Starts the app once, alone, before any test, so the desktop's keyring already holds the key that
 * safeStorage encrypts sign-ins with (Linux).
 *
 * The app makes that key when it finds none. The shared-material tests start two apps at once; in a
 * keyring as new as CI's, both found none, both made one, and the later one replaced the earlier. The
 * app whose key was replaced could not read its own sign-in after a restart, so it opened signed out,
 * on 「無題の教材」 instead of the shared material. Only the first such test of a run failed.
 */
export default async function makeSecretKey(): Promise<void> {
  if (process.platform !== "linux" || !existsSync(path.join(root, "dist-electron/main.cjs"))) return;
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-secret-key-"));
  const env = { ...process.env, SIGMA_STUDIO_USER_DATA_DIR: profile } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  const executablePath = createRequire(path.join(root, "package.json"))("electron") as string;
  const app = await electron.launch({ executablePath, args: [root], cwd: root, env });
  try {
    await app.firstWindow();
    await app.evaluate(({ safeStorage }) => { if (safeStorage.isEncryptionAvailable()) safeStorage.encryptString("key"); });
  } finally {
    await app.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
