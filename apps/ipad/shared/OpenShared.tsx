import { lazy, Suspense, useMemo, useSyncExternalStore } from "react";
import type { CommentMentionCandidate } from "@/components/editor/comment-mentions";
import type { CollaborationProfile } from "@/features/collaboration/model/bridge";
import { materials } from "../materials";
import { NoteMark } from "../NoteMark";
import type { SharedMaterial } from "./material";
import { copyText } from "./native";

const EditorShell = lazy(async () => ({ default: (await import("@/components/editor/EditorShell")).EditorShell }));

/**
 * One shared material which is open in a tab. Only the one in front is shown and takes input; the one behind keeps
 * its place, zoom and history of changes, as a note behind does.
 */
export function OpenShared({ material, front, covered, user, mentions, share }: { material: SharedMaterial; front: boolean; covered: boolean;
  user: CollaborationProfile; mentions(): Promise<CommentMentionCandidate[]>; share(name: string): void }) {
  const { info, renderer, session, waiting } = useSyncExternalStore(material.subscribe, () => material.view);
  const file = info.binding.localFileId;
  const host = useMemo(() => ({
    get: (id: string) => id === file ? session : undefined,
    isReadOnly: (id: string) => id !== file,
  }), [file, session]);
  const document = useMemo(() => session.project(), [session]);
  return <div inert={covered || !front} hidden={!front} className="tablet-editor" data-shared-actor={user.actorId} data-shared-screen={material.id}>
    <Suspense fallback={<div className="tablet-empty" role="status">ノートを開いています</div>}>
      <EditorShell key={material.id} sessionHost={host} loadCommentMentionCandidates={mentions}
        commentIdentity={{ userId: user.actorId, name: user.displayName || user.email || user.actorId }}
        embeddedHost={{ notebook: true, mark: <NoteMark size={32}/>, document, inkSession: material.strokes, waiting,
          background: !front, share, onChange: () => {}, onSave: () => renderer.flush(), copyText, materials: materials() }}/>
    </Suspense>
  </div>;
}
