import { createCurrentLocaleTranslator } from "@/lib/i18n";
import type { OverlayAsset, OverlayPoint, OverlayShape } from "@/features/document";
import { TEXT_INSET_PX } from "@/lib/notebook";
import { createInkStroke } from "@/lib/notebook-ink";
import { getTextShapeLineHeightPx } from "@/features/drawing/text-shape-font";
import { createId } from "@/lib/id";
import { bytesToBase64 } from "@/lib/powerpoint-import/xml-source";
import { Message, strokeGeometry, unpack } from "./binary";

const t=createCurrentLocaleTranslator("editor");

export interface Sheet {
  id: string;
  block: string;
  top: number;
  scale: number;
  x: number;
  y: number;
  assets: Record<string,OverlayAsset>;
  shapes: OverlayShape[];
  rtf?: (data:Uint8Array)=>Promise<string>;
  render?: (data:Uint8Array,page:number)=>Promise<{src:string}>;
  legacyText: string[];
  attachment(id:string): Promise<Uint8Array|undefined>;
}

function box(rect?: Message) {
  const p=rect?.child(1), size=rect?.child(2);
  return {
    x:p?.float(1) ?? rect?.float(1) ?? 0, y:p?.float(2) ?? rect?.float(2) ?? 0,
    w:size?.float(1) ?? rect?.float(3) ?? 0,h:size?.float(2) ?? rect?.float(4) ?? 0,
  };
}

function outline(figure: Message) {
  const points: OverlayPoint[] = [];
  const poly = figure.child(1) ?? figure.child(2);
  if (poly) {
    for (const fields of poly.fields.values()) for(const raw of fields) {
      if (typeof raw==="number") continue;
      const p = new Message(raw);
      points.push({x:p.float(1),y:p.float(2)});
    }
  } else {
    const ellipse = figure.child(4);
    const {x,y,w,h} = box(ellipse ?? figure.child(3));
    if (!(w>0 && h>0)) throw new Error(t("notebook.dimensions"));
    if (ellipse) {
      const angle = ellipse.float(3), cos=Math.cos(angle), sin=Math.sin(angle);
      for(let i=0;i<=64;i++) {
        const a=Math.PI*i/32, dx=w*Math.cos(a),dy=h*Math.sin(a);
        points.push({x:x+dx*cos-dy*sin,y:y+dx*sin+dy*cos});
      }
    } else for (const [dx,dy] of [[-1,-1],[1,-1],[1,1],[-1,1],[-1,-1]]) {
      points.push({x:x+w*dx/2,y:y+h*dy/2});
    }
  }
  if (points.length<2) throw new Error(t("notebook.unknownFigure"));
  return {width:figure.float(15,2),points};
}

function stroke(sheet:Sheet, value: Message, equation=false) {
  const blob = value.blob(equation ? 1 : 2);
  const rgba = value.child(equation ? 2 : 4);
  const color = rgba ? "#"+[1,2,3].map(i=>Math.round(Math.min(1,Math.max(0,rgba.float(i)))*255)
    .toString(16).padStart(2,"0")).join("") : "#1e263b";
  const translation = value.blob(100) ? undefined : value.child(6);
  const x = translation?.float(1) ?? 0, y = translation?.float(2) ?? 0;
  let geometry;
  try { geometry = blob && strokeGeometry(blob); } catch { /* Goodnotes stores fitted geometry separately. */ }
  if (!geometry && value.blob(9)) geometry = outline(value.child(9)!);
  if (!geometry) throw new Error(t("notebook.unknownStroke"));
  const brush = value.child(20)?.blob(2) ? "tape" : value.num(5)===1 || rgba?.float(4,1)===.5 ?
    "highlighter" : value.num(3)===5 ? "fountain" : value.num(3)===1 ? "pencil" : "pen";
  const points = geometry.points.map(p=>({
    x:sheet.x+(x+p.x)*sheet.scale,
    y:sheet.top+sheet.y+(y+p.y)*sheet.scale,
  }));
  const width = Math.max(.2,Math.min(256,geometry.width*sheet.scale));
  const shape = createInkStroke(points,brush,color,width,
    {type:"sheet",sectionId:sheet.id,leaf:0,dx:points[0].x,dy:points[0].y-sheet.top});
  if (brush!=="tape") shape.props.strokeOpacity = Math.max(.01, Math.min(1,rgba?.float(4,1) ?? 1));
  sheet.shapes.push(shape);
}

/** The place on the paper, held by the first paragraph. That one starts a little inside the paper, and strokes do not. */
function anchor(sheet:Sheet, x:number, y:number) {
  return {x,y:sheet.top+y,anchor:{type:"block" as const,blockId:sheet.block,
    dy:y-(sheet.top ? 0 : TEXT_INSET_PX),dx:x-TEXT_INSET_PX,reserveSpace:false}};
}

/** Text as a box of the note, without its formatting: a paragraph for each line. `x`, `y` are from the top of the sheet. */
export function textBox(sheet:Sheet, text:string, x:number, y:number, w:number, h:number): OverlayShape {
  const blocks=text.split(/\r\n?|\n/).map(line=>({type:"paragraph" as const,id:createId("p"),children:line ? [{type:"text" as const,text:line}] : []}));
  return {type:"text",id:createId("overlay_shape"),...anchor(sheet,x,y),rotation:0,props:{w,h,blocks,color:"black",size:"m"}};
}

/**
 * Text that has no place on the page it can be read from: boxes from the top left of the page (`left`, `top`,
 * from the top of the sheet), one under another, `width` wide, clear of the boxes which are there.
 */
