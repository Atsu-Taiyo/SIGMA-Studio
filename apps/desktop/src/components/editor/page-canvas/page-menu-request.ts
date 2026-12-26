import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

const PAGE_MENU_REQUEST_EVENT = "sigma-studio:request-page-menu", PAGE_MENU_DISMISS_EVENT = "sigma-studio:dismiss-page-menu";

/** What the page has to know of a press to open the menu of what is under it. */
export type PageMenuPress = Pick<MouseEvent, "target" | "clientX" | "clientY" | "preventDefault" | "stopPropagation">;

/**
 * Opens the menu which the page has for an element, as a right click does. For a screen without one, where a long press
 * asks for it. `extras` stand above what the page offers. Answers whether there is a menu.
 */
export function requestPageMenu(element: Element, at: { x: number; y: number }, extras?: ReactNode): boolean {
  const press = new MouseEvent(PAGE_MENU_REQUEST_EVENT, { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y });
  return !element.dispatchEvent(Object.assign(press, { extras }));
}

/** Whether the page has its menu open. It is drawn beside the page. */
export const isPageMenuOpen = () => !!document.querySelector(".problem-context-menu, .page-context-menu");

/**
 * Closes that menu for a press on the page which nobody but the tools of the notebook hears. Answers whether it was open. Each
 * stroke begins with this: the page is asked, and a long note is not searched for the menu.
 */
export const dismissPageMenu = (canvas: Element): boolean => !canvas.dispatchEvent(new Event(PAGE_MENU_DISMISS_EVENT, { cancelable: true }));

/**
 * Lets `open` hear of a press which asks for the menu of the page, and `close` of one which closes it: that tells whether there
 * was one. Returns what else stands in the menu it opened.
 */
export function usePageMenuRequest(canvas: RefObject<HTMLElement | null>, open: (press: PageMenuPress) => void, close: () => boolean): ReactNode {
  const [extras, setExtras] = useState<ReactNode>(null);
  const latest = useRef({ open, close });
  useEffect(() => { latest.current = { open, close }; });
  useEffect(() => {
    const page = canvas.current;
    const listen = (event: Event) => {
      setExtras((event as MouseEvent & { extras?: ReactNode }).extras ?? null);
      latest.current.open(event as MouseEvent);
    };
    const dismiss = (event: Event) => { if (latest.current.close()) event.preventDefault(); };
    page?.addEventListener(PAGE_MENU_REQUEST_EVENT, listen);
    page?.addEventListener(PAGE_MENU_DISMISS_EVENT, dismiss);
    return () => {
      page?.removeEventListener(PAGE_MENU_REQUEST_EVENT, listen);
      page?.removeEventListener(PAGE_MENU_DISMISS_EVENT, dismiss);
    };
  }, [canvas]);
  return extras;
}
