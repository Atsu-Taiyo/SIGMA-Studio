/** The desktop host and the MCP server (including Sigma CLI) must open together, after reader rollout. */
export function chemicalInsertionEnabled() {
  return process.env.NEXT_PUBLIC_SIGMA_CHEMISTRY_PREVIEW === "1";
}
