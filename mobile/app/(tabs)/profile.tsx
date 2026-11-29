import { useLanguage } from '@/i18n';
import { router, useIsFocused } from 'expo-router';
import { Bell, ClipboardList, CloudUpload, Languages, LogOut, MapPin, Moon, ShieldAlert, ShieldCheck, UserRound } from 'lucide-react-native';
import { useCallback } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useCitizen } from '@/citizen-context';
import { NavigationRow } from '@/components/Controls';
import { Feedback, StatusPill, SupportingText } from '@/components/Feedback';
import { locationName } from '@/components/LocationField';
import { ReportStats } from '@/components/ReportStats';
import { Screen } from '@/components/Screen';
import { ScreenHeader } from '@/components/ScreenHeader';
import { SectionTitle } from '@/components/SectionTitle';
import { Surface } from '@/components/Surface';
import { useSubmissionQueue } from '@/submission-context';
import { useAppActive } from '@/hooks/useAppActive';
import { usePublicData } from '@/hooks/usePublicData';
import { getCitizenReports } from '@/services/api';
import { useAppTheme } from '@/theme-context';
import { radius, spacing, typeScale, useTheme } from '@/theme';

export default function ProfileScreen() {
  const { t, language, errorText } = useLanguage();
  const { profile, access, signOut } = useCitizen();
  const { mode } = useAppTheme();
  const { colors } = useTheme();
  const focused = useIsFocused();
  const active = useAppActive();
  const fetchReports = useCallback((signal: AbortSignal) => getCitizenReports(access, signal), [access]);
  const { state, reload, refreshing, refreshError } = usePublicData(fetchReports, focused && active, 10000);
  const { items, storageError } = useSubmissionQueue();
  if (!profile) return null;
  const pending = items.filter(item => item.state !== 'submitted').length;

  const initials = profile.name.trim().split(/\s+/u).slice(0, 2)
    .map(part => Array.from(part)[0] ?? '').join('').toLocaleUpperCase();
  const openSettings = (section: 'personal' | 'location' | 'notifications' | 'language' | 'sos') =>
    router.push({ pathname: '/profile-settings', params: { section } });

  return <Screen tab header={<ScreenHeader title={t('Profile')} />} refresh={{ onRefresh: reload, refreshing }}>
    <View style={styles.profile}>
      <View style={styles.identity}>
        <View accessible={false} style={[styles.avatar, { backgroundColor: colors.softAccent }]}>
          {initials ? <Text style={[typeScale.card, { color: colors.accent }]}>{initials}</Text>
            : <UserRound size={22} color={colors.accent} />}
        </View>
        <View style={styles.identityText}>
          <Text accessibilityRole="header" style={[typeScale.section, { color: colors.primaryText }]}>{profile.name || t('Citizen account')}</Text>
          {profile.email && <SupportingText>{profile.email}</SupportingText>}
          {profile.emailVerified && <StatusPill label={t('Verified email')} tone="success" />}
        </View>
      </View>
      <View style={styles.group}>
        <SectionTitle title={t('Reporting activity')} />
        {state.kind === 'loading' && <Feedback title={t('Loading activity…')} kind="loading" />}
        {'message' in state && <Feedback title={t('Could not load activity')} detail={state.message} kind="error" retry={reload} />}
        {!!refreshError && <SupportingText error>{errorText(refreshError)}</SupportingText>}
        {state.kind === 'ready' && <ReportStats reports={state.data} />}
      </View>
      <View style={styles.group}>
        <SectionTitle title={t('Account')} />
        <Surface style={styles.rows}>
          <NavigationRow label={t('Personal information')} detail={t('Name, email and mobile number')} icon={UserRound} onPress={() => openSettings('personal')} />
          <NavigationRow label={t('Saved location')} detail={profile.savedAlertLocation ? locationName(profile.savedAlertLocation, t, true) : t('Choose a location for nearby alerts')}
            icon={MapPin} onPress={() => openSettings('location')} />
          <NavigationRow label={t('My reports')} icon={ClipboardList} divider={false} onPress={() => router.push('/all-reports')} />
        </Surface>
      </View>
      <View style={styles.group}>
        <SectionTitle title={t('Safety')} />
        <Surface style={styles.rows}>
          <NavigationRow label={t('Wildlife SOS')} detail={t(profile.wildlifeSosEnabled ? 'Enabled' : 'Disabled')}
            icon={ShieldAlert} onPress={() => openSettings('sos')} />
          <NavigationRow label={t('Notifications')} icon={Bell} divider={Boolean(pending || storageError)} onPress={() => openSettings('notifications')} />
          {!!(pending || storageError) && <NavigationRow label={pending ? t('Pending submissions ({count})', { count: pending }) : t('Pending submissions')}
            icon={CloudUpload} divider={false} onPress={() => router.push('/pending-submissions')} />}
        </Surface>
      </View>
      <View style={styles.group}>
        <SectionTitle title={t('Preferences')} />
        <Surface style={styles.rows}>
            <NavigationRow label={t('Appearance')} detail={mode === 'system' ? t('Follow device') : mode === 'light' ? t('Light') : t('Dark')}
          icon={Moon} onPress={() => router.push('/settings')} />
          <NavigationRow label={t('Language')} detail={language === 'hi' ? 'हिन्दी' : 'English'} icon={Languages}
            divider={false} onPress={() => openSettings('language')} />
        </Surface>
      </View>
      <View style={styles.group}>
        <SectionTitle title={t('Support')} />
        <Surface style={styles.rows}>
          <NavigationRow label={t('Privacy and safety')} icon={ShieldCheck} divider={false} onPress={() => router.push('/guidelines')} />
        </Surface>
      </View>
      <NavigationRow label={t('Sign out')} icon={LogOut} divider={false} onPress={() => void signOut()} />
    </View>
  </Screen>;
}

const styles = StyleSheet.create({
  profile: { gap: spacing.xl },
  group: { gap: spacing.sm },
  identity: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.xs },
  identityText: { flex: 1, gap: spacing.xs },
  avatar: { width: 48, height: 48, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  rows: { paddingHorizontal: spacing.md, paddingVertical: 0, gap: 0 },
});
