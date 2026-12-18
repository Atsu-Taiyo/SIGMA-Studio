import { aiScenes } from "./ai";
import { chemistryScenes } from "./chemistry";
import { editorScenes } from "./editor";
import { figureScenes } from "./figures";
import { layoutScenes } from "./layout";
import { problemScenes } from "./problems";
import { reviewScenes } from "./review";
import { shapeScenes } from "./shapes";
import { sharingScenes } from "./sharing";
import type { Scenes } from "./types";
import { workspaceScenes } from "./workspace";

export const SCENES: Scenes = {
  ...workspaceScenes,
  ...editorScenes,
  ...problemScenes,
  ...layoutScenes,
  ...shapeScenes,
  ...figureScenes,
  ...chemistryScenes,
  ...reviewScenes,
  ...sharingScenes,
  ...aiScenes,
};
