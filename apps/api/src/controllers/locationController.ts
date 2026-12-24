import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';

import { prisma } from '../lib/prisma.js';
import type { TripAwareRequest } from '../middleware/tripAccess.js';
import { enqueueTripEvent } from '../services/outboxService.js';

const shareLocationSchema = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  accuracyMeters: z.number().finite().min(0).max(100_000).optional(),
  capturedAt: z.string().datetime({ offset: true }).optional(),
});

const sosSchema = z
  .object({
    latitude: z.number().finite().min(-90).max(90).optional(),
    longitude: z.number().finite().min(-180).max(180).optional(),
    note: z.string().trim().max(200).optional(),
  })
  .refine((value) => (value.latitude === undefined) === (value.longitude === undefined), {
    message: 'Send both coordinates or neither.',
  });

/** Older than this is treated as stale and not handed back to the group. */
const LOCATION_TTL_MS = 24 * 60 * 60 * 1000;

/** How long a “phone lost” report stays visible before it expires by itself. */
const LOST_REPORT_TTL_MS = 24 * 60 * 60 * 1000;

const lostSchema = z.object({
  userId: z.string().uuid().optional(),
  note: z.string().trim().max(160).optional(),
});

function toSingleString(value: string | string[] | undefined) {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

/** Query values arrive as unknown shapes; only plain strings are trusted. */
function queryString(value: unknown) {
  return typeof value === 'string' ? value : '';
}

/**
 * Writes an in-app notification for every other active member of the trip in
 * the caller's transaction. This is immediate (no background worker needed),
 * so an SOS or lost-phone report reaches every member's phone on its next poll.
 */
async function notifyTripMembers(
  tx: Prisma.TransactionClient,
  input: {
    tripId: string;
    actorUserId: string;
    type: 'SOS_ALERT' | 'LOST_PHONE_REPORTED';
    title: string;
    message: string;
    metadata: Prisma.InputJsonValue;
    dedupePrefix: string;
  },
) {
  const members = await tx.tripMember.findMany({
    where: { tripId: input.tripId, isActive: true, userId: { not: input.actorUserId } },
    select: { userId: true },
  });
  for (const member of members) {
    const dedupeKey = `${input.dedupePrefix}:${member.userId}`;
    await tx.notification.upsert({
      where: { dedupeKey },
      create: {
        tripId: input.tripId,
        userId: member.userId,
        dedupeKey,
        type: input.type,
        title: input.title,
        message: input.message,
        metadata: input.metadata,
      },
      update: {},
    });
  }
  return members.length;
}

/**
 * Lists every member of a trip together with the last position they chose to
 * share. Coordinates are only readable by members of that trip.
 */
export async function listTripLocations(req: TripAwareRequest, res: Response) {
  const tripId = toSingleString(req.params.tripId);
  const now = Date.now();
  const since = new Date(now - LOCATION_TTL_MS);

  const [members, locations] = await Promise.all([
    prisma.tripMember.findMany({
      where: { tripId },
      include: { user: { select: { id: true, fullName: true } } },
      orderBy: { joinedAt: 'asc' },
    }),
    prisma.memberLocation.findMany({
      where: { tripId, updatedAt: { gte: since } },
    }),
  ]);

  // A row is only shared while it is live, or kept on purpose after the person
  // stopped sharing so a lost phone can still be traced. Expired rows are
  // treated as if they do not exist, so a position never outlives consent.
  const visible = new Map(
    locations
      .filter((location) => location.sharingStoppedAt === null || (location.keepUntil?.getTime() ?? 0) > now)
      .map((location) => [location.userId, location]),
  );

  res.json({
    members: members.map((member) => {
      const location = visible.get(member.userId);
      const isRetained = Boolean(location?.sharingStoppedAt);
      const lostAt =
        location?.lostAt && now - location.lostAt.getTime() < LOST_REPORT_TTL_MS ? location.lostAt : null;

      return {
        userId: member.userId,
        fullName: member.user.fullName,
        isActive: member.isActive,
        isSharing: Boolean(location) && !isRetained,
        isRetained,
        latitude: location ? Number(location.latitude) : null,
        longitude: location ? Number(location.longitude) : null,
        accuracyMeters: location?.accuracyMeters ?? null,
        lastSeenAt: location ? location.capturedAt.toISOString() : null,
        keepUntil: location?.keepUntil?.toISOString() ?? null,
        updatedAt: location ? location.updatedAt.toISOString() : null,
        sosAt: location?.sosAt ? location.sosAt.toISOString() : null,
        sosNote: location?.sosNote ?? null,
        lostAt: lostAt?.toISOString() ?? null,
        lostByUserId: lostAt ? (location?.lostByUserId ?? null) : null,
        lostNote: lostAt ? (location?.lostNote ?? null) : null,
      };
    }),
    refreshAfterSeconds: 5,
  });
}

/** Creates or refreshes the caller's shared position for this trip. */
export async function shareTripLocation(req: TripAwareRequest, res: Response) {
  const tripId = toSingleString(req.params.tripId);
  const parsed = shareLocationSchema.safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ message: 'That location reading is not valid.', issues: parsed.error.flatten() });
    return;
  }

  const capturedAt = parsed.data.capturedAt ? new Date(parsed.data.capturedAt) : new Date();
  const values = {
    latitude: parsed.data.latitude,
    longitude: parsed.data.longitude,
    accuracyMeters: parsed.data.accuracyMeters === undefined ? null : Math.round(parsed.data.accuracyMeters),
    capturedAt,
  };

  const location = await prisma.memberLocation.upsert({
    where: { tripId_userId: { tripId, userId: req.user!.id } },
    create: { tripId, userId: req.user!.id, ...values },
    update: {
      ...values,
      // Sharing again ends any retention window and clears a stale lost report:
      // the phone is clearly back in hand.
      sharingStoppedAt: null,
      keepUntil: null,
      lostAt: null,
      lostByUserId: null,
      lostNote: null,
    },
  });

  res.json({
    location: {
      userId: location.userId,
      latitude: Number(location.latitude),
      longitude: Number(location.longitude),
      accuracyMeters: location.accuracyMeters,
      updatedAt: location.updatedAt.toISOString(),
    },
  });
}

