/** With the keyboard of the iPad on the screen it takes more than this. The bar over a keyboard which is attached is lower. */
const KEYBOARD_PX = 150;
/** How high the page is without a keyboard, by its width: it is another one when the iPad is turned or shows two apps. */
const whole = new Map<number, number>();
const writing = () => !!document.activeElement?.closest("[contenteditable=true], input, textarea, math-field");
/** Nothing is written in: the page has all the room there is. */
function look() {
  const { innerWidth, innerHeight } = window;
  whole.set(innerWidth, writing() ? Math.max(whole.get(innerWidth) ?? 0, innerHeight) : innerHeight);
}
if (typeof window !== "undefined") { look(); window.addEventListener("resize", look); }

/** How far down the page is seen: a keyboard may lie over its lower part. */
export const seenBottom = () => window.visualViewport ? window.visualViewport.offsetTop + window.visualViewport.height : window.innerHeight;
/** The keyboard of the iPad is on the screen. The app makes the page lower for it (`App.swift`); elsewhere it lies over the page. */
export const keyboardOnScreen = () => Math.max(window.innerHeight, whole.get(window.innerWidth) ?? 0) - seenBottom() > KEYBOARD_PX;
