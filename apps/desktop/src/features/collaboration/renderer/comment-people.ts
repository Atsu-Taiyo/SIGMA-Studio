import type { CommentMentionCandidate } from "@/components/editor/comment-mentions";
import type { CollaborationBridge } from "../model/bridge";
import { collaborationAvatarSource, collaborationProfileFromRecord } from "../model/profile-avatar";

/** コメントに出てくる人の名前とアイコン。本人が決めたもの (共有サーバーに保存) → Google のもの。見えない人は返らない。 */
export async function commentPeople(bridge: Pick<CollaborationBridge, "profiles">, userIds: string[]): Promise<CommentMentionCandidate[]> {
  if (!bridge.profiles || userIds.length === 0) return [];
  return (await bridge.profiles(userIds)).flatMap((record) => {
    const profile = collaborationProfileFromRecord(record);
    return profile.displayName
      ? [{ userId: record.userId, name: profile.displayName, avatarUrl: collaborationAvatarSource(profile) }]
      : [];
  });
}

/** 宛先にできる人: 教材を共有している、自分以外の人。名前が分からなければメールで出す。 */
export async function commentMembers(
  bridge: Pick<CollaborationBridge, "members" | "profiles">,
  fileId: string,
  actorId: string,
): Promise<CommentMentionCandidate[]> {
  const members = (await bridge.members(fileId)).filter((member) => member.user_id !== actorId);
  const people = new Map((await commentPeople(bridge, members.map((member) => member.user_id)).catch(() => []))
    .map((person) => [person.userId, person]));
  return members.map((member) => {
    const person = people.get(member.user_id);
    return {
      userId: member.user_id,
      name: person?.name || member.email || member.user_id,
      email: member.email || undefined,
      ...(person?.avatarUrl ? { avatarUrl: person.avatarUrl } : {}),
    };
  });
}
