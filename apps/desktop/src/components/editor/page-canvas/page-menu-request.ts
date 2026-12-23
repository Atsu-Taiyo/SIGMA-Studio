import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

const PAGE_MENU_REQUEST_EVENT = "sigma-studio:request-page-menu";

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

/** Lets `open` hear of such a press on the page. Returns what else stands in the menu it opened. */
export function usePageMenuRequest(canvas: RefObject<HTMLElement | null>, open: (press: PageMenuPress) => void): ReactNode {
  const [extras, setExtras] = useState<ReactNode>(null);
  const latest = useRef(open);
  useEffect(() => { latest.current = open; });
  useEffect(() => {
    const page = canvas.current;
    const listen = (event: Event) => {
      setExtras((event as MouseEvent & { extras?: ReactNode }).extras ?? null);
      latest.current(event as MouseEvent);
    };
    page?.addEventListener(PAGE_MENU_REQUEST_EVENT, listen);
    return () => page?.removeEventListener(PAGE_MENU_REQUEST_EVENT, listen);
  }, [canvas]);
  return extras;
}
