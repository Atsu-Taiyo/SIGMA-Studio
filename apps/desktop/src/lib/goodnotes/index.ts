import { createCurrentLocaleTranslator } from "@/lib/i18n";
import {getDefaultPageLayout, getPageMetrics, MIN_PAGE_BODY_HEIGHT_MM, PAGE_GAP_PX, type OverlayAsset, type OverlayShape, type SigmaDocument} from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { createId } from "@/lib/id";
import { withImportedInk } from "@/lib/notebook-ink-import";
import { archive, archiveBudget, contents, sources, type ArchiveBudget } from "./archive";
import { Message } from "./binary";
import { element, image, stackTexts, type Sheet } from "./elements";
import { PDF_ROOM_SIZES, type PdfRoom } from "./pdf-room";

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
export interface ImportOptions {
  /** A PDF fills its pages, or leaves ruled room to write below or beside it. */
  room?:PdfRoom;
  /** Reads a note of this app in the archive, where one of an earlier form has to be read as well. */
  note?:(json:unknown)=>SigmaDocument;
}
/** Text without a place of its own starts this far inside the top left of its page. */
const LEGACY_INSET_PX=24;
/** Files which are not read are named one by one, up to this many. */
const LISTED=30;
/** Goodnotes counts 132 units to the inch, a PDF 72. */
const UNITS=132, MM_PER_INCH=25.4, PX_PER_INCH=96;
/** Never past the edge of the paper by a rounding error. */
const inside=(px:number)=>Math.floor(px*100)/100;
/** The paper is as large as the page, but for a rounding of the units. */
const centered=(paper:number,page:number)=>{ const free=(paper-page)/2; return free<.5 ? 0 : free; };
/** The size most pages have. Of two equally common ones, the first. */
function usualPage(pages:PdfPage[]):PdfPage {
  const key=(p:PdfPage)=>Math.round(p.width)+"x"+Math.round(p.height);
  const times=new Map<string,number>();
  for (const page of pages) times.set(key(page),(times.get(key(page))??0)+1);
  return pages.reduce((best,page)=>times.get(key(page))!>times.get(key(best))! ? page : best);
}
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
  const layout=getDefaultPageLayout();
  layout.marginsMm={top:0,left:0,right:0,bottom:0};
  document.version="2.1";
  document.content=[];
  document.metadata.source={format:isPdf?"pdf":"goodnotes",originalFileName:name,importedAt:new Date().toISOString()};
  document.pageLayout={...layout,overlay:{overlaySnapshot:{version:1,shapes,assets}}};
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
  if (first) {
    backgrounds.set("pdf/1",first);
    for (let page=2; page<=first.count; page++) {
      try { backgrounds.set("pdf/"+page,await render!(bytes,page)); }
      catch { throw new Error(t("notebook.invalidPdf")); }
    }
  }
  const usual = first && usualPage(Array.from(backgrounds.values()));
  let drawn = 0;
  for (const [i,page] of pages.entries()) {
    const block=createId("p"), id=createId("page_section");
    // Each page is a section of its own (SigmaDoc 2.1). The start begins a new sheet.
    document.content.push({id,type:"pageSection"},{id:block,type:"paragraph",children:[]});
    const ref = isPdf ? {attachment:"pdf",page:i+1} : background(page.id);
    let paper:PdfPage|undefined;
    if (ref) {
      const raw=await attachment(ref.attachment);
      const key = ref.attachment+"/"+ref.page;
      // An attachment of Goodnotes can be something else. The pages of a PDF have been drawn above.
      if (raw && (isPdf || raw[0]===37) && render) {
        paper=backgrounds.get(key);
        if (!paper) {
          try {
            paper = await render(raw,ref.page);
            backgrounds.set(key,paper);
          } catch { /* The page stays without its paper, and the report says so. */ }
        }
      }
      if (!paper) warnings.push(t("notebook.lostBackground",{value:i+1}));
    }
    const w=paper ? paper.width*UNITS/72 : 1091.35;
    const h=paper ? paper.height*UNITS/72 : 1543.5;
    const {right,below}=PDF_ROOM_SIZES[isPdf ? room : "none"], wider=1+right, taller=1+below;
    const sheetW=w*wider, sheetH=h*taller;
    const model=usual ?? paper;
    if (!i && model) {
      // The paper is as large as the page itself. The room to write is added to it.
      const widthMm=model.width/72*MM_PER_INCH*wider, heightMm=model.height/72*MM_PER_INCH*taller;
      document.pageLayout.preset="custom";
      document.pageLayout.pageSize={widthMm,heightMm:Math.max(heightMm,MIN_PAGE_BODY_HEIGHT_MM+1)};
      document.pageLayout.orientation=widthMm>heightMm?"landscape":"portrait";
      if (isPdf && room!=="none") document.pageLayout.background="lines";
    }
    const size = getPageMetrics(document.pageLayout).page;
    // A page keeps its size as well. Only one that is larger than the paper is made to fit.
    const scale=Math.min(PX_PER_INCH/UNITS,size.widthPx/sheetW,size.heightPx/sheetH);
    const sheet:Sheet={id,block,scale,shapes,assets,attachment,rtf,render,legacyText:[],top:i*(size.heightPx+PAGE_GAP_PX),
      x:centered(size.widthPx,sheetW*scale),y:centered(size.heightPx,sheetH*scale)};
    if (paper?.src) image(sheet,paper.src,name,sheet.x,sheet.y,inside(w*scale),inside(h*scale),true);
    if (!zip) continue;
    const before=shapes.length;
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
    if (sheet.legacyText.length || shapes.slice(before).some(s=>s.type==="text")) warnings.push(t("notebook.oldText",{value:i+1}));
    if (sheet.legacyText.length) {
      warnings.push(t("notebook.oldTextStacked",{value:i+1}));
      stackTexts(sheet,sheet.legacyText,sheet.x+LEGACY_INSET_PX,sheet.y+LEGACY_INSET_PX,Math.max(LEGACY_INSET_PX,sheetW*scale-2*LEGACY_INSET_PX));
    }
  }
  for (const [tag,count] of unsupported) warnings.push(t("notebook.unsupported",{tag,total:count}));
  if (schema && ![24,25,35].includes(schema)) warnings.push(t("notebook.schema",{value:schema}));
  // The source file stays intact at its original URL. Do not copy deleted records into shared notes.
  document.pageLayout.overlay!.overlaySnapshot!.extensions={"sigma.import":{path,schema:schema??null,drawn,warnings}};
  // The strokes were collected as lines. The document keeps them as ink chunks and layers.
  return {path,document:parseSigmaDocument(withImportedInk(document,shapes)),warnings};
}

