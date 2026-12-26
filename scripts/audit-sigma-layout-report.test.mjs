// The layout audit's report (`.agents/skills/audit-sigma-layout/scripts/report.mjs`): one list from both
// detectors, worst first, with ids listed in the known file set apart so a second run does not repeat them.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildReport } from "../.agents/skills/audit-sigma-layout/scripts/report.mjs";

const finding = (id, detector, severity, rule) => ({
  id, detector, severity, rule, summary: `${rule} <b>`, signature: "div.panel", source: "DESIGN.md",
  occurrences: [{ where: "settings", title: "設定", screenshot: "screens/settings.png", rect: { x: 1, y: 2, width: 3, height: 4 }, measure: { property: "font-size", value: 15, expected: [14, 16], deviation: 1, unit: "px" } }],
});

test("merges both detectors, worst first, known ids last", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "layout-audit-report-"));
  try {
    writeFileSync(path.join(dir, "screens.findings.json"), JSON.stringify({ screens: [{}, {}], failures: [], findings: [finding("S-a", "screen", "low", "font-size-scale"), finding("S-b", "screen", "high", "overlap")] }));
    writeFileSync(path.join(dir, "boxes.findings.json"), JSON.stringify({ seed: 1, cases: 2, pdf: true, errors: [], findings: [finding("B-c", "box", "high", "frame-edge")] }));
    writeFileSync(path.join(dir, "known.json"), JSON.stringify({ ids: ["S-b"] }));
    const report = buildReport(dir, path.join(dir, "known.json"));
    assert.deepEqual(report.findings.map((item) => item.id), ["B-c", "S-a", "S-b"]);
    assert.equal(report.summary.new, 2);
    assert.deepEqual(report.summary.bySeverity, { high: 2, low: 1 });
    const html = readFileSync(path.join(dir, "report.html"), "utf8");
    assert.match(html, /overlap &lt;b&gt;/);
    assert.match(html, /left:1px;top:2px;width:3px;height:4px/);
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir, "report.json"), "utf8")).summary, report.summary);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
