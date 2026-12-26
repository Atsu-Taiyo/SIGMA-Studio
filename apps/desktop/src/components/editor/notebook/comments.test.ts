import { describe, expect, it } from "vitest";
import type { SigmaCommentThread } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { discussionCounts, hasMention, peopleInNotebook } from "./comments";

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
  it("counts open threads once, including mentions in replies, without guessing a local identity",()=>{
    expect(discussionCounts(threads)).toEqual({all:2,mentions:1});
    expect(discussionCounts(threads,"b")).toEqual({all:2,mentions:0});
    expect(discussionCounts(threads,"c").mentions).toBe(1);
    expect(hasMention(threads[1])).toBe(false);
    expect(discussionCounts()).toEqual({all:0,mentions:0});
  });
  it("keeps member IDs through a file round trip and ignores guest names",()=>{
    const file = JSON.stringify({...createBlankDocument("Test"),comments:threads});
    const doc = parseSigmaDocument(JSON.parse(file));
    expect(peopleInNotebook(doc.comments)).toEqual([
      {userId:"a",name:"A"},{userId:"b",name:"B"},{userId:"c",name:"A"},
    ]);
    expect(discussionCounts(doc.comments,"a").mentions).toBe(1);
  });
});
