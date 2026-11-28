import { router, useLocalSearchParams } from 'expo-router';
import { useCallback } from 'react';
import { Text } from 'react-native';
import { useCitizen } from '@/citizen-context';
import { AdvisoryDetails } from '@/components/AdvisoryList';
import { Feedback, RiskPill, SupportingText } from '@/components/Feedback';
import { Screen } from '@/components/Screen';
import { ScreenHeader } from '@/components/ScreenHeader';
import { Surface } from '@/components/Surface';
import { TextAction } from '@/components/TextAction';
import { usePublicData } from '@/hooks/usePublicData';
import { useLanguage } from '@/i18n';
import { getCitizenWarning } from '@/services/api';
import { typeScale, useTheme } from '@/theme';

export default function WarningDetail() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const alertId = Number(id);
  const valid = Number.isSafeInteger(alertId) && alertId > 0;
  const { access } = useCitizen();
  const { t, advisoryTitle, dateTime } = useLanguage();
  const { colors } = useTheme();
  const fetchWarning = useCallback((signal: AbortSignal) => getCitizenWarning(access, alertId, signal), [access, alertId]);
  const { state, reload } = usePublicData(fetchWarning, valid);

  return <Screen header={<ScreenHeader title={t('Wildlife warning')} back />}>
    {!valid && <Feedback title={t('That wildlife warning is no longer active.')} />}
    {state.kind === 'loading' && <Feedback title={t('Loading warning…')} kind="loading" />}
    {(state.kind === 'error' || state.kind === 'unavailable') && <Feedback title={t('Could not load wildlife warning')} detail={state.message} kind="error" retry={reload} />}
    {state.kind === 'ready' && <Surface>
      <Text accessibilityRole="header" style={[typeScale.section, { color: colors.primaryText }]}>
        {advisoryTitle(state.data.title, state.data.speciesName)}
      </Text>
      <RiskPill severity={state.data.severity} />
      <SupportingText>{dateTime(state.data.publishedAt)}</SupportingText>
      <AdvisoryDetails item={state.data} />
      <TextAction label={t('View Risk Map')} onPress={() => router.push({
        pathname: '/(tabs)/risk-map', params: { warning: String(alertId) },
      })} />
    </Surface>}
  </Screen>;
}
