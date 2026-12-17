/** Opt-in preview only, until the shared service and a released reader understand the new shape. */
export function apparatusInsertionEnabled() {
  return process.env.NEXT_PUBLIC_SIGMA_APPARATUS_PREVIEW === "1";
}
