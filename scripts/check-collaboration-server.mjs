#!/usr/bin/env node
/**
 * The sharing server validates shared materials, and applies approved AI proposals, with a copy of this
 * app's files. An app released ahead of that copy has its edits and approvals refused (MISS.md R21).
 * The server reports the files it runs at GET /contract: compare them with the commit being released.
 * On a pull request (--warn) a difference is only announced: the server may still catch up before the release.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Files the server runs that differ from this commit's. */
export function findServerDrift(serverFiles, commitHashes) {
  return Object.keys(serverFiles).filter((file) => commitHashes.get(`apps/desktop/${file}`) !== serverFiles[file]).sort();
}

export async function fetchServerContract(baseUrl) {
  const response = await fetch(new URL("/contract", baseUrl), { signal: AbortSignal.timeout(20_000) });
  const contract = response.ok ? await response.json() : null;
  // An empty list would pass every commit.
  if (!contract?.files || Object.keys(contract.files).length === 0) {
    throw new Error(`共有サーバーから照合用の一覧を取得できません (HTTP ${response.status})。`);
  }
  return contract;
}

function commitFileHashes() {
  const tree = execFileSync("git", ["ls-tree", "-r", "-z", "--full-tree", "HEAD", "apps/desktop"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return new Map(tree.split("\0").filter(Boolean).map((line) => {
    const [meta, file] = line.split("\t");
    return [file, meta.split(" ")[2]];
  }));
}

async function check() {
  const baseUrl = process.env.SIGMA_COLLABORATION_URL;
  if (!baseUrl) throw new Error("SIGMA_COLLABORATION_URL を設定してください。");
  const contract = await fetchServerContract(baseUrl);
  const drift = findServerDrift(contract.files, commitFileHashes());
  if (drift.length > 0) {
    throw new Error([
      `共有サーバーがこのコミットに追いついていません (サーバーの写し: ${contract.publicCommit})。`,
      "サーバーの写しを同期して本番へ反映するまで、このコミットを含む版はリリースできません。",
      ...drift.map((file) => `- ${file}`),
    ].join("\n"));
  }
  console.log(`共有サーバーが実行する ${Object.keys(contract.files).length} ファイルは、このコミットと一致しています。`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await check();
  } catch (error) {
    if (process.argv.includes("--warn")) {
      console.log(`::warning title=共有サーバーとの照合::${error.message.replaceAll("%", "%25").replaceAll("\n", "%0A")}`);
    } else {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
