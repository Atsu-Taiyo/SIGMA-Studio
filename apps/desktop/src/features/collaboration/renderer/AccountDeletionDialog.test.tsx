// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTranslator } from "@/lib/i18n/translator";
import { fakeAccountServer } from "../../../../tests/helpers/fake-account-server";
import { deleteAccount, previewAccountDeletion, type OwnedSharedMaterial } from "../model/account-deletion";
import type { AccountDeletionBridge } from "../model/bridge";
import { AccountDeletionDialog } from "./AccountDeletionDialog";

let root: Root;
let container: HTMLDivElement;
const shared: OwnedSharedMaterial = { catalogNodeId: "11111111-2222-4333-8444-555555555555", kind: "workspace", name: "数学科", members: 3 };

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); });

/** The bridge as main gives it: the shared model over a server that behaves like the real one. */
function bridgeFor(server: ReturnType<typeof fakeAccountServer>): AccountDeletionBridge & { delete: ReturnType<typeof vi.fn> } {
  return {
    preview: vi.fn(async () => previewAccountDeletion(server.transport)),
    delete: vi.fn(async (_actor, consent) => deleteAccount(server.transport, consent)),
  };
}
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]')!;
function button(name: string) {
  const found = Array.from(dialog().querySelectorAll("button")).find(item => item.textContent === name);
  expect(found, name).toBeTruthy();
  return found!;
}
function checkbox(name: string) {
  return dialog().querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
}
async function click(element: HTMLElement) {
  await act(async () => element.click());
}
async function mount(bridge: AccountDeletionBridge, onDeleted = vi.fn(), openExternal = vi.fn()) {
  await act(async () => root.render(<AccountDeletionDialog actorId="actor" bridge={bridge} onClose={() => {}} onDeleted={onDeleted} openExternal={openExternal} />));
  return { onDeleted, openExternal };
}

it("shows what goes and what stays, and deletes only after the irreversible deletion is confirmed", async () => {
  const server = fakeAccountServer();
  const bridge = bridgeFor(server);
  const { onDeleted } = await mount(bridge);
  const text = dialog().textContent!;
  expect(text).toContain("削除されるもの");
  expect(text).toContain("サーバーにある中身は30日後に消えます");
  expect(text).toContain("ほかの人の共有教材のメンバーから外れます");
  expect(text).toContain("エージェント用のトークン");
  expect(text).toContain("プロフィール（名前とアイコン）");
  expect(text).toContain("Pro の購読");
  expect(text).toContain("削除されないもの");
  expect(text).toContain("この端末の中だけにある教材");
  expect(dialog().querySelector('[data-testid="account-deletion-shared"]')).toBeNull();
  expect(button("アカウントを削除").disabled).toBe(true);
  await click(checkbox("understood"));
  await click(button("アカウントを削除"));
  expect(bridge.delete).toHaveBeenCalledWith("actor", { deleteSharedMaterials: false, cancelSubscription: false });
  expect(server.state.deleted).toBe(true);
  expect(onDeleted).toHaveBeenCalledOnce();
});

it("lists shared materials with members and the subscription, and needs a check for each", async () => {
  const server = fakeAccountServer({ owned: [shared], subscription: true });
  const bridge = bridgeFor(server);
  const { onDeleted } = await mount(bridge);
  const sharedSection = dialog().querySelector('[data-testid="account-deletion-shared"]')!;
  expect(sharedSection.textContent).toContain("数学科");
  expect(sharedSection.textContent).toContain("ワークスペース");
  expect(sharedSection.textContent).toContain("メンバー 3人");
  expect(dialog().querySelector('[data-testid="account-deletion-subscription"]')!.textContent).toContain("返金しません");
  await click(checkbox("understood"));
  expect(button("アカウントを削除").disabled).toBe(true);
  await click(checkbox("deleteSharedMaterials"));
  expect(button("アカウントを削除").disabled).toBe(true);
  await click(checkbox("cancelSubscription"));
  await click(button("アカウントを削除"));
  expect(bridge.delete).toHaveBeenCalledWith("actor", { deleteSharedMaterials: true, cancelSubscription: true });
  expect(onDeleted).toHaveBeenCalledOnce();
});

it("asks again when someone joined a shared material after the preview, deleting nothing", async () => {
  const server = fakeAccountServer();
  const bridge = bridgeFor(server);
  const { onDeleted } = await mount(bridge);
  server.state.owned = [shared];
  await click(checkbox("understood"));
  await click(button("アカウントを削除"));
  expect(server.state.deleted).toBe(false);
  expect(onDeleted).not.toHaveBeenCalled();
  expect(dialog().textContent).toContain("確かめる内容が増えました");
  expect(dialog().textContent).toContain("数学科");
  expect(button("アカウントを削除").disabled).toBe(true);
  await click(checkbox("deleteSharedMaterials"));
  await click(button("アカウントを削除"));
  expect(onDeleted).toHaveBeenCalledOnce();
});

it("says nothing was deleted and shows the contact when the server does not offer deletion yet", async () => {
  const server = fakeAccountServer({ enabled: false });
  const { onDeleted, openExternal } = await mount(bridgeFor(server));
  const alert = dialog().querySelector('[role="alert"]')!;
  expect(alert.getAttribute("data-failure")).toBe("unavailable");
  expect(alert.textContent).toContain("何も削除していません");
  expect(alert.textContent).toContain("X @chocoschools");
  expect(Array.from(dialog().querySelectorAll("button")).some(item => item.textContent === "アカウントを削除")).toBe(false);
  await click(button("プライバシーポリシーを開く"));
  expect(openExternal).toHaveBeenCalledWith("https://chocoschools.com/sigma-studio-privacy/");
  expect(onDeleted).not.toHaveBeenCalled();
});

it("lets an interrupted deletion be sent again to finish", async () => {
  const server = fakeAccountServer();
  const bridge = bridgeFor(server);
  const { onDeleted } = await mount(bridge);
  server.state.failNext = 1;
  await click(checkbox("understood"));
  await click(button("アカウントを削除"));
  expect(dialog().querySelector('[role="alert"]')!.getAttribute("data-failure")).toBe("interrupted");
  expect(dialog().textContent).toContain("続きから最後まで削除します");
  await click(button("アカウントを削除"));
  expect(onDeleted).toHaveBeenCalledOnce();
});

it("has the same copy in English", () => {
  const en = createTranslator("en", "chrome");
  expect(en("collaboration.accountDeletion.menu")).toBe("Delete account");
  expect(en("collaboration.accountDeletion.failure.unavailable")).toContain("Nothing was deleted");
  expect(en("collaboration.accountDeletion.shared.members", { count: 3 })).toBe("Members: 3");
  expect(en("collaboration.accountDeletion.kept.localMaterials")).toContain("only on this device");
});

it("asks the server once even when the screen behind it renders again with a new callback", async () => {
  const bridge = bridgeFor(fakeAccountServer());
  await mount(bridge);
  await mount(bridge);
  expect(bridge.preview).toHaveBeenCalledTimes(1);
});
