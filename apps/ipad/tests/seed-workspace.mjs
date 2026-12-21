import fs from 'node:fs';
import path from 'node:path';
// Only use the application container of the dedicated simulator.
import { execFileSync } from "node:child_process";
const container=execFileSync("xcrun",["simctl","get_app_container",process.argv[2],"com.chocoschools.sigma.note","data"],{encoding:"utf8"}).trim();
const base=path.join(container,"Documents","Workspace QA");
fs.mkdirSync(base,{recursive:true});
const source=fs.readFileSync(new URL("../NotebookUITests/NotebookUITests.swift", import.meta.url),"utf8");
const sample=source.split("\n").find(row=>row.trimStart().startsWith('{"version":'));
if(!sample) throw Error("Missing fixture");
const files=[
  ["数学 Ⅲ　積分法"],
  ["数列の極限","単調性と有界性を利用して極限値を調べよう。"],
  ["ベクトルと平面図形","２つのベクトルが垂直である条件","x_1 x_2+y_1 y_2=0"],
  ["力学　運動量の保存","外力の和がゼロなら、系の運動量は一定に保たれる。"],
  ["英語長文　環境とエネルギー","What are the advantages of using renewable energy?"],
  ["有機化学の構造決定","分子式を手がかりに、可能な構造式を列挙する。"],
  ["確率分布と統計的推測","確率変数の期待値と分散を確認しよう。"],
  ["模試の振り返り","誤答した問題と、解き直す日を記録する。"],
  ["数学演習/定積分の計算","対称な区間では偶関数と奇関数の性質に注目する。"],
  ["物理/電磁気","電場の向きと大きさを図に表そう。"],
  ["英語/英作文の練習","Describe a memorable journey in your own words."]];
let i=0;
for(const [name,body,eq] of files){
 const dest=path.join(base,name+".sigma");
 const doc=JSON.parse(sample);
 if (!body) {
   const now=Date.now();
   doc.comments=[
     { blockId:"p_6", authorId:"author_mori", authorName:"森 かおり", minutes:32,
       body:[{type:"text",text:"@田中",mentionUserId:"author_tanaka"},
         {type:"text",text:" 交点から積分区間を決める手順も書き加えませんか？"}] },
     { blockId:"p_7", authorId:"author_tanaka", authorName:"田中", minutes:13,
       body:[{type:"text",text:"グラフの上下関係を確認してから面積を求めてみよう。"}] }
   ].map(({blockId,authorId,authorName,minutes,body},index)=>{
     const createdAt=new Date(now-minutes*60000).toISOString();
     return {id:"comment_fixture_"+index,createdAt,anchor:{type:"block",blockId},
        messages:[{id:"message_fixture_"+index,createdAt,authorId,authorName,body}]};
   });
 }
 if (body) {
   doc.docId="doc_sample_qa_"+i;
   doc.metadata.title=path.basename(name);
   doc.content=[doc.content[1],doc.content[2]];
   doc.content[0].children[0].text=doc.metadata.title;
   doc.content[1].children=[{type:"text",text:body}];
   if(eq)doc.content[1].children.push({type:"mathInline",id:"m_inline_1",tex:eq,display:"inline",fontSize:16});
 }
 fs.mkdirSync(path.dirname(dest),{recursive:true});
 if(fs.existsSync(dest) && JSON.parse(fs.readFileSync(dest,"utf8")).docId!==doc.docId) throw Error("Unexpected document: "+dest);
 fs.writeFileSync(dest, JSON.stringify(doc));
 const date=new Date(Date.now()-1000*(169+8642*i*i));fs.utimesSync(dest,date,date);i++;
}
