import { describe, expect, it } from "vitest";

import {
  createReportScrubContext,
  scrubReportBreadcrumb,
  scrubReportEvent,
  scrubReportText,
  scrubReportUrl,
} from "./report-scrub";

const mac = createReportScrubContext({ homeDir: "/Users/hanako", userName: "hanako" });
const win = createReportScrubContext({ homeDir: "C:\\Users\\Taro Yamada", userName: "Taro Yamada" });
const none = createReportScrubContext({});

describe("scrubReportText", () => {
  it("removes the user name from macOS, Linux and Windows paths, including escaped and URL forms", () => {
    expect(scrubReportText("ENOENT: open '/Users/hanako/Documents/x.sigma'", mac)).toBe("ENOENT: open '/Users/~/Documents/x.sigma'");
    expect(scrubReportText("at file:///Users/someone/Library/app.js:1:2", none)).toBe("at file:///Users/~/Library/app.js:1:2");
    expect(scrubReportText("/home/jiro/.config/x", none)).toBe("/home/~/.config/x");
    expect(scrubReportText("C:\\Users\\Taro Yamada\\AppData\\Roaming\\Sigma Studio", win)).toBe("C:\\Users\\~\\AppData\\Roaming\\Sigma Studio");
    expect(scrubReportText("C:\\Users\\other\\AppData", none)).toBe("C:\\Users\\~\\AppData");
    expect(scrubReportText("{\"path\":\"C:\\\\Users\\\\other\\\\x\"}", none)).toBe("{\"path\":\"C:\\\\Users\\\\~\\\\x\"}");
    expect(scrubReportText("c:/users/other/x", none)).toBe("c:/users/~/x");
    expect(scrubReportText("%2FUsers%2Fhanako%2Fdoc", none)).toBe("%2FUsers%2F~%2Fdoc");
  });

  it("hides Japanese file and folder names inside paths", () => {
    expect(scrubReportText("open '/Users/hanako/Documents/期末テスト/第1回.sigma'", mac)).toBe("open '/Users/~/Documents/[name]/[name]'");
  });

  it("removes the OS user name where it appears outside a path", () => {
    expect(scrubReportText("signed in as hanako on this Mac", mac)).toBe("signed in as [user] on this Mac");
    // 名前の一部を含む別の語は残す
    expect(scrubReportText("hanakomachi", mac)).toBe("hanakomachi");
  });

  it("removes email addresses and tokens", () => {
    expect(scrubReportText("login failed for a.b+c@example.co.jp", none)).toBe("login failed for [email]");
    expect(scrubReportText("Authorization: Bearer abcdefghijklmnop.qrstu", none)).toBe("Authorization: Bearer [token]");
    expect(scrubReportText("key sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA used", none)).toBe("key [token] used");
    expect(scrubReportText("ghp_0123456789abcdefABCDEF0123", none)).toBe("[token]");
    expect(scrubReportText("jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig", none)).toBe("jwt [token]");
    expect(scrubReportText("https://api.example.com/x?access_token=abcd1234&page=2", none)).toBe("https://api.example.com/x?access_token=[token]&page=2");
    expect(scrubReportText("callback?code=xyz98765&state=abc", none)).toBe("callback?code=[token]&state=[token]");
    expect(scrubReportText("api_key: \"0123456789\"", none)).toBe("api_key: \"[token]\"");
    expect(scrubReportText("sha 0123456789abcdef0123456789abcdef01", none)).toBe("sha [token]");
  });

  it("keeps exit codes and ordinary numbers", () => {
    expect(scrubReportText("renderer gone: crashed exit code: 3221225477", none)).toBe("renderer gone: crashed exit code: 3221225477");
    expect(scrubReportText("signal=SIGSEGV code=null", none)).toBe("signal=SIGSEGV code=null");
  });

  it("removes quoted material text and AI conversation, but keeps short identifiers", () => {
    expect(scrubReportText("Invalid content for node paragraph: <paragraph(\"二次関数の最大値を求めよ\")>", none))
      .toBe("Invalid content for node paragraph: <paragraph(\"[text]\")>");
    expect(scrubReportText("prompt 'Please rewrite the second problem for me' failed", none))
      .toBe("prompt '[text]' failed");
    expect(scrubReportText("教材「数学I 第3章」を保存できませんでした", none)).toBe("教材「[text]」を保存できませんでした");
    expect(scrubReportText("unknown node type \"mathBlock\"", none)).toBe("unknown node type \"mathBlock\"");
  });

  it("limits the length", () => {
    const long = scrubReportText("x ".repeat(2000), none);
    expect(long.length).toBeLessThanOrEqual(1001);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("scrubReportUrl", () => {
  it("drops the query and fragment and the user name", () => {
    expect(scrubReportUrl("file:///Users/hanako/app/out/index.html?doc=abc#p1", mac)).toBe("file:///Users/~/app/out/index.html");
  });
});

describe("scrubReportBreadcrumb", () => {
  it("drops console breadcrumbs, which can print material and AI replies", () => {
    expect(scrubReportBreadcrumb({ category: "console", message: "AI reply: ..." }, none)).toBeNull();
    expect(scrubReportBreadcrumb({ category: "ui.input", message: "input" }, none)).toBeNull();
  });

  it("strips selector attributes from clicks and keeps only known data keys", () => {
    const crumb = scrubReportBreadcrumb({
      category: "ui.click",
      message: "div.tab > span[title=\"期末テスト.sigma\"]",
      data: { url: "https://example.com/a?token=1", status_code: 500, body: "教材の本文", prompt: "AIへの指示" },
    }, none);
    expect(crumb).toEqual({
      category: "ui.click",
      message: "div.tab > span",
      data: { url: "https://example.com/a", status_code: 500 },
    });
  });
});

describe("scrubReportEvent", () => {
  it("removes the user, the machine name, local variables and request bodies", () => {
    const event = scrubReportEvent({
      event_id: "0123456789abcdef0123456789abcdef",
      user: { ip_address: "203.0.113.1", id: "u" },
      server_name: "hanako-macbook",
      message: "failed for hanako@example.com",
      exception: { values: [{
        type: "Error",
        value: "EACCES: open '/Users/hanako/Library/Application Support/Sigma Studio/data/x.json'",
        stacktrace: { frames: [{ filename: "app:///dist-electron/main.cjs", function: "save", vars: { document: "教材の本文" } }] },
      }] },
      breadcrumbs: [
        { category: "console", message: "doc" },
        { category: "electron", message: "app.ready" },
      ],
      request: { url: "file:///Users/hanako/out/index.html?x=1", data: "body", headers: { Cookie: "a" } },
      contexts: {
        device: { name: "Hanako's MacBook", arch: "arm64" },
        app: { app_name: "Sigma Studio" },
        trace: { trace_id: "0123456789abcdef0123456789abcdef" },
      },
      tags: { path: "/Users/hanako/x" },
      extra: { note: "AI said \"これは長い返事の本文です\"" },
    }, mac);
    expect(event).toEqual({
      event_id: "0123456789abcdef0123456789abcdef",
      message: "failed for [email]",
      exception: { values: [{
        type: "Error",
        value: "EACCES: open '/Users/~/Library/Application Support/Sigma Studio/data/x.json'",
        stacktrace: { frames: [{ filename: "app:///dist-electron/main.cjs", function: "save" }] },
      }] },
      breadcrumbs: [{ category: "electron", message: "app.ready" }],
      request: { url: "file:///Users/~/out/index.html" },
      contexts: {
        device: { arch: "arm64" },
        app: { app_name: "Sigma Studio" },
        trace: { trace_id: "0123456789abcdef0123456789abcdef" },
      },
      tags: { path: "/Users/~/x" },
      extra: { note: "AI said \"[text]\"" },
    });
  });

  it("keeps debug ids that symbolication needs", () => {
    const event = scrubReportEvent({ debug_meta: { images: [{ debug_id: "0123456789abcdef0123456789abcdef", code_file: "/Users/hanako/x" }] } }, mac);
    expect(event).toEqual({ debug_meta: { images: [{ debug_id: "0123456789abcdef0123456789abcdef", code_file: "/Users/~/x" }] } });
  });
});
