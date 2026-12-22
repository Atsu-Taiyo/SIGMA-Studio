import { lazy, Suspense, useMemo } from "react";
import type { CommentMentionCandidate } from "@/components/editor/comment-mentions";
import type { CollaborationProfile } from "@/features/collaboration/model/bridge";
import { NoteMark } from "../NoteMark";
import type { OpenedShared } from "./useShared";

const EditorShell = lazy(async () => ({ default: (await import("@/components/editor/EditorShell")).EditorShell }));

/**
 * One shared material which is open in a tab. Only the one in front is shown and takes input; the one behind keeps
 * its place, zoom and history of changes, as a note behind does.
 */
export function OpenShared({ material, front, covered, user, mentions }: { material: OpenedShared; front: boolean; covered: boolean;
  user: CollaborationProfile; mentions(): Promise<CommentMentionCandidate[]> }) {
  const file = material.info.binding.localFileId;
  const host = useMemo(() => ({
    get: (id: string) => id === file ? material.session : undefined,
    isReadOnly: (id: string) => id !== file,
  }), [file, material.session]);
  const document = useMemo(() => material.renderer.project(), [material.renderer]);
  return <div inert={covered || !front} hidden={!front} className="tablet-editor" data-shared-actor={user.actorId}
    data-shared-screen={material.info.binding.sharedDocumentId}>
    <Suspense fallback={<div className="tablet-empty" role="status">ノートを開いています</div>}>
      <EditorShell key={material.info.binding.sharedDocumentId} sessionHost={host} loadCommentMentionCandidates={mentions}
        commentIdentity={{ userId: user.actorId, name: user.displayName || user.email || user.actorId }}
        embeddedHost={{ notebook: true, mark: <NoteMark size={32}/>, document, name: material.name, background: !front,
          onChange: () => {}, onSave: () => material.renderer.flush() }}/>
    </Suspense>
  </div>;
}
