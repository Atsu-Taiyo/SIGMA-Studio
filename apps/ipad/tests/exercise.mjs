// Run in the simulator QA bundle only. Sends recorded points as the pointer events
// of a pencil and operates the controls of the mounted editor.
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const button = name => document.querySelector('button[aria-label="'+name+'"]') ??
  [...document.querySelectorAll('button')].find(b=>b.textContent.trim() === name);
async function tap(name, ms=430) {
  if (!button(name) || button(name).disabled) throw Error(name);
  button(name).click();
  await sleep(ms);
}
const canvas = () => document.querySelector(".editor-canvas .page-canvas");
/** Points on the first page as it lay on the screen at 100%. The page now fills the width of the screen. */
const ORIGIN = { x:32.5, y:138.5 };
let sheet = 0;
function place([x,y]) {
  const { left, top, width } = canvas().getBoundingClientRect();
  const scale = width/canvas().offsetWidth;
  return { x:left+(x-ORIGIN.x)*scale, y:top+(y-ORIGIN.y+sheet*Number(canvas().dataset.pageStride))*scale };
}
/** A made up pointer cannot be captured. */
function send(type, point) {
  const { x, y } = place(point);
  canvas().setPointerCapture = () => {};
  canvas().dispatchEvent(new PointerEvent(type,{bubbles:true,cancelable:true,pointerId:31,pointerType:"pen",isPrimary:true,button:0,
    clientX:x,clientY:y,pressure:.56,altitudeAngle:1.24,azimuthAngle:1.9}));
}
function stroke(points) {
  send("pointerdown",points[0]);
  for (const p of points.slice(1)) send("pointermove",p);
  send("pointerup",points[points.length-1]);
}
async function lasso(from, to) {
  send("pointerdown",from);
  for (const p of line(...from,...to)) { send("pointermove",p); await sleep(16); }
  send("pointerup",to);
}
/** Tapping the selected tool again shows everything about it. */
async function option(tool, name, ms) {
  await tap(tool,700);
  await tap(name,ms);
  if (document.querySelector('.notebook-pop')) await tap(tool);
}
function line(a,b,c,d,n=16) {
  return Array.from({length:n+1},(_,i)=>[a+(c-a)*i/n,b+(d-b)*i/n]);
}
async function library() {
  await sleep(3600);
  const note = "数学 Ⅲ　積分法";
  const mark = button(note)?.parentElement.querySelector(".workspace-bookmark-button");
  if (mark?.getAttribute("aria-pressed")==="false") mark.click();
  await sleep(950);
  await tap("ブックマーク",1420);
  await tap("このiPad内",850);
  await tap("数学演習",1450);
  if (!button("定積分の計算")) throw Error("Missing nested note");
  document.querySelector(".tablet-library nav button").click();
  await sleep(900);
  button("新しく作る").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
  await sleep(430);
  [...document.querySelectorAll('[role="menuitem"]')].find(b=>b.textContent.trim()==="新しいフォルダ").click();
  await sleep(1600);
  await tap("キャンセル",900);
  await tap(note);
}

async function movePalette() {
  // The tools reopen as they were left, and the lasso has no palette.
  if (document.querySelector(".notebook-palette").hidden) await tap("ペン");
  const grip=document.querySelector(".notebook-grip");
  const panel=grip.parentElement;
  const {x,y}=grip.getBoundingClientRect();
  const pointer=(kind,f)=>grip.dispatchEvent(new PointerEvent("pointer"+kind,{
    bubbles:true,pointerId:25,pointerType:"touch",isPrimary:true,
    clientX:x+10+65*f,clientY:y+12+(innerHeight-160)*f
  }));
  pointer("down",0);
  for(let i=1;i<=32;i++) { pointer("move",i/32); await sleep(23); }
  pointer("up",1);
  if(panel.getBoundingClientRect().top < innerHeight/2) throw Error("Palette did not move");
  await sleep(1200);
  grip.click();
  if(panel.getBoundingClientRect().top>110) throw Error("Palette did not dock");
  await sleep(750);
}

// Run only with the seeded, standalone simulator workspace.
const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
async function reply() {
  document.querySelector(".notebook-comments .comment-reply-summary").click();
  await wait(620);
  const composer=document.querySelector(".notebook-comments .comment-reply-composer");
  const editor=composer.querySelector('[contenteditable="true"]');
  editor.focus();
  document.execCommand("insertText",false,"@");
  await wait(1400);
  const member=[...document.querySelectorAll(".comment-mention-option")].find(b=>b.textContent.includes("森"));
  if (!member || document.querySelector('[id*="agent:"]')) throw Error("Missing mention target");
  const bounds=member.getBoundingClientRect();
  if (!member.contains(document.elementFromPoint(bounds.x+bounds.width/2,bounds.y+bounds.height/2))) throw Error("Member covered");
  member.click();
  await wait(480);
  document.execCommand("insertText",false,"交点と積分区間の説明を追加しました。");
  await wait(1600);
  const send=composer.querySelector(".comment-composer-send");
  if (send.disabled) throw Error("Cannot reply");
  send.click();
  await wait(2300);
  if (!document.querySelector('.notebook-comments [data-comment-mention="author_mori"]')) throw Error("Could not persist mention");
}

