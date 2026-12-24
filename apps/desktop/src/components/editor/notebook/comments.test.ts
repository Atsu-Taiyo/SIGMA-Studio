import { describe, expect, it } from "vitest";
import type { OverlayShape, SigmaCommentThread } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { createTranslator } from "@/lib/i18n";
import { createInkLine } from "@/lib/notebook-ink";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { countCommentThreads } from "@/lib/comments";
import { FIGURES } from "../../../../tests/helpers/chosen-figures";
import { groupOverlayShapes } from "../overlay-canvas/grouping";
import { commentPlace, peopleInNotebook } from "./comments";
import { shapesArea, withGroups } from "./figures";

const createdAt = "2026-12-20T04:00:00.000Z";
const threads: SigmaCommentThread[] = [{
  id:"c_one", anchor:{type:"document"}, createdAt,
  messages:[
    {id:"msg_one",authorId:"a",authorName:"A",createdAt,body:[{type:"text",text:"@B"}]},
    {id:"msg_two",authorId:"b",authorName:"B",createdAt,body:[
      {type:"text",text:"@Old",mentionUserId:"a"},
      {type:"text",text:" @A",mentionUserId:"c"},
      {type:"text",text:" @A",mentionUserId:"a"},
    ]},
  ],
},{
  id:"c_two", anchor:{type:"document"}, createdAt,
  messages:[{id:"msg_three",authorName:"Guest",createdAt,body:[{type:"text",text:"@A"}]}],
},{
  id:"c_closed", anchor:{type:"document"}, resolved:true, createdAt,
  messages:[{id:"msg_four",authorName:"Guest",createdAt,body:[{type:"text",text:"@B",mentionUserId:"b"}]}],
}];

describe("notebook comments",()=>{
  it("keeps member IDs through a file round trip and ignores guest names",()=>{
    const file = JSON.stringify({...createBlankDocument("Test"),comments:threads});
    const doc = parseSigmaDocument(JSON.parse(file));
    expect(peopleInNotebook(doc.comments)).toEqual([
      {userId:"a",name:"A"},{userId:"b",name:"B"},{userId:"c",name:"A"},
    ]);
    expect(countCommentThreads(doc.comments,"a").mentions).toBe(1);
  });
});

describe("where a comment goes",()=>{
  const ink = { ...createInkLine([{x:300,y:60},{x:340,y:90}],"pen","#000000",3), id:"ink" }, all: OverlayShape[] = [...FIGURES,ink];
  const place = (ids: string[], more: Partial<Parameters<typeof commentPlace>[0]> = {}, shapes = all) => {
    const chosen = shapes.filter(s=>ids.includes(s.id));
    return commentPlace({ chosen, ids:new Set(ids), area:shapesArea(chosen), writing:null, ...more },createTranslator("ja","editor"));
  };
  const writing = { type:"block" as const, blockId:"p", quote:"段落" };

  it("is the whole file, where nothing is chosen, or the paragraph in which text is written",()=>{
    expect(place([])).toBeNull();
    expect(place([],{writing})).toBe(writing);
  });
  it("is the figures which are chosen, and not a place which they leave",()=>{
    expect(place(["rectangle"],{writing})).toEqual({type:"overlayShape",shapeIds:["rectangle"],quote:"選択した図形"});
    expect(place(["one","two"])).toMatchObject({type:"overlayShape",shapeIds:["one","two"]});
    // A group is one thing, as in the editor of the material.
    const { shapes } = groupOverlayShapes(FIGURES,["one","two"],()=>"group");
    expect(place([...withGroups(shapes,["group"])],{},shapes)).toMatchObject({type:"overlayShape",shapeIds:["group"]});
  });
  it("is a place on the paper for handwriting, and for all that the lasso went around",()=>{
    const { left, top, width, height } = shapesArea([ink])!, bounds = {x:left,y:top,w:width,h:height};
    expect(place(["ink"])).toEqual({type:"canvasRegion",bounds,quote:"選択した領域"});
    expect(place(["ink","rectangle"])).toMatchObject({type:"canvasRegion"});
    expect(place(["rectangle"],{region:{left:10,top:20,width:30,height:40}})).toMatchObject({type:"canvasRegion",bounds:{x:10,y:20,w:30,h:40}});
  });
});
