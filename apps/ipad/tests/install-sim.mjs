// node --no-warnings apps/ipad/tests/install-sim.mjs <simulator> <SigmaNotebook.app> [an older SigmaNotebook.app]
//
// Whether the sign-in of a Debug build on the simulator stays when the app is updated, and is gone when the app was
// deleted and installed again: iPadOS keeps the keychain of an app which was deleted. The sign-in is one of nobody, for
// a service on this Mac which does not answer. The app and its notes are removed from the simulator, and its keychain is
// emptied, so use a simulator of its own. With an older app, the update from that one is tried too.
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const [sim, app, older] = process.argv.slice(2);
if (!app) throw new Error("usage: node apps/ipad/tests/install-sim.mjs <simulator> <SigmaNotebook.app> [older SigmaNotebook.app]");
const APP = "com.chocoschools.sigma.note";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const simctl = (args, env = {}) => execFileSync("xcrun", ["simctl", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, ...env } }).trim();
const quietly = (...args) => { try { simctl(args); } catch { /* not there */ } };
const keychain = join(homedir(), "Library/Developer/CoreSimulator/Devices", sim, "data/Library/Keychains/keychain-2-debug.db");
const service = { SIMCTL_CHILD_SIGMA_COLLABORATION_URL: "http://127.0.0.1:9", SIMCTL_CHILD_SIGMA_SUPABASE_URL: "http://127.0.0.1:9", SIMCTL_CHILD_SIGMA_SUPABASE_ANON_KEY: "sb_publishable_test" };

/** Whether the keychain has the sign-in, once the app has started. Only the number of items is read. */
async function signedIn(env = {}) {
  simctl(["launch", "--terminate-running-process", sim, APP], { ...service, ...env });
  await sleep(6000);
  return execFileSync("sqlite3", [`file:${keychain}?mode=ro`, `select count(*) from genp where agrp like '%${APP}'`], { encoding: "utf8" }).trim() !== "0";
}
async function signIn() {
  const session = join(tmpdir(), `sigma-install-${process.pid}.json`);
  writeFileSync(session, JSON.stringify({ access_token: "a".repeat(24), refresh_token: "b", expires_in: 3600,
    user: { id: "00000000-0000-4000-8000-0000000000a1", email: "hanako@example.test", user_metadata: { full_name: "花子" } } }));
  const done = await signedIn({ SIMCTL_CHILD_SIGMA_UI_SESSION: session });
  rmSync(session, { force: true });
  return done;
}

const result = {};
try {
  quietly("terminate", sim, APP); quietly("uninstall", sim, APP); quietly("keychain", sim, "reset");
  simctl(["install", sim, older ?? app]);
  result.signedIn = await signIn();
  result.nextStart = await signedIn();
  simctl(["install", sim, app]);
  result[older ? "updateFromOlder" : "update"] = await signedIn();
  result.startAfterUpdate = await signedIn();
  simctl(["uninstall", sim, APP]);
  simctl(["install", sim, app]);
  result.goneAfterReinstall = !await signedIn();
  result.signedInAgain = await signIn();
  result.staysSignedIn = await signedIn();
} finally {
  quietly("terminate", sim, APP); quietly("uninstall", sim, APP); quietly("keychain", sim, "reset");
}
console.log(JSON.stringify(result));
if (Object.values(result).includes(false)) process.exit(1);
