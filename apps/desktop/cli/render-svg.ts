import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { RenderSvgRequestSchema, renderSvgScript, type RenderSvgRequest } from "../electron/ai-render-bridge";
import { Chromium, findChromium } from "./chromium";
import { interruptible } from "./interruption";

/** Use the app's canvas script when the single-file CLI has no native SVG renderer. */
export async function renderSvgPng(request: RenderSvgRequest): Promise<Buffer> {
  const expression = renderSvgScript(RenderSvgRequestSchema.parse(request));
  const executable = findChromium();
  return interruptible(async signal => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "sigma-svg-"));
    let browser: Chromium | undefined;
    const stop = () => void browser?.close();
    signal.addEventListener("abort", stop, { once: true });
    try {
      browser = await Chromium.launch(executable, directory, signal);
      signal.throwIfAborted();
      const { targetId } = await browser.send("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: true });
      const response = await browser.send("Runtime.evaluate", {
        expression, awaitPromise: true, returnByValue: true,
      }, String(sessionId));
      const value = (response.result as { value?: unknown })?.value;
      const prefix = "data:image/png;base64,";
      if (typeof value !== "string" || !value.startsWith(prefix)) throw new Error("3D 図版の静止画を作れませんでした。");
      return Buffer.from(value.slice(prefix.length), "base64");
    } finally {
      signal.removeEventListener("abort", stop);
      await browser?.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      signal.throwIfAborted();
    }
  });
}
