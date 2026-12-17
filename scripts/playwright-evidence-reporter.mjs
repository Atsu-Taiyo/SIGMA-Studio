// Use alongside "list"; do not export stdout, attachments, raw arguments, or environment.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { relative } from "node:path";

const digest = (data) => createHash("sha256").update(data).digest("hex");

export function selectionArgs(argv) {
  const args = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--list") continue;
    if (/^--(shard|reporter|output)(=|$)/.test(argv[i])) {
      if (!argv[i].includes("=")) i++;
      continue;
    }
    args.push(argv[i]);
  }
  return args;
}

export default class EvidenceReporter {
  onBegin(config, suite) {
    const args = process.argv.slice(2);
    this.header = {
      version: 1, run: process.env.SIGMA_PW_RUN, sha: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
      clean: !execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { encoding: "utf8" }).trim(),
      os: process.platform, arch: process.arch, playwright: config.version,
      configSha: digest(readFileSync(config.configFile)), selectionSha: digest(JSON.stringify(selectionArgs(args))),
      list: args.includes("--list"), shard: config.shard ?? { current: 1, total: 1 },
    };
    this.root = config.rootDir;
    this.suite = suite;
  }

  onEnd(result) {
    const path = process.env.SIGMA_PW_REPORT;
    if (!path || !this.header.run) throw Error("Set SIGMA_PW_REPORT (new file) and SIGMA_PW_RUN");
    const tests = this.suite.allTests().map((test) => {
      const annotation = (type) => test.annotations.find((a) => a.type === type)?.description ?? null;
      return {
        file: relative(this.root, test.location.file).replaceAll("\\", "/"),
        title: test.titlePath().slice(3), project: test.parent.project()?.name ?? "", repeat: test.repeatEachIndex,
        boundary: annotation("sigma-surface") ?? "unspecified",
        excluded: annotation("sigma-exclude-" + process.platform),
        expected: test.expectedStatus, outcome: test.outcome(),
        attempts: test.results.map(({ retry, status, duration }) => ({ retry, status, duration })),
      };
    });
    writeFileSync(path, JSON.stringify({ ...this.header, status: result.status, tests }, null, 2) + "\n", { flag: "wx" });
  }

  printsToStdio() { return false; }
}
