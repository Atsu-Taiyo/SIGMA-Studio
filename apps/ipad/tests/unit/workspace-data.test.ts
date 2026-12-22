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
