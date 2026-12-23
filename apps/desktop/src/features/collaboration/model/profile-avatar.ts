import type { CollaborationProfile, CollaborationProfileRecord } from "./bridge";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LOOKUP_IDS = 200;

/** 共有サーバーの `/profiles/lookup` に 1 回で尋ねる ID。アカウントの ID でないもの (古いコメントなど) は尋ねない。 */
export function profileLookupIds(userIds: readonly string[]): string[] {
  return [...new Set(userIds.filter((id) => UUID.test(id)).map((id) => id.toLowerCase()))].slice(0, MAX_LOOKUP_IDS);
}

/**
 * アカウントのアイコンを描く画像の URL。本人が決めたアイコンがあればそれ (共有サーバーから、版ごとに
 * 別の URL)、なければ Google のアイコン。どちらも main が取りに行く (画面は CSP で外へ出られない)。
 */
export function collaborationAvatarSource(profile: Pick<CollaborationProfile, "actorId" | "avatarUrl" | "avatarVersion">): string | undefined {
  if (profile.avatarVersion && profile.avatarVersion > 0) {
    return `sigma-collaboration-profile://avatar?user=${encodeURIComponent(profile.actorId)}&v=${profile.avatarVersion}`;
  }
  return profile.avatarUrl
    ? `sigma-collaboration-profile://avatar?url=${encodeURIComponent(profile.avatarUrl)}`
    : undefined;
}

/** 共有サーバーの 1 人ぶんを、画面で使うプロフィールの形にする。名前は本人が決めたもの → Google の名前。 */
export function collaborationProfileFromRecord(record: CollaborationProfileRecord, email?: string): CollaborationProfile {
  const displayName = record.displayName ?? record.providerDisplayName;
  return {
    actorId: record.userId,
    ...(email ? { email } : {}),
    ...(displayName ? { displayName } : {}),
    ...(record.providerAvatarUrl ? { avatarUrl: record.providerAvatarUrl } : {}),
    ...(record.avatarVersion > 0 ? { avatarVersion: record.avatarVersion } : {}),
  };
}
