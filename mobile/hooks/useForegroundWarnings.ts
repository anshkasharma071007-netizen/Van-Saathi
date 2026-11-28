import * as Location from 'expo-location';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { checkForegroundWarnings, type CitizenAccess } from '@/services/api';

const CHECK_INTERVAL_MS = 45000;
const MAX_FIX_AGE_MS = 90000;
const MAX_ACCURACY_M = 200;

export function useForegroundWarnings(access: CitizenAccess, enabled: boolean,
  receive: (items: Record<string, unknown>[]) => void) {
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let watch: Location.LocationSubscription | undefined;
    let latest: Location.LocationObject | undefined;
    let lastCheck = -Infinity;
    let checking = false;

    async function check() {
      if (controller.signal.aborted || access.signal?.aborted || AppState.currentState !== 'active'
          || !latest || checking || Date.now() - lastCheck < CHECK_INTERVAL_MS
          || Date.now() - latest.timestamp > MAX_FIX_AGE_MS) return;
      const { latitude, longitude, accuracy } = latest.coords;
      if (accuracy == null || accuracy > MAX_ACCURACY_M) return;
      checking = true;
      lastCheck = Date.now();
      try {
        const items = await checkForegroundWarnings(access, { lat: latitude, lon: longitude }, accuracy, controller.signal);
        if (!controller.signal.aborted && !access.signal?.aborted && AppState.currentState === 'active') receive(items);
      } catch {
        // Resume checks on the next interval after a transient error.
      } finally {
        checking = false;
      }
    }

    function stop() {
      controller.abort();
      watch?.remove();
      watch = undefined;
    }

    async function start() {
      const permission = await Location.getForegroundPermissionsAsync();
      if (controller.signal.aborted || !permission.granted || AppState.currentState !== 'active') return;
      const subscription = await Location.watchPositionAsync({
        accuracy: Location.Accuracy.Balanced, timeInterval: 30000, distanceInterval: 0,
      }, (fix) => {
        if (controller.signal.aborted || AppState.currentState !== 'active') return;
        latest = fix;
        void check();
      });
      if (controller.signal.aborted) subscription.remove();
      else watch = subscription;
    }

    void start().catch(() => {});
    const interval = setInterval(() => void check(), CHECK_INTERVAL_MS);
    const appState = AppState.addEventListener('change', state => {
      if (state !== 'active') stop();
    });
    access.signal?.addEventListener('abort', stop, { once: true });
    return () => {
      clearInterval(interval);
      appState.remove();
      access.signal?.removeEventListener('abort', stop);
      stop();
    };
  }, [access, enabled, receive]);
}
