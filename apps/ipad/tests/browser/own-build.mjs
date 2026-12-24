import { resolve } from "node:path";

/** The build under test. `SIGMA_NOTE_WEB` names another one, such as the one before a change, for the same tests. */
export const web = resolve(process.env.SIGMA_NOTE_WEB ?? resolve(import.meta.dirname, "../../Web"));

/**
 * Playwright opens whatever already answers on the port, and that can be the build of another checkout.
 * Stops the run unless the server says that it serves this very build.
 */
export default async function ownBuild({ projects: [{ use: { baseURL } }] }) {
  const response = await fetch(new URL("/__build", baseURL));
  const served = response.ok ? (await response.text()).slice(0, 300) : "an unknown build";
  if (served !== web) throw new Error(`${baseURL} serves ${served}, not ${web}. Set SIGMA_NOTE_TEST_PORT to a free port.`);
}