/** A note of this app goes in as it is. */
function note(bytes:Uint8Array,read:NonNullable<ImportOptions["note"]>=parseSigmaDocument):SigmaDocument {
  try { return read(JSON.parse(new TextDecoder().decode(bytes))); }
  catch { throw new Error(t("notebook.unreadable")); }
}

/** Process the backup serially. A failed member cannot erase the other documents. */
export async function* importNotebooks(name:string, data:Uint8Array, render?:Rasterize,rtf?:TextDecoderRTF,options:ImportOptions={}):AsyncGenerator<ImportResult|ImportProblem> {
  const budget=archiveBudget();
  if (!/\.zip$/i.test(name)) {
    yield await convert(safePath(name),data,budget,render,rtf,options);
    return;
  }
  const zip=await archive(data,budget);
  // Folders end with a slash. The system keeps its own files next to those of the user.
  const files=zip.names.filter(s=>!s.endsWith("/") && !s.startsWith("__MACOSX/") && !/(^|\/)\./.test(s));
  const [items,others]=[true,false].map(known=>files.filter(s=>/\.(goodnotes|pdf|sigma|sigmadoc)$/i.test(s)===known));
  if (!items.length) throw new Error(t("notebook.empty"));
  for (const item of items) {
    let path = [item];
    try {
      path=safePath(item);
      const bytes=await zip.read(item);
      yield /\.sigma(doc)?$/i.test(item) ? {path,document:note(bytes,options.note),warnings:[]} : await convert(path,bytes,budget,render,rtf);
    } catch (error) {
      yield {path,error:error instanceof Error ? error.message : t("notebook.importError")};
    }
  }
  // Nothing is left out in silence.
  for (const item of others.slice(0,LISTED)) yield {path:item.split("/"),error:t("notebook.otherFormat")};
  if (others.length>LISTED) yield {path:[name],error:t("notebook.otherFiles",{total:others.length-LISTED})};
}
