import { normalizePageLayout, type PageLayout, type SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { AgentCliError } from "./agent-client";

const usage = "例: local create a.sigma --paper-size B5 / local create exam.sigma --template todai。用紙は A3 / A4 / A5 / B4 / B5 または幅x高さ（mm、例: 182x257）。";

function paperLayout(size: string): PageLayout {
  const name = size.toUpperCase();
  if (name === "A3" || name === "A4" || name === "B4" || name === "B5") {
    return normalizePageLayout({ preset: name, orientation: "portrait" });
  }
  // A5 is a CLI alias. Older SigmaDoc readers already understand custom paper.
  const dimensions = name === "A5" ? "148x210" : size;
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

export function createLocalDocument(title: string, size?: string): SigmaDocument {
  const blank = createBlankDocument(title);
  if (size === undefined) return blank;
  return { ...blank, pageLayout: paperLayout(size) };
}
