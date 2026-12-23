// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CollaborationProfile, PresenceParticipant } from "../model/bridge";
import { profileLookupIds } from "../model/profile-avatar";
import { CollaborationProfileAvatar } from "./CollaborationProfileAvatar";
import { CollaborationRoster } from "./CollaborationRoster";
import { commentMembers, commentPeople } from "./comment-people";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const image = () => container.querySelector("img");
const letters = () => container.querySelector("[data-initials]")?.textContent;
const happens = (event: "load" | "error") => act(() => { image()!.dispatchEvent(new Event(event)); });

describe("CollaborationProfileAvatar", () => {
  const show = (profile: Partial<CollaborationProfile>, initials = true) =>
    act(() => root.render(<CollaborationProfileAvatar profile={{ actorId: "me", ...profile }} initials={initials} />));

  it("本人が決めた画像 → Google の写真 → 名前の頭文字の順に出す", () => {
    show({ displayName: "山田 花子", avatarUrl: "https://lh3.googleusercontent.com/a/me", avatarVersion: 2 });
    expect(image()?.getAttribute("src")).toBe("sigma-collaboration-profile://avatar?user=me&v=2");
    show({ displayName: "山田 花子", avatarUrl: "https://lh3.googleusercontent.com/a/me" });
    expect(image()?.getAttribute("src")).toBe(`sigma-collaboration-profile://avatar?url=${encodeURIComponent("https://lh3.googleusercontent.com/a/me")}`);
    show({ displayName: "山田 花子" });
    expect(image()).toBeNull();
    expect(letters()).toBe("山");
    show({ email: "hanako.sato@example.test" });
    expect(letters()).toBe("HS");
  });

  it("画像が届くまでと、読めなかったときは、頭文字を出す", () => {
    show({ displayName: "Hanako Sato", avatarVersion: 1 });
    expect([image()?.hidden, letters()]).toEqual([true, "HS"]);
    happens("load");
    expect([image()?.hidden, letters()]).toEqual([false, undefined]);
    // 別の画像は、また届くまで頭文字で待つ。
    show({ displayName: "Hanako Sato", avatarVersion: 2 });
    expect([image()?.hidden, letters()]).toEqual([true, "HS"]);
    happens("error");
    expect([image(), letters()]).toEqual([null, "HS"]);
  });

  it("頭文字を使わない画面 (PC) では、画像をすぐ置き、無ければ人の印のまま", () => {
    show({ displayName: "Hanako Sato", avatarVersion: 1 }, false);
    expect([image()?.hidden, letters()]).toEqual([false, undefined]);
    happens("error");
    expect([image(), letters(), container.querySelectorAll("svg").length]).toEqual([null, undefined, 1]);
    show({ displayName: "Hanako Sato" }, false);
    expect([image(), letters(), container.querySelectorAll("svg").length]).toEqual([null, undefined, 1]);
  });
});

describe("CollaborationRoster", () => {
  function people() {
    let there: PresenceParticipant[] = [];
    const listeners = new Set<() => void>();
    return {
      roster: () => there,
      subscribePresence: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      are: (...names: string[]) => act(() => {
        there = names.map((displayName, i) => ({ clientId: `client-${i}`, actorId: `actor-${i}`, role: "editor", profile: { actorId: `actor-${i}`, displayName }, state: null }));
        listeners.forEach((listener) => listener());
      }),
    };
  }
  const shown = () => Array.from(container.querySelectorAll("[role=group] > *"), (one) => one.textContent);

  it("ほかに開いている人を 3 人まで並べて残りは数で出し、誰もいなければ元の印に戻る", () => {
    const session = people();
    act(() => root.render(<CollaborationRoster session={session} initials><i>印</i></CollaborationRoster>));
    expect(container.innerHTML).toBe("<i>印</i>");
    session.are("山田", "Hanako Sato");
    expect(shown()).toEqual(["山", "HS"]);
    expect(container.querySelector("i")).toBeNull();
    session.are("山田", "Hanako Sato", "佐藤", "鈴木", "田中");
    expect(shown()).toEqual(["山", "HS", "佐", "+2"]);
    expect(container.querySelector("[role=group]")!.getAttribute("aria-label")).toContain("5");
    session.are();
    expect(container.innerHTML).toBe("<i>印</i>");
  });

  it("まだ開いていない教材では、何も出さない", () => {
    act(() => root.render(<CollaborationRoster />));
    expect(container.innerHTML).toBe("");
  });
});

describe("コメントの人", () => {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

  it("アカウントの ID だけを、重ねずに 200 人まで尋ねる", () => {
    expect(profileLookupIds([id(1).toUpperCase(), id(1), "local-user", "", id(2)])).toEqual([id(1), id(2)]);
    expect(profileLookupIds(Array.from({ length: 250 }, (_, i) => id(i)))).toHaveLength(200);
  });

  it("名前は本人が決めたもの、無ければ Google のもの。名前の分からない人は返さない", async () => {
    const profiles = vi.fn(async () => [
      { userId: id(1), displayName: "花子", providerDisplayName: "Hanako Sato", avatarVersion: 4 },
      { userId: id(2), providerDisplayName: "Taro", providerAvatarUrl: "https://lh3.googleusercontent.com/a/2", avatarVersion: 0 },
      { userId: id(3), avatarVersion: 1 },
    ]);
    expect(await commentPeople({ profiles }, [id(1), id(2), id(3)])).toEqual([
      { userId: id(1), name: "花子", avatarUrl: `sigma-collaboration-profile://avatar?user=${id(1)}&v=4` },
      { userId: id(2), name: "Taro", avatarUrl: `sigma-collaboration-profile://avatar?url=${encodeURIComponent("https://lh3.googleusercontent.com/a/2")}` },
    ]);
    expect(await commentPeople({ profiles }, [])).toEqual([]);
    expect(await commentPeople({}, [id(1)])).toEqual([]);
    expect(profiles).toHaveBeenCalledOnce();
  });

  it("宛先は自分以外の参加者。名前を読めなくても、メールで選べる", async () => {
    const members = async () => [{ user_id: id(1), email: "me@example.test", role: "owner" as const }, { user_id: id(2), email: "hanako@example.test", role: "editor" as const },
      { user_id: id(3), email: "", role: "viewer" as const }];
    expect(await commentMembers({ members, profiles: async () => [{ userId: id(2), displayName: "花子", avatarVersion: 1 }] }, "file", id(1))).toEqual([
      { userId: id(2), name: "花子", email: "hanako@example.test", avatarUrl: `sigma-collaboration-profile://avatar?user=${id(2)}&v=1` },
      { userId: id(3), name: id(3), email: undefined },
    ]);
    expect(await commentMembers({ members, profiles: async () => { throw new Error("offline"); } }, "file", id(1))).toEqual([
      { userId: id(2), name: "hanako@example.test", email: "hanako@example.test" },
      { userId: id(3), name: id(3), email: undefined },
    ]);
  });
});
