import { useLanguage } from '@/i18n';
import { uuid } from 'expo';
import * as Location from 'expo-location';
import { router, useRootNavigationState } from 'expo-router';
import type { NotificationResponse } from 'expo-notifications';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking, StyleSheet, Switch, Text, View } from 'react-native';
import { useCitizen } from '@/citizen-context';
import { SupportingText } from '@/components/Feedback';
import { ProximityNotice } from '@/components/ProximityNotice';
import { SectionTitle } from '@/components/SectionTitle';
import { TextAction } from '@/components/TextAction';
import { useAppActive } from '@/hooks/useAppActive';
import { useForegroundWarnings } from '@/hooks/useForegroundWarnings';
import { canSendProximityTest, getCitizenWarning, openPushEvent, sendProximityTest,
  type ProximitySeverity, type PushPreferences } from '@/services/api';
import { installationId, preparePushChannels, proximityChannel, supportsPush, syncPushDevice } from '@/services/push-device';
import { readProximityWarning, type ProximityWarning } from '@/services/proximity-warning';
import { sizing, spacing, typeScale, useTheme } from '@/theme';

const remoteEnabled = (push: PushPreferences) => push.reports || push.nearby || (push.proximity && push.saved);
const mapPath = '/(tabs)/risk-map';

export function CitizenPushCoordinator() {
  const { access, profile, selectAlertLocation } = useCitizen();
  const { language, t, term } = useLanguage();
  const ready = Boolean(useRootNavigationState()?.key);
  const active = useAppActive();
  const enabled = Boolean(profile && remoteEnabled(profile.push));
  const allowed = Boolean(profile?.location && profile.emailVerified);
  const proximity = profile?.push.proximity ?? false;
  const foreground = Boolean(supportsPush && active && allowed && proximity && profile?.push.foreground);
  const [notices, setNotices] = useState<ProximityWarning[]>([]);
  const seen = useRef(new Set<string>());
  const shown = useRef(new Set<string>());
  const handled = useRef<string | null>(null);
  const selectLocation = useRef(selectAlertLocation);
  selectLocation.current = selectAlertLocation;

  const receive = useCallback((warning: ProximityWarning) => {
    if (seen.current.has(warning.id)) return false;
    seen.current.add(warning.id);
    setNotices(current => [...current.filter(item => item.expiresAt > Date.now()), warning]
      .sort((a, b) => Number(b.severity === 'high') - Number(a.severity === 'high')));
    return true;
  }, []);

  const dismiss = useCallback(() => setNotices(current => current.slice(1)), []);
  const first = notices[0];
  useEffect(() => {
    if (!first) return;
    const timer = setTimeout(dismiss, Math.max(0, first.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [dismiss, first]);

  const onForeground = useCallback((items: Record<string, unknown>[]) => {
    let first: { data: Record<string, unknown>; warning: ProximityWarning } | undefined;
    for (const data of items) {
      const warning = readProximityWarning(data);
      if (warning && receive(warning)) first ??= { data, warning };
    }
    // A GPS result has no remote push. Play at most one native notification for the batch.
    if (!supportsPush || !first) return;
    const { data, warning } = first;
    void import('expo-notifications').then(async notifications => {
      const channelId = proximityChannel(warning.severity);
      const permission = await notifications.getPermissionsAsync();
      if (!permission.granted || !(await notifications.getNotificationChannelAsync(channelId))
          || access.signal?.aborted || AppState.currentState !== 'active') return;
      const title = warning.severity === 'high' ? t('Urgent Wildlife Alert') : t('Nearby Wildlife Warning');
      const animal = term('species', warning.species ?? '', 'Wildlife');
      await notifications.scheduleNotificationAsync({
        identifier: warning.id,
        content: { title, body: t('Verified sighting reported nearby · {animal}', { animal }),
          data: { ...data, local_citizen: profile?.id } },
        trigger: { channelId },
      });
    }).catch(() => {});
  }, [access, profile?.id, receive, t, term]);
  // Updating notification copy must not restart the GPS subscription.
  const latestForegroundHandler = useRef(onForeground);
  latestForegroundHandler.current = onForeground;
  const receiveForeground = useCallback((items: Record<string, unknown>[]) => latestForegroundHandler.current(items), []);
  useForegroundWarnings(access, foreground, receiveForeground);

  useEffect(() => {
    if (foreground && !enabled) void preparePushChannels(language, false, access.signal).catch(() => {});
  }, [access, enabled, foreground, language]);

  useEffect(() => {
    if (!supportsPush || !active || !allowed || !enabled) return;
    let stop: (() => void) | undefined;
    let stopped = false;
    void syncPushDevice(access, true, language).catch(() => {});
    void import('expo-notifications').then(notifications => {
      if (stopped) return;
      const subscription = notifications.addPushTokenListener(token => {
        void syncPushDevice(access, true, language, false, token).catch(() => {});
      });
      stop = () => subscription.remove();
    }).catch(() => {});
    return () => { stopped = true; stop?.(); };
  }, [access, active, allowed, enabled, language]);

  useEffect(() => {
    if (!supportsPush || !ready || !allowed) return;
    let stopped = false;
    let cleanup: (() => void) | undefined;
    void import('expo-notifications').then(notifications => {
      if (stopped) return;
      notifications.setNotificationHandler({
        handleNotification: async ({ request }) => {
          const data = request.content.data;
          const warning = readProximityWarning(data);
          const targeted = data?.local_citizen === undefined || data.local_citizen === profile?.id;
          const urgent = Boolean(warning && targeted && (proximity || warning.test) && !shown.current.has(warning.id));
          if (urgent && warning) shown.current.add(warning.id);
          const present = urgent || data?.kind === 'map';
          return { shouldShowBanner: present, shouldShowList: present, shouldPlaySound: urgent, shouldSetBadge: false };
        },
      });
      const open = async (response: NotificationResponse) => {
        const request = response.notification.request;
        if (handled.current === request.identifier) return;
        handled.current = request.identifier;
        const data = request.content.data;
        const { id } = data ?? {};
        if (typeof id !== 'string') return;
        try {
          if (data?.local_citizen !== undefined) {
            const warning = readProximityWarning(data);
            if (data.local_citizen !== profile?.id || !warning?.alertId) return;
            await getCitizenWarning(access, warning.alertId);
            if (!stopped && !access.signal?.aborted) router.push({
              pathname: '/warning-detail', params: { id: String(warning.alertId) },
            });
            return;
          }
          const target = await openPushEvent(access, id);
          if (stopped || access.signal?.aborted) return;
          if (target.screen === 'report') {
            router.push({ pathname: '/report-detail', params: { code: target.code } });
          } else if (target.screen === 'test') {
            const warning = readProximityWarning(data);
            if (warning) receive(warning);
          } else if (target.screen === 'warning') {
            router.push({ pathname: '/warning-detail', params: { id: String(target.alertId) } });
          } else {
            selectLocation.current({ source: 'saved' });
            router.push({ pathname: mapPath, params: { alert: String(target.alertId) } });
          }
        } catch { /* Stale alerts and signed-out notifications grant no access. */ }
        finally { if (!stopped) notifications.clearLastNotificationResponse(); }
      };
      const tapped = notifications.addNotificationResponseReceivedListener(response => void open(response));
      const received = notifications.addNotificationReceivedListener(({ request }) => {
        const data = request.content.data;
        const warning = readProximityWarning(data);
        if (!warning || data?.local_citizen !== undefined || (!warning.test && !proximity)) return;
        void openPushEvent(access, warning.id).then(target => {
          if (!stopped && !access.signal?.aborted && AppState.currentState === 'active'
              && (target.screen === 'warning' || target.screen === 'test')) receive(warning);
        }).catch(() => {});
      });
      cleanup = () => {
        tapped.remove();
        received.remove();
        notifications.setNotificationHandler(null);
      };
      const last = notifications.getLastNotificationResponse();
      if (last) void open(last);
    }).catch(() => {});
    return () => { stopped = true; cleanup?.(); };
  }, [access, allowed, profile?.id, proximity, ready, receive]);

  return first && (proximity || first.test) && first.expiresAt > Date.now()
    ? <ProximityNotice warning={first} dismiss={dismiss} /> : null;
}

export function PushSettings() {
  const { language, t, errorText } = useLanguage();
  const { access, profile, savePush } = useCitizen();
  const { colors } = useTheme();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [testEnabled, setTestEnabled] = useState(false);
  const supported = supportsPush && profile?.emailVerified;

  useEffect(() => {
    if (!supported) return;
    let stopped = false;
    void canSendProximityTest(access).then(enabled => {
      if (!stopped) setTestEnabled(enabled);
    }).catch(() => {});
    return () => { stopped = true; };
  }, [access, supported]);

  if (!profile?.emailVerified) return null;
  if (!supportsPush) return <>
    <SectionTitle title={t('Device alerts')} />
    <SupportingText>{t('Use the Forest Guard AI Android development build to receive push notifications.')}</SupportingText>
  </>;

  const preferences = profile.push;
  const enabled = remoteEnabled(preferences) || (preferences.proximity && preferences.foreground);
  async function update(next: PushPreferences, save: boolean) {
    if (busy) return;
    setBusy(true);
    setNotice('');
    setError(false);
    setBlocked(false);
    try {
      if (next.proximity && next.foreground && (!save || !preferences.proximity || !preferences.foreground)) {
        let permission = await Location.getForegroundPermissionsAsync();
        if (!permission.granted && permission.canAskAgain) permission = await Location.requestForegroundPermissionsAsync();
        if (!permission.granted) {
          setBlocked(!permission.canAskAgain);
          setNotice('Allow location while using the app to enable foreground monitoring.');
          return;
        }
      }
      if (save) await savePush(next);
      const remote = remoteEnabled(next);
      const wantsForeground = next.proximity && next.foreground;
      let permitted = false;
      if (remote) {
        permitted = await syncPushDevice(access, true, language, true);
      } else {
        if (remoteEnabled(preferences)) await syncPushDevice(access, false, language);
        if (wantsForeground) permitted = await preparePushChannels(language, !save, access.signal);
      }
      if (access.signal?.aborted) return;
      if ((remote || (wantsForeground && !save)) && !permitted) {
        const notifications = await import('expo-notifications');
        const permission = await notifications.getPermissionsAsync();
        setBlocked(!permission.canAskAgain);
        setNotice('Allow notifications on this device to receive push messages.');
      } else if (permitted && (remote || !save)) {
        setNotice('Push notifications are enabled on this device.');
      }
    } catch (failure) {
      if (access.signal?.aborted) return;
      setError(true);
      setNotice(failure instanceof Error ? failure.message : 'Could not update push notifications.');
    } finally {
      if (!access.signal?.aborted) setBusy(false);
    }
  }

  async function test(severity: ProximitySeverity) {
    if (busy) return;
    setBusy(true);
    setNotice('');
    setError(false);
    setBlocked(false);
    try {
      if (!(await syncPushDevice(access, true, language, true))) {
        setNotice('Allow notifications on this device to receive push messages.');
        return;
      }
      await sendProximityTest(access, await installationId(), uuid.v4(), severity);
      if (!access.signal?.aborted) setNotice('Test notification queued for this device.');
    } catch (failure) {
      if (access.signal?.aborted) return;
      setError(true);
      setNotice(failure instanceof Error ? failure.message : 'Could not queue test notification.');
    } finally {
      if (!access.signal?.aborted) setBusy(false);
    }
  }

  const options: { key: keyof PushPreferences; label: string; description?: string; unavailable?: boolean }[] = [
    { key: 'reports', label: 'Report updates' },
    { key: 'nearby', label: 'Nearby wildlife alerts',
      description: t('General warnings use your saved location and {radius} km nearby radius.', { radius: profile.alertRadiusKm }),
      unavailable: !profile.savedAlertLocation },
    { key: 'proximity', label: 'Urgent proximity alerts',
      description: t('Get urgent warnings for verified moderate- and high-risk sightings closer to a monitored location.') },
    { key: 'saved', label: 'Saved-location monitoring',
      description: t('Receive urgent push alerts near your saved location, even when the app is closed.'),
      unavailable: !profile.savedAlertLocation || !preferences.proximity },
    { key: 'foreground', label: 'Current-location monitoring',
      description: t('Use GPS to check for urgent warnings near you while the app is open.'),
      unavailable: !preferences.proximity },
  ];

  return <View style={{ gap: spacing.sm }}>
    <SectionTitle title={t('Device alerts')} />
    {options.map(({ key, label, description, unavailable }) => <View key={key} style={[styles.preferenceGroup, { borderColor: colors.border }]}>
      <View style={styles.preference}>
        <Text style={[typeScale.card, styles.label, { color: colors.primaryText }]}>{t(label)}</Text>
        <Switch trackColor={{ false: colors.controlBorder, true: colors.softAccent }} thumbColor={colors.primaryAction}
          accessibilityLabel={t(label)} value={preferences[key]} disabled={busy || unavailable}
          onValueChange={value => void update({ ...preferences, [key]: value }, true)} />
      </View>
      {!!description && <SupportingText>{description}</SupportingText>}
    </View>)}
    {testEnabled && <>
      <SectionTitle title={t('Demo notification test')} />
      <SupportingText>{t('Send a labelled test to this device only.')}</SupportingText>
      <TextAction label={t('Send moderate test')} disabled={busy} onPress={() => void test('moderate')} />
      <TextAction label={t('Send high-risk test')} disabled={busy} onPress={() => void test('high')} />
    </>}
    {!!notice && <SupportingText error={error}>{error ? errorText(notice) : t(notice)}</SupportingText>}
    {blocked ? <TextAction label={t('Open Settings')} onPress={() => {
      void Linking.openSettings().catch(() => setNotice('Open device Settings to allow notifications.'));
    }} /> : enabled && <TextAction label={t('Enable on this device')} disabled={busy} onPress={() => void update(preferences, false)} />}
  </View>;
}

const styles = StyleSheet.create({
  preferenceGroup: { borderBottomWidth: 1, paddingBottom: spacing.sm },
  preference: { minHeight: sizing.touch, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  label: { flex: 1 },
});
