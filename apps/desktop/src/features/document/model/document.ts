import type { SigmaBlock } from "./blocks";
import type { SigmaCommentThread } from "./comments";
import type { SigmaMetadata } from "./metadata";
import type { SigmaInk } from "./ink";
import type { PageLayout } from "./page-layout";

export type SigmaDocVersion = "2.0" | "2.1" | "2.2";
export type OutputProfileName = "student" | "teacher" | "answerBook";

export interface SigmaDocument {
  version: SigmaDocVersion;
  docId: string;
  metadata: SigmaMetadata;
  content: SigmaBlock[];
  outputProfiles: Record<OutputProfileName, OutputProfile>;
  comments?: SigmaCommentThread[];
  pageLayout?: PageLayout;
  /** 手書き (2.1)。重なりの順とグループは本文の図形の並びの `inkLayer` が持つ。 */
  ink?: SigmaInk;
  updatedAt?: string;
}

export interface OutputProfile {
  showSolutions?: boolean;
  showHints?: boolean;
  includeAnswers?: boolean;
  onlySolutions?: boolean;
  includeComments?: boolean;
}
