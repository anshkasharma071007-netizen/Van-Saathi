import AsyncStorage from '@react-native-async-storage/async-storage';
import { uuid } from 'expo';
import { nativeBuildVersion } from 'expo-application';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import type { DevicePushToken, NotificationChannelInput } from 'expo-notifications';
import { Platform } from 'react-native';
import { translator } from '@/i18n/translate';
import { registerPushDevice, unregisterPushDevice, type CitizenAccess } from '@/services/api';

const installationKey = 'forest-guard.push-installation';
export const supportsPush = Platform.OS === 'android' && Constants.executionEnvironment !== ExecutionEnvironment.StoreClient;
let pending: Promise<unknown> = Promise.resolve();
let installationPromise: Promise<string> | undefined;

export function installationId() {
  installationPromise ??= (async () => {
    const saved = await AsyncStorage.getItem(installationKey);
    if (saved) return saved;
    const id = uuid.v4();
    await AsyncStorage.setItem(installationKey, id);
    return id;
  })().catch(error => {
    installationPromise = undefined;
    throw error;
  });
  return installationPromise;
}

type PushLanguage = 'en' | 'hi';

export const androidChannelVersion = Number(nativeBuildVersion) >= 100 ? 2 : 1;

export function proximityChannel(severity: 'moderate' | 'high') {
  return `forest-guard-proximity-${severity}-v${androidChannelVersion}`;
}

async function createChannels(notifications: typeof import('expo-notifications'), language: PushLanguage) {
  const { AndroidImportance, setNotificationChannelAsync } = notifications;
  const t = translator(language);
  const configured: [string, NotificationChannelInput][] = [
    ['forest-guard-alerts', { name: t('Forest Guard AI alerts'), importance: AndroidImportance.HIGH }],
    ['forest-guard-reports-v1', { name: t('Report updates'), importance: AndroidImportance.DEFAULT }],
    ['forest-guard-nearby-v1', { name: t('Nearby wildlife warnings'), importance: AndroidImportance.DEFAULT }],
    [proximityChannel('moderate'), { name: t('Moderate-risk proximity warnings'),
      importance: AndroidImportance.HIGH, enableVibrate: true, vibrationPattern: [0, 240, 150, 240],
      ...(androidChannelVersion === 2 ? { sound: 'wildlife_warning.wav' } : {}) }],
    [proximityChannel('high'), { name: t('High-risk proximity warnings'),
      importance: AndroidImportance.HIGH, enableVibrate: true, vibrationPattern: [0, 440, 180, 440, 180, 440],
      ...(androidChannelVersion === 2 ? { sound: 'wildlife_urgent.wav' } : {}) }],
  ];
  for (const [id, channel] of configured) await setNotificationChannelAsync(id, channel);
}

export async function preparePushChannels(language: PushLanguage, prompt = false, signal?: AbortSignal) {
  if (!supportsPush || signal?.aborted) return false;
  const notifications = await import('expo-notifications');
  await createChannels(notifications, language);
  let permission = await notifications.getPermissionsAsync();
  if (!permission.granted && permission.canAskAgain && prompt && !signal?.aborted) {
    permission = await notifications.requestPermissionsAsync();
  }
  return permission.granted && !signal?.aborted;
}

export function syncPushDevice(access: CitizenAccess, enabled: boolean, language: PushLanguage, prompt = false, nativeToken?: DevicePushToken) {
  const operation = pending.then(async () => {
    if (!supportsPush || access.signal?.aborted) return false;
    const installation = await installationId();
    const remove = async () => {
      if (!access.signal?.aborted) await unregisterPushDevice(access, installation);
      return false;
    };
    if (!enabled) return remove();
    if (!(await preparePushChannels(language, prompt, access.signal))) return remove();
    const notifications = await import('expo-notifications');
    const projectId = Constants.easConfig?.projectId ?? Constants.expoConfig?.extra?.eas?.projectId;
    if (!projectId) throw new Error('This Android build needs an EAS project ID to receive notifications.');
    const token = await notifications.getExpoPushTokenAsync({ projectId, devicePushToken: nativeToken });
    if (access.signal?.aborted) return false;
    await registerPushDevice(access, installation, token.data, androidChannelVersion, language);
    return true;
  });
  pending = operation.catch(() => undefined);
  return operation;
}

export async function clearDeviceNotifications() {
  if (!supportsPush) return;
  const notifications = await import('expo-notifications');
  notifications.clearLastNotificationResponse();
  await notifications.dismissAllNotificationsAsync();
}
