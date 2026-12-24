// 試験用 (取り込まない): 画面の更新と、合間の処理 (短い setTimeout・MessageChannel) が毎回遅れて届くよう、書き出した画面を書き換える。
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const [dir, delay] = process.argv.slice(2);
const code = `<script>(()=>{const D=${Number(delay)};const n=requestAnimationFrame.bind(window),d=new Set();let i=1;const T=window.setTimeout.bind(window);
window.requestAnimationFrame=(c)=>{const id=i++;T(()=>n((t)=>{if(!d.delete(id))c(t)}),D);return id};window.cancelAnimationFrame=(id)=>{d.add(id)};
window.setTimeout=(f,ms,...a)=>T(f,(Number(ms)||0)<=16?(Number(ms)||0)+D:ms,...a);
const M=window.MessageChannel;window.MessageChannel=function(){const c=new M();for(const p of [c.port1,c.port2]){const s=p.postMessage.bind(p);p.postMessage=(v,t)=>{t&&t.length?s(v,t):T(()=>s(v),D)}}return c};window.MessageChannel.prototype=M.prototype})()</script>`;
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
