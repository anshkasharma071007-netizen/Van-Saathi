import { useLanguage } from '@/i18n';
import { ChevronDown, ChevronRight } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { Advisory } from '@/services/api';
import { radius, spacing, typeScale, useTheme } from '@/theme';
import { RiskPill, SupportingText } from './Feedback';

export function AdvisoryList({ items, onSelect }: { items: Advisory[]; onSelect?: (ids: number[]) => void }) {
  const [expanded, setExpanded] = useState<number>();
  return <View style={styles.list}>
    {items.map(item => <AdvisoryRow key={item.id} item={item} expanded={expanded === item.id}
      onPress={() => onSelect ? onSelect([item.id]) : setExpanded(expanded === item.id ? undefined : item.id)} />)}
  </View>;
}

function AdvisoryRow({ item, expanded, onPress }: { item: Advisory; expanded: boolean; onPress: () => void }) {
  const { t, advisoryTitle, relativeTime } = useLanguage();
  const { colors } = useTheme();
  const distance = item.distanceKm === undefined ? undefined
    : item.distanceKm === 0 ? t('Under 1 km away') : t('About {distance} km away', { distance: item.distanceKm });
  return <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={onPress}
    style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.softAccent : colors.card, borderColor: colors.border }]}>
    <View style={styles.heading}>
      <View style={styles.info}>
        <Text style={[typeScale.card, { color: colors.primaryText }]}>{advisoryTitle(item.title, item.speciesName)}</Text>
        <View style={styles.metadata}>
          <RiskPill severity={item.severity} />
          <SupportingText>{[distance, relativeTime(item.publishedAt), item.isSimulated ? t('Simulated') : null].filter(Boolean).join(' · ')}</SupportingText>
        </View>
      </View>
      {expanded ? <ChevronDown size={18} color={colors.mutedText} /> : <ChevronRight size={18} color={colors.mutedText} />}
    </View>
    {expanded && <AdvisoryDetails item={item} showTimestamp />}
  </Pressable>;
}

export function AdvisoryDetails({ item, showTimestamp = false }: { item: Advisory; showTimestamp?: boolean }) {
  const { t, term, advisorySummary, dateTime } = useLanguage();
  const { colors } = useTheme();
  return <View style={styles.details}>
    {showTimestamp && <SupportingText>{dateTime(item.publishedAt)}</SupportingText>}
    <SupportingText>{[item.villageNames.length && !item.isSimulated ? item.area : t(item.area), ...item.villageNames.filter(name => name !== item.area),
      term('alertStatus', item.status ?? 'active')].join(' · ')}</SupportingText>
    {item.summary && <Text style={[typeScale.body, { color: colors.primaryText }]}>{advisorySummary(item.summary)}</Text>}
    {!item.summary?.includes(item.advice ?? '') && item.advice &&
      <Text style={[typeScale.body, { color: colors.primaryText }]}>{t(item.advice)}</Text>}
  </View>;
}

const styles = StyleSheet.create({
  list: { gap: spacing.sm },
  row: { gap: spacing.sm, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radius.input, borderWidth: 1 },
  heading: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  metadata: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.xs },
  info: { flex: 1, gap: spacing.xs },
  details: { gap: spacing.xs },
});
