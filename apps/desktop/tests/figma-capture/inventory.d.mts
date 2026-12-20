export type Screen = { name: string; area: string; title: string; sources: string[] };
export const INVENTORY: Screen[];
export const SAME_AS: Record<string, string>;
export const NOT_RECORDED: [screen: string, reason: string][];
