const pause = () => new Promise(r=>setTimeout(r,200));
async function click(selector) {
  for (let i=0;i<100;i++){
    const button = selector();
    if (button && !button.disabled) { button.click();return; }
    await pause();
  }
  throw Error("Timed out waiting for print controls");
}
await click(()=>document.querySelector('[aria-label="保存・書き出し"]'));
await click(()=>Array.from(document.querySelectorAll("button")).find(b=>b.textContent==="PDFプレビュー"));
await click(()=>document.querySelector(".print-preview-toolbar-actions button[data-tone=primary]"));
