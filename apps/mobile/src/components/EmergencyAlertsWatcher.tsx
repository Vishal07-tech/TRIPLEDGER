import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { Alert, Vibration } from 'react-native';

import { useTrips } from '../hooks/useTrips';
import { tripService } from '../services/api/tripService';
import type { Trip, TripNotification } from '../types/trips';
import { getEffectiveTripStatus } from '../utils/tripDisplay';

const POLL_MS = 5_000;
/** On first launch, only surface alerts that are recent instead of old unread rows. */
const RECENT_ALERT_MS = 15 * 60 * 1000;

type FreshAlert = { trip: Trip; notification: TripNotification };

/**
 * Watches every active trip's notification feed while the app is signed in, so
 * an SOS or lost-phone report raises an alert on every member's phone even when
 * the Live location screen is closed. Alerts are de-duplicated by notification
 * id and vibrate until acknowledged.
 */
export function EmergencyAlertsWatcher() {
  const queryClient = useQueryClient();
  const { data: trips } = useTrips();
  const tripsRef = useRef<Trip[]>(trips ?? []);
  tripsRef.current = trips ?? [];
  const seenRef = useRef<Set<string> | null>(null);
  const activeTripIds = (trips ?? [])
    .filter((trip) => getEffectiveTripStatus(trip) !== 'TRIP_CLOSED')
    .map((trip) => trip.id)
    .sort()
    .join(',');

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function poll() {
      try {
        // Older test doubles may not expose this method; skip quietly.
        if (typeof tripService.listNotifications !== 'function') return;
        const currentTrips = tripsRef.current.filter((trip) => getEffectiveTripStatus(trip) !== 'TRIP_CLOSED');
        if (currentTrips.length === 0) return;

        const results = await Promise.allSettled(
          currentTrips.map(async (trip) => ({
            trip,
            page: await tripService.listNotifications(trip.id, { limit: 10 }),
          })),
        );
        if (cancelled) return;

        const firstRun = seenRef.current === null;
        const seen = seenRef.current ?? new Set<string>();
        const fresh: FreshAlert[] = [];
        for (const result of results) {
          if (result.status !== 'fulfilled') continue;
          for (const notification of result.value.page.notifications ?? []) {
            if (seen.has(notification.id)) continue;
            seen.add(notification.id);
            const isEmergency =
              notification.type === 'SOS_ALERT' || notification.type === 'LOST_PHONE_REPORTED';
            if (!isEmergency || notification.isRead || notification.resolvedAt) continue;
            const createdAt = Date.parse(notification.createdAt);
            if (firstRun && Number.isFinite(createdAt) && Date.now() - createdAt > RECENT_ALERT_MS) continue;
            fresh.push({ trip: result.value.trip, notification });
          }
        }
        seenRef.current = seen;

        if (fresh.length > 0) {
          fresh.sort(
            (left, right) => Date.parse(left.notification.createdAt) - Date.parse(right.notification.createdAt),
          );
          const alert = fresh[0];
          Vibration.vibrate([0, 400, 200, 400]);
          Alert.alert(
            alert.notification.type === 'SOS_ALERT' ? 'SOS alert' : 'Lost phone reported',
            `${alert.trip.name}\n\n${alert.notification.title}\n${alert.notification.message}`,
            [{ text: 'OK' }],
          );
          void queryClient.invalidateQueries({ queryKey: ['trips'] });
          void queryClient.invalidateQueries({ queryKey: ['trips', alert.trip.id] });
          void queryClient.invalidateQueries({ queryKey: ['trips', alert.trip.id, 'locations'] });
        }
      } catch {
        // Alerts are best-effort; a temporary network problem must not crash the app.
      } finally {
        if (!cancelled) timer = setTimeout(() => void poll(), POLL_MS);
      }
    }

    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [activeTripIds, queryClient]);

  return null;
}
