import { useLanguage } from '@/i18n';
import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { reportStatuses } from '@/report-status';
import type { CitizenReport } from '@/services/api';
import { radius, sizing, spacing, typeScale, useTheme } from '@/theme';

const stats = [
  { id: 'pending', label: 'Pending', ink: 'warningText' },
  { id: 'under_work', label: 'In progress', ink: 'infoText' },
  { id: 'resolved', label: 'Resolved', ink: 'successText' },
] as const;

export function ReportStats({ reports }: { reports: CitizenReport[] }) {
  const { t, language } = useLanguage();
  const { colors } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const wrap = width / Math.max(fontScale, 1) < (language === 'hi' ? 215 : 190);
  return <View style={[styles.row, wrap && styles.stack]}>
    {stats.map(({ id, label: statusLabel, ink }) => {
      const label = t(statusLabel);
      const count = reports.filter(report => reportStatuses[report.status].group === id).length;
      return <Pressable key={id} accessibilityRole="button" accessibilityLabel={t('{count} reports, {status}', { count, status: label })}
        onPress={() => router.push({ pathname: '/all-reports', params: { status: id } })}
        style={({ pressed }) => [styles.stat, { backgroundColor: pressed ? colors.softAccent : 'transparent' }]}>
        <Text style={[typeScale.header, { color: colors[ink] }]}>{count}</Text>
        <Text style={[typeScale.supporting, { color: colors.secondaryText }]}>{label}</Text>
      </Pressable>;
    })}
  </View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: spacing.xs },
  stack: { flexDirection: 'column' },
  stat: { flex: 1, minWidth: 0, borderRadius: radius.input, padding: spacing.sm, gap: spacing.xs, minHeight: sizing.touch },
});
