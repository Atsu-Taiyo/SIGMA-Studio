import { useSyncExternalStore } from "react";

export interface AiPreferences {
  insert: "never" | "confirm" | "auto";
  history: boolean;
  instructions: string;
}

const once = (key: string) => ({
  seen() { try { return !!localStorage.getItem(key); } catch { return false; } },
  keep() { try { localStorage.setItem(key, "shown"); } catch { /* It shows once more. */ } },
});
/** Whether this iPad has shown what is sent to SIGMA AI. It does so once: before the first question, or the first formula which is read. */
export const pictureNotice = once("sigma-ai-picture-notice");
/** The same before the first answer is graded: with that goes the text of the problem and its solution. */
export const gradeNotice = once("sigma-ai-grade-notice");

const defaults: AiPreferences = { insert: "confirm", history: true, instructions: "" };
export const instructionLimit = 1600;
const listeners = new Set<() => void>();
const key = (actor: string) => "sigma-notebook-ai:" + actor;
const cache = new Map<string, AiPreferences>();

export function preferences(actor?: string): AiPreferences {
  if (!actor) return defaults;
  const cached = cache.get(actor);
  if (cached) return cached;
  try {
    const value = JSON.parse(localStorage.getItem(key(actor)) ?? "{}") as Partial<AiPreferences>;
    const result: AiPreferences = {
      insert: value.insert === "auto" || value.insert === "never" ? value.insert : defaults.insert,
      history: value.history !== false,
      instructions: typeof value.instructions === "string" ? value.instructions.slice(0, instructionLimit) : "",
    };
    cache.set(actor, result);
    return result;
  } catch { return defaults; }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useAiPreferences(actor?: string) {
  const current = useSyncExternalStore(subscribe, () => preferences(actor));
  const change = (patch: Partial<AiPreferences>) => {
    if (!actor) return;
    const next = { ...preferences(actor), ...patch };
    try { localStorage.setItem(key(actor), JSON.stringify(next)); } catch { /* Keep this session's choice. */ }
    cache.set(actor, next);
    listeners.forEach(listener => listener());
  };
  return [current, change] as const;
}
