import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { callNative } from "./shared/native";
import type { Item } from "./workspace-data";

// Recents and the folder may show the same handle. Only one idle request may be in flight.
const pending = new Map<string, Set<(url: string) => void>>();
let running = false;
let timer: number | undefined;
function schedule() {
  if (running || timer !== undefined || !pending.size) return;
  timer = window.setTimeout(async () => {
    timer = undefined;
    const first = pending.entries().next().value;
    if (!first) return;
    const [id, listeners] = first;
    running = true;
    try {
      const url = await callNative<string | null>("libraryCover", { id });
      if (url) listeners.forEach(show => show(url));
    } catch { /* A moved or unreadable note keeps its document icon. */ }
    finally {
      if (pending.get(id) === listeners) pending.delete(id);
      running = false;
      schedule();
    }
  }, 350);
}

// At flick speed a row can cross the viewport before its JPEG decodes. Keep only the newest
// visible set until scrolling settles. A slow scroll and the first paint need no delay.
const deferred = new Set<(shown: boolean) => void>();
let resting: number | undefined;
let lastPosition = 0, lastTime = 0;
export function scrollCovers(position: number) {
  const now = performance.now();
  const fast = Math.abs(position-lastPosition) > (now-lastTime)*1.5;
  lastPosition = position;
  lastTime = now;
  if (!fast && resting === undefined) return;
  clearTimeout(resting);
  resting = window.setTimeout(()=>{
    resting = undefined;
    deferred.forEach(show=>show(true));
    deferred.clear();
  }, 100);
}

const observers = new Map<Element, (visible: boolean) => void>();
let viewport: IntersectionObserver | undefined;
export function WorkspaceCover({ item }: { item: Item }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, show] = useState(false);
  const [url, setURL] = useState(item.cover);
  const local = !item.node && !item.cloudOnly;
  useEffect(() => {
    const element = ref.current!;
    viewport ??= new IntersectionObserver(entries => {
      for (const entry of entries) observers.get(entry.target)?.(entry.isIntersecting);
    });
    observers.set(element, shown=>{
      if (shown && resting !== undefined) { deferred.add(show); return; }
      deferred.delete(show);
      show(shown);
    });
    viewport.observe(element);
    return () => { viewport?.unobserve(element); observers.delete(element); deferred.delete(show); };
  }, []);
  useEffect(() => {
    if (!visible || url || !local) return;
    const listeners = pending.get(item.id) ?? new Set();
    listeners.add(setURL);
    pending.set(item.id, listeners);
    schedule();
    return () => {
      listeners.delete(setURL);
      if (!listeners.size && pending.get(item.id) === listeners) pending.delete(item.id);
    };
  }, [item.id, local, visible, url]);
  return <span ref={ref} className="tablet-cover">
    {visible && url ? <img alt="" src={url} draggable={false} decoding="async" onError={()=>setURL(undefined)}/>
      : <Icon name="document" size={18}/>}
  </span>;
}