/**
 * Removes the caller's shared position, or — when `keep=true` — stops live
 * sharing but leaves the last known spot visible to the trip for 24 hours.
 * That retained spot is what makes a lost or stolen phone findable.
 */
export async function stopSharingTripLocation(req: TripAwareRequest, res: Response) {
  const tripId = toSingleString(req.params.tripId);
  const keep = queryString(req.query.keep) === 'true';
  const now = new Date();

  if (!keep) {
    await prisma.memberLocation.deleteMany({ where: { tripId, userId: req.user!.id } });
    res.json({ sharing: false, retained: false, keepUntil: null });
    return;
  }

  const keepUntil = new Date(now.getTime() + LOCATION_TTL_MS);
  const updated = await prisma.memberLocation.updateMany({
    where: { tripId, userId: req.user!.id },
    data: { sharingStoppedAt: now, keepUntil, sosAt: null, sosNote: null },
  });

  res.json({
    sharing: false,
    retained: updated.count > 0,
    keepUntil: updated.count > 0 ? keepUntil.toISOString() : null,
  });
}

/**
 * Flags a phone as lost for this trip. The position used is the last one that
 * person already chose to share; nothing new is collected and nothing runs in
 * the background. Any trip member can clear the flag, and it expires after 24
 * hours on its own.
 */
