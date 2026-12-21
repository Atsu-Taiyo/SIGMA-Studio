import { PDFArray,PDFDocument,PDFName } from "pdf-lib";
import { importNotebooks, type PdfPage } from "@/lib/goodnotes";
import { bytesToBase64 } from "@/lib/powerpoint-import/xml-source";
import { sendToTablet } from "@/components/editor/notebook/host";

export async function openArchive(event:Event) {
  const {base64,name} = (event as CustomEvent<{base64:string;name:string}>).detail;
  const bridge=(window as Window & {webkit?:{messageHandlers:{convert:{postMessage(data:object):Promise<unknown>}}}}).webkit?.messageHandlers.convert;
  if (!bridge) return;
  let last:Uint8Array|undefined, pdf=0;
  const draw=async(data:Uint8Array,page:number)=>{
    const bytes = last===data ? undefined : bytesToBase64(data);
    if (last!==data) { last=data;pdf++; }
    return await bridge.postMessage({pdf:String(pdf),page,...(bytes?{bytes}:{})}) as PdfPage;
  };
  const render=async(data:Uint8Array,page:number)=>{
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
    for await (const item of importNotebooks(name,bytes,render,rtf)) {
      const path=item.path.join("/");
      window.dispatchEvent(new CustomEvent("sigma-status",{detail:"読み込み中  "+(++n)}));
      if ("error" in item) { issues.push(path+"　"+item.error); continue; }
      try {
        await bridge.postMessage({path:item.path,json:JSON.stringify(item.document)});
        if (item.warnings.length) issues.push(path+"　"+item.warnings.join("、"));
      } catch { issues.push(path+"　保存できませんでした"); }
    }
  } catch (error) { issues.push(error instanceof Error ? error.message : "ファイルを開けませんでした"); }
  sendToTablet({action:"imported",report:["設定した保存先から開けます。元のファイルはそのままです。",...issues].join("\n")});
}
