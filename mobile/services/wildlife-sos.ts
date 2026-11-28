import { requireOptionalNativeModule } from 'expo';
import * as Location from 'expo-location';
import { Platform } from 'react-native';
import type { SosFix } from './api';

type TileModule = {
  consumeActivation(): boolean;
  addTile(label: string): Promise<'added' | 'dismissed' | 'manual'>;
  addListener(event: 'onActivation', listener: () => void): { remove(): void };
};

export const sosTile = Platform.OS === 'android' ? requireOptionalNativeModule<TileModule>('WildlifeSos') : null;

export async function getEmergencyFix(signal: AbortSignal): Promise<SosFix> {
  const permission = await Location.getForegroundPermissionsAsync();
  if (!permission.granted) throw new Error('Allow location access in Profile before using Wildlife SOS.');
  if (!(await Location.hasServicesEnabledAsync())) throw new Error('Turn on location services and try again.');
  if (signal.aborted) throw new Error('The request was cancelled.');

  const requestedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: () => void = () => {};
  try {
    const options = {
      accuracy: Location.Accuracy.High, mayShowUserSettingsDialog: false,
      ...(Platform.OS === 'web' && { maximumAge: 0 }),
      ...(Platform.OS === 'android' && { timeInterval: 0 }),
    };
    const { coords, timestamp } = await Promise.race([
      Location.getCurrentPositionAsync(options),
      new Promise<never>((_, reject) => {
        abort = () => reject(new Error('The request was cancelled.'));
        signal.addEventListener('abort', abort, { once: true });
        timer = setTimeout(() => reject(new Error('Could not get a current location. Move to a safe spot and retry.')), 18000);
      }),
    ]);
    if (coords.accuracy == null || coords.accuracy <= 0 || coords.accuracy > 10000
      || !Number.isFinite(timestamp) || timestamp < requestedAt) {
      throw new Error('Could not get a current location. Move to a safe spot and retry.');
    }
    return { lat: coords.latitude, lon: coords.longitude, accuracy_m: coords.accuracy, acquired_at: new Date(timestamp).toISOString() };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}
