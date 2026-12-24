import { distanceMeters, type Coordinates } from './geo';

/** Two kilometres matches the “more than 2 km away” wording in the UI. */
export const DEFAULT_SEPARATION_METERS = 2000;

export type AlertableMember = {
  userId: string;
  fullName: string;
  isSharing: boolean;
  latitude: number | null;
  longitude: number | null;
  sosAt?: string | null;
  sosNote?: string | null;
};

export type SeparationAlert = {
  userId: string;
  fullName: string;
  distance: number;
};

function hasPosition(member: AlertableMember): member is AlertableMember & { latitude: number; longitude: number } {
  return (
    member.isSharing
    && typeof member.latitude === 'number'
    && typeof member.longitude === 'number'
    && Number.isFinite(member.latitude)
    && Number.isFinite(member.longitude)
  );
}

/**
 * Members who are sharing a position further than the threshold from the
 * caller. Distances are calculated on this phone; nothing extra is uploaded.
 */
export function findSeparationAlerts(
  members: AlertableMember[],
  origin: Coordinates | null,
  options: { selfId?: string; thresholdMeters?: number } = {},
): SeparationAlert[] {
  if (!origin) return [];

  const threshold = options.thresholdMeters ?? DEFAULT_SEPARATION_METERS;

  return members.flatMap((member) => {
    if (member.userId === options.selfId || !hasPosition(member)) return [];
    return [{
      userId: member.userId,
      fullName: member.fullName,
      distance: distanceMeters(origin, { latitude: member.latitude, longitude: member.longitude }),
    }];
  })
    .filter((alert) => alert.distance > threshold)
    .sort((left, right) => right.distance - left.distance);
}

/**
 * Members who were far away on the previous refresh and are back within the
 * threshold now. Used for the “back with the group” arrival notice.
 */
export function findReunitedMembers(
  previousFarIds: readonly string[],
  members: AlertableMember[],
  currentlySeparatedIds: readonly string[],
): Array<{ userId: string; fullName: string }> {
  if (previousFarIds.length === 0) return [];

  const stillFar = new Set(currentlySeparatedIds);
  const known = new Map(members.map((member) => [member.userId, member]));

  return previousFarIds
    .filter((userId) => !stillFar.has(userId))
    .map((userId) => known.get(userId))
    .filter((member): member is AlertableMember => Boolean(member))
    .filter((member) => hasPosition(member))
    .map((member) => ({ userId: member.userId, fullName: member.fullName }));
}

/** Every active SOS in the trip, newest first. */
export function findActiveSos(
  members: AlertableMember[],
  options: { excludeUserId?: string } = {},
): AlertableMember[] {
  return members
    .filter((member) => Boolean(member.sosAt) && member.userId !== options.excludeUserId)
    .sort((left, right) => Date.parse(right.sosAt ?? '') - Date.parse(left.sosAt ?? ''));
}

/** Short, human age for an emergency alert. */
export function formatSosAge(sosAt: string | null, now: number = Date.now()): string {
  if (!sosAt) return '';

  const raised = Date.parse(sosAt);
  if (!Number.isFinite(raised)) return '';

  const seconds = Math.max(0, Math.round((now - raised) / 1000));
  if (seconds < 60) return 'Just now';

  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;

  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;

  return `${Math.round(hours / 24)} d ago`;
}
