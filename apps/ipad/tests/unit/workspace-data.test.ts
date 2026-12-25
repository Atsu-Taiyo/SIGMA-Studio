import { expect, test } from "vitest";
import type { CatalogNode } from "@/features/collaboration/model/catalog";
import { libraryItems, sharedItems } from "../../workspace-data";

test("最近はこの端末で開いた順。共有の更新と未閲覧の教材は順番を変えない", () => {
  const nodes = [
    {id:"folder",kind:"folder",name:"数学"},
    ...["one","two","gone"].map((id,i)=>({id,kind:"document",parentId:"folder",name:"演習"+(i+1),
      sharedDocumentId:id,capabilities:{read:i<2},state:"active",updatedAt:i===0?"2026-11-23T09:00:00Z":undefined})),
  ] as CatalogNode[];
  const files = sharedItems(nodes,{one:{opened:10,cover:"cover1"},gone:{opened:100,cover:"gone"}});
  const local = {name:"ノート", id:"local", location:"このiPad内", opened:20, modified:5, folder:false};
  const items = [...files, local, {...local,folder:true,name:"問題",id:"folder"}];
  const {recent,matches} = libraryItems(items,"数学　演習","updatedAt");
  expect(recent.map(item=>item.id)).toEqual(["local","one"]);
  expect(matches.map(item=>item.id)).toEqual(["one","two"]);
  expect(matches[0].cover).toBe("cover1");
  expect(matches[1].modified).toBe(0);
  expect(libraryItems(items,"演習２","name").matches.map(item=>item.id)).toEqual(["two"]);
});

test("名前に当たったものが先。中だけに当たったものは、見つかった所を添えて後ろに続く", () => {
  const excerpt = {before:"…",match:"三角",after:"関数のグラフ"};
  const item = (id:string,name:string,modified:number,more?:object) => ({id,body:"body-"+id,name,modified,folder:false,location:"このiPad内 / 数学",...more});
  const items = [item("old","演習",1),item("named","三角比",2),item("new","小テスト",9),item("folder","三角",3,{folder:true,body:undefined}),item("other","三角",0,{location:"このiPad内"})];
  const hits = new Map(["body-old","body-named","body-new"].map(id=>[id,excerpt]));
  const found = (query:string,sortKey:"updatedAt"|"name" = "updatedAt") => libraryItems(items,query,sortKey,hits).matches.map(({id,excerpt})=>[id,excerpt]);
  expect(found("三角")).toEqual([["folder",undefined],["named",undefined],["other",undefined],["new",excerpt],["old",excerpt]]);
  expect(found("三角","name").map(([id])=>id)).toEqual(["folder","other","named","old","new"]);
  // フォルダの名前も、その中のノートの名前と同じに探す。
  expect(found("数学 三角").map(([id])=>id)).toEqual(["folder","named","new","old"]);
});
