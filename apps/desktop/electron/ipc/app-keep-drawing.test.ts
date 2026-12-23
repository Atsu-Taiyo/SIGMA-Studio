import { EventEmitter } from "node:events";
import os from "node:os";
import { beforeEach, describe, expect, it, vi } from "vitest";

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());

vi.mock("electron", () => ({
  app: { getPath: () => os.tmpdir() },
  dialog: { showOpenDialog: vi.fn() },
  shell: { openExternal: vi.fn() },
}));
vi.mock("../trusted-ipc", () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler); }, on: vi.fn() },
}));

import { registerAppIpc } from "./app";

class Window extends EventEmitter {
  throttled = true;
  setBackgroundThrottling(allowed: boolean) { this.throttled = allowed; }
}

let window: Window;
const ask = (keep: unknown) => handlers.get("app:keep-drawing")!({ sender: window }, keep);

beforeEach(() => {
  handlers.clear();
  registerAppIpc({ getMainWindow: () => null, releaseUrl: "https://example.test/releases", dataDir: os.tmpdir(), appUpdateController: {} as never });
  window = new Window();
});

describe("app:keep-drawing", () => {
  it("lets a hidden window draw only while its page asks for it", () => {
    ask(true);
    expect(window.throttled).toBe(false);
    ask(false);
    expect(window.throttled).toBe(true);
    ask("yes");
    expect(window.throttled).toBe(true);
  });

  it("forgets the request when the page that asked is gone", () => {
    ask(true);
    window.emit("did-navigate");
    expect(window.throttled).toBe(true);
    // The next page can ask again, and nothing piles up.
    ask(true);
    expect(window.throttled).toBe(false);
    expect(window.listenerCount("did-navigate")).toBe(1);
  });
});
