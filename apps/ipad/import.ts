import { PDFArray,PDFDocument,PDFName } from "pdf-lib";
import { importNotebooks, type ImportOptions, type PdfPage } from "@/lib/goodnotes";
import { bytesToBase64 } from "@/lib/powerpoint-import/xml-source";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { sendToTablet } from "@/components/editor/notebook/host";
import { isDocumentFile, readDocumentFile } from "./read-file";
import { fromTrial } from "./trial-notes";

/** What the progress shows. Without a name it is over. */
export interface ImportProgress {name:string; done?:number; total?:number}
const show=(detail:ImportProgress)=>window.dispatchEvent(new CustomEvent("sigma-import-progress",{detail}));

export async function openArchive(event:Event) {
  const {base64,name,room} = (event as CustomEvent<{base64:string;name:string;room:ImportOptions["room"]}>).detail;
  const bridge=(window as Window & {webkit?:{messageHandlers:{convert:{postMessage(data:object):Promise<unknown>}}}}).webkit?.messageHandlers.convert;
  if (!bridge) return;
  const title=name.replace(/\.[^.]+$/,""), single=!/\.zip$/i.test(name);
  let last:Uint8Array|undefined, pdf=0, cancelled=false;
  const cancel=()=>{ cancelled=true; };
  window.addEventListener("sigma-import-cancel",cancel);
  show({name:title,done:0});
  const draw=async(data:Uint8Array,page:number)=>{
    const bytes = last===data ? undefined : bytesToBase64(data);
    if (last!==data) { last=data;pdf++; }
    return await bridge.postMessage({pdf:String(pdf),page,...(bytes?{bytes}:{})}) as PdfPage;
  };
  const render=async(data:Uint8Array,page:number)=>{
    if (cancelled) throw new Error("cancelled");
    const picture=await repaired(data,page);
    if (single) show({name:title,done:page,total:picture.count});
    return picture;
  };
  const repaired=async(data:Uint8Array,page:number)=>{
    try { return await draw(data,page); }
    catch (error) {
      // Some Quartz files declare [0 0 0 0] on a page with a valid parent box.
      // Repair only the in-memory render copy. The original PDF is never changed.
      const copy=await PDFDocument.load(data,{updateMetadata:false});
      const leaf=copy.getPage(page-1), size=leaf.getMediaBox();
      if (size.width>0 && size.height>0) throw error;
      const media=leaf.node.Parent()?.lookup(PDFName.of("MediaBox"));
      if (!(media instanceof PDFArray)) throw error;
      const {x,y,width,height}=media.asRectangle();
      if (!(width>0 && height>0 && Number.isFinite(width+height))) throw error;
      leaf.setMediaBox(x,y,width,height);
      leaf.setCropBox(x,y,width,height);
      return await draw(await copy.save(),page);
    }
  };
  const rtf=async(data:Uint8Array)=>await bridge.postMessage({rtf:bytesToBase64(data)}) as string;
  const issues:string[]=[];
  let n=0;
  try {
    const bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
    if (isDocumentFile(name)) {
      const {json,warning}=await readDocumentFile(new File([bytes],name));
      if (!cancelled) await bridge.postMessage({path:[name],json}).then(()=>warning && issues.push(warning),()=>issues.push("保存できませんでした"));
    } else for await (const item of importNotebooks(name,bytes,render,rtf,{room,note:json=>parseSigmaDocument(fromTrial(json))})) {
      if (cancelled) break;
      const path=item.path.join("/");
      if (!single) show({name:item.path.at(-1)!,done:++n});
      const problem=(text:string)=>issues.push(single ? text : path+"　"+text);
      if ("error" in item) { problem(item.error); continue; }
      try {
        // A material of version 2.0 is stored as it came. It is converted when it is opened.
        await bridge.postMessage({path:item.path,json:JSON.stringify(item.document)});
        if (item.warnings.length) problem(item.warnings.join("、"));
      } catch { problem("保存できませんでした"); }
    }
  } catch (error) { issues.push(error instanceof Error ? error.message : "ファイルを開けませんでした"); }
  window.removeEventListener("sigma-import-cancel",cancel);
  show({name:""});
  sendToTablet({action:"imported",operation:cancelled ? "close" : undefined,report:issues.join("\n")});
}
