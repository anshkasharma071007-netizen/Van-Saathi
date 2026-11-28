import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'expo-location') return nextResolve('data:text/javascript,' + encodeURIComponent(`
      export const Accuracy = { Balanced: 3, High: 4 };
      export const getForegroundPermissionsAsync = () => globalThis.locationMock.getPermission();
      export const requestForegroundPermissionsAsync = () => globalThis.locationMock.requestPermission();
      export const hasServicesEnabledAsync = () => globalThis.locationMock.services;
      export const enableNetworkProviderAsync = () => globalThis.locationMock.enableServices();
      export const getCurrentPositionAsync = (options) => globalThis.locationMock.getPosition(options);
    `), context);
    if (specifier === 'expo') return nextResolve('data:text/javascript,export const requireOptionalNativeModule = () => null', context);
    if (specifier === 'react-native') return nextResolve('data:text/javascript,' + encodeURIComponent(`
      export const Platform = { OS: 'android' };
      export const Linking = { openSettings: () => globalThis.locationMock.openSettings() };
    `), context);
    return nextResolve(specifier, context);
  },
});
const { getCurrentCoordinates, LocationPermissionError, openLocationSettings } = await import('../services/device-location.ts');
const { getEmergencyFix } = await import('../services/wildlife-sos.ts');
const { Platform } = await import('react-native');
hooks.deregister();
const granted = { granted: true, canAskAgain: true };

test('current location asks for permission before trying to read GPS', async () => {
  const steps = [];
  globalThis.locationMock = {
    services: true,
    getPermission: () => ({ granted: false, canAskAgain: true }),
    requestPermission: () => { steps.push('request'); return granted; },
    getPosition: () => { steps.push('read'); return { coords: { latitude: 28.5, longitude: 77.5 } }; },
  };
  assert.deepEqual(await getCurrentCoordinates(), { lat: 28.5, lon: 77.5 });
  assert.deepEqual(steps, ['request', 'read']);
});

test('permanent denial exposes Settings without requesting again', async () => {
  let opened = false;
  globalThis.locationMock = {
    getPermission: () => ({ granted: false, canAskAgain: false }),
    requestPermission: () => assert.fail('Must not request again'),
    openSettings: () => { opened = true; },
  };
  await assert.rejects(getCurrentCoordinates(), error => error instanceof LocationPermissionError && !error.canAskAgain);
  await openLocationSettings();
  assert.equal(opened, true);
});

test('Android prompts to enable services and falls back when the prompt is declined', async () => {
  globalThis.locationMock = {
    services: false,
    getPermission: () => granted,
    enableServices: () => { globalThis.locationMock.services = true; },
    getPosition: () => ({ coords: { latitude: 1, longitude: 2 } }),
  };
  assert.deepEqual(await getCurrentCoordinates(), { lat: 1, lon: 2 });
  globalThis.locationMock.services = false;
  globalThis.locationMock.enableServices = () => { throw new Error('Cancelled'); };
  await assert.rejects(getCurrentCoordinates(), /Turn on location services/);
});

test('SOS denies ungranted permissions and rejects old fixes instead of falling back', async () => {
  const { signal } = new AbortController();
  globalThis.locationMock = {
    getPermission: () => ({ granted: false, canAskAgain: true }),
    getPosition: () => assert.fail('GPS must not run without permission'),
  };
  await assert.rejects(getEmergencyFix(signal), /Allow location access in Profile/);
  globalThis.locationMock = {
    services: true, getPermission: () => granted,
    getPosition: () => ({ coords: { latitude: 28.5, longitude: 77.5, accuracy: 15 }, timestamp: Date.now() - 5000 }),
  };
  await assert.rejects(getEmergencyFix(signal), /Could not get a current location/);
});

test('SOS requests an uncached web location and forwards its accuracy and timestamp', async () => {
  const { signal } = new AbortController();
  Platform.OS = 'web';
  let timestamp;
  globalThis.locationMock = {
    services: true, getPermission: () => granted,
    getPosition: options => {
      assert.equal(options.maximumAge, 0);
      timestamp = Date.now();
      return { coords: { latitude: 28.5, longitude: 77.5, accuracy: 15 }, timestamp };
    },
  };
  try {
    assert.deepEqual(await getEmergencyFix(signal), {
      lat: 28.5, lon: 77.5, accuracy_m: 15, acquired_at: new Date(timestamp).toISOString(),
    });
  } finally {
    Platform.OS = 'android';
  }
});
