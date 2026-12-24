import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQueryClient } from '@tanstack/react-query';
import * as Location from 'expo-location';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  Vibration,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useAuth } from '../../auth/AuthContext';
import { PrimaryButton } from '../../components/PrimaryButton';
import { TripMap } from '../../components/TripMap';
import { useTripLocations, tripLocationsQueryKey } from '../../hooks/useTripLocations';
import { tripService } from '../../services/api/tripService';
import {
  getKeepLastLocationEnabled,
  getSeparationAlertsEnabled,
  setKeepLastLocationEnabled,
  setSeparationAlertsEnabled,
} from '../../services/storage/alertPreferences';
import { colors, radius, shadow, spacing } from '../../theme/tokens';
import type { AppStackParamList } from '../../types/auth';
import {
  DEFAULT_SEPARATION_METERS,
  findActiveSos,
  findReunitedMembers,
  findSeparationAlerts,
  formatSosAge,
} from '../../utils/locationAlerts';
import {
  distanceMeters,
  formatDistance,
  formatLocationAge,
  mapsUrlFor,
} from '../../utils/geo';
import { findLostPhones, formatLastSeen } from '../../utils/lostPhone';

type Props = NativeStackScreenProps<AppStackParamList, 'LiveLocation'>;

function initials(name: string) {
  return name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

export default function LiveLocationScreen({ navigation, route }: Props) {
  const { tripId, tripName } = route.params;
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const { data, error, isPending, refetch, isRefetching } = useTripLocations(tripId, { refreshMs: 5_000 });

  const [permission, setPermission] = useState<string>('unknown');
  const [isSharing, setIsSharing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [preview, setPreview] = useState<{ latitude: number; longitude: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [showSosConfirm, setShowSosConfirm] = useState(false);
  const [sosBusy, setSosBusy] = useState(false);
  const [alertsEnabled, setAlertsEnabled] = useState(true);
  const [keepLast, setKeepLast] = useState(false);
  const [lostTargetId, setLostTargetId] = useState<string | null>(null);
  const [lostBusy, setLostBusy] = useState(false);
  const [arrivalNotice, setArrivalNotice] = useState('');
  const watcherRef = useRef<Location.LocationSubscription | null>(null);
  const sharingRef = useRef(false);
  const previousFarIdsRef = useRef<string[]>([]);
  const seenSosRef = useRef<Set<string>>(new Set());
  const lastReunionRef = useRef<Map<string, number>>(new Map());

  // Show a map immediately: even with sharing off, this device's own position is
  // drawn locally so the screen is never an empty box. It is never uploaded until
  // the switch is turned on.
  useEffect(() => {
    let mounted = true;
    void (async () => {
      try {
        const result = await Location.getForegroundPermissionsAsync();
        if (mounted) setPermission(result.status);
        if (result.status !== 'granted') return;

        const lastKnown = await Location.getLastKnownPositionAsync();
        if (mounted && lastKnown) {
          setPreview({
            latitude: lastKnown.coords.latitude,
            longitude: lastKnown.coords.longitude,
          });
        }
      } catch {
        if (mounted) setPermission((status) => (status === 'unknown' ? 'denied' : status));
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  // A single continuous watcher keeps this phone's own position fresh even when
  // sharing is off, so distances and the map move as the person walks. It only
  // uploads while sharing is on, and it stops when the screen closes.
  useEffect(() => {
    if (permission !== 'granted') return;

    let cancelled = false;

    void (async () => {
      try {
        const servicesEnabled = await Location.hasServicesEnabledAsync();
        if (!servicesEnabled || cancelled) return;

        const subscription = await Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.Balanced,
            timeInterval: 5_000,
            distanceInterval: 3,
          },
          (position) => {
            setPreview({
              latitude: position.coords.latitude,
              longitude: position.coords.longitude,
            });
            if (sharingRef.current) void publishPosition(position);
          },
        );

        if (cancelled) {
          subscription.remove();
          return;
        }

        watcherRef.current?.remove();
        watcherRef.current = subscription;
      } catch {
        // Without a live fix the screen still shows the last shared positions.
      }
    })();

    return () => {
      cancelled = true;
      watcherRef.current?.remove();
      watcherRef.current = null;
    };
    // publishPosition is stable for the lifetime of this screen (tripId does not change).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [permission]);

  const currentUserId = user?.id;

  // Distances are measured from this phone's live fix (falling back to the last
  // shared position), so walking around changes them immediately.
  const myPosition = useMemo(() => {
    if (preview) return preview;

    const me = data?.members.find((member) => member.userId === currentUserId);
    if (me?.isSharing && me.latitude !== null && me.longitude !== null) {
      return { latitude: me.latitude, longitude: me.longitude };
    }

    return null;
  }, [currentUserId, data, preview]);

  const rows = useMemo(() => {
    const members = data?.members ?? [];

    return members
      .map((member) => ({
        ...member,
        distance:
          myPosition && member.userId !== currentUserId && member.latitude !== null && member.longitude !== null
            ? distanceMeters(myPosition, { latitude: member.latitude, longitude: member.longitude })
            : null,
      }))
      .sort((left, right) => {
        if (left.distance === null && right.distance === null) return left.fullName.localeCompare(right.fullName);
        if (left.distance === null) return 1;
        if (right.distance === null) return -1;
        return left.distance - right.distance;
      });
  }, [currentUserId, data, myPosition]);

  const sharingCount = rows.filter((row) => row.isSharing).length;

  const separationAlerts = useMemo(
    () =>
      alertsEnabled
        ? findSeparationAlerts(rows, myPosition, {
            selfId: currentUserId,
            thresholdMeters: DEFAULT_SEPARATION_METERS,
          })
        : [],
    [alertsEnabled, currentUserId, myPosition, rows],
  );

  const activeSos = useMemo(
    () => findActiveSos(rows, { excludeUserId: currentUserId }),
    [currentUserId, rows],
  );

  const mySos = useMemo(
    () => rows.find((row) => row.userId === currentUserId)?.sosAt ?? null,
    [currentUserId, rows],
  );

  const lostPhones = useMemo(() => findLostPhones(rows), [rows]);

  const lostTarget = useMemo(
    () => rows.find((row) => row.userId === lostTargetId) ?? null,
    [lostTargetId, rows],
  );

  useEffect(() => {
    let mounted = true;
    void (async () => {
      const enabled = await getSeparationAlertsEnabled(tripId);
      if (mounted) setAlertsEnabled(enabled);
    })();
    return () => {
      mounted = false;
    };
  }, [tripId]);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      const keep = await getKeepLastLocationEnabled(tripId);
      if (mounted) setKeepLast(keep);
    })();
    return () => {
      mounted = false;
    };
  }, [tripId]);

  const farKey = separationAlerts.map((alert) => alert.userId).join('|');

  // A member who was far away and is now close again gets a short arrival note.
  useEffect(() => {
    const currentFarIds = farKey ? farKey.split('|') : [];

    if (alertsEnabled) {
      const now = Date.now();
      const reunited = findReunitedMembers(previousFarIdsRef.current, rows, currentFarIds)
        .filter((member) => now - (lastReunionRef.current.get(member.userId) ?? 0) > 5 * 60_000);

      for (const member of reunited) lastReunionRef.current.set(member.userId, now);

      if (reunited.length > 0) {
        const names = reunited.map((member) => member.fullName.split(' ')[0]).join(', ');
        setArrivalNotice(`${names} ${reunited.length === 1 ? 'is' : 'are'} back with the group.`);
      }
    }

    previousFarIdsRef.current = currentFarIds;
  }, [alertsEnabled, farKey, rows]);

  useEffect(() => {
    if (!arrivalNotice) return;
    const timer = setTimeout(() => setArrivalNotice(''), 8000);
    return () => clearTimeout(timer);
  }, [arrivalNotice]);

  // A new emergency alert should be hard to miss while the screen is open.
  useEffect(() => {
    const fresh = activeSos.filter((member) => member.sosAt && !seenSosRef.current.has(`${member.userId}:${member.sosAt}`));

    for (const member of activeSos) {
      if (member.sosAt) seenSosRef.current.add(`${member.userId}:${member.sosAt}`);
    }

    if (fresh.length > 0) Vibration.vibrate([0, 300, 150, 300]);
  }, [activeSos]);

  const sharingPins = useMemo(
    () =>
      rows
        .filter((row) => (row.isSharing || row.isRetained) && row.latitude !== null && row.longitude !== null)
        .map((row) => ({
          id: row.userId,
          latitude: row.latitude as number,
          longitude: row.longitude as number,
          label: initials(row.fullName),
          isSelf: row.userId === currentUserId,
        })),
    [currentUserId, rows],
  );

  const selectedRow = useMemo(
    () => rows.find((row) => row.userId === selectedId) ?? null,
    [rows, selectedId],
  );

  // With nobody sharing, the map still opens around this phone's own position.
  const mapPins = useMemo(() => {
    if (sharingPins.length > 0) return sharingPins;
    if (!preview || !currentUserId) return [];
    return [{
      id: currentUserId,
      latitude: preview.latitude,
      longitude: preview.longitude,
      label: initials(user?.fullName ?? 'You'),
      isSelf: true,
    }];
  }, [currentUserId, preview, sharingPins, user?.fullName]);

  // If this phone was sharing when the screen was last closed, keep the switch
  // and uploads consistent with what the server already knows.
  const sharingSyncedRef = useRef(false);
  useEffect(() => {
    if (!data || isPending || sharingSyncedRef.current) return;

    sharingSyncedRef.current = true;
    const me = data.members.find((member) => member.userId === currentUserId);
    if (me?.isSharing) {
      sharingRef.current = true;
      setIsSharing(true);
    }
  }, [currentUserId, data, isPending]);

  // A member who stops sharing should not leave a stale card behind, but a
  // deliberately kept position still counts so a lost phone can be selected.
  useEffect(() => {
    if (!selectedId) return;
    if (!rows.some((row) => row.userId === selectedId && (row.isSharing || row.isRetained))) {
      setSelectedId(null);
    }
  }, [rows, selectedId]);

  async function publishPosition(position: Location.LocationObject) {
    try {
      await tripService.shareTripLocation(tripId, {
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracyMeters: position.coords.accuracy ?? undefined,
        capturedAt: new Date(position.timestamp).toISOString(),
      });
      setMessage('');
      await queryClient.invalidateQueries({ queryKey: tripLocationsQueryKey(tripId) });
    } catch {
      setMessage('Could not update your location. Check your connection.');
    }
  }

  async function startSharing() {
    if (busy) return;
    setBusy(true);
    setMessage('');

    try {
      const servicesEnabled = await Location.hasServicesEnabledAsync();
      if (!servicesEnabled) {
        setMessage('Turn on your phone’s location (GPS), then try again.');
        return;
      }

      let status = permission;
      if (status !== 'granted') {
        const requested = await Location.requestForegroundPermissionsAsync();
        status = requested.status;
        setPermission(status);
      }

      if (status !== 'granted') {
        setMessage('Location permission is off. Enable it in Settings so your trip can see where you are.');
        return;
      }

      // The always-on watcher takes it from here: it uploads every 5 seconds
      // while this flag is set.
      sharingRef.current = true;
      setIsSharing(true);

      try {
        const current = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        setPreview({
          latitude: current.coords.latitude,
          longitude: current.coords.longitude,
        });
        await publishPosition(current);
      } catch {
        // The watcher will publish as soon as the phone reports a fix.
      }
    } catch {
      sharingRef.current = false;
      setIsSharing(false);
      setMessage('Could not start location sharing. Try again.');
    } finally {
      setBusy(false);
    }
  }

  /** One-off local fix used only to draw the map; nothing is uploaded. */
  async function locateMe() {
    if (locating) return;
    setLocating(true);
    setMessage('');

    try {
      const servicesEnabled = await Location.hasServicesEnabledAsync();
      if (!servicesEnabled) {
        setMessage('Turn on your phone’s location (GPS), then try again.');
        return;
      }

      let status = permission;
      if (status !== 'granted') {
        const requested = await Location.requestForegroundPermissionsAsync();
        status = requested.status;
        setPermission(status);
      }

      if (status !== 'granted') {
        setMessage('Location permission is off. Enable it in Settings to show your position on the map.');
        return;
      }

      const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      setPreview({
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
      });
    } catch {
      setMessage('Could not read your position. Move somewhere with a clearer view of the sky and try again.');
    } finally {
      setLocating(false);
    }
  }

  /** Sends an explicit emergency alert with a fresh position. */
  async function sendSos() {
    if (sosBusy) return;
    setSosBusy(true);
    setMessage('');

    try {
      const servicesEnabled = await Location.hasServicesEnabledAsync();
      if (!servicesEnabled) {
        setMessage('Turn on your phone’s location (GPS), then send the SOS again.');
        return;
      }

      let status = permission;
      if (status !== 'granted') {
        const requested = await Location.requestForegroundPermissionsAsync();
        status = requested.status;
        setPermission(status);
      }

      if (status !== 'granted') {
        setMessage('Location permission is off. Enable it so the trip can find you.');
        return;
      }

      const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      setPreview({
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
      });

      await tripService.raiseTripSos(tripId, {
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
      });

      setShowSosConfirm(false);
      Vibration.vibrate([0, 300, 150, 300]);
      await queryClient.invalidateQueries({ queryKey: tripLocationsQueryKey(tripId) });

      // Keep the position fresh while the alert is active.
      if (!isSharing) void startSharing();
    } catch {
      setMessage('Could not send the SOS. Check your connection and try again.');
    } finally {
      setSosBusy(false);
    }
  }

  async function resolveSos() {
    if (sosBusy) return;
    setSosBusy(true);
    setMessage('');

    try {
      await tripService.resolveTripSos(tripId);
      await queryClient.invalidateQueries({ queryKey: tripLocationsQueryKey(tripId) });
      setMessage('Your SOS is cleared. The trip can still see your shared position.');
    } catch {
      setMessage('Could not clear the SOS. Check your connection and try again.');
    } finally {
      setSosBusy(false);
    }
  }

  function toggleAlerts(next: boolean) {
    setAlertsEnabled(next);
    previousFarIdsRef.current = [];
    if (!next) setArrivalNotice('');
    void setSeparationAlertsEnabled(tripId, next);
  }

  function toggleKeepLast(next: boolean) {
    setKeepLast(next);
    void setKeepLastLocationEnabled(tripId, next);
  }

  async function reportLost() {
    if (!lostTarget || lostBusy) return;
    setLostBusy(true);
    setMessage('');

    try {
      await tripService.reportLostPhone(tripId, { userId: lostTarget.userId });
      setLostTargetId(null);
      await queryClient.invalidateQueries({ queryKey: tripLocationsQueryKey(tripId) });
      setMessage(`Reported ${lostTarget.fullName.split(' ')[0]}’s phone as lost. The trip can see its last position.`);
    } catch {
      setMessage('Could not report that phone. Check your connection and try again.');
    } finally {
      setLostBusy(false);
    }
  }

  async function clearLost(userId: string) {
    if (lostBusy) return;
    setLostBusy(true);
    setMessage('');

    try {
      await tripService.clearLostPhone(tripId, userId);
      await queryClient.invalidateQueries({ queryKey: tripLocationsQueryKey(tripId) });
      setMessage('Lost-phone alert cleared.');
    } catch {
      setMessage('Could not clear that alert. Only the owner or whoever reported it can.');
    } finally {
      setLostBusy(false);
    }
  }

  async function stopSharing() {
    if (busy) return;
    setBusy(true);
    sharingRef.current = false;
    setIsSharing(false);

    try {
      await tripService.stopSharingTripLocation(tripId, { keep: keepLast });
      await queryClient.invalidateQueries({ queryKey: tripLocationsQueryKey(tripId) });
      setMessage(
        keepLast
          ? 'You stopped sharing. Your last position stays visible to the trip for 24 hours, then disappears.'
          : 'You stopped sharing. Your saved position was removed from the trip.',
      );
    } catch {
      setMessage('Could not remove your saved position. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  async function openMaps(latitude: number, longitude: number) {
    try {
      await Linking.openURL(mapsUrlFor({ latitude, longitude }));
    } catch {
      setMessage('No maps app could be opened on this device.');
    }
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={(
          <RefreshControl
            colors={[colors.primary]}
            onRefresh={() => void refetch()}
            progressBackgroundColor={colors.card}
            refreshing={isRefetching}
            tintColor={colors.primary}
          />
        )}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.topBar}>
          <Pressable
            accessibilityLabel="Go back"
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => navigation.goBack()}
            style={({ pressed }) => [styles.backButton, pressed ? styles.pressed : null]}
            testID="live-location-back"
          >
            <Text style={styles.backLabel}>← Back</Text>
          </Pressable>
          <View style={styles.tripPill}>
            <Text numberOfLines={1} style={styles.tripPillText}>{tripName}</Text>
          </View>
        </View>

        <View style={styles.heading}>
          <Text accessibilityRole="header" style={styles.title}>Live location</Text>
          <Text style={styles.subtitle}>
            See where everyone is, so a friend who wanders off or misses the group can be found quickly.
          </Text>
        </View>

        {arrivalNotice ? (
          <View accessibilityLiveRegion="polite" style={styles.arrivalNotice}>
            <Text style={styles.arrivalText}>{arrivalNotice}</Text>
          </View>
        ) : null}

        {activeSos.map((member) => {
          const distance =
            myPosition && member.latitude !== null && member.longitude !== null
              ? distanceMeters(myPosition, { latitude: member.latitude, longitude: member.longitude })
              : null;

          return (
            <View
              accessibilityRole="alert"
              key={`sos-${member.userId}`}
              style={styles.sosAlert}
              testID={`live-location-sos-${member.userId}`}
            >
              <Text style={styles.sosKicker}>EMERGENCY · {formatSosAge(member.sosAt ?? null)}</Text>
              <Text style={styles.sosTitle}>{member.fullName} needs help</Text>
              <Text style={styles.sosBody}>
                {distance !== null ? `${formatDistance(distance)} from you. ` : ''}
                {member.isSharing ? 'Their shared position is on the map.' : 'They have stopped sharing their position.'}
              </Text>
              {member.sosNote ? <Text style={styles.sosNote}>“{member.sosNote}”</Text> : null}
              {member.isSharing ? (
                <Pressable
                  accessibilityLabel={`Show ${member.fullName} on the map`}
                  accessibilityRole="button"
                  onPress={() => setSelectedId(member.userId)}
                  style={({ pressed }) => [styles.sosAction, pressed ? styles.pressed : null]}
                  testID={`live-location-sos-show-${member.userId}`}
                >
                  <Text style={styles.sosActionLabel}>Show on map</Text>
                </Pressable>
              ) : null}
            </View>
          );
        })}

        {mySos ? (
          <View style={styles.sosMine} testID="live-location-sos-active">
            <Text style={styles.sosKicker}>YOUR SOS IS ACTIVE · {formatSosAge(mySos)}</Text>
            <Text style={styles.sosTitle}>The trip can see that you need help</Text>
            <Text style={styles.sosBody}>
              Your position keeps updating while this screen is open. Clear the alert once you are safe.
            </Text>
            <PrimaryButton
              label={sosBusy ? 'Clearing…' : 'I’m safe — clear alert'}
              loading={sosBusy}
              onPress={() => void resolveSos()}
              testID="live-location-sos-resolve"
              variant="ghost"
            />
          </View>
        ) : (
          <View style={styles.sosTriggerCard}>
            <View style={styles.sosTriggerText}>
              <Text style={styles.sosTriggerTitle}>Need help?</Text>
              <Text style={styles.sosTriggerBody}>
                Send everyone on this trip your position and an emergency alert.
              </Text>
            </View>
            <Pressable
              accessibilityHint="Opens a confirmation before anything is shared"
              accessibilityLabel="Send an SOS to this trip"
              accessibilityRole="button"
              onPress={() => setShowSosConfirm(true)}
              style={({ pressed }) => [styles.sosButton, pressed ? styles.pressed : null]}
              testID="live-location-sos-open"
            >
              <Text style={styles.sosButtonText}>SOS</Text>
            </Pressable>
          </View>
        )}

        {lostPhones.map((phone) => {
          const distance =
            myPosition && phone.latitude !== null && phone.longitude !== null
              ? distanceMeters(myPosition, { latitude: phone.latitude, longitude: phone.longitude })
              : null;
          const canClear = phone.userId === currentUserId || phone.lostByUserId === currentUserId;
          const reporter = rows.find((row) => row.userId === phone.lostByUserId);

          return (
            <View
              accessibilityRole="alert"
              key={`lost-${phone.userId}`}
              style={styles.lostAlert}
              testID={`live-location-lost-${phone.userId}`}
            >
              <Text style={styles.lostKicker}>PHONE REPORTED LOST · {formatLastSeen(phone.lostAt)}</Text>
              <Text style={styles.lostTitle}>
                {phone.userId === currentUserId ? 'Your phone is marked lost' : `${phone.fullName}’s phone`}
              </Text>
              <Text style={styles.lostBody}>
                Last saved position {formatLastSeen(phone.lastSeenAt)}
                {distance !== null ? ` · ${formatDistance(distance)} from you` : ''}.
                {phone.lostNote ? ` “${phone.lostNote}”` : ''}
              </Text>
              {reporter && phone.lostByUserId !== currentUserId ? (
                <Text style={styles.lostMeta}>Reported by {reporter.fullName.split(' ')[0]}</Text>
              ) : null}
              <View style={styles.lostActions}>
                {phone.latitude !== null && phone.longitude !== null ? (
                  <>
                    <Pressable
                      accessibilityLabel={`Show the last position of ${phone.fullName} on the map`}
                      accessibilityRole="button"
                      onPress={() => setSelectedId(phone.userId)}
                      style={({ pressed }) => [styles.lostAction, pressed ? styles.pressed : null]}
                      testID={`live-location-lost-show-${phone.userId}`}
                    >
                      <Text style={styles.lostActionLabel}>Show on map</Text>
                    </Pressable>
                    <Pressable
                      accessibilityLabel={`Open the last position of ${phone.fullName} in a maps app`}
                      accessibilityRole="button"
                      onPress={() => void openMaps(phone.latitude as number, phone.longitude as number)}
                      style={({ pressed }) => [styles.lostAction, pressed ? styles.pressed : null]}
                      testID={`live-location-lost-maps-${phone.userId}`}
                    >
                      <Text style={styles.lostActionLabel}>Open in Maps</Text>
                    </Pressable>
                  </>
                ) : null}
                {canClear ? (
                  <Pressable
                    accessibilityRole="button"
                    disabled={lostBusy}
                    onPress={() => void clearLost(phone.userId)}
                    style={({ pressed }) => [styles.lostClear, pressed ? styles.pressed : null]}
                    testID={`live-location-lost-clear-${phone.userId}`}
                  >
                    <Text style={styles.lostClearLabel}>{lostBusy ? 'Clearing…' : 'Mark found'}</Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          );
        })}

        <View style={styles.shareCard}>
          <View style={styles.shareTopRow}>
            <View style={styles.shareText}>
              <Text style={styles.shareTitle}>Share my location</Text>
              <Text style={styles.shareState}>
                {isSharing ? 'On · this phone is visible to the trip' : 'Off · nobody in the trip can see you'}
              </Text>
            </View>
            <Switch
              accessibilityLabel="Share my live location with this trip"
              disabled={busy}
              onValueChange={(next) => {
                if (next) void startSharing();
                else void stopSharing();
              }}
              thumbColor={colors.card}
              trackColor={{ false: colors.borderStrong, true: colors.primary }}
              value={isSharing}
            />
          </View>

          <Text style={styles.shareNote}>
            Your position updates every 5 seconds while this screen is open. Closing it stops updates, and the
            last known spot stays visible with its age until you stop sharing. Stopping sharing also clears an
            active SOS.
          </Text>

          {message ? (
            <Text accessibilityRole="alert" style={styles.message}>{message}</Text>
          ) : null}

          {permission === 'denied' ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => void Linking.openSettings()}
              style={({ pressed }) => [styles.settingsButton, pressed ? styles.pressed : null]}
              testID="live-location-settings"
            >
              <Text style={styles.settingsLabel}>Open device settings</Text>
            </Pressable>
          ) : null}
        </View>

        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text accessibilityRole="header" style={styles.sectionTitle}>Map</Text>
            <View style={styles.countPill}>
              <Text style={styles.countText}>
                {sharingCount === 0 ? 'Nobody sharing' : `${sharingCount} sharing`}
              </Text>
            </View>
          </View>

          {isPending && mapPins.length === 0 ? (
            <View style={styles.loadingCard}>
              <ActivityIndicator color={colors.primary} />
              <Text style={styles.body}>Loading locations…</Text>
            </View>
          ) : mapPins.length === 0 ? (
            <View style={styles.mapEmpty}>
              <Text style={styles.mapEmptyIcon}>◎</Text>
              <Text style={styles.mapEmptyTitle}>Show the map</Text>
              <Text style={styles.mapEmptyBody}>
                Allow location on this phone to see where you are, then turn on sharing so the rest of the trip can
                find you.
              </Text>
              <PrimaryButton
                disabled={locating}
                label={locating ? 'Finding you…' : 'Show my location'}
                onPress={() => void locateMe()}
                testID="live-location-locate"
              />
            </View>
          ) : (
            <View style={styles.mapCard}>
              <TripMap
                height={240}
                onSelect={setSelectedId}
                pins={mapPins}
                selectedId={selectedId}
              />
              <Text style={styles.mapHint}>
                {sharingCount === 0
                  ? 'Sharing is off — only you can see this map.'
                  : selectedRow
                    ? 'Tap another pin to switch'
                    : 'Tap a pin to see who it is'}
              </Text>

              {selectedRow ? (
                <View style={styles.mapSelection} testID="live-location-selection">
                  <View style={styles.avatar}>
                    <Text style={styles.avatarText}>{initials(selectedRow.fullName)}</Text>
                  </View>
                  <View style={styles.memberText}>
                    <Text style={styles.memberName} numberOfLines={1}>
                      {selectedRow.userId === currentUserId ? 'You' : selectedRow.fullName}
                    </Text>
                    <Text style={styles.memberMeta} numberOfLines={1}>
                      {selectedRow.userId === currentUserId
                        ? formatLocationAge(selectedRow.updatedAt)
                        : `${selectedRow.distance !== null ? `${formatDistance(selectedRow.distance)} · ` : ''}${formatLocationAge(selectedRow.updatedAt)}`}
                    </Text>
                  </View>
                  {selectedRow.userId !== currentUserId && !selectedRow.lostAt ? (
                    <Pressable
                      accessibilityLabel={`Report ${selectedRow.fullName}'s phone as lost`}
                      accessibilityRole="button"
                      onPress={() => setLostTargetId(selectedRow.userId)}
                      style={({ pressed }) => [styles.mapButton, pressed ? styles.pressed : null]}
                      testID="live-location-selection-lost"
                    >
                      <Text style={styles.mapLabel}>Lost?</Text>
                    </Pressable>
                  ) : null}
                  {selectedRow.lostAt
                    && (selectedRow.userId === currentUserId || selectedRow.lostByUserId === currentUserId) ? (
                    <Pressable
                      accessibilityLabel="Mark this phone as found"
                      accessibilityRole="button"
                      disabled={lostBusy}
                      onPress={() => void clearLost(selectedRow.userId)}
                      style={({ pressed }) => [styles.mapButton, pressed ? styles.pressed : null]}
                      testID="live-location-selection-found"
                    >
                      <Text style={styles.mapLabel}>Found</Text>
                    </Pressable>
                  ) : null}
                  {selectedRow.latitude !== null && selectedRow.longitude !== null ? (
                    <Pressable
                      accessibilityLabel={`Open ${selectedRow.fullName} in a maps app`}
                      accessibilityRole="button"
                      onPress={() => void openMaps(selectedRow.latitude!, selectedRow.longitude!)}
                      style={({ pressed }) => [styles.mapButton, pressed ? styles.pressed : null]}
                      testID="live-location-selection-map"
                    >
                      <Text style={styles.mapLabel}>Open</Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
            </View>
          )}
        </View>

        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text accessibilityRole="header" style={styles.sectionTitle}>Distance alerts</Text>
            <Switch
              accessibilityLabel="Alerts when someone is more than 2 kilometres away"
              onValueChange={toggleAlerts}
              thumbColor={colors.card}
              trackColor={{ false: colors.borderStrong, true: colors.primary }}
              value={alertsEnabled}
            />
          </View>

          {!alertsEnabled ? (
            <Text style={styles.body}>
              Alerts are off on this phone. Turn them on again whenever you want to know who has drifted away.
            </Text>
          ) : separationAlerts.length > 0 ? (
            <View style={styles.alertList}>
              {separationAlerts.map((alert) => (
                <Pressable
                  accessibilityHint="Selects this person on the map"
                  accessibilityRole="button"
                  key={alert.userId}
                  onPress={() => setSelectedId(alert.userId)}
                  style={({ pressed }) => [styles.alertRow, pressed ? styles.pressed : null]}
                  testID={`live-location-separation-${alert.userId}`}
                >
                  <View style={styles.alertBadge}><Text style={styles.alertBadgeText}>!</Text></View>
                  <View style={styles.alertText}>
                    <Text style={styles.alertTitle}>
                      {alert.fullName} is {formatDistance(alert.distance)}
                    </Text>
                    <Text style={styles.alertBody}>More than 2 km from you · tap to show on the map</Text>
                  </View>
                </Pressable>
              ))}
            </View>
          ) : (
            <Text style={styles.body}>
              {myPosition
                ? 'Everyone sharing right now is within 2 km of you.'
                : 'Show your location or turn on sharing to compare distances.'}
            </Text>
          )}

          <Text style={styles.shareNote}>
            Distances are recalculated every 5 seconds from the latest positions on this phone. Everyone on the
            trip can turn alerts off for their own phone.
          </Text>
        </View>

        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text accessibilityRole="header" style={styles.sectionTitle}>Lost phone</Text>
            <Switch
              accessibilityLabel="Keep my last position for 24 hours after I stop sharing"
              onValueChange={toggleKeepLast}
              thumbColor={colors.card}
              trackColor={{ false: colors.borderStrong, true: colors.primary }}
              value={keepLast}
            />
          </View>

          <Text style={styles.body}>
            {keepLast
              ? 'On. If you stop sharing, your last position stays on the trip for 24 hours — helpful when a phone is lost, stolen or runs out of battery.'
              : 'Off. When you stop sharing, your saved position is deleted straight away.'}
          </Text>

          <Text style={styles.shareNote}>
            To find someone else’s phone, tap their pin on the map and choose “Lost?”. The trip sees the last
            position they already chose to share — nothing is tracked in the background, and the alert clears
            itself after 24 hours.
          </Text>
        </View>

        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text accessibilityRole="header" style={styles.sectionTitle}>On this trip</Text>
            <View style={styles.countPill}>
              <Text style={styles.countText}>
                {sharingCount} of {rows.length} sharing
              </Text>
            </View>
          </View>

          {isPending ? (
            <View style={styles.loadingCard}>
              <ActivityIndicator color={colors.primary} />
              <Text style={styles.body}>Loading locations…</Text>
            </View>
          ) : error ? (
            <View style={styles.errorCard}>
              <Text accessibilityRole="alert" style={styles.body}>Couldn’t load locations.</Text>
              <Pressable accessibilityRole="button" onPress={() => void refetch()} testID="live-location-retry">
                <Text style={styles.retryLabel}>Try again</Text>
              </Pressable>
            </View>
          ) : rows.length === 0 ? (
            <Text style={styles.body}>No members on this trip yet.</Text>
          ) : (
            <View style={styles.list}>
              {rows.map((row) => {
                const mine = row.userId === currentUserId;
                const hasPosition = row.latitude !== null && row.longitude !== null;
                const age = formatLocationAge(row.updatedAt);
                const lastSeen = formatLastSeen(row.lastSeenAt ?? row.updatedAt);
                const subtitle = !hasPosition
                  ? mine
                    ? 'Turn on sharing to be visible'
                    : 'Not sharing location'
                  : row.isRetained
                    ? `Stopped sharing · ${lastSeen}`
                    : mine
                      ? age
                      : row.distance !== null
                        ? `${formatDistance(row.distance)} · ${age}`
                        : age;

                return (
                  <View key={row.userId} style={styles.memberCard} testID={`live-location-member-${row.userId}`}>
                    <View style={styles.avatar}>
                      <Text style={styles.avatarText}>{initials(row.fullName)}</Text>
                    </View>
                    <View style={styles.memberText}>
                      <Text style={styles.memberName} numberOfLines={1}>
                        {mine ? 'You' : row.fullName}
                        {row.isActive ? '' : ' · inactive'}
                      </Text>
                      <Text style={[styles.memberMeta, row.isSharing ? styles.memberMetaLive : null]} numberOfLines={2}>
                        {subtitle}
                      </Text>
                      {row.sosAt ? (
                        <Text style={styles.memberSos}>SOS · {formatSosAge(row.sosAt)}</Text>
                      ) : null}
                      {row.lostAt ? (
                        <Text style={styles.memberLost}>Phone reported lost</Text>
                      ) : null}
                    </View>
                    {(row.isSharing || row.isRetained) && hasPosition && !mine ? (
                      <Pressable
                        accessibilityLabel={`Open ${row.fullName} on the map`}
                        accessibilityRole="button"
                        onPress={() => void openMaps(row.latitude!, row.longitude!)}
                        style={({ pressed }) => [styles.mapButton, pressed ? styles.pressed : null]}
                        testID={`live-location-map-${row.userId}`}
                      >
                        <Text style={styles.mapLabel}>Map</Text>
                      </Pressable>
                    ) : (
                      <View style={styles.statusDotWrap}>
                        <View style={[styles.statusDot, row.isSharing ? styles.statusDotLive : styles.statusDotOff]} />
                      </View>
                    )}
                  </View>
                );
              })}
            </View>
          )}
        </View>

        <Text style={styles.footer}>
          Only members of this trip can see these positions. Location is never shared with other trips or shown in
          reports. Android may keep a location icon in the status bar while sharing is on.
        </Text>
      </ScrollView>

      <Modal
        animationType="fade"
        onRequestClose={() => setShowSosConfirm(false)}
        transparent
        visible={showSosConfirm}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text accessibilityRole="header" style={styles.modalTitle}>Send an SOS to this trip?</Text>
            <Text style={styles.modalBody}>
              Everyone on “{tripName}” will see an emergency alert with your position. Only use this when you
              genuinely need help.
            </Text>
            <PrimaryButton
              label={sosBusy ? 'Sending…' : 'Send SOS'}
              loading={sosBusy}
              onPress={() => void sendSos()}
              testID="live-location-sos-confirm"
            />
            <PrimaryButton
              label="Cancel"
              onPress={() => setShowSosConfirm(false)}
              testID="live-location-sos-cancel"
              variant="ghost"
            />
          </View>
        </View>
      </Modal>

      <Modal
        animationType="fade"
        onRequestClose={() => setLostTargetId(null)}
        transparent
        visible={Boolean(lostTarget)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text accessibilityRole="header" style={styles.modalTitle}>
              Report {lostTarget?.fullName.split(' ')[0]}’s phone as lost?
            </Text>
            <Text style={styles.modalBody}>
              The trip will see the last position this phone already shared, with its age. Nothing new is
              collected and nothing runs in the background. The alert clears on its own after 24 hours, or as
              soon as the phone shares again.
            </Text>
            <PrimaryButton
              disabled={lostBusy}
              label={lostBusy ? 'Reporting…' : 'Report lost'}
              loading={lostBusy}
              onPress={() => void reportLost()}
              testID="live-location-lost-confirm"
            />
            <PrimaryButton
              label="Cancel"
              onPress={() => setLostTargetId(null)}
              testID="live-location-lost-cancel"
              variant="ghost"
            />
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { backgroundColor: colors.background, flex: 1 },
  content: { gap: spacing.md, paddingBottom: spacing.xxl, paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
  topBar: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between', paddingTop: spacing.sm },
  backButton: { justifyContent: 'center', minHeight: 48, paddingRight: spacing.md },
  backLabel: { color: colors.primaryDark, fontSize: 15, fontWeight: '800' },
  pressed: { opacity: 0.75 },
  tripPill: {
    backgroundColor: colors.primarySoft,
    borderRadius: radius.pill,
    maxWidth: 220,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  tripPillText: { color: colors.primaryDark, fontSize: 12, fontWeight: '800' },
  heading: { gap: spacing.xs },
  title: { color: colors.foreground, fontSize: 28, fontWeight: '800', letterSpacing: -0.6 },
  subtitle: { color: colors.mutedForeground, fontSize: 14, lineHeight: 21 },
  shareCard: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radius.card,
    borderWidth: 1,
    gap: spacing.sm,
    padding: spacing.md,
    ...shadow.card,
  },
  shareTopRow: { alignItems: 'center', flexDirection: 'row', gap: spacing.md, justifyContent: 'space-between' },
  shareText: { flex: 1, gap: 2 },
  shareTitle: { color: colors.foreground, fontSize: 16, fontWeight: '800' },
  shareState: { color: colors.mutedForeground, fontSize: 12, lineHeight: 17 },
  shareNote: { color: colors.subtle, fontSize: 11, lineHeight: 16 },
  message: { color: colors.destructive, fontSize: 12, fontWeight: '600', lineHeight: 17 },
  settingsButton: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    backgroundColor: colors.primarySoft,
    borderRadius: radius.input,
    justifyContent: 'center',
    minHeight: 40,
    paddingHorizontal: spacing.md,
  },
  settingsLabel: { color: colors.primaryDark, fontSize: 13, fontWeight: '800' },
  section: { gap: spacing.sm, marginTop: spacing.xs },
  sectionHeader: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between' },
  sectionTitle: { color: colors.foreground, fontSize: 20, fontWeight: '800', letterSpacing: -0.2 },
  countPill: {
    backgroundColor: colors.muted,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xxs,
  },
  countText: { color: colors.mutedForeground, fontSize: 11, fontWeight: '700' },
  mapCard: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radius.card,
    borderWidth: 1,
    gap: spacing.sm,
    overflow: 'hidden',
    padding: spacing.sm,
    ...shadow.card,
  },
  mapHint: { color: colors.subtle, fontSize: 11, paddingHorizontal: spacing.xs, textAlign: 'center' },
  mapSelection: {
    alignItems: 'center',
    backgroundColor: colors.muted,
    borderRadius: radius.input,
    flexDirection: 'row',
    gap: spacing.sm,
    padding: spacing.sm,
  },
  mapEmpty: {
    alignItems: 'center',
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radius.card,
    borderWidth: 1,
    gap: spacing.xs,
    padding: spacing.lg,
    ...shadow.card,
  },
  mapEmptyIcon: { color: colors.secondary, fontSize: 28, fontWeight: '800' },
  mapEmptyTitle: { color: colors.foreground, fontSize: 15, fontWeight: '800', textAlign: 'center' },
  mapEmptyBody: { color: colors.mutedForeground, fontSize: 12, lineHeight: 18, textAlign: 'center' },
  loadingCard: {
    alignItems: 'center',
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radius.card,
    borderWidth: 1,
    flexDirection: 'row',
    gap: spacing.sm,
    justifyContent: 'center',
    minHeight: 88,
  },
  errorCard: {
    backgroundColor: colors.card,
    borderColor: colors.destructiveSoft,
    borderRadius: radius.card,
    borderWidth: 1,
    gap: spacing.sm,
    padding: spacing.md,
  },
  retryLabel: { color: colors.primaryDark, fontSize: 13, fontWeight: '800' },
  body: { color: colors.mutedForeground, fontSize: 14, lineHeight: 20 },
  list: { gap: spacing.sm },
  memberCard: {
    alignItems: 'center',
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radius.input,
    borderWidth: 1,
    flexDirection: 'row',
    gap: spacing.sm,
    padding: spacing.sm,
  },
  avatar: {
    alignItems: 'center',
    backgroundColor: colors.primarySoft,
    borderRadius: radius.pill,
    height: 40,
    justifyContent: 'center',
    width: 40,
  },
  avatarText: { color: colors.primaryDark, fontSize: 14, fontWeight: '900' },
  memberText: { flex: 1, gap: 1 },
  memberName: { color: colors.foreground, fontSize: 14, fontWeight: '800' },
  memberMeta: { color: colors.mutedForeground, fontSize: 12, lineHeight: 17 },
  memberMetaLive: { color: colors.success, fontWeight: '700' },
  mapButton: {
    alignItems: 'center',
    backgroundColor: colors.primarySoft,
    borderRadius: radius.input,
    justifyContent: 'center',
    minHeight: 40,
    paddingHorizontal: spacing.md,
  },
  mapLabel: { color: colors.primaryDark, fontSize: 13, fontWeight: '800' },
  statusDotWrap: { paddingHorizontal: spacing.sm },
  statusDot: { borderRadius: radius.pill, height: 10, width: 10 },
  statusDotLive: { backgroundColor: colors.success },
  statusDotOff: { backgroundColor: colors.subtle },
  footer: { color: colors.subtle, fontSize: 11, lineHeight: 16, textAlign: 'center' },
  arrivalNotice: {
    backgroundColor: colors.successSoft,
    borderColor: '#A6F4C5',
    borderRadius: radius.input,
    borderWidth: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  arrivalText: { color: colors.success, fontSize: 13, fontWeight: '700' },
  sosAlert: {
    backgroundColor: colors.destructiveSoft,
    borderColor: colors.destructive,
    borderRadius: radius.card,
    borderWidth: 1,
    gap: spacing.xs,
    padding: spacing.md,
  },
  sosKicker: { color: colors.destructive, fontSize: 11, fontWeight: '900', letterSpacing: 1 },
  sosTitle: { color: colors.ink, fontSize: 18, fontWeight: '900', letterSpacing: -0.3 },
  sosBody: { color: '#7A271A', fontSize: 13, lineHeight: 19 },
  sosNote: { color: colors.ink, fontSize: 13, fontStyle: 'italic', lineHeight: 19 },
  sosAction: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    backgroundColor: colors.destructive,
    borderRadius: radius.input,
    justifyContent: 'center',
    minHeight: 40,
    paddingHorizontal: spacing.md,
  },
  sosActionLabel: { color: colors.onPrimary, fontSize: 13, fontWeight: '800' },
  sosMine: {
    backgroundColor: colors.warningSoft,
    borderColor: '#FEC84B',
    borderRadius: radius.card,
    borderWidth: 1,
    gap: spacing.xs,
    padding: spacing.md,
  },
  sosTriggerCard: {
    alignItems: 'center',
    backgroundColor: colors.card,
    borderColor: '#FDA29B',
    borderRadius: radius.card,
    borderWidth: 1,
    flexDirection: 'row',
    gap: spacing.md,
    padding: spacing.md,
    ...shadow.card,
  },
  sosTriggerText: { flex: 1, gap: 2 },
  sosTriggerTitle: { color: colors.foreground, fontSize: 16, fontWeight: '800' },
  sosTriggerBody: { color: colors.mutedForeground, fontSize: 12, lineHeight: 17 },
  sosButton: {
    alignItems: 'center',
    backgroundColor: colors.destructive,
    borderRadius: radius.pill,
    height: 62,
    justifyContent: 'center',
    width: 62,
    ...shadow.card,
  },
  sosButtonText: { color: colors.onPrimary, fontSize: 17, fontWeight: '900', letterSpacing: 0.5 },
  alertList: { gap: spacing.sm },
  alertRow: {
    alignItems: 'center',
    backgroundColor: colors.warningSoft,
    borderColor: '#FEC84B',
    borderRadius: radius.input,
    borderWidth: 1,
    flexDirection: 'row',
    gap: spacing.sm,
    padding: spacing.sm,
  },
  alertBadge: {
    alignItems: 'center',
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    height: 28,
    justifyContent: 'center',
    width: 28,
  },
  alertBadgeText: { color: colors.ink, fontSize: 15, fontWeight: '900' },
  alertText: { flex: 1, gap: 1 },
  alertTitle: { color: colors.foreground, fontSize: 13, fontWeight: '800' },
  alertBody: { color: colors.gold, fontSize: 11, lineHeight: 16 },
  memberSos: { color: colors.destructive, fontSize: 11, fontWeight: '900' },
  memberLost: { color: colors.gold, fontSize: 11, fontWeight: '800' },
  lostAlert: {
    backgroundColor: colors.warningSoft,
    borderColor: '#FEC84B',
    borderRadius: radius.card,
    borderWidth: 1,
    gap: spacing.xs,
    padding: spacing.md,
  },
  lostKicker: { color: colors.gold, fontSize: 11, fontWeight: '900', letterSpacing: 1 },
  lostTitle: { color: colors.ink, fontSize: 18, fontWeight: '900', letterSpacing: -0.3 },
  lostBody: { color: '#7A2E0E', fontSize: 13, lineHeight: 19 },
  lostMeta: { color: colors.gold, fontSize: 11, fontWeight: '700' },
  lostActions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.xs },
  lostAction: {
    alignItems: 'center',
    backgroundColor: colors.card,
    borderColor: '#FEC84B',
    borderRadius: radius.input,
    borderWidth: 1,
    justifyContent: 'center',
    minHeight: 38,
    paddingHorizontal: spacing.md,
  },
  lostActionLabel: { color: colors.gold, fontSize: 12, fontWeight: '800' },
  lostClear: {
    alignItems: 'center',
    backgroundColor: colors.success,
    borderRadius: radius.input,
    justifyContent: 'center',
    minHeight: 38,
    paddingHorizontal: spacing.md,
  },
  lostClearLabel: { color: colors.onPrimary, fontSize: 12, fontWeight: '800' },
  modalBackdrop: {
    alignItems: 'center',
    backgroundColor: colors.overlay,
    flex: 1,
    justifyContent: 'center',
    padding: spacing.lg,
  },
  modalCard: {
    backgroundColor: colors.card,
    borderRadius: radius.sheet,
    gap: spacing.md,
    padding: spacing.lg,
    width: '100%',
    ...shadow.raised,
  },
  modalTitle: { color: colors.foreground, fontSize: 22, fontWeight: '800', letterSpacing: -0.3 },
  modalBody: { color: colors.mutedForeground, fontSize: 14, lineHeight: 21 },
});
