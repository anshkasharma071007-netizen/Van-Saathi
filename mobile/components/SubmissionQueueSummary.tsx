import { router } from 'expo-router';
import { View } from 'react-native';
import { useLanguage } from '@/i18n';
import { useSubmissionQueue } from '@/submission-context';
import { StatusPill, SupportingText } from './Feedback';
import { TextAction } from './TextAction';
import { spacing } from '@/theme';

export function SubmissionQueueSummary({ always = false }: { always?: boolean }) {
  const { t } = useLanguage();
  const { items, reachability, recentDelivery, storageError } = useSubmissionQueue();
  const count = items.filter(item => item.state !== 'submitted').length;
  if (!always && !count && reachability !== 'offline' && !recentDelivery && !storageError) return null;
  return <View style={{ gap: spacing.xs }} accessibilityLiveRegion="polite">
    {reachability === 'offline' && <StatusPill label={t('Forest Guard is unreachable')} tone="warning" />}
    {recentDelivery && <StatusPill label={t(recentDelivery.kind === 'sos' ? 'SOS delivered' : 'Report submitted')} tone="success" />}
    {storageError && <SupportingText error>{t('Could not access saved submissions.')}</SupportingText>}
    <TextAction label={count ? t('Pending submissions ({count})', { count }) : t('Pending submissions')}
      onPress={() => router.push('/pending-submissions')} />
  </View>;
}
