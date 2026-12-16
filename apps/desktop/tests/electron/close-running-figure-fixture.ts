import type { ElectronApplication } from "@playwright/test";

/**
 * The macOS test runner can keep the Electron child alive after all windows have closed.
 * Let the real close and save handlers run. Never dismiss a prompt or terminate an open window.
 */
export async function closeRunningFigureFixture(app: ElectronApplication) {
  const child = app.process();
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null && app.windows().every((page) => page.isClosed())) {
      console.warn("Closing a lingering Electron fixture after all windows closed.");
      child.kill("SIGKILL");
    }
  }, 15_000);
  try {
    await app.close();
  } finally {
    clearTimeout(timer);
  }
}
