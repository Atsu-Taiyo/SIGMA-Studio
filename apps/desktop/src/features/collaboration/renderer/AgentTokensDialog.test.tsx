// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as bridgeModule from "@/lib/desktop-bridge";
import { createTranslator } from "@/lib/i18n/translator";
import type { AgentToken, AgentTokenBridge } from "../model/agent-tokens";
import { AgentTokensDialog } from "./AgentTokensDialog";
import { CollaborationAccountControl } from "./CollaborationAccountControl";

let root: Root;
let container: HTMLDivElement;
const token: AgentToken = {
  id: "agent-1", label: "Grok Bot", access: "read", nodeIds: ["folder-1"],
  createdAt: "2026-01-01T00:00:00Z", expiresAt: "2099-01-01T00:00:00Z",
  lastUsedAt: null, revokedAt: null,
};
const secret = "sga_fixture_only";
const folder = { id: "folder-1", name: "物理", parentId: "workspace-1", kind: "folder" as const };
const workspace = { id: "workspace-1", name: "教材集", parentId: null, kind: "workspace" as const };

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); });

function fixture() {
  return {
    targets: vi.fn<AgentTokenBridge["targets"]>().mockResolvedValue([workspace, folder]),
    list: vi.fn<AgentTokenBridge["list"]>().mockResolvedValue({ tokens: [], unreadable: 0 }),
    create: vi.fn<AgentTokenBridge["create"]>().mockResolvedValue({ token, secret }),
    revoke: vi.fn<AgentTokenBridge["revoke"]>().mockResolvedValue({ ...token, revokedAt: token.createdAt }),
    revokeAll: vi.fn<AgentTokenBridge["revokeAll"]>().mockResolvedValue({ tokens: [], unreadable: 0 }),
  };
}

function dialog() {
  return document.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]')!;
}
function button(name: string, scope = dialog()) {
  const found = Array.from(scope.querySelectorAll("button")).find(item => item.textContent === name || item.getAttribute("aria-label") === name);
  expect(found).toBeTruthy();
  return found!;
}
async function click(element: HTMLElement) {
  await act(async () => element.click());
}
async function mount(bridge: AgentTokenBridge) {
  await act(async () => root.render(<AgentTokensDialog actorId="actor" bridge={bridge} onClose={() => {}} />));
}

it("issues a scoped token, shows the secret once, and updates the list after confirmation", async () => {
  const bridge = fixture();
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await mount(bridge);
  expect(dialog().textContent).toContain("発行済みのトークンはありません");
  await click(button("トークンを発行"));
  expect(dialog().querySelector<HTMLInputElement>('input[type="number"]')!.value).toBe("90");
  const [read, write, , selected] = Array.from(dialog().querySelectorAll<HTMLInputElement>('input[type="radio"]'));
  expect(write.checked).toBe(true);
  await click(button("Grok Bot"));
  await click(read);
  await click(selected);
  expect(button("トークンを発行").disabled).toBe(true);
  const [, folderCheckbox] = dialog().querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  await click(folderCheckbox);
  await click(button("トークンを発行"));
  expect(bridge.create).toHaveBeenCalledExactlyOnceWith("actor", { label: "Grok Bot", access: "read", nodeIds: [folder.id], expiresInDays: 90 });
  expect(dialog().querySelector<HTMLInputElement>('[aria-label="トークン"]')?.value).toBe(secret);
  expect(dialog().textContent).toContain("SIGMA_AGENT_TOKEN");
  await click(button("トークンをコピー"));
  expect(copy).toHaveBeenCalledExactlyOnceWith(secret);
  await click(button("閉じる"));
  expect(document.querySelector('[aria-label="トークン"]')).toBeNull();
  expect(dialog().textContent).toContain("教材集 / 物理");
  expect(dialog().textContent).toContain("未使用");
  await click(button("「Grok Bot」を失効"));
  await click(button("キャンセル"));
  expect(bridge.revoke).not.toHaveBeenCalled();
  await click(button("「Grok Bot」を失効"));
  await click(button("失効"));
  expect(bridge.revoke).toHaveBeenCalledExactlyOnceWith("actor", token.id);
  expect(dialog().textContent).toContain("失効済み");
});

it("confirms before revoking all tokens and uses the server's updated list", async () => {
  const bridge = fixture();
  const active = [token, { ...token, id: "agent-2", label: "dots" }];
  bridge.list.mockResolvedValue({ tokens: active, unreadable: 0 });
  bridge.revokeAll.mockResolvedValue({ tokens: active.map(item => ({ ...item, revokedAt: token.createdAt })), unreadable: 0 });
  await mount(bridge);
  await click(button("すべて失効"));
  expect(dialog().textContent).toContain("すべてのトークンを失効しますか？");
  await click(button("キャンセル"));
  expect(bridge.revokeAll).not.toHaveBeenCalled();
  await click(button("すべて失効"));
  await click(button("すべて失効"));
  expect(bridge.revokeAll).toHaveBeenCalledExactlyOnceWith("actor");
  expect(bridge.revoke).not.toHaveBeenCalled();
  expect(dialog().textContent?.match(/失効済み/g)).toHaveLength(2);
  expect(dialog().textContent).not.toContain("すべて失効");
});

