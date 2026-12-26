import { describe, expect, it, vi } from "vitest";
import { registerLinkProtocol } from "./link-protocol";

const execPath = "C:\\Program Files\\教材\\Sigma Studio.exe";
const installed = '"C:\\Program Files\\教材\\Sigma Studio.exe" "%1"';
const old = '"D:\\旧版\\Sigma Studio.exe" "%1"';

function setup(machine: string | null, user: string | null, files = [execPath]) {
  const state = { machine, user };
  const registry = {
    read: vi.fn(async () => ({ ...state })),
    removeUserIfUnchanged: vi.fn(async (expected: typeof state) => {
      if (expected.machine === state.machine && expected.user === state.user) state.user = null;
    }),
  };
  const app = {
    isPackaged: true,
    setAsDefaultProtocolClient: vi.fn(() => {
      state.user = installed;
      return true;
    }),
  };
  const missing = vi.fn(async (file: string) => !files.includes(file));
  const launch = (platform: NodeJS.Platform = "win32") =>
    registerLinkProtocol(app, { platform, execPath, registry, missing });
  return { app, registry, state, launch, missing };
}

describe("sigma-studio: registration", () => {
  it("lets a second user follow a moved machine install without launching it again", async () => {
    const { app, registry, state, launch } = setup(installed, null);
    await launch();
    expect(app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
    expect(registry.removeUserIfUnchanged).not.toHaveBeenCalled();
    state.machine = null;
    expect(state.user).toBeNull();
    state.machine = '"D:\\New\\Sigma Studio.exe" "%1"';
    expect(state.user ?? state.machine).toBe('"D:\\New\\Sigma Studio.exe" "%1"');
  });

  it.each([installed, installed.toUpperCase(), old])("migrates a duplicate or missing legacy command %s once", async user => {
    const { app, registry, state, launch } = setup(installed.toUpperCase(), user);
    await launch();
    expect(state).toEqual({ machine: installed.toUpperCase(), user: null });
    await launch();
    expect(registry.removeUserIfUnchanged).toHaveBeenCalledTimes(1);
    expect(app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
  });

  it("checks the old executable path without its argument or surrounding quotes", async () => {
    const { missing, launch, state } = setup(installed, old, [execPath, "D:\\旧版\\Sigma Studio.exe"]);
    await launch();
    expect(missing).toHaveBeenCalledWith("D:\\旧版\\Sigma Studio.exe");
    expect(state.user).toBe(old);
  });

  it.each([
    '"C:\\Other.exe" "%1"',
    '"C:\\Tools\\Sigma Studio.exe" --profile other "%1"',
    '"\\\\server\\share\\Sigma Studio.exe" "%1"',
    'C:\\Tools\\Sigma Studio.exe %1',
  ])("leaves independent or unrecognized handlers alone: %s", async user => {
    const { app, registry, launch, missing } = setup(installed, user);
    await launch();
    expect(missing).not.toHaveBeenCalled();
    expect(registry.removeUserIfUnchanged).not.toHaveBeenCalled();
    expect(app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
  });

  it.each([null, old, '"C:\\Program Files\\教材\\Sigma Studio.exe" --extra "%1"'])(
    "uses Electron for a per-user install when HKLM is %s", async machine => {
      const { app, registry, launch, state } = setup(machine, old);
      await launch();
      expect(state).toEqual({ machine, user: installed });
      expect(app.setAsDefaultProtocolClient).toHaveBeenCalledWith("sigma-studio");
      expect(registry.removeUserIfUnchanged).not.toHaveBeenCalled();
    },
  );

  it.each(["read", "removeUserIfUnchanged"] as const)("never recreates a per-user override after a failed %s", async operation => {
    const { app, registry, launch, state } = setup(installed, old);
    const failure = new Error("Access denied");
    registry[operation].mockRejectedValueOnce(failure);
    await expect(launch()).rejects.toBe(failure);
    expect(app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
    expect(state.user).toBe(old);
  });

  it.each(["darwin", "linux"] as const)("keeps packaged %s registration independent of Windows", async platform => {
    const { app, registry, launch } = setup(installed, null);
    await launch(platform);
    expect(registry.read).not.toHaveBeenCalled();
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledWith("sigma-studio");
  });

  it.each(["win32", "darwin", "linux"] as const)("does not claim links from a development launch on %s", async platform => {
    const { app, registry, launch } = setup(null, null);
    app.isPackaged = false;
    await launch(platform);
    expect(registry.read).not.toHaveBeenCalled();
    expect(app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
  });
});
