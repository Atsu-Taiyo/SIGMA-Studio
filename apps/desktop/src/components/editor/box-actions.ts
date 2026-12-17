export const boxActions = ["editTitle", "settings", "copy", "delete"] as const;
export type BoxAction = typeof boxActions[number];
