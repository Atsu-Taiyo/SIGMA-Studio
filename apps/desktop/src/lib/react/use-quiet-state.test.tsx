// @vitest-environment happy-dom
import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LETTERS, lettersAtOnce } from "../../../tests/helpers/letters-at-once";
import { useQuietState } from "./use-quiet-state";

const drawn = vi.fn();
let root: Root, write: (letter: number) => void, tell: ReturnType<typeof useQuietState<string>>[1];
/** 文字が入るたびに描かれ、そのたびに effect が `told` を伝え直す。 */
function Told({ told }: { told(letter: number): string }) {
  const [letter, setLetter] = useState(0), [value, setValue] = useQuietState("");
  useEffect(() => { write = setLetter; tell = setValue; }, [setValue]);
  useEffect(() => { setValue(told(letter)); }, [letter, setValue, told]);
  drawn(value);
  return null;
}
const same = () => "同じ";

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.createElement("div"));
  act(() => root.render(<Told told={same}/>));
  drawn.mockClear();
});
afterEach(() => act(() => root.unmount()));

it("同じ値を伝え直しても、描くのは文字の分だけ", () => {
  lettersAtOnce(letter => write(letter));
  expect(drawn).toHaveBeenCalledTimes(LETTERS);
});

it("今の値を返す updater も何も起こさず、違う値は続けて入れても順に効く", () => {
  act(() => tell(now => now));
  expect(drawn).not.toHaveBeenCalled();
  act(() => { tell("甲"); tell(now => now + "乙"); });
  expect(drawn.mock.calls).toEqual([["甲乙"]]);
  // 戻した値も、いまの値と違えば新しい値として効く。
  act(() => tell("同じ"));
  expect(drawn).toHaveBeenLastCalledWith("同じ");
});
