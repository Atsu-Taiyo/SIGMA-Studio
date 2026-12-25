import {
  DEFAULT_BODY_FONT_FAMILY, TEX_BODY_FONT_FAMILY, getPageMetrics, mmToPx, normalizePageLayout,
  type PageLayout, type ProblemNode, type SigmaDocument,
} from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { createId } from "@/lib/id";
import { AgentCliError } from "./agent-client";

const usage = "例: local create a.sigma --paper-size B5 --template classroom-thirds / local create exam.sigma --template todai。用紙は A3 / A4 / A5 / B4 / B5 または幅x高さ（mm、例: 182x257）。";

export type BuiltinClassroomTemplateId = "classroom-thirds" | "classroom-columns";

export function isBuiltinClassroomTemplate(value: string): value is BuiltinClassroomTemplateId {
  return value === "classroom-thirds" || value === "classroom-columns";
}

function paperLayout(size: string, landscape: boolean): PageLayout {
  const orientation = landscape ? "landscape" : "portrait";
  const name = size.toUpperCase();
  if (name === "A3" || name === "A4" || name === "B4" || name === "B5") {
    return normalizePageLayout({ preset: name, orientation });
  }
  // A5 is a CLI alias. Older SigmaDoc readers already understand custom paper.
  const dimensions = name === "A5" ? (landscape ? "210x148" : "148x210") : size;
  const match = /^(\d+(?:\.\d+)?)[xX×](\d+(?:\.\d+)?)$/.exec(dimensions);
  const widthMm = Number(match?.[1]);
  const heightMm = Number(match?.[2]);
  if (![widthMm, heightMm].every(mm => mm >= 70 && mm <= 1000)) {
    throw new AgentCliError("INVALID_INPUT", "--paper-size は規格名または各辺 70～1000 mm の寸法で指定してください。", usage);
  }
  return normalizePageLayout({
    preset: "custom", orientation: widthMm > heightMm ? "landscape" : "portrait", pageSize: { widthMm, heightMm },
  });
}

const stages = [
  ["見通し", "求めるものと、使えそうな条件を書き出そう。"],
  ["解答", "途中の式と、そう考えた理由を残そう。"],
  ["検算", "求めた答えが、もとの条件を満たすか確かめよう。"],
] as const;

function classroomProblems(layout: PageLayout, columns: boolean): ProblemNode[] {
  // Reserve a one-line label in each third and two 4 mm gutters. Round down:
  // the page canvas (not the template) still determines all actual page breaks.
  const labelMm = 10;
  const gutterMm = 4;
  const bodyMm = getPageMetrics(layout).content.heightMm;
  const roundingReserveMm = 1;
  const promptMm = Math.floor((bodyMm - 2 * gutterMm - roundingReserveMm - 3 * labelMm) * 10 / 3) / 10;
  return stages.map(([label, prompt], index) => {
    const lead = { minHeightMm: labelMm, marginTopPx: 0, marginBottomPx: 0, paddingPx: { top: 0, right: 0, bottom: 0, left: 0 } };
    const problem: ProblemNode = {
      type: "problem", id: createId("problem"), tags: [], hints: [], solution: [],
      fontFamily: TEX_BODY_FONT_FAMILY,
      lead: [{ type: "paragraph", id: createId("p"), children: [
        { type: "text", text: label, marks: ["bold"], fontFamily: DEFAULT_BODY_FONT_FAMILY },
      ] }],
      prompt: [{ type: "paragraph", id: createId("p"), children: [{ type: "text", text: prompt }] }],
      numbering: {
        enabled: true, fontFamily: DEFAULT_BODY_FONT_FAMILY, fontWeight: 600, widthPx: 20, heightPx: 20,
        borderWidthPx: 1, borderRadiusPx: 0, offsetYPx: 4,
      },
    };
    if (columns) {
      problem.areaLayout = { lead };
      if (index > 0) problem.pagination = { break: true };
    } else {
      problem.frame = { enabled: true, borderWidthPx: 1, borderRadiusPx: 0 };
      problem.areaLayout = {
        lead,
        prompt: {
          minHeightMm: promptMm, marginTopPx: 0, marginBottomPx: index === stages.length - 1 ? 0 : mmToPx(gutterMm),
          paddingPx: { top: 12, right: 12, bottom: 12, left: 12 },
        },
      };
    }
    return problem;
  });
}

export function createBuiltinClassroomDocument(
  title: string,
  size: string | undefined,
  template: BuiltinClassroomTemplateId,
): SigmaDocument {
  const blank = createBlankDocument(title);
  const columns = template === "classroom-columns";
  const layout = paperLayout(size ?? (columns ? "B4" : "A4"), columns);
  const { widthMm, heightMm } = layout.pageSize;
  const [short, long] = columns ? [heightMm, widthMm] : [widthMm, heightMm];
  if (short < 100 || long < 148 || short >= long) {
    throw new AgentCliError("INVALID_INPUT", columns
      ? "classroom-columns には横向きの用紙（幅148 mm以上、高さ100 mm以上）が必要です。"
      : "classroom-thirds には縦向きの用紙（幅100 mm以上、高さ148 mm以上）が必要です。", usage);
  }
  if (columns) {
    layout.flow = {
      ...layout.flow, columnCount: 3, columnRule: { style: "solid", widthPx: 0.75, color: "#666666" },
    };
  }
  return { ...blank, pageLayout: layout, content: classroomProblems(layout, columns) };
}

export function createLocalDocument(title: string, size?: string, template?: string): SigmaDocument {
  if (template !== undefined) {
    if (!isBuiltinClassroomTemplate(template)) {
      throw new AgentCliError("INVALID_INPUT", "--template は classroom-thirds（上中下）・classroom-columns（左右3段）、または `template list` に並ぶ公式・ユーザーテンプレートの ID／キー／名前です。", usage);
    }
    return createBuiltinClassroomDocument(title, size, template);
  }
  const blank = createBlankDocument(title);
  if (size === undefined) return blank;
  return { ...blank, pageLayout: paperLayout(size, false) };
}
