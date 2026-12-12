// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { setAppLocale } from "@/lib/i18n/react";

import { FigureProblemsToast, SavedFigureProblems } from "./FigureProblems";

let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setAppLocale("ja");
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const show = (problems: string[]) => act(async () => root.render(<FigureProblemsToast problems={problems} />));
const toast = () => document.querySelector('[role="alert"]');

describe("FigureProblemsToast", () => {
  it("appears only while some figure does not print as authored", async () => {
    await show([]);
    expect(toast()).toBeNull();
    await show(["1ページ: 図が古い"]);
    expect(toast()?.textContent).toContain("1ページ: 図が古い");
    await show([]);
    expect(toast()).toBeNull();
  });

  it("stays closed for the same problems and returns for new ones", async () => {
    await show(["1ページ: 図が古い"]);
    await act(async () => toast()!.querySelector("button")!.click());
    await show(["1ページ: 図が古い"]);
    expect(toast()).toBeNull();
    await show(["1ページ: 図が古い", "2ページ: 図が無い"]);
    expect(toast()?.textContent).toContain("2ページ: 図が無い");
  });
});

describe("a long list of figures", () => {
  const problems = [1, 2, 3, 4, 5].map((number) => `1ページの3D図${number}（左上）: 空欄になっています`);
  const items = () => Array.from(document.querySelectorAll("li"), (item) => item.textContent);
  const button = (name: string) => Array.from(document.querySelectorAll("button")).find((candidate) => candidate.textContent === name)!;

  it.each([
    ["over the preview", FigureProblemsToast],
    ["in the dialog of the saved file", SavedFigureProblems],
  ])("opens to every one of them %s, and folds again", async (_, List) => {
    await act(async () => root.render(<List problems={problems} />));
    expect(items()).toEqual(problems.slice(0, 3));
    expect(button("5件すべてを見る").getAttribute("aria-expanded")).toBe("false");

    await act(async () => button("5件すべてを見る").click());
    expect(items()).toEqual(problems);

    await act(async () => button("折りたたむ").click());
    expect(items()).toEqual(problems.slice(0, 3));
  });

  it("has nothing to open while all of them are listed", async () => {
    await show(problems.slice(0, 3));
    expect(items()).toEqual(problems.slice(0, 3));
    expect(document.querySelector("[aria-expanded]")).toBeNull();
  });
});
