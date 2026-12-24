// 試験用 (取り込まない): 画面の更新 (requestAnimationFrame) が毎回遅れて届くよう、書き出した画面を書き換える。
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const [dir, delay] = process.argv.slice(2);
const code = `<script>(()=>{const n=requestAnimationFrame.bind(window),d=new Set();let i=1;window.requestAnimationFrame=(c)=>{const id=i++;setTimeout(()=>n((t)=>{if(!d.delete(id))c(t)}),${Number(delay)});return id};window.cancelAnimationFrame=(id)=>{d.add(id)}})()</script>`;
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
let pages = 0;
for (const file of walk(dir).filter((f) => f.endsWith(".html"))) {
  const html = readFileSync(file, "utf8");
  const at = html.indexOf("<head>");
  if (at < 0) continue;
  writeFileSync(file, html.slice(0, at + 6) + code + html.slice(at + 6));
  pages += 1;
}
console.log(`patched ${pages} pages`);
