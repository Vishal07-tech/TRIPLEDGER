/**
 * Helpers for the “lost phone” flow.
 *
 * The app never tracks a device in the background. A lost-phone report only
 * points at the last position that person already chose to share, and it
 * expires by itself so a stale alert cannot linger forever.
 */

/** A lost-phone report is visible to the trip for this long. */
export const LOST_PHONE_TTL_MS = 24 * 60 * 60 * 1000;

/** How long a kept position stays available after sharing stops. */
export const KEPT_POSITION_MS = 24 * 60 * 60 * 1000;

export type LostPhoneCandidate = {
  userId: string;
  fullName: string;
  lostAt?: string | null;
  lostNote?: string | null;
  lostByUserId?: string | null;
  latitude: number | null;
  longitude: number | null;
  lastSeenAt?: string | null;
};

export type LostPhone = LostPhoneCandidate & { lostAt: string };

function isRecent(iso: string | null | undefined, now: number) {
  if (!iso) return false;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) && now - parsed < LOST_PHONE_TTL_MS;
}

/** Every phone currently reported lost on this trip, newest report first. */
export function findLostPhones(
  members: LostPhoneCandidate[],
  now: number = Date.now(),
): LostPhone[] {
  return members
    .filter((member): member is LostPhoneCandidate & { lostAt: string } => isRecent(member.lostAt, now))
    .sort((left, right) => Date.parse(right.lostAt) - Date.parse(left.lostAt));
}

/** “12 min ago” for a retained or shared position. */
export function formatLastSeen(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return 'No saved position';

  const seenAt = Date.parse(iso);
  if (!Number.isFinite(seenAt)) return 'No saved position';

  const minutes = Math.max(0, Math.floor((now - seenAt) / 60_000));
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;

  return 'More than a day ago';
}
