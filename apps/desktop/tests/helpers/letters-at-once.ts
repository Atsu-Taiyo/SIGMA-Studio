import { act } from "react";
import { flushSync } from "react-dom";

/**
 * Letters which come in faster than the screen is drawn: each is drawn at once, and no task of React's own gets in between. What an
 * effect leaves for such a task adds up from letter to letter, and above 50 React gives up ("Maximum update depth exceeded") and
 * takes the whole tree away.
 */
export const LETTERS = 60;
export function lettersAtOnce(write: (letter: number) => void) {
  act(() => { for (let letter = 1; letter <= LETTERS; letter++) flushSync(() => write(letter)); });
}