export function stackTexts(sheet:Sheet, texts:readonly string[], left:number, top:number, width:number) {
  const line=getTextShapeLineHeightPx("m"), gap=8;
  const boxes=sheet.shapes.flatMap(s=>s.type==="text" && s.anchor?.type==="block" && s.anchor.blockId===sheet.block ? [{x:s.x,y:s.y-sheet.top,w:s.props.w,h:s.props.h}] : []);
  let y=top;
  for (const text of texts) {
    // Its height is measured again where it is drawn. Until then the lines it breaks into are counted.
    const lines=text.split(/\r\n?|\n/).reduce((sum,part)=>sum+Math.max(1,Math.ceil(part.length*line*.6/Math.max(line,width))),0);
    const h=lines*line;
    for (let moved=true; moved;) {
      moved=false;
      for (const b of boxes) if (left<b.x+b.w+gap && b.x<left+width+gap && y<b.y+b.h+gap && b.y<y+h+gap) { y=b.y+b.h+gap; moved=true; }
    }
    sheet.shapes.push(textBox(sheet,text,left,y,width,h));
    boxes.push({x:left,y,w:width,h});
    y+=h+gap;
  }
}

export function image(sheet:Sheet, src:string, name:string, x:number, y:number, w:number, h:number, locked=false) {
  if (!(w>0 && h>0 && w<100_000 && h<100_000)) throw new Error(t("notebook.imageSize"));
  const assetId = createId("asset");
  const mimeType=src.slice(5,src.indexOf(";"));
  sheet.assets[assetId]={id:assetId,type:"image",props:{src,name,w,h,mimeType,isAnimated:false,fileSize:Math.floor(src.length*.75)}};
  sheet.shapes.push({type:"image",id:createId("overlay_shape"),...anchor(sheet,x,y),
    stackLayer:locked?"background":"foreground",locked,props:{w,h,assetId}});
}

export async function element(sheet:Sheet,tag:number,value:Message) {
  if (tag===7) { stroke(sheet,value); return; }
  if (tag===11 && value.blob(11)) {
    for(const equation of value.all(11)) stroke(sheet,new Message(equation),true);
    return;
  }
  const bounds = box(value.child(tag===21 ? 20 : 2));
  const x = sheet.x+bounds.x*sheet.scale, y=sheet.y+bounds.y*sheet.scale;
  const w = bounds.w*sheet.scale, h=bounds.h*sheet.scale;
  if (tag===12 && sheet.rtf && value.blob(3)) {
    const text = (await sheet.rtf(value.blob(3)!)).trim();
    if (!text) return;
    // A box where it was, as wide as it was. Text without a place it can be read from is put on the page later.
    if (w>=1 && h>=1 && w<100_000 && h<100_000) sheet.shapes.push(textBox(sheet,text,x,y,w,h));
    else sheet.legacyText.push(text);
    return;
  }
  if (tag===9 && value.blob(7) && w>0 && h>0) {
    const rgba=value.child(7)!;
    const color="#"+[1,2,3].map(i=>Math.round(Math.min(1,Math.max(0,rgba.float(i)))*255)
      .toString(16).padStart(2,"0")).join("");
    const fillOpacity=Math.max(0,Math.min(1,rgba.float(4,1)));
    const frame = value.child(4);
    const poly = frame?.child(1)?.all(1).map(b=>new Message(b));
    const id=createId("overlay_shape");
    if (poly && poly.length>=3) {
      const points=poly.map(p=>({x:sheet.x+p.float(1)*sheet.scale-x,y:sheet.y+p.float(2)*sheet.scale-y}));
      sheet.shapes.push({id,type:"line",...anchor(sheet,x,y),props:{
        kind:"polyline",points,closed:true,fill:"solid",fillColor:color,fillOpacity,color,dash:"solid",size:"s"}});
    } else {
      const type = value.child(3)?.child(1)?.num(1);
      const geo=frame?.blob(4) || type===67 || type===73 ? "ellipse" : "rectangle";
      sheet.shapes.push({id,type:"geo",...anchor(sheet,x,y),props:{
        geo,w,h,fill:"solid",fillColor:color,fillOpacity,color,labelColor:color,dash:"solid",size:"s"}});
    }
    return;
  }
  if (tag===1 || tag===9) {
    const id = value.string(tag===1 ? 4 : 5);
    const raw = await sheet.attachment(id);
    if (raw?.[0]===37 && sheet.render) {
      const pdf=await sheet.render(raw,1);
      image(sheet,pdf.src,id,x,y,w,h);
      return;
    }
    if (raw && (raw[0]===137 || raw[0]===255)) {
      image(sheet,"data:image/"+(raw[0]===137?"png":"jpeg")+";base64,"+bytesToBase64(raw),id,x,y,w,h);
      return;
    }
  }
  if (tag===21) {
    const data = value.child(32)?.child(1)?.blob(2);
    if (data) {
      const text = new Message(unpack(data)).all(1).flatMap(b=>new Message(b).all(1)
        .map(s=>new TextDecoder().decode(s))).join("");
      if (text.trim()) {
        const fontSize = Math.min(200,Math.max(5,(value.child(5)?.child(1)?.float(40,20) ?? 20)*sheet.scale*.75));
        sheet.shapes.push({type:"text",id:createId("overlay_shape"),...anchor(sheet,x,y),
          props:{size:"m",fontSize,w:Math.max(w,100),h:Math.max(h,20),color:"#202532",
            blocks:[{type:"paragraph",id:createId("p"),children:[{type:"text",text}]}]}});
        return;
      }
    }
  }
  throw new Error(t("notebook.unknownElement"));
}
