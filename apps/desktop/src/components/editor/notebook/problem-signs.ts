import { requestPageMenu } from "../page-canvas/page-menu-request";
import { getProblemMenuPosition } from "../page-canvas/popover-anchors";
import type { ScreenPoint } from "./views";

/** The button with the dots. It is seen as long as a hand is on the problem, or writes in it. */
export const PROBLEM_BUTTON = ".problem-action-button";
/** The names of the parts of a problem, at the left of the paper. */
const NAME = ".problem-area-side-note > span";
/** As much of the screen as a finger needs for each of them. */
const FINGER_PX = 44;
const room = (size: number) => Math.max(0, FINGER_PX - size);

/** The buttons which are seen now: those of the part a hand is on, or writes in. */
export const problemButtons = (canvas: HTMLElement) => Array.from(canvas.querySelectorAll<HTMLElement>(`:is(:hover, :focus-within) > ${PROBLEM_BUTTON}`));
/** Those of them which can be pressed: a button can a moment after it has come (`tablet.css`). */
export const pressableButtons = (canvas: HTMLElement) => problemButtons(canvas).filter(button => getComputedStyle(button).pointerEvents !== "none");

/**
 * What a problem shows of itself beside its text, at a place on the screen: one of the `buttons`, or the name of a part. A finger
 * has a room around it, which does not go over the text, and where the rooms of two meet it means the nearer one. The pencil
 * and a mouse mean what they are on. It measures all names of the note: not for each stroke (`useHeldMenu`).
 */
export function problemSign(canvas: HTMLElement, { x, y }: ScreenPoint, byFinger: boolean, buttons: readonly HTMLElement[]): HTMLElement | undefined {
  let nearest: { sign: HTMLElement; far: number } | undefined;
  for (const sign of [...buttons, ...canvas.querySelectorAll<HTMLElement>(NAME)]) {
    const { left, right, top, bottom } = sign.getBoundingClientRect(), button = buttons.includes(sign);
    const beside = byFinger ? room(right - left) : 0, above = byFinger ? room(bottom - top) / 2 : 0;
    if (right === left) continue;
    if (x < left - (button ? 0 : beside / 2) || x > right + (button ? beside : beside / 2) || y < top - above || y > bottom + above) continue;
    const far = Math.hypot(Math.max(left - x, x - right, 0), Math.max(top - y, y - bottom, 0));
    if (!nearest || far < nearest.far) nearest = { sign, far };
  }
  return nearest?.sign;
}

/** Opens the menu which the button opens on the PC, and there the second button of a mouse on either. Answers whether there is one. */
export function openProblemMenu(sign: HTMLElement): boolean {
  const { left, top } = getProblemMenuPosition(sign.getBoundingClientRect());
  return requestPageMenu(sign, { x: left, y: top });
}
