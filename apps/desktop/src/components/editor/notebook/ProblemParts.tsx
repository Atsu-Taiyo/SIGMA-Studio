import { SwitchField } from "@/components/ui/settings";
import { PROBLEM_DISPLAY_PARTS, type ProblemDisplayPart } from "@/features/rendering/core";
import { useT } from "@/lib/i18n/react";
import type { ShownParts } from "./shown-parts";

const NAMES = { problem: "appMenu.settings.displayProblem", solution: "appMenu.settings.displaySolution", hints: "appMenu.settings.displayHints" } as const;

/** One switch for each part which the problems of the note have. The last one which is on stays on: without it the problems would be gone. */
export function ProblemParts({ parts, filter, toggle }: Pick<ShownParts, "filter" | "toggle"> & { parts: ReadonlySet<ProblemDisplayPart> }) {
  const t = useT("chrome");
  const there = PROBLEM_DISPLAY_PARTS.filter(part => parts.has(part)), shown = there.filter(part => filter[part]);
  return <>{there.map(part => <SwitchField key={part} label={t(NAMES[part])} checked={filter[part]}
    disabled={shown.length === 1 && shown[0] === part} onCheckedChange={() => toggle(part)}/>)}</>;
}
