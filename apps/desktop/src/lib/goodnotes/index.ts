import { createCurrentLocaleTranslator } from "@/lib/i18n";
import {getDefaultPageLayout, getPageMetrics, PAGE_GAP_PX, type OverlayAsset, type OverlayShape, type PageSection, type SigmaDocument} from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { createId } from "@/lib/id";
import { archive, archiveBudget, contents, sources, type ArchiveBudget } from "./archive";
import { Message } from "./binary";
import { element, image, type Sheet } from "./elements";

const t=createCurrentLocaleTranslator("editor");

export interface PdfPage {
  width: number;
  height: number;
  count: number;
  src: string;
}
export type TextDecoderRTF = (data:Uint8Array)=>Promise<string>;
export type Rasterize = (pdf:Uint8Array,page:number)=>Promise<PdfPage>;
export interface ImportResult {
  path: string[];
  document: SigmaDocument;
  warnings: string[];
}
/** A PDF fills its pages, or leaves ruled room to write below or beside it. */
export interface ImportOptions {room?:"none"|"below"|"beside"}
const ROOM_BELOW=.5, ROOM_BESIDE=.6;
export interface ImportProblem {path:string[];error:string}

function safePath(path:string):string[] {
  const parts = path.split("/");
  if (parts.length>48 || parts.some(s=>!s || s==="." || s===".." || /[\\:\u0000-\u001f]/.test(s))) {
    throw new Error(t("notebook.archivePath"));
  }
  return parts;
}

