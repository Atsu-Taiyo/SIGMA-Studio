import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { SigmaDocument } from "../../../../desktop/src/features/document";
import { SigmaDocEditor } from "../../../../../packages/editor/src/SigmaDocEditor";
import "../../../../../packages/editor/src/styles.css";

/** The page of the tests hands over the material (`openMaterial`). */
function Editor({ first }: { first: SigmaDocument }) {
  const [doc, setDoc] = useState(first);
  return <SigmaDocEditor document={doc} onChange={setDoc} locale="ja"/>;
}
Object.assign(window, { openMaterial: (first: SigmaDocument) => createRoot(document.getElementById("root")!).render(<Editor first={first}/>) });
