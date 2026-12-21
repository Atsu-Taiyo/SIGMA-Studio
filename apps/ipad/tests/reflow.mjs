// Simulator-only editor integration check. Insert a line before a highlighted phrase.
const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
const button=name=>document.querySelector('button[aria-label="'+name+'"]');
const block=()=>document.querySelector('.editor-canvas [data-sigma-doc-id="p_3"]');
for(let i=0;i<120 && !block();i++) await wait(100);
await wait(1200);
button("テキスト・数式")?.click();
await wait(750);
const element=block();
const editor=element?.closest(".ProseMirror");
const first=element && document.createTreeWalker(element,NodeFilter.SHOW_TEXT).nextNode();
if (editor && first) {
  editor.focus();
  window.getSelection().setBaseAndExtent(first,0,first,0);
  document.execCommand("insertText",false,"まず交点を求め、積分する範囲と曲線の上下を確かめます。");
  await wait(1400);
  editor.blur();
  button("ペン")?.click();
} else {
  window.dispatchEvent(new CustomEvent("sigma-status",{detail:"QA 要素なし"}));
}