export async function reportLostPhone(req: TripAwareRequest, res: Response) {
  const tripId = toSingleString(req.params.tripId);
  const parsed = lostSchema.safeParse(req.body ?? {});

  if (!parsed.success) {
    res.status(400).json({ message: 'That lost-phone report is not valid.', issues: parsed.error.flatten() });
    return;
  }

  const targetUserId = parsed.data.userId ?? req.user!.id;
  const lostAt = new Date();

  const outcome = await prisma.$transaction(async (tx) => {
    const member = await tx.tripMember.findFirst({
      where: { tripId, userId: targetUserId },
      include: { user: { select: { fullName: true } } },
    });

    if (!member) return 'not-member' as const;

    const updated = await tx.memberLocation.updateMany({
      where: { tripId, userId: targetUserId },
      data: { lostAt, lostByUserId: req.user!.id, lostNote: parsed.data.note ?? null },
    });

    if (updated.count === 0) return 'no-location' as const;

    const [reporter, trip] = await Promise.all([
      tx.user.findUnique({ where: { id: req.user!.id }, select: { fullName: true } }),
      tx.trip.findUnique({ where: { id: tripId }, select: { name: true } }),
    ]);
    const reporterName = reporter?.fullName ?? 'A trip member';

    await notifyTripMembers(tx, {
      tripId,
      actorUserId: req.user!.id,
      type: 'LOST_PHONE_REPORTED',
      title: `${member.user.fullName}’s phone reported lost`,
      message: `${reporterName} reported ${member.user.fullName}’s phone as lost${trip?.name ? ` on ${trip.name}` : ''}${parsed.data.note ? ` - "${parsed.data.note}"` : ''}. Open Live location to see its last known position.`,
      metadata: {
        tripId,
        userId: targetUserId,
        lostAt: lostAt.toISOString(),
        lostByUserId: req.user!.id,
        tripName: trip?.name ?? null,
      },
      dedupePrefix: `lost:${tripId}:${targetUserId}:${lostAt.getTime()}`,
    });
    await enqueueTripEvent(tx, {
      tripId,
      eventKey: `lost:${tripId}:${targetUserId}:${lostAt.getTime()}`,
      eventType: 'TRIP_LOST_PHONE_REPORTED',
      payload: { entityType: 'Trip', entityId: tripId, actorUserId: req.user!.id },
    });
    return 'ok' as const;
  });

  if (outcome === 'not-member') {
    res.status(404).json({ message: 'That person is not on this trip.' });
    return;
  }
  if (outcome === 'no-location') {
    res.status(409).json({
      message: 'There is no saved position for that phone yet. Ask them to share their location first.',
    });
    return;
  }

  res.status(201).json({
    lost: {
      userId: targetUserId,
      lostAt: lostAt.toISOString(),
      lostByUserId: req.user!.id,
      note: parsed.data.note ?? null,
    },
  });
}

/** Clears a lost-phone report. Only the phone's owner or the reporter can. */
export async function clearLostPhone(req: TripAwareRequest, res: Response) {
  const tripId = toSingleString(req.params.tripId);
  const targetUserId = queryString(req.query.userId) || req.user!.id;

  const existing = await prisma.memberLocation.findUnique({
    where: { tripId_userId: { tripId, userId: targetUserId } },
  });

  if (!existing?.lostAt) {
    res.json({ lost: null, cleared: false });
    return;
  }

  if (targetUserId !== req.user!.id && existing.lostByUserId !== req.user!.id) {
    res.status(403).json({ message: 'Only that person or whoever reported it can clear this alert.' });
    return;
  }

  await prisma.$transaction(async (tx) => {
    await tx.memberLocation.updateMany({
      where: { tripId, userId: targetUserId },
      data: { lostAt: null, lostByUserId: null, lostNote: null },
    });
    await tx.notification.updateMany({
      where: {
        tripId,
        type: 'LOST_PHONE_REPORTED',
        resolvedAt: null,
        dedupeKey: { startsWith: `lost:${tripId}:${targetUserId}:` },
      },
      data: { resolvedAt: new Date() },
    });
    await enqueueTripEvent(tx, {
      tripId,
      eventKey: `lost-clear:${tripId}:${targetUserId}:${randomUUID()}`,
      eventType: 'TRIP_LOST_PHONE_CLEARED',
      payload: { entityType: 'Trip', entityId: tripId, actorUserId: req.user!.id },
    });
  });

  res.json({ lost: null, cleared: true });
}

/**
 * Raises an emergency alert for this trip. A position is stored if the caller
 * sends one; otherwise an existing shared position is reused. This is explicit:
 * nothing is raised unless the person taps SOS.
 */
