import { describe, expect, it } from "vitest";
import type { InlineNode, MathInlineNode, ParagraphNode, SigmaBlock, TextInlineNode } from "@/features/document";
import { mathLineFonts } from "./math-line-fonts";

const t = (text: string, extra: Partial<TextInlineNode> = {}): TextInlineNode => ({type: "text", text, ...extra});
const m = (id: string, extra: Partial<MathInlineNode> = {}): MathInlineNode => ({
  type: "mathInline", id, display: "inline", tex: "x+\\mathrm{A}+\\text{sample}", ...extra,
});
const p = (id: string, ...children: InlineNode[]): ParagraphNode => ({type: "paragraph", id, children});
const style = {fontFamily: "monospace", fontSize: 24};

describe("implicit fonts on math-only lines", () => {
  it("skips blank/whitespace lines, preserves TeX and IDs, and does not remember older styles past an unstyled label", () => {
    const blocks = [p("label", t("(1)",style)), p("blank"), p("space", t("　\t",{fontSize:40})),
      p("line", m("implicit")), p("again", m("a",{fontSize:14}),m("b",{fontFamily:"serif"}),m("c",style)),
      p("next",t("(2)")),p("last",m("ordinary"))];
    const bytes = JSON.stringify(blocks);
    expect(Object.fromEntries(mathLineFonts(blocks))).toEqual({implicit:style,a:{fontFamily:"monospace"},b:{fontSize:24}});
    expect(JSON.stringify(blocks)).toBe(bytes);
  });
  it("reads the nearest visible text run rather than trailing spaces/math; hard breaks work within one paragraph", () => {
    const blocks = [p("multi",t("Earlier",{fontSize:10}),m("in-mixed-line"),t("selected face",style),
      t(" ",{fontSize:50}),m("tail",{fontSize:35}),t("\n  \n"),m("first"),t("\n"),m("second"),t("\nreset"),m("mixed"))];
    expect(Object.fromEntries(mathLineFonts(blocks))).toEqual({first:style,second:style});
  });
  it("starts fresh for each list item, nested list, problem area, new problem and independent column", () => {
    const fixture: SigmaBlock[] = [
      {type:"problem",id:"q1",tags:[],lead:[p("l",t("lead",style))],prompt:[
        p("pr",m("no-lead")),{type:"list",id:"parts",listType:"ordered",markerStyle:"paren",items:[
          {type:"listItem",id:"one",children:[t("first part",style)],continuations:[p("w",t(" ")),p("r",m("same-item"))],
            nested:[{type:"list",id:"sub",listType:"bullet",items:[{type:"listItem",id:"n",children:[m("nested")]}]}]},
          {type:"listItem",id:"two",children:[m("new-item")]},
        ]},p("end",t("end",style))],hints:[p("h",m("no-prompt"))],solution:[p("s",m("no-hint"))]},
      {type:"problem",id:"q2",tags:[],lead:[],prompt:[p("q2p",m("no-previous-question"))],hints:[],solution:[]},
      {type:"layoutSection",id:"cols",layout:{columnCount:2,columnStartIds:["left","right"]},
        children:[p("left",t("left",style)),p("left-e",m("same-column")),p("right",m("other-column"))]},
      p("outside",m("after-layout")),
    ];
    expect(Object.fromEntries(mathLineFonts(fixture))).toEqual({"same-item":style,"same-column":style});
  });
  it("takes effective text family from its own problem or box, including a preset, only after a text-bearing line", () => {
    const blocks: SigmaBlock[] = [{type:"problem",id:"q",tags:[],fontFamily:"monospace",lead:[],hints:[],solution:[],prompt:[
      p("before",m("no-source")),p("p",t("(1)")),p("eq",m("in-problem")),
      {type:"boxBlock",id:"box",styleId:"preset",blocks:[
        p("b",t("box label")),p("eq-b",m("in-box")),p("explicit",t("new type",{fontFamily:"sans-serif"})),p("last",m("run-face")),
      ]},p("outside",m("no-box-font")),
    ]}];
    expect(Object.fromEntries(mathLineFonts(blocks, () => "serif"))).toEqual({
      "in-problem":{fontFamily:"monospace"}, "in-box":{fontFamily:"serif"}, "run-face":{fontFamily:"sans-serif"},
    });
  });
  it("never borrows from a box title, another box, heading, code section, or across explicit page/column breaks", () => {
    const blocks: SigmaBlock[]=[p("label",t("label",style)),
      {type:"boxBlock",styleId:"fancybox",id:"box",title:[t("title",style)],blocks:[p("1",m("start")),p("2",t("body",style)),p("3",m("inside"))]},
      p("4",m("after-box")),p("5",t("label",style)),{...p("6",m("page")),pagination:{break:true}},
      {...p("headline",t("Heading",style)),type:"heading",level:1},p("7",m("after-heading")),
      {type:"codeBlock",id:"code",children:[t("code",style)]},p("8",m("after-code"))];
    expect(Object.fromEntries(mathLineFonts(blocks))).toEqual({inside:style});
  });
});
