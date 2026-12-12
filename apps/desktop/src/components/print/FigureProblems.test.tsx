// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { setAppLocale } from "@/lib/i18n/react";

import { FigureProblemsToast } from "./FigureProblems";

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
