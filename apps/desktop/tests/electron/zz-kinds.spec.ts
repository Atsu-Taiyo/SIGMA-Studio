import { _electron as electron, expect, test, type ElectronApplication } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { launchEnv } from "./ai-proposal-fixtures";

/** A trial, never merged: the app is kept from closing in each way, and the recorder must tell which (it runs with a 4 s limit). */
const root = path.resolve(__dirname, "../..");
async function open(): Promise<{ app: ElectronApplication; profile: string }> {
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-watch-"));
  const app = await electron.launch({ args: [root], cwd: root, env: launchEnv(profile) });
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.desktopAPI));
  await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
  return { app, profile };
}
const timed = async (app: ElectronApplication) => {
  const began = Date.now();
  // The recorder only looks, so the trial ends an app that stays by itself.
  const end = setTimeout(() => { try { process.kill(-app.process().pid!, "SIGKILL"); } catch { /* Gone. */ } }, 9_000);
  await app.close().catch(() => {});
  clearTimeout(end);
  console.log(`close took ${Date.now() - began} ms`);
};

test("normal", async () => {
  const { app, profile } = await open();
  await timed(app);
  await rm(profile, { recursive: true, force: true });
});
test("A never quits", async () => {
  const { app, profile } = await open();
  await app.evaluate(({ app }) => { app.prependListener("before-quit", (event) => event.preventDefault()); (app as unknown as { quit: () => void }).quit = () => app.emit("before-quit", { preventDefault() {} }); });
  await timed(app);
  await rm(profile, { recursive: true, force: true });
});
test("B stays after quit", async () => {
  const { app, profile } = await open();
  await app.evaluate(({ app }) => { app.on("quit", () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); }); });
  await timed(app);
  await rm(profile, { recursive: true, force: true });
});
test("C a child stays", async () => {
  const { app, profile } = await open();
  await app.evaluate(() => { process.getBuiltinModule("node:child_process").spawn("sleep", ["25"], { stdio: "ignore" }); });
  await timed(app);
  await rm(profile, { recursive: true, force: true });
});
test("C a child stays with the output", async () => {
  const { app, profile } = await open();
  await app.evaluate(() => { process.getBuiltinModule("node:child_process").spawn("sleep", ["25"], { stdio: "inherit" }); });
  await timed(app);
  await rm(profile, { recursive: true, force: true });
});
test("D a detached child stays with the output", async () => {
  const { app, profile } = await open();
  await app.evaluate(() => { process.getBuiltinModule("node:child_process").spawn("sleep", ["25"], { stdio: "inherit", detached: true }); });
  await timed(app);
  await rm(profile, { recursive: true, force: true });
});