async function run() {
  for (let i=0;i<160 && !document.querySelector(".tablet-library") && !canvas();i++) await sleep(100);
  const showWorkspace=!!document.querySelector(".tablet-library");
  if (showWorkspace) await library();
  for (let i=0;i<160 && (!button("ペン") || !canvas());i++) await sleep(100);
  await sleep(1450);
  if (showWorkspace) {
    await tap("その他",900);
    await tap("検索");
    const query=document.querySelector('.notebook-pop input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(query,"面積");
    query.dispatchEvent(new Event("input",{bubbles:true}));
    await sleep(1500);
    if(!document.querySelector(".search-match-highlight")) throw Error("Missing search matches");
    await tap("その他");
    await tap("その他",750);
    await movePalette();
  }
  await tap("蛍光ペン");
  stroke(line(319,342,657,342));
  await sleep(850);
  await tap("マスキングテープ");
  await tap("太さ 30");
  stroke(line(541,690,541,753));
  await sleep(780);
  await option("マスキングテープ","テープをすべて開く",1000);
  await option("マスキングテープ","テープをすべて隠す",650);
  await tap("ペン");
  await tap("太さ 3.5");
  const parabola = Array.from({length:90},(_,i)=> {
    const x=(i-25)/26;
    return [305+96*x,1020-32*x*x];
  });
  for(const points of [
    line(175,1020,593,1020),[[581,1014],[594,1020],[581,1026]],
    line(305,1055,305,830),[[299,842],[305,829],[311,842]],
    parabola,
  ]) { stroke(points); await sleep(380); }
  await tap("色 3");
  stroke(line(261,1049,558,851));
  await sleep(600);
  await tap("蛍光ペン");
  await tap("色 2");
  await tap("太さ 30");
  for (let i=1;i<7;i++) {
    const x=i/3.5;
    stroke(line(305+96*x,1020-64*x,305+96*x,1020-32*x*x));
    await sleep(150);
  }
  await tap("ペン");
  await tap("色 1");
  await tap("太さ 2");
  for (const path of [
    [[590,1033],[599,1044]], [[600,1032],[589,1046]],
    [[280,834],[285,844],[295,834],[284,851],[279,850]],
    [[282,1034],[279,1038],[279,1044],[283,1047],[288,1044],[289,1037],[286,1034],[282,1034]],
    [[491,1034],[493,1031],[500,1031],[502,1035],[500,1038],[492,1046],[504,1046]],
    [[497,1015],[497,1025]],
  ]) { stroke(path); await sleep(160); }
  await sleep(2500);
  await tap("なげなわ");
  await option("なげなわ","四角で囲む");
  await lasso([145,815],[616,1067]);
  await sleep(2300);
  await tap("選択範囲を縮小",700);
  await tap("選択範囲を拡大",700);
  await tap("選択解除");
  // Writing on the paper after the last page makes it a page of the note.
  document.querySelector(".notebook-next-sheet").scrollIntoView({behavior:"smooth"});
  await sleep(1500);
  sheet = 1;
  await tap("ペン");
  await tap("色 2");
  await tap("太さ 3.5");
  for(const path of [
    [[197,310],[199,298],[192,291],[179,289],[165,292],[158,303],[161,311],[171,316],[190,324],[197,330],[199,337],[194,346],[182,352],[170,354],[160,350],[153,342]],
    [[223,315],[266,315]],[[223,330],[266,330]],
    [[334,270],[328,265],[320,265],[314,271],[309,286],[302,332],[294,360],[287,367],[280,365],[277,360]],
    [[342,307],[364,340]],[[365,309],[342,340]],
    [[365,290],[368,286],[375,286],[378,289],[376,294],[366,303],[380,303]],
    [[422,320],[415,314],[407,315],[400,324],[398,333],[402,339],[409,338],[418,328],[431,286],[416,339],[425,337]],
    [[442,311],[462,337]],[[464,312],[442,339]],
  ]) { stroke(path); await sleep(220); }
  await sleep(900);
  sheet = 0;
  await tap("ページ一覧",1800);
  await tap("1 ページ",1500);
  await import("./reflow.js");
  await sleep(2400);
  await tap("なげなわ");
  await lasso([86,694],[611,799]);
  await sleep(1500);
  await tap("AIに質問",1750);
  if (showWorkspace) {
    await tap("ヒントだけほしい",3750);
    const dialog=document.querySelector('[role="dialog"]');
    if(!dialog.querySelector("img")?.naturalWidth) throw Error("Missing selection");
    dialog.querySelector('button[aria-label="閉じる"]').click();
    await sleep(920);
    await tap("ワークスペース",3000);
    await tap("メンション　1",2300);
    if(!document.querySelector(".notebook-comments [data-comment-mention]")) throw Error("Missing mention");
    await tap("コメントを閉じる",600);
    await tap("コメント",1900);
    if(document.querySelectorAll(".notebook-comments .comment-thread-card").length!==2) throw Error("Missing comments");
    await reply();
    await tap("コメントを閉じる",600);
  }
}
run().catch(error=>window.dispatchEvent(new CustomEvent("sigma-status",{detail:"QA " + error.message})));