export async function raiseTripSos(req: TripAwareRequest, res: Response) {
  const tripId = toSingleString(req.params.tripId);
  const parsed = sosSchema.safeParse(req.body ?? {});

  if (!parsed.success) {
    res.status(400).json({ message: 'That SOS request is not valid.', issues: parsed.error.flatten() });
    return;
  }

  const { latitude, longitude, note } = parsed.data;
  const sosAt = new Date();

  const outcome = await prisma.$transaction(async (tx) => {
    let saved: { latitude: number | null; longitude: number | null; note: string | null };

    if (latitude !== undefined && longitude !== undefined) {
      const location = await tx.memberLocation.upsert({
        where: { tripId_userId: { tripId, userId: req.user!.id } },
        create: {
          tripId,
          userId: req.user!.id,
          latitude,
          longitude,
          capturedAt: sosAt,
          sosAt,
          sosNote: note ?? null,
        },
        update: {
          latitude,
          longitude,
          capturedAt: sosAt,
          sosAt,
          sosNote: note ?? null,
          sharingStoppedAt: null,
          keepUntil: null,
        },
      });
      saved = {
        latitude: Number(location.latitude),
        longitude: Number(location.longitude),
        note: location.sosNote,
      };
    } else {
      // No coordinates supplied: only an already shared position can be flagged.
      const updated = await tx.memberLocation.updateMany({
        where: { tripId, userId: req.user!.id },
        data: { sosAt, sosNote: note ?? null },
      });
      if (updated.count === 0) return 'no-location' as const;
      const existing = await tx.memberLocation.findUnique({
        where: { tripId_userId: { tripId, userId: req.user!.id } },
        select: { latitude: true, longitude: true },
      });
      saved = {
        latitude: existing ? Number(existing.latitude) : null,
        longitude: existing ? Number(existing.longitude) : null,
        note: note ?? null,
      };
    }

    const [actor, trip] = await Promise.all([
      tx.user.findUnique({ where: { id: req.user!.id }, select: { fullName: true } }),
      tx.trip.findUnique({ where: { id: tripId }, select: { name: true } }),
    ]);
    const actorName = actor?.fullName ?? 'A trip member';

    // Notify every other active member immediately so their phones alert even
    // when the Live location screen is closed. The event also wakes the live
    // trip event stream.
    await notifyTripMembers(tx, {
      tripId,
      actorUserId: req.user!.id,
      type: 'SOS_ALERT',
      title: `SOS from ${actorName}`,
      message: `${actorName} sent an emergency SOS${trip?.name ? ` on ${trip.name}` : ''}. Open Live location now.`,
      metadata: {
        tripId,
        userId: req.user!.id,
        latitude: saved.latitude,
        longitude: saved.longitude,
        sosAt: sosAt.toISOString(),
        note: saved.note,
        tripName: trip?.name ?? null,
      },
      dedupePrefix: `sos:${tripId}:${req.user!.id}:${sosAt.getTime()}`,
    });
    await enqueueTripEvent(tx, {
      tripId,
      eventKey: `sos:${tripId}:${req.user!.id}:${sosAt.getTime()}`,
      eventType: 'TRIP_SOS_RAISED',
      payload: { entityType: 'Trip', entityId: tripId, actorUserId: req.user!.id },
    });
    return saved;
  });

  if (outcome === 'no-location') {
    res.status(409).json({
      message: 'Turn on location sharing or send a position with the SOS.',
    });
    return;
  }

  res.status(201).json({
    sos: {
      userId: req.user!.id,
      latitude: outcome.latitude,
      longitude: outcome.longitude,
      sosAt: sosAt.toISOString(),
      note: outcome.note,
    },
  });
}

/** Marks the caller's alert resolved; the shared position itself is untouched. */
export async function resolveTripSos(req: TripAwareRequest, res: Response) {
  const tripId = toSingleString(req.params.tripId);
  const resolved = await prisma.$transaction(async (tx) => {
    const result = await tx.memberLocation.updateMany({
      where: { tripId, userId: req.user!.id, sosAt: { not: null } },
      data: { sosAt: null, sosNote: null },
    });
    if (result.count === 0) return 0;
    await tx.notification.updateMany({
      where: {
        tripId,
        type: 'SOS_ALERT',
        resolvedAt: null,
        dedupeKey: { startsWith: `sos:${tripId}:${req.user!.id}:` },
      },
      data: { resolvedAt: new Date() },
    });
    await enqueueTripEvent(tx, {
      tripId,
      eventKey: `sos-resolve:${tripId}:${req.user!.id}:${randomUUID()}`,
      eventType: 'TRIP_SOS_RESOLVED',
      payload: { entityType: 'Trip', entityId: tripId, actorUserId: req.user!.id },
    });
    return result.count;
  });

  res.json({ sos: null, resolved: resolved > 0 });
}
