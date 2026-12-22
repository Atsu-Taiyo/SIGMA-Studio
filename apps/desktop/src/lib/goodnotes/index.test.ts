import {describe, expect, it} from "vitest";
import JSZip from "jszip";
import {readFileSync, readdirSync} from "node:fs";
import {join} from "node:path";
import {importNotebooks} from "./index";
import { inkShapes } from "@/lib/notebook-ink";
import { notebookSections } from "@/lib/notebook";
import {parseSigmaDocument} from "@/lib/sigma-doc-schema";
import {Message,unpack} from "./binary";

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
  it("limits malformed binary data",()=>{
    expect(()=>new Message(Uint8Array.of(10,255,0))).toThrow();
    expect(()=>unpack(Uint8Array.of(98,118,52,49,255,255,255,255))).toThrow();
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
});
