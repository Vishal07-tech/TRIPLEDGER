import * as SecureStore from 'expo-secure-store';

import {
  getKeepLastLocationEnabled,
  getSeparationAlertsEnabled,
  setKeepLastLocationEnabled,
  setSeparationAlertsEnabled,
} from './alertPreferences';

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
}));

describe('separation alert preference', () => {
  beforeEach(() => jest.clearAllMocks());

  it('defaults to on and remembers switching off per trip', async () => {
    jest.mocked(SecureStore.getItemAsync).mockResolvedValue(null);
    await expect(getSeparationAlertsEnabled('trip-1')).resolves.toBe(true);
    expect(SecureStore.getItemAsync).toHaveBeenCalledWith('sutrula.separation.trip-1');

    await setSeparationAlertsEnabled('trip-1', false);
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith('sutrula.separation.trip-1', 'off');

    jest.mocked(SecureStore.getItemAsync).mockResolvedValue('off');
    await expect(getSeparationAlertsEnabled('trip-1')).resolves.toBe(false);
  });

  it('falls back to on when storage is unavailable', async () => {
    jest.mocked(SecureStore.getItemAsync).mockRejectedValue(new Error('keystore unavailable'));
    await expect(getSeparationAlertsEnabled('trip-1')).resolves.toBe(true);
    await expect(setSeparationAlertsEnabled('trip-1', false)).resolves.toBeUndefined();
  });

  it('sanitises the trip id before using it as a key', async () => {
    jest.mocked(SecureStore.getItemAsync).mockResolvedValue('on');
    await getSeparationAlertsEnabled('a/b c');
    expect(SecureStore.getItemAsync).toHaveBeenCalledWith('sutrula.separation.abc');
  });
});

describe('keep last position preference', () => {
  beforeEach(() => jest.clearAllMocks());

  it('defaults to off and remembers turning it on', async () => {
    jest.mocked(SecureStore.getItemAsync).mockResolvedValue(null);
    await expect(getKeepLastLocationEnabled('trip-1')).resolves.toBe(false);
    expect(SecureStore.getItemAsync).toHaveBeenCalledWith('sutrula.keep-last.trip-1');

    await setKeepLastLocationEnabled('trip-1', true);
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith('sutrula.keep-last.trip-1', 'on');

    jest.mocked(SecureStore.getItemAsync).mockResolvedValue('on');
    await expect(getKeepLastLocationEnabled('trip-1')).resolves.toBe(true);
  });

  it('stays off when storage is unavailable', async () => {
    jest.mocked(SecureStore.getItemAsync).mockRejectedValue(new Error('keystore unavailable'));
    await expect(getKeepLastLocationEnabled('trip-1')).resolves.toBe(false);
    await expect(setKeepLastLocationEnabled('trip-1', true)).resolves.toBeUndefined();
  });
});
