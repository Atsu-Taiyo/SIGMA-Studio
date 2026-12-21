import {it,expect} from "vitest";
import {getPageMetrics,PAGE_GAP_PX} from "@/features/document";
import { inkShapes } from "@/features/drawing";
import { createInkStroke, withInkShapes } from "@/lib/notebook-ink";
import {createResolvedOverlayView} from "@/components/editor/overlay-canvas/view-cache";
import {createBlankDocument} from "./blank-document";
import {parseSigmaDocument} from "./sigma-doc-schema";

it.runIf(process.env.SIGMA_NOTEBOOK_VOLUME==="1")("loads 200 pages with 100000 distinct strokes and builds the existing page index",()=>{
  const d=createBlankDocument("volume");
  const {page}=getPageMetrics(d.pageLayout);
  const stride=page.heightPx+PAGE_GAP_PX;
  d.content=Array.from({length:200},(_,i)=>({type:"paragraph",id:"p_"+i,children:[],...(i ? {pagination:{break:true}} : {})}));
  d.pageLayout!.sections=d.content.map((block,i)=>({id:"section_"+i,startBlockId:block.id}));
  const start=performance.now();
  const all=Array.from({length:100000},(_,i)=>{
    const leaf=Math.floor(i/500),dx=20+(i%20)*36,dy=60+Math.floor(i%500/20)*40;
    const y=leaf*stride+dy;
    return createInkStroke([{x:dx,y},{x:dx+9,y:y-3},{x:dx+20,y:y+5},{x:dx+30,y}],
      i%10 ? "pen" : "highlighter","#2683ce",3,{type:"sheet",sectionId:"section_"+leaf,leaf:0,dx,dy});
  });
  const generated=performance.now();
  const saved=JSON.stringify(withInkShapes(d,all));
  const encoded=performance.now();
  const restored=parseSigmaDocument(JSON.parse(saved));
  const parsed=performance.now();
  const layout=createResolvedOverlayView(restored.pageLayout!.overlay!,new Map(),{
    canvasHeight:stride*200-PAGE_GAP_PX,canvasWidth:page.widthPx,pageGapPx:PAGE_GAP_PX,
    pageHeightPx:page.heightPx,revision:1,
  });
  const indexed=performance.now();
  console.info({bytes:saved.length,createMs:generated-start,encodeMs:encoded-generated,parseMs:parsed-encoded,indexMs:indexed-parsed});
  expect(inkShapes(restored)).toHaveLength(100000);
  expect(layout.shapeById.size).toBe(100000);
  expect(layout.pageSlicesByLayer.foreground.length).toBe(200);
},60000);
