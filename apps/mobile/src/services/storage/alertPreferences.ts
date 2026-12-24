import * as SecureStore from 'expo-secure-store';

function keyFor(tripId: string) {
  const safe = tripId.replace(/[^A-Za-z0-9._-]/g, '');
  return `sutrula.separation.${safe || 'trip'}`;
}

function keepKeyFor(tripId: string) {
  const safe = tripId.replace(/[^A-Za-z0-9._-]/g, '');
  return `sutrula.keep-last.${safe || 'trip'}`;
}

/**
 * Separation alerts are a per-device comfort setting: each traveller decides
 * for themselves whether their phone should point out people who are far away.
 * Default is on, because that is the reason the feature exists.
 */
export async function getSeparationAlertsEnabled(tripId: string): Promise<boolean> {
  try {
    return (await SecureStore.getItemAsync(keyFor(tripId))) !== 'off';
  } catch {
    return true;
  }
}

export async function setSeparationAlertsEnabled(tripId: string, enabled: boolean): Promise<void> {
  try {
    await SecureStore.setItemAsync(keyFor(tripId), enabled ? 'on' : 'off');
  } catch {
    // If the preference cannot be saved it simply stays on for this session.
  }
}

/**
 * “Keep my last position for 24 hours” is opt-in on this phone: when it is on,
 * stopping sharing leaves the last spot with the trip instead of deleting it,
 * so a lost or stolen phone can still be traced. Off by default.
 */
export async function getKeepLastLocationEnabled(tripId: string): Promise<boolean> {
  try {
    return (await SecureStore.getItemAsync(keepKeyFor(tripId))) === 'on';
  } catch {
    return false;
  }
}

export async function setKeepLastLocationEnabled(tripId: string, enabled: boolean): Promise<void> {
  try {
    await SecureStore.setItemAsync(keepKeyFor(tripId), enabled ? 'on' : 'off');
  } catch {
    // Without storage the setting stays off for this session.
  }
}
