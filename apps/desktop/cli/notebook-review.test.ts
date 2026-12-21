import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {it,expect} from "vitest";
import {createBlankDocument} from "@/lib/blank-document";
import { inkShapes } from "@/features/drawing";
import { createInkStroke, withInkShapes } from "@/lib/notebook-ink";
import {reviewNotebook} from "./notebook-review";

it("returns edits from a separate copy alongside iCloud ink, preserves originals and reports conflicting fields",async()=>{
  const folder=await mkdtemp(join(tmpdir(),"sigma-notebook-"));
  try {
    const path=(n:string)=>join(folder,n+".sigma");
    const base=createBlankDocument("Original");
    const save=(n:string,doc:typeof base)=>writeFile(path(n),JSON.stringify(doc));
    await save("base",base);
    const local=withInkShapes(base,[createInkStroke([{x:30,y:50},{x:40,y:60}],"pen","#555555",3)]);
    const remote={...base,metadata:{...base.metadata,title:"Revised"}};
    await save("local",local);
    await save("remote",remote);
    const review=(out:string)=>reviewNotebook(path("base"),path("local"),path("remote"),path(out));
    expect((await review("copy")).reviewRequired).toBe(false);
    const merged=JSON.parse(await readFile(path("copy"),"utf8"));
    expect(merged.metadata.title).toBe("Revised");
    expect(inkShapes(merged)).toEqual(inkShapes(local));
    await expect(review("local")).rejects.toMatchObject({code:"EEXIST"});
    expect(JSON.parse(await readFile(path("local"),"utf8"))).toEqual(local);
    await save("local",{...local,metadata:{...local.metadata,title:"My version"}});
    const conflict=await review("conflicted");
    expect(conflict.reviewRequired).toBe(true);
    expect(conflict.report.overlaps).toContain("$.metadata.title");
    await save("remote",createBlankDocument("Another note"));
    await expect(review("mismatch")).rejects.toThrow();
  } finally {await rm(folder,{recursive:true,force:true});}
});
