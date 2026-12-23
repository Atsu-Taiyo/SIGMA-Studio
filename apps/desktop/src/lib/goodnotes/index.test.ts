import {describe, expect, it} from "vitest";
import JSZip from "jszip";
import {readFileSync, readdirSync} from "node:fs";
import {join} from "node:path";
import {importNotebooks} from "./index";
import { inkShapes } from "@/lib/notebook-ink";
import { notebookSections } from "@/lib/notebook";
import {parseSigmaDocument} from "@/lib/sigma-doc-schema";
import {createBlankDocument} from "@/lib/blank-document";
import {Message,unpack} from "./binary";
import {stackTexts,textBox,type Sheet} from "./elements";

function record(field:number,str:string) {
  const b = new TextEncoder().encode(str);
  return [field*8+2,b.length,...b];
}
async function blank() {
  const zip=new JSZip();
  const recordBytes=[...record(1,"page"),...record(2,"notes/p")];
  zip.file("schema.pb",Uint8Array.of(8,35));
  zip.file("index.notes.pb",new Uint8Array([recordBytes.length,...recordBytes]));
  zip.file("notes/p",new Uint8Array());
  return zip.generateAsync({type:"uint8array"});
}
describe("Goodnotes",()=>{
  it("keeps the hierarchy, rejects corrupt members and opens the other files",async()=>{
    const zip = new JSZip();
    zip.file("授業/数学/1.goodnotes",await blank());
    zip.file("破損.goodnotes",new Uint8Array([5]));
    zip.file("2.goodnotes",await blank());
    const results=await Array.fromAsync(importNotebooks("一括.zip",await zip.generateAsync({type:"uint8array"})));
    expect(results.map(r=>"document" in r)).toEqual([true,false,true]);
    expect(results[0].path).toEqual(["授業","数学","1.goodnotes"]);
    if ("document" in results[0]) expect(notebookSections(results[0].document)).toHaveLength(1);
  });
  it("takes in notes as they are, and names every file it leaves out",async()=>{
    const zip=new JSZip(), note=parseSigmaDocument({...createBlankDocument("数列")});
    zip.file("授業/数列.sigma",JSON.stringify(note));
    zip.file("壊れた.sigma","{");
    zip.file("メモ.txt","a");
    zip.file("授業/.DS_Store","a");
    zip.file("__MACOSX/授業/._数列.sigma","a");
    zip.file("1.goodnotes",await blank());
    const results=await Array.fromAsync(importNotebooks("一括.zip",await zip.generateAsync({type:"uint8array"})));
    expect(results.map(r=>[r.path.join("/"),"document" in r ? r.document.version : r.error])).toEqual([
      ["授業/数列.sigma","2.0"],["壊れた.sigma",expect.stringContaining("開けない")],["1.goodnotes","2.1"],["メモ.txt",expect.stringContaining("対応していない形式")]]);
    if ("document" in results[0]) expect(results[0].document).toEqual(note);
  });
  it("keeps thousands of strokes in their order, with what lies between them",async()=>{
    const message=(field:number,...parts:number[][])=>{ const b=parts.flat(); return [field*8+2,b.length,...b]; };
    const float=(field:number,value:number)=>[field*8+5,...new Uint8Array(new Float32Array([value]).buffer)];
    const place=(x:number,y:number)=>[message(1,float(1,x),float(2,y)),message(2,float(1,20),float(2,10))];
    const entry=(...content:number[][])=>{ const b=content.flat(); return [b.length,...b]; };
    const strokes=(from:number,count:number)=>Array.from({length:count},(_,i)=>entry(message(7,message(9,message(3,...place((from+i)%40*30,Math.floor((from+i)/40)*20))))));
    const area=entry(message(9,message(2,...place(5,5)),message(4),message(7,float(1,1),float(4,.5))));
    const zip=await JSZip.loadAsync(await blank());
    zip.file("notes/p",new Uint8Array([...strokes(0,1_500),area,...strokes(1_500,1_200)].flat()));
    const [result]=await Array.fromAsync(importNotebooks("1.goodnotes",await zip.generateAsync({type:"uint8array"})));
    if (!("document" in result)) throw new Error(result.error);
    const shapes=inkShapes(result.document), lines=shapes.filter(s=>s.type==="line");
    expect(shapes.map(s=>s.type).indexOf("geo")).toBe(1_500);
    expect(result.document.ink!.chunks.map(c=>c.strokes.length)).toEqual([1_000,500,1_000,200]);
    // Each stroke lies to the right of the one before, or on a new row.
    expect(lines.every((s,i)=>!i || (i%40 ? s.x>lines[i-1].x : s.y>lines[i-1].y))).toBe(true);
    expect(lines).toHaveLength(2_700);
  });
  it("limits malformed binary data",()=>{
    expect(()=>new Message(Uint8Array.of(10,255,0))).toThrow();
    expect(()=>unpack(Uint8Array.of(98,118,52,49,255,255,255,255))).toThrow();
  });
  describe("the paper of a PDF",()=>{
    const mm=(pt:number)=>pt*25.4/72, px=(pt:number)=>pt*96/72;
    /** `pages` are the sizes in points, as the PDF has them. */
    const open=async(pages:[number,number][],room:"none"|"below"|"beside"="none")=>{
      const [result]=await Array.fromAsync(importNotebooks("資料.pdf",new TextEncoder().encode("%PDF-1.4"),
        async(_,page)=>({src:"data:image/png;base64,AA==",width:pages[page-1][0],height:pages[page-1][1],count:pages.length}),undefined,{room}));
      if (!("document" in result)) throw new Error(result.error);
      const layout=parseSigmaDocument(JSON.parse(JSON.stringify(result.document))).pageLayout!;
      return {paper:layout.pageSize,orientation:layout.orientation,pictures:inkShapes(result.document).map(s=>{ if (s.type!=="image") throw Error(); return s; })};
    };
    it.each([["A4",595.28,841.89],["B5",515.91,728.5],["A3 横",1190.55,841.89],["16:9 のスライド",960,540],["レシート",164,600]] as const)("is as large as the page (%s)",async(_,w,h)=>{
      const {paper,orientation,pictures}=await open([[w,h],[w,h]]);
      expect(paper.widthMm).toBeCloseTo(mm(w),1);
      expect(paper.heightMm).toBeCloseTo(mm(h),1);
      expect(orientation).toBe(w>h?"landscape":"portrait");
      for (const {x,anchor,props} of pictures) {
        expect(x).toBeCloseTo(0,0);
        // The text of every sheet starts two pixels inside the paper. The page does not.
        expect(anchor).toMatchObject({type:"block",dx:-2,dy:-2});
        expect(Math.abs(props.w-px(w))).toBeLessThan(.02);
        expect(Math.abs(props.h-px(h))).toBeLessThan(.02);
      }
    });
    it("grows by the room to write, and the page stays as large as it is",async()=>{
      const below=await open([[515.91,728.5]],"below"), beside=await open([[515.91,728.5]],"beside");
      expect(below.paper.heightMm).toBeCloseTo(mm(728.5)*1.5,1);
      expect(beside.paper.widthMm).toBeCloseTo(mm(515.91)*1.6,1);
      for (const {pictures:[{props}]} of [below,beside]) expect(Math.abs(props.w-px(515.91))).toBeLessThan(.02);
    });
    it("is that of most pages. A smaller page is not enlarged, a larger one is fitted",async()=>{
      const {paper,pictures}=await open([[420,595],[595.28,841.89],[595.28,841.89],[841.89,595.28]]);
      expect(paper.widthMm).toBeCloseTo(210,0);
      expect(paper.heightMm).toBeCloseTo(297,0);
      expect(Math.abs(pictures[0].props.w-px(420))).toBeLessThan(.02);
      expect(pictures[0].x).toBeCloseTo((px(595.28)-px(420))/2,0);
      expect(Math.abs(pictures[3].props.w-px(595.28))).toBeLessThan(.02);
    });
  });
  const dir=process.env.SIGMA_GOODNOTES_SAMPLES;
  if (dir) for(const file of readdirSync(dir).filter(f=>f.endsWith(".goodnotes"))) {
    it("opens and round trips "+file,async()=>{
      const results=await Array.fromAsync(importNotebooks(file,readFileSync(join(dir,file))));
      const result=results[0];
      if (!("document" in result)) throw new Error(result.error);
      const doc=parseSigmaDocument(JSON.parse(JSON.stringify(result.document)));
      expect(notebookSections(doc).length).toBeGreaterThan(0);
      expect(inkShapes(doc)).toHaveLength(inkShapes(result.document).length);
      console.info(file,notebookSections(doc).length,inkShapes(doc).length,result.warnings.filter(w=>!w.includes("背景")));
    });
  }
  describe("old text",()=>{
    const sheet=():Sheet=>({id:"s",block:"p_first",top:1000,scale:1,x:0,y:0,assets:{},shapes:[],legacyText:[],attachment:async()=>undefined});
    it("becomes a box where it was, as wide as it was, a paragraph for each line",()=>{
      const box=textBox(sheet(),"一行目\n二行目",120,80,300,40);
      expect(box).toMatchObject({type:"text",x:120,y:1080,props:{w:300,h:40}});
      if (box.type!=="text") throw Error();
      expect(box.props.blocks.map(b=>"children" in b ? b.children : [])).toEqual([[{type:"text",text:"一行目"}],[{type:"text",text:"二行目"}]]);
    });
    it("without a place, goes in boxes from the top left, one under another, clear of the other boxes",()=>{
      const s=sheet();
      s.shapes.push(textBox(s,"ある",24,24,200,60));
      stackTexts(s,["一","二\n三"],24,24,400);
      const placed=s.shapes.slice(1).map(b=>b.type==="text" ? {x:b.x,y:b.y-s.top,h:b.props.h,w:b.props.w} : null);
      expect(placed[0]).toMatchObject({x:24,w:400});
      expect(placed[0]!.y).toBeGreaterThanOrEqual(24+60);
      expect(placed[1]!.y).toBeGreaterThanOrEqual(placed[0]!.y+placed[0]!.h);
      expect(placed[1]!.h).toBeGreaterThan(placed[0]!.h);
    });
  });
});
