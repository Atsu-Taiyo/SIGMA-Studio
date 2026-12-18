export const boxActions = ["editTitle", "settings", "copy", "unwrap", "delete"] as const;
export type BoxAction = typeof boxActions[number];
