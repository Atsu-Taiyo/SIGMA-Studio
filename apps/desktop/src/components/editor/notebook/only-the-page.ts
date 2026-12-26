import { waitForNextPaint } from "../region-capture/region-capture-client";

/** The app says so when it has taken the picture. Should it never do, the marks and the bars come back after this long. */
const UNANSWERED_MS = 5000;

/**
 * While the app takes a picture of the page, only the page is seen: the marks of the selection, the bars, the menus
 * and the colored sheet, which is not part of the note, are out of sight until it says it has taken it.
 */
export async function onlyThePage(): Promise<void> {
  const root = document.documentElement;
  root.setAttribute("data-notebook-picture", "");
  const shown = () => {
    // Left running, it would show them again in the middle of the next picture.
    window.clearTimeout(unanswered);
    window.removeEventListener("sigma-picture-taken", shown);
    root.removeAttribute("data-notebook-picture");
  };
  const unanswered = window.setTimeout(shown, UNANSWERED_MS);
  window.addEventListener("sigma-picture-taken", shown);
  await waitForNextPaint();
  await waitForNextPaint();
}
