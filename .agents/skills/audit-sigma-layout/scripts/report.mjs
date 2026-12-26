#!/usr/bin/env node
// Merges the detectors' parts into report.json and report.html (pictures with each finding marked).
// Usage: node report.mjs <run dir> [--known <file>]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export function buildReport(dir, knownFile) {
  const read = (name) => {
    const file = path.join(dir, `${name}.findings.json`);
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  };
  const screens = read("screens");
  const boxes = read("boxes");
  const known = knownFile && existsSync(knownFile) ? new Set(JSON.parse(readFileSync(knownFile, "utf8")).ids ?? []) : new Set();
  const findings = [...(screens?.findings ?? []), ...(boxes?.findings ?? [])].map((finding) => ({ ...finding, known: known.has(finding.id) }));
  const rank = { high: 0, medium: 1, low: 2 };
  findings.sort((a, b) => Number(a.known) - Number(b.known) || rank[a.severity] - rank[b.severity] || a.rule.localeCompare(b.rule) || b.occurrences.length - a.occurrences.length);
  const count = (key) => findings.reduce((acc, finding) => ({ ...acc, [finding[key]]: (acc[finding[key]] ?? 0) + 1 }), {});
  const report = {
    created: new Date().toISOString(),
    summary: { total: findings.length, new: findings.filter((finding) => !finding.known).length, bySeverity: count("severity"), byRule: count("rule"), byDetector: count("detector") },
    screens: screens ? { visited: screens.screens?.length ?? 0, failures: screens.failures ?? [] } : null,
    boxes: boxes ? { seed: boxes.seed, cases: boxes.cases, pdf: boxes.pdf, errors: boxes.errors ?? [] } : null,
    findings,
  };
  writeFileSync(path.join(dir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(path.join(dir, "report.html"), html(report));
  return report;
}

const esc = (value) => String(value ?? "").replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
const fmt = (expected) => Array.isArray(expected) ? (expected.length > 8 ? `${expected.slice(0, 8).join("・")}…` : expected.join("・")) : expected;

function html(report) {
  const card = (finding) => {
    const shots = finding.occurrences.slice(0, 3).map((occurrence) => `
      <figure>${occurrence.screenshot ? `<div class="shot"><img src="${esc(occurrence.screenshot)}" loading="lazy">${occurrence.rect ? `<span class="mark" style="left:${occurrence.rect.x}px;top:${occurrence.rect.y}px;width:${Math.max(occurrence.rect.width, 2)}px;height:${Math.max(occurrence.rect.height, 2)}px"></span>` : ""}</div>` : ""}
        <figcaption>${esc(occurrence.where)} — ${esc(occurrence.measure.property)}: <b>${esc(occurrence.measure.value)}</b> ${esc(occurrence.measure.unit)} (決まり ${esc(fmt(occurrence.measure.expected))}、ずれ ${esc(occurrence.measure.deviation)})${occurrence.text ? `<br><small>${esc(occurrence.text)}</small>` : ""}</figcaption></figure>`).join("");
    return `<section class="finding ${finding.severity}${finding.known ? " known" : ""}" id="${esc(finding.id)}">
      <h3><span class="sev">${finding.severity}</span> ${esc(finding.summary)}</h3>
      <p class="meta"><code>${esc(finding.id)}</code> · ${esc(finding.rule)} · ${finding.occurrences.length} 件${finding.known ? " · 既知" : ""}<br>決まり: ${esc(finding.source)}<br>対象: <code>${esc(finding.signature)}</code>${finding.minimal ? `<br>最小の例: <a href="${esc(finding.minimal.material)}">${esc(finding.minimal.material)}</a> (縮めた回数 ${esc(finding.minimal.shrinks)})` : ""}</p>
      <div class="shots">${shots}</div></section>`;
  };
  const rows = Object.entries(report.summary.byRule).map(([rule, n]) => `<tr><td>${esc(rule)}</td><td>${n}</td></tr>`).join("");
  return `<!doctype html><meta charset="utf-8"><title>SIGMA Studio レイアウト検査</title>
<style>body{font:13px/1.5 system-ui,sans-serif;margin:24px;color:#111}h3{font-size:14px;margin:0 0 4px}.finding{border:1px solid #ddd;border-radius:10px;padding:12px;margin:12px 0}.finding.known{opacity:.55}.sev{display:inline-block;padding:0 6px;border-radius:999px;font-size:11px;background:#eee}.high .sev{background:#b42318;color:#fff}.medium .sev{background:#9a6700;color:#fff}.meta{color:#555;margin:0 0 8px}.shots{display:flex;gap:12px;overflow-x:auto}figure{margin:0;flex:0 0 auto;max-width:820px}.shot{position:relative;display:inline-block;transform-origin:0 0;zoom:.5}.shot img{display:block}.mark{position:absolute;outline:3px solid #e11d48;background:rgb(225 29 72/12%)}figcaption{font-size:12px;color:#333}table{border-collapse:collapse}td{border:1px solid #ddd;padding:2px 8px}</style>
<h1>SIGMA Studio レイアウト検査</h1>
<p>${esc(report.created)} · 指摘 ${report.summary.total} 件 (新規 ${report.summary.new}) · high ${report.summary.bySeverity.high ?? 0} / medium ${report.summary.bySeverity.medium ?? 0} / low ${report.summary.bySeverity.low ?? 0}${report.screens ? ` · 画面 ${report.screens.visited}` : ""}${report.boxes ? ` · 教材 ${report.boxes.cases} 件 (seed ${report.boxes.seed})` : ""}</p>
<table>${rows}</table>
${report.screens?.failures?.length ? `<p>開けなかった場面: ${esc(JSON.stringify(report.screens.failures))}</p>` : ""}
${report.boxes?.errors?.length ? `<p>開けなかった教材: ${esc(JSON.stringify(report.boxes.errors))}</p>` : ""}
${report.findings.map(card).join("\n")}`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [dir, flag, knownFile] = process.argv.slice(2);
  if (!dir) throw new Error("usage: report.mjs <run dir> [--known <file>]");
  const report = buildReport(path.resolve(dir), flag === "--known" ? knownFile : undefined);
  console.log(JSON.stringify(report.summary));
}
