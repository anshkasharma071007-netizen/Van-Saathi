import { router } from 'expo-router';
import { View } from 'react-native';
import { useLanguage } from '@/i18n';
import { useSubmissionQueue } from '@/submission-context';
import { canRemoveSubmission } from '@/services/submission-queue';
import { Screen } from '@/components/Screen';
import { ScreenHeader } from '@/components/ScreenHeader';
import { Feedback, StatusPill, SupportingText } from '@/components/Feedback';
import { SecondaryButton } from '@/components/PrimaryButton';
import { ReferenceCode } from '@/components/ReferenceCode';
import { SectionTitle } from '@/components/SectionTitle';
import { Surface } from '@/components/Surface';
import { TextAction } from '@/components/TextAction';
import { spacing } from '@/theme';

export default function PendingSubmissions() {
  const { t, dateTime, errorText } = useLanguage();
  const { items, reachability, sending, retry, cancel, storageError } = useSubmissionQueue();
  const pending = items.filter(item => item.state !== 'submitted');
  const receipts = items.filter(item => item.state === 'submitted');
  const display = [...pending.sort((a, b) => Number(b.kind === 'sos') - Number(a.kind === 'sos')
    || a.createdAt.localeCompare(b.createdAt)), ...receipts.sort((a, b) => b.nextAttemptAt - a.nextAttemptAt)];

  return <Screen header={<ScreenHeader title={t('Pending submissions')} back />}>
    <View style={{ gap: spacing.md }}>
      {reachability === 'offline' && <StatusPill label={t('Forest Guard is unreachable')} tone="warning" />}
      {storageError && <Feedback title={t('Could not access saved submissions.')} kind="error" retry={() => void retry()} />}
      {pending.some(item => item.state === 'waiting' || item.state === 'sending') &&
        <SecondaryButton label={t('Sync now')} disabled={Boolean(sending)} onPress={() => void retry()} />}
      {!display.length && <SupportingText>{t('No saved submissions on this device.')}</SupportingText>}
      {display.map(item => {
        const delivered = item.state === 'submitted';
        const sendingNow = sending === item.id;
        const sos = item.kind === 'sos';
        return <Surface key={item.id}>
          <SectionTitle title={sos ? t('Wildlife SOS') : item.fields.title} />
          <SupportingText>{dateTime(item.createdAt)}</SupportingText>
          <StatusPill tone={delivered ? 'success' : sos ? 'danger' : 'warning'}
            label={delivered ? t('Submitted') : sendingNow ? t('Sending…') : item.state === 'action' ? t('Action required')
              : reachability === 'offline' ? t('Waiting for connection') : t('Saved on this device')} />
          {!delivered && sos && <Feedback kind="error" title={t(item.mayHaveSent
            ? 'SOS delivery could not be confirmed' : 'SOS saved — not delivered')}
            detail="Do not rely on an unconfirmed SOS for immediate assistance." />}
          {!delivered && item.kind === 'sos' && !item.fix &&
            <SupportingText>{t('No GPS fix was available for this SOS.')}</SupportingText>}
          {!delivered && item.kind === 'sos' && item.fix?.location_source === 'recent' &&
            <SupportingText>{t('A recent GPS fix was saved for this SOS.')}</SupportingText>}
          {!delivered && item.error && <SupportingText error>{errorText(item.error)}</SupportingText>}
          {item.reference && <ReferenceCode code={item.reference} />}
          {item.reference && !sos && <TextAction label={t('View report')} onPress={() =>
            router.push({ pathname: '/report-detail', params: { code: item.reference! } })} />}
          {!delivered && !sendingNow && item.state !== 'sending' &&
            <TextAction label={t('Retry')} onPress={() => void retry(item)} />}
          {canRemoveSubmission(item) && <TextAction
            label={t(sos ? 'Cancel pending SOS' : 'Remove saved report')} onPress={() => void cancel(item.id)} />}
        </Surface>;
      })}
    </View>
  </Screen>;
}