it("shows tokens with a name the issue form would refuse as unnamed and keeps revoking them", async () => {
  const bridge = fixture();
  // The server keeps a name of spaces only, or an empty one from another server (Internal #40).
  const unnamed = [
    { ...token, id: "agent-space", label: " " },
    { ...token, id: "agent-ideographic", label: "\u3000" },
    { ...token, id: "agent-empty", label: "" },
  ];
  bridge.list.mockResolvedValue({ tokens: [token, ...unnamed], unreadable: 0 });
  bridge.revoke.mockResolvedValue({ ...unnamed[1], revokedAt: token.createdAt });
  bridge.revokeAll.mockResolvedValue({ tokens: [token, ...unnamed].map(item => ({ ...item, revokedAt: token.createdAt })), unreadable: 0 });
  await mount(bridge);
  const rows = Array.from(dialog().querySelectorAll("li"));
  expect(rows).toHaveLength(4);
  expect(rows.filter(row => row.querySelector("strong")?.textContent === "名前なし")).toHaveLength(3);
  const revokeButtons = Array.from(dialog().querySelectorAll<HTMLButtonElement>("button")).filter(item => item.getAttribute("aria-label") === "「名前なし」を失効");
  expect(revokeButtons).toHaveLength(3);
  await click(revokeButtons[1]);
  expect(document.body.textContent).toContain("「名前なし」を失効しますか？");
  await click(button("失効"));
  expect(bridge.revoke).toHaveBeenCalledExactlyOnceWith("actor", "agent-ideographic");
  expect(dialog().textContent?.match(/失効済み/g)).toHaveLength(1);
  await click(button("すべて失効"));
  await click(button("すべて失効"));
  expect(bridge.revokeAll).toHaveBeenCalledExactlyOnceWith("actor");
  expect(dialog().textContent?.match(/失効済み/g)).toHaveLength(4);
});

it("says how many tokens could not be read and keeps revoking all of them available", async () => {
  const bridge = fixture();
  bridge.list.mockResolvedValue({ tokens: [{ ...token, revokedAt: token.createdAt }], unreadable: 2 });
  bridge.revokeAll.mockResolvedValue({ tokens: [{ ...token, revokedAt: token.createdAt }], unreadable: 0 });
  await mount(bridge);
  expect(dialog().textContent).toContain("読み取れないトークンが2件");
  await click(button("すべて失効"));
  await click(button("すべて失効"));
  expect(bridge.revokeAll).toHaveBeenCalledExactlyOnceWith("actor");
  expect(dialog().textContent).not.toContain("読み取れないトークン");
  expect(dialog().textContent).not.toContain("すべて失効");
});

// Clicking 101 choices one by one can take over the default 5 seconds on a busy machine.
it("caps a selection at 100 shared items and re-enables choices on deselection", async () => {
  const bridge = fixture();
  bridge.targets.mockResolvedValue(Array.from({ length: 101 }, (_, index) => ({
    ...folder, id: `folder-${index}`, name: `Folder ${String(index).padStart(3, "0")}`, parentId: null,
  })));
  await mount(bridge);
  await click(button("トークンを発行"));
  await click(button("Grok Bot"));
  await click(dialog().querySelectorAll<HTMLInputElement>('input[type="radio"]')[3]);
  const choices = Array.from(dialog().querySelectorAll<HTMLInputElement>('input[type="checkbox"]:not([name="canCreate"])'));
  await act(async () => choices.slice(0, 100).forEach(choice => choice.click()));
  expect(choices[100].disabled).toBe(true);
  expect(dialog().querySelector('[role="status"]')?.textContent).toContain("100件まで");
  await click(choices[0]);
  expect(choices[100].disabled).toBe(false);
  await click(choices[100]);
  await click(button("トークンを発行"));
  expect(bridge.create).toHaveBeenCalledExactlyOnceWith("actor", {
    label: "Grok Bot", access: "write", nodeIds: Array.from({ length: 100 }, (_, index) => `folder-${index + 1}`), expiresInDays: 90,
  });
}, 30_000);

it("keeps all-item issuance available when the account has no shared items and explains the token limit", async () => {
  const bridge = fixture();
  bridge.targets.mockResolvedValue([]);
  bridge.create.mockRejectedValue(new Error("AGENT_TOKEN_LIMIT"));
  await mount(bridge);
  expect(dialog().textContent).toContain("アクセスできる共有項目がまだありません");
  await click(button("トークンを発行"));
  await click(button("dots"));
  await click(button("トークンを発行"));
  expect(bridge.create).toHaveBeenCalledExactlyOnceWith("actor", { label: "dots", access: "write", nodeIds: null, expiresInDays: 90 });
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("20個まで");
});

