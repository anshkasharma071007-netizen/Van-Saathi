import { router } from 'expo-router';
import { X } from 'lucide-react-native';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { RiskPill, SupportingText } from '@/components/Feedback';
import { IconAction } from '@/components/IconAction';
import { Surface } from '@/components/Surface';
import { TextAction } from '@/components/TextAction';
import { useLanguage } from '@/i18n';
import type { ProximityWarning } from '@/services/proximity-warning';
import { sizing, spacing, typeScale, useTheme } from '@/theme';

export function ProximityNotice({ warning, dismiss }: { warning: ProximityWarning; dismiss: () => void }) {
  const { t, term } = useLanguage();
  const { colors } = useTheme();
  const { top } = useSafeAreaInsets();
  const title = warning.severity === 'high' ? t('Urgent Wildlife Alert') : t('Nearby Wildlife Warning');
  const animal = warning.species ? term('species', warning.species, 'Wildlife') : t('Wildlife');
  const guidance = warning.severity === 'high'
    ? t('Avoid the reported area and follow forest authority guidance.')
    : t('Exercise caution and view the risk map.');

  return <View style={[styles.wrap, { top: top + spacing.sm }]} pointerEvents="box-none">
    <Surface style={{ borderColor: warning.severity === 'high' ? colors.clay : colors.warning, gap: spacing.sm, elevation: 8 }}>
      <View style={styles.row}>
        <Text accessibilityRole="header" accessibilityLiveRegion="assertive"
          style={[typeScale.card, styles.heading, { color: colors.primaryText }]}>
          {warning.test ? t('TEST · {title}', { title }) : title}
        </Text>
        <IconAction icon={X} label={t('Dismiss warning')} onPress={dismiss} />
      </View>
      <RiskPill severity={warning.severity} />
      <SupportingText>{warning.test ? t('This is a test notification for this device only.')
        : t('Verified sighting reported nearby · {animal}', { animal })}</SupportingText>
      {!warning.test && <>
        {warning.distanceKm !== undefined && <SupportingText>{warning.distanceKm === 0
          ? t('Under 1 km to the mapped area center')
          : t('About {distance} km to the mapped area center', { distance: warning.distanceKm })}</SupportingText>}
        <SupportingText>{guidance}</SupportingText>
        <View style={[styles.row, styles.actions]}>
          <TextAction label={t('View Risk Map')} onPress={() => {
            dismiss();
            router.push({ pathname: '/(tabs)/risk-map', params: { warning: String(warning.alertId) } });
          }} />
          <TextAction label={t('View Details')} onPress={() => {
            dismiss();
            router.push({ pathname: '/warning-detail', params: { id: String(warning.alertId) } });
          }} />
        </View>
      </>}
    </Surface>
  </View>;
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', alignSelf: 'center', width: '100%', maxWidth: sizing.content, zIndex: 20, paddingHorizontal: spacing.md },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  heading: { flex: 1 },
  actions: { flexWrap: 'wrap' },
});
