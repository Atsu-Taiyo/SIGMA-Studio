"use client";

import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";

/**
 * 今と同じ値を入れても何も起こさない `useState`。effect から、変わっていなくても毎回伝えられる値に使う。
 *
 * 素の `useState` は、部品がほかの理由で描かれた直後だと、同じ値 (updater が今の値を返した場合も含む) でも更新を1つ残す。
 * effect が残した更新は次のタスクで片付くが、描くより速く文字が続くと、そのタスクが来る前に次の文字が入る。
 * 残ったまま commit が 50 回続くと、React は "Maximum update depth exceeded" で画面ごと落とす。
 */
export function useQuietState<T>(initial: T): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState(initial);
  const latest = useRef(initial);
  const tell = useCallback((next: SetStateAction<T>) => {
    const value = typeof next === "function" ? (next as (latest: T) => T)(latest.current) : next;
    if (Object.is(value, latest.current)) {
      return;
    }
    latest.current = value;
    setValue(() => value);
  }, []);
  return [value, tell];
}