it("uses the Muse suggestion as the issued token's name", async () => {
  const bridge = fixture();
  bridge.create.mockResolvedValue({ token: { ...token, label: "Muse", access: "write", nodeIds: null }, secret });
  await mount(bridge);
  await click(button("トークンを発行"));
  await click(button("Muse"));
  await click(button("トークンを発行"));
  expect(bridge.create).toHaveBeenCalledExactlyOnceWith("actor", { label: "Muse", access: "write", nodeIds: null, expiresInDays: 90 });
  expect(dialog().querySelector('[role="alert"]')).toBeNull();
  await click(button("閉じる"));
  expect(dialog().querySelector("li")?.textContent).toContain("Muse");
});

it("only grants creation on explicit opt-in and identifies it in the list", async () => {
  const bridge = fixture();
  bridge.create.mockResolvedValue({ token: { ...token, access: "write", canCreate: true }, secret });
  await mount(bridge);
  await click(button("トークンを発行"));
  await click(button("Muse"));
  const choice = dialog().querySelector<HTMLInputElement>('input[name="canCreate"]')!;
  expect(choice.checked).toBe(false);
  await click(choice);
  await click(button("トークンを発行"));
  expect(bridge.create).toHaveBeenCalledWith("actor", expect.objectContaining({ access: "write", canCreate: true }));
  expect(dialog().querySelector('[role="alert"]')).toBeNull();
  await click(button("閉じる"));
  expect(dialog().textContent).toContain("読み取り・編集・新規作成");
});

it.each([undefined, false])("warns alongside the secret when requested creation permission is %s", async canCreate => {
  const bridge = fixture();
  bridge.create.mockResolvedValue({ token: { ...token, access: "write", canCreate }, secret });
  await mount(bridge);
  await click(button("トークンを発行"));
  await click(button("Muse"));
  await click(dialog().querySelector<HTMLInputElement>('input[name="canCreate"]')!);
  await click(button("トークンを発行"));
  expect(dialog().querySelector<HTMLInputElement>('[aria-label="トークン"]')?.value).toBe(secret);
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("このトークンでは共有教材を作れません。サーバーの更新が必要です。");
});

it("shows service and account states without treating an error as an empty list", async () => {
  const bridge = fixture();
  bridge.list.mockRejectedValueOnce(new Error("COLLABORATION_NOT_CONFIGURED"))
    .mockRejectedValueOnce(new Error("AUTH_REQUIRED")).mockResolvedValue({ tokens: [{
      ...token, expiresAt: "2026-02-01T00:00:00Z", createdAt: "2025-01-01T00:00:00Z",
    }], unreadable: 0 });
  await mount(bridge);
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("共有が設定されていません");
  expect(button("トークンを発行").disabled).toBe(true);
  await click(button("もう一度読み込む"));
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("Googleでログイン");
  await click(button("もう一度読み込む"));
  expect(dialog().textContent).toContain("期限切れ");
  expect(dialog().textContent).not.toContain("すべて失効");
});

it("says the sharing server does not support tokens yet instead of failing to load", async () => {
  const bridge = fixture();
  bridge.list.mockRejectedValueOnce(new Error("Error invoking remote method 'collaboration:agent-tokens-list': Error: NOT_FOUND"))
    .mockResolvedValue({ tokens: [], unreadable: 0 });
  await mount(bridge);
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("まだエージェント用トークンに対応していません");
  expect(button("トークンを発行").disabled).toBe(true);
  await click(button("もう一度読み込む"));
  expect(dialog().textContent).toContain("発行済みのトークンはありません");
  expect(button("トークンを発行").disabled).toBe(false);
});

it("keeps the existing sign-in entry without token management until collaboration is configured and signed in", async () => {
  const bridge = fixture();
  vi.spyOn(bridgeModule, "getDesktopBridge").mockReturnValue({
    collaboration: { agentTokens: bridge, signInWithGoogle: vi.fn() },
  } as unknown as ReturnType<typeof bridgeModule.getDesktopBridge>);
  const info = { configured: false, user: null, sessions: [], restrictedFileIds: [] };
  const render = (configured: boolean) => root.render(<CollaborationAccountControl info={{ ...info, configured }} refresh={vi.fn(async () => {})} />);
  await act(async () => render(false));
  expect(container.textContent).toBe("");
  await act(async () => render(true));
  expect(container.textContent).toBe("ログイン");
  expect(container.textContent).not.toContain("エージェント用トークン");
  expect(bridge.list).not.toHaveBeenCalled();
});

it("translates the entry and one-time setup instructions in English", () => {
  const en = createTranslator("en", "chrome");
  expect(en("collaboration.agentTokens.title")).toBe("Agent tokens");
  expect(en("collaboration.agentTokens.revokeAll")).toBe("Revoke all");
  expect(en("collaboration.agentTokens.setupHint")).toContain("SIGMA_AGENT_TOKEN");
  expect(en("collaboration.agentTokens.unsupported")).toContain("doesn’t support agent tokens yet");
  expect(en("collaboration.agentTokens.unnamed")).toBe("Unnamed");
  expect(en("collaboration.agentTokens.unreadable", { count: 2 })).toContain("couldn’t be read (2)");
});
