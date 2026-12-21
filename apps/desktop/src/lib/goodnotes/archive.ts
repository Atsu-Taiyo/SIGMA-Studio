import { createCurrentLocaleTranslator } from "@/lib/i18n";
import JSZip from "jszip";
import { Message, records } from "./binary";

const t=createCurrentLocaleTranslator("editor");

export type ArchiveBudget = { left: number };
export function archiveBudget(): ArchiveBudget { return {left:512*1024*1024}; }

export async function archive(bytes: Uint8Array, budget: ArchiveBudget) {
  if (bytes.length>256*1024*1024) throw new Error(t("notebook.archiveSize"));
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files);
  if (names.length > 30_000) throw new Error(t("notebook.fileCount"));
  const read = (name: string): Promise<Uint8Array> => new Promise((resolve,reject) => {
    const entry = zip.file(name);
    if (!entry || entry.dir || entry.unsafeOriginalName && entry.unsafeOriginalName!==name) {
      reject(new Error(t("notebook.entry"))); return;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    // JSZip exposes stream helpers on entries at runtime but only declares them for writers.
    const stream = (entry as JSZip.JSZipObject & {
      internalStream(type:"uint8array"):JSZip.JSZipStreamHelper<Uint8Array>;
    }).internalStream("uint8array");
    stream.on("data", part => {
      budget.left -= part.length;
      size += part.length;
      if (budget.left<0 || size>256*1024*1024) {
        stream.pause();
        reject(new Error(t("notebook.unpacked")));
        return;
      }
      chunks.push(part);
    });
    stream.on("error",reject);
    stream.on("end",()=>{
      const result = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { result.set(chunk,offset); offset+=chunk.length; }
      resolve(result);
    });
    stream.resume();
  });
  async function index(key: "notes"|"attachments") {
    const name = "index."+key+".pb";
    if (!zip.file(name)) return [];
    return Array.from(records(await read(name)),record=>{
      const id = record.string(1), path = record.string(2);
      if (!id || !path.startsWith(key+"/")) throw new Error(t("notebook.invalidIndex"));
      return {id,path};
    });
  }
  return {names,read,index};
}

export function sources(raw: Uint8Array) {
  const configs = new Map<string,{attachment:string;page:number}>();
  const refs = new Map<string,string>();
  for(const rec of records(raw)) {
    if (rec.blob(2) && rec.blob(1)) {
      const details = rec.child(2)!;
      if (details.blob(4)) configs.set(rec.string(1),{attachment:details.string(4),page:details.num(5) ?? 1});
    }
    const change = rec.child(54);
    const config = change?.child(3)?.string(1);
    if (change && config) refs.set(change.string(2),config);
  }
  return (uuid: string) => {
    const suffix = ((parseInt(uuid.slice(-2),16)+255)%256).toString(16).padStart(2,"0").toUpperCase();
    return configs.get(refs.get(uuid.slice(0,-2)+suffix) ?? "");
  };
}

export function* contents(data: Uint8Array) {
  let deleted = false;
  for(const entry of records(data)) {
    if (entry.fields.has(8)) {
      deleted = entry.num(3)===1;
      continue;
    }
    if (deleted) { deleted=false; continue; }
    const tag = entry.fields.keys().next().value;
    if (!tag || entry.fields.size!==1) { yield {tag:0,value:undefined}; continue; }
    const payload = entry.blob(tag);
    const value = payload && new Message(payload);
    if (value?.num(14)===1) continue;
    yield {tag,value};
  }
}
