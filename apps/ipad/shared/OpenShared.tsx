import { lazy, Suspense, useMemo, useState, useSyncExternalStore } from "react";
import type { CollaborationProfile } from "@/features/collaboration/model/bridge";
import { collaborationAvatarSource } from "@/features/collaboration/model/profile-avatar";
import { useFormulaReader } from "../ai/useFormulaReader";
import { useGrader } from "../ai/useGrader";
import type { FoundIn } from "../body-search";
import { materials } from "../materials";
import { NoteMark } from "../NoteMark";
import { ScreenGuard } from "../ScreenGuard";
import { imports } from "../imports";
import { exportPdf } from "../pdf-output";
import { handwritingReader } from "../read-handwriting";
import { exportTex } from "../tex-output";
import type { SharedMaterial } from "./material";
import { copyText } from "./native";

const EditorShell = lazy(async () => ({ default: (await import("@/components/editor/EditorShell")).EditorShell }));

/**
 * One shared material which is open in a tab. Only the one in front is shown and takes input; the one behind keeps
 * its place, zoom and history of changes, as a note behind does.
 */
export function OpenShared({ material, front, covered, found, user, share }: { material: SharedMaterial; front: boolean; covered: boolean; found?: FoundIn;
  user: CollaborationProfile; share(name: string): void }) {
  const { info, renderer, session, waiting } = useSyncExternalStore(material.subscribe, () => material.view);
  const file = info.binding.localFileId;
  const host = useMemo(() => ({
    get: (id: string) => id === file ? session : undefined,
    isReadOnly: (id: string) => id !== file,
  }), [file, session]);
  const document = useMemo(() => session.project(), [session]);
  // Of a shared material nothing which is read is kept on the iPad.
  const [reader] = useState(() => handwritingReader());
  const { formulas, dialog } = useFormulaReader(), { grader, panel } = useGrader(front && !covered);
  return <div inert={covered || !front} hidden={!front} className="tablet-editor" data-shared-actor={user.actorId} data-shared-screen={material.id}>
    <ScreenGuard key={material.id} library><Suspense>
      <EditorShell sessionHost={host} loadCommentMentionCandidates={material.members} loadCommentPeople={material.people}
        commentIdentity={{ userId: user.actorId, name: user.displayName || user.email || user.actorId, avatarUrl: collaborationAvatarSource(user) }}
        embeddedHost={{ notebook: true, mark: <NoteMark size={32}/>, document, inkSession: material.strokes, waiting,
          background: !front, found: front && !covered && found?.docId === document.docId ? found : undefined, handwriting: reader, formulas, grader, share, onChange: () => {}, onSave: () => renderer.flush(), copyText, exportPdf, exportTex, imports, materials: materials() }}/>
    </Suspense></ScreenGuard>
    {dialog}
    {panel}
  </div>;
}