async function convert(path: string[], bytes: Uint8Array, budget: ArchiveBudget, render?:Rasterize,rtf?:TextDecoderRTF,{room="none"}:ImportOptions={}):Promise<ImportResult> {
  const name = path[path.length-1];
  const isPdf = /\.pdf$/i.test(name);
  const zip = !isPdf ? await archive(bytes,budget) : undefined;
  const schema = zip && new Message(await zip.read("schema.pb")).num(1);
  const document = createBlankDocument(name.replace(/\.[^.]+$/,""));
  const warnings:string[]=[];
  const unsupported = new Map<number,number>();
  const shapes:OverlayShape[]=[];
  const assets:Record<string,OverlayAsset>={};
  const sections:PageSection[]=[];
  const layout=getDefaultPageLayout();
  layout.marginsMm={top:0,left:0,right:0,bottom:0};
  document.version="2.1";
  document.content=[];
  document.metadata.source={format:isPdf?"pdf":"goodnotes",originalFileName:name,importedAt:new Date().toISOString()};
  document.pageLayout={...layout,sections,overlay:{overlaySnapshot:{version:1,shapes,assets}}};
  const entries = new Map((await zip?.index("attachments") ?? []).map(({id,path})=>[id,path]));
  const cache = new Map<string,Uint8Array>();
  async function attachment(id:string) {
    if (isPdf) return bytes;
    const member = entries.get(id);
    if (!member || !zip) return;
    if (!cache.has(member)) cache.set(member,await zip.read(member));
    return cache.get(member);
  }
  const background = zip?.names.includes("index.events.pb") ? sources(await zip.read("index.events.pb")) : ()=>undefined;
  const first = isPdf && render ? await render(bytes,1) : undefined;
  if (isPdf && !first) throw new Error(t("notebook.noRenderer"));
  if (first && first.count>3000) throw new Error(t("notebook.tooManyPages"));
  const pages = zip ? await zip.index("notes") : Array.from({length:first!.count},(_,i)=>({id:String(i+1),path:""}));
  if (!pages.length || pages.length>3000) throw new Error(t("notebook.noIndex"));
  const backgrounds = new Map<string,PdfPage>();
  let drawn = 0;
  for (const [i,page] of pages.entries()) {
    const block=createId("p"), id=createId("page_section");
    document.content.push({id:block,type:"paragraph",children:[],...(i ? {pagination:{break:true}} : {})});
    sections.push({id,startBlockId:block});
    const ref = isPdf ? {attachment:"pdf",page:i+1} : background(page.id);
    let paper:PdfPage|undefined;
    if (ref) {
      const raw=await attachment(ref.attachment);
      const key = ref.attachment+"/"+ref.page;
      if (raw && raw[0]===37 && render) {
        paper=backgrounds.get(key);
        if (!paper) {
          try {
            paper = isPdf && i===0 ? first : await render(raw,ref.page);
            if (paper) backgrounds.set(key,paper);
          } catch { if (isPdf) throw new Error(t("notebook.invalidPdf")); }
        }
      }
      if (!paper) warnings.push(t("notebook.lostBackground",{value:i+1}));
    }
    const w=paper ? paper.width*132/72 : 1091.35;
    const h=paper ? paper.height*132/72 : 1543.5;
    const sheetW=isPdf && room==="beside" ? w*(1+ROOM_BESIDE) : w, sheetH=isPdf && room==="below" ? h*(1+ROOM_BELOW) : h;
    if (!i && paper) {
      // The PDF keeps its own size. The room to write makes the paper larger.
      const factor = 210/Math.min(w,h);
      document.pageLayout.preset="custom";
      document.pageLayout.pageSize={widthMm:sheetW*factor,heightMm:sheetH*factor};
      document.pageLayout.orientation=sheetW>sheetH?"landscape":"portrait";
      if (isPdf && room!=="none") document.pageLayout.background="lines";
    }
    const size = getPageMetrics({...document.pageLayout,sections:undefined}).page;
    const scale=Math.min(size.widthPx/sheetW,size.heightPx/sheetH);
    const sheet:Sheet={id,block,scale,shapes,assets,attachment,rtf,render,legacyText:[],top:i*(size.heightPx+PAGE_GAP_PX),
      x:(size.widthPx-sheetW*scale)/2,y:(size.heightPx-sheetH*scale)/2};
    if (paper?.src) image(sheet,paper.src,name,sheet.x,sheet.y,Math.floor(w*scale),Math.floor(h*scale)-1,true);
    if (!zip) continue;
    for (const {tag,value} of contents(await zip.read(page.path))) {
      if (shapes.length>=250_000) throw new Error(t("notebook.tooManyShapes"));
      try {
        if (!value) throw new Error(t("notebook.unknownElement"));
        await element(sheet,tag,value);
        drawn++;
      } catch {
        unsupported.set(tag,(unsupported.get(tag)??0)+1);
      }
    }
    if (sheet.legacyText.length) {
      warnings.push(t("notebook.oldText",{value:i+1}));
      const firstBlock=document.content[document.content.length-1];
      if (firstBlock.type==="paragraph") firstBlock.children=[{type:"text",text:sheet.legacyText[0]}];
      for (const text of sheet.legacyText.slice(1)) {
        document.content.push({type:"paragraph",id:createId("p"),children:[{type:"text",text}]});
      }
    }
  }
  for (const [tag,count] of unsupported) warnings.push(t("notebook.unsupported",{tag,total:count}));
  if (schema && ![24,25,35].includes(schema)) warnings.push(t("notebook.schema",{value:schema}));
  // The source file stays intact at its original URL. Do not copy deleted records into shared notes.
  document.pageLayout.overlay!.overlaySnapshot!.extensions={"sigma.import":{path,schema:schema??null,drawn,warnings}};
  return {path,document:parseSigmaDocument(document),warnings};
}

/** Process the backup serially. A failed member cannot erase the other documents. */
export async function* importNotebooks(name:string, data:Uint8Array, render?:Rasterize,rtf?:TextDecoderRTF,options:ImportOptions={}):AsyncGenerator<ImportResult|ImportProblem> {
  const budget=archiveBudget();
  if (!/\.zip$/i.test(name)) {
    yield await convert(safePath(name),data,budget,render,rtf,options);
    return;
  }
  const zip=await archive(data,budget);
  const items=zip.names.filter(s=>!s.startsWith("__MACOSX/") && /\.(goodnotes|pdf)$/i.test(s));
  if (!items.length) throw new Error(t("notebook.empty"));
  for (const item of items) {
    let path = [item];
    try {
      path=safePath(item);
      yield await convert(path,await zip.read(item),budget,render,rtf);
    } catch (error) {
      yield {path,error:error instanceof Error ? error.message : t("notebook.importError")};
    }
  }
}
