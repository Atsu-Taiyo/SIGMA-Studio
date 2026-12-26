import { describe, expect, it, vi } from "vitest";

import { createReportScrubContext } from "@/lib/diagnostics/report-scrub";

import {
  createBeforeBreadcrumb,
  createBeforeSend,
  CRASH_REPORTING_DATA_COLLECTION,
  crashReportingTags,
  decideCrashReporting,
  gateTransport,
  isSentryDsn,
  resolveSentryDsn,
  selectMainIntegrations,
  sentryReleaseName,
} from "./crash-reporting-options";

const DSN = "https://0123456789abcdef@o123.ingest.us.sentry.io/4500000000000000";

describe("decideCrashReporting", () => {
  const packaged = { dsn: DSN, isPackaged: true, env: {}, enabledSetting: true };

  it("sends only from a packaged build with a DSN and the setting on", () => {
    expect(decideCrashReporting(packaged)).toEqual({ active: true });
  });

  it("does not send without a DSN built in, or with a malformed one", () => {
    expect(decideCrashReporting({ ...packaged, dsn: "" })).toEqual({ active: false, reason: "no-dsn" });
    expect(decideCrashReporting({ ...packaged, dsn: undefined })).toEqual({ active: false, reason: "no-dsn" });
    expect(decideCrashReporting({ ...packaged, dsn: "not a dsn" })).toEqual({ active: false, reason: "no-dsn" });
  });

  it("does not send from development builds or tests", () => {
    expect(decideCrashReporting({ ...packaged, isPackaged: false })).toEqual({ active: false, reason: "development" });
    expect(decideCrashReporting({ ...packaged, env: { VITEST: "true" } })).toEqual({ active: false, reason: "test" });
    expect(decideCrashReporting({ ...packaged, env: { NODE_ENV: "test" } })).toEqual({ active: false, reason: "test" });
  });

  it("lets a development build send only when forced for verification", () => {
    expect(decideCrashReporting({ ...packaged, isPackaged: false, env: { SIGMA_STUDIO_CRASH_REPORTING: "force" } })).toEqual({ active: true });
  });

  it("does not send when the user turned it off", () => {
    expect(decideCrashReporting({ ...packaged, enabledSetting: false })).toEqual({ active: false, reason: "opted-out" });
  });
});

describe("resolveSentryDsn", () => {
  it("uses the DSN built in, and a runtime one only for a forced development run", () => {
    expect(resolveSentryDsn({ built: DSN, isPackaged: true, env: { SIGMA_SENTRY_DSN: "http://x@127.0.0.1/1" } })).toBe(DSN);
    expect(resolveSentryDsn({ built: "", isPackaged: true, env: { SIGMA_STUDIO_CRASH_REPORTING: "force", SIGMA_SENTRY_DSN: "http://x@127.0.0.1/1" } })).toBe("");
    expect(resolveSentryDsn({ built: "", isPackaged: false, env: { SIGMA_SENTRY_DSN: "http://x@127.0.0.1/1" } })).toBe("");
    expect(resolveSentryDsn({ built: "", isPackaged: false, env: { SIGMA_STUDIO_CRASH_REPORTING: "force", SIGMA_SENTRY_DSN: "http://x@127.0.0.1/1" } })).toBe("http://x@127.0.0.1/1");
  });
});

describe("isSentryDsn", () => {
  it("accepts only the DSN form", () => {
    expect(isSentryDsn(DSN)).toBe(true);
    expect(isSentryDsn("http://public@127.0.0.1:9000/1")).toBe(true);
    expect(isSentryDsn("https://o123.ingest.sentry.io/1")).toBe(false);
    expect(isSentryDsn("https://key@o123.ingest.sentry.io/")).toBe(false);
  });
});

describe("release and tags", () => {
  it("names the release by the app version and tags the platform and architecture", () => {
    expect(sentryReleaseName("0.2026.937")).toBe("sigma-studio@0.2026.937");
    expect(crashReportingTags({ version: "0.2026.937", platform: "win32", arch: "x64", channel: "store" })).toEqual({
      "app.version": "0.2026.937",
      "os.platform": "win32",
      arch: "x64",
      channel: "store",
    });
  });
});

describe("what is collected", () => {
  it("does not collect the IP address or other personal data", () => {
    expect(CRASH_REPORTING_DATA_COLLECTION).toMatchObject({
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      stackFrameVariables: false,
    });
  });

  it("drops the console, local-variable and screenshot integrations", () => {
    const names = ["SentryMinidump", "Console", "LocalVariables", "LocalVariablesAsync", "Screenshots", "PreloadInjection", "RendererEventLoopBlock", "OnUncaughtException", "ChildProcess"];
    expect(selectMainIntegrations(names.map(name => ({ name }))).map(({ name }) => name)).toEqual(["SentryMinidump", "OnUncaughtException", "ChildProcess"]);
  });
});

describe("beforeSend and the transport gate", () => {
  const context = createReportScrubContext({ homeDir: "/Users/hanako", userName: "hanako" });

  it("scrubs events and sends nothing once the setting is off", () => {
    let enabled = true;
    const keepDump = vi.fn();
    const beforeSend = createBeforeSend(() => enabled, context, keepDump);
    const event = beforeSend({ type: undefined, message: "open /Users/hanako/x failed", user: { ip_address: "{{auto}}" } });
    expect(event).toEqual({ type: undefined, message: "open /Users/~/x failed" });
    enabled = false;
    const data = new Uint8Array([1]);
    const hint = { attachments: [{ attachmentType: "event.minidump" as const, filename: "a.dmp", data }, { filename: "other.txt", data: "x" }] };
    expect(beforeSend({ type: undefined, message: "x" }, hint)).toBeNull();
    expect(keepDump.mock.calls).toEqual([["a.dmp", data]]);
  });

  it("drops console breadcrumbs", () => {
    const beforeBreadcrumb = createBeforeBreadcrumb(context);
    expect(beforeBreadcrumb({ category: "console", message: "教材の本文" })).toBeNull();
    expect(beforeBreadcrumb({ category: "electron", message: "app.will-quit" })).toEqual({ category: "electron", message: "app.will-quit" });
  });

  it("stops every envelope (errors, crashes, sessions) at the transport while the setting is off", async () => {
    let enabled = false;
    const send = vi.fn<(envelope: never) => Promise<{ statusCode: number }>>(async () => ({ statusCode: 200 }));
    const transport = gateTransport({ send, flush: async () => true }, () => enabled);
    await transport.send([{}, []] as never);
    expect(send).not.toHaveBeenCalled();
    enabled = true;
    await transport.send([{}, []] as never);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
