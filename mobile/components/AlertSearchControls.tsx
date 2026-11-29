import { useLanguage } from '@/i18n';
import { MapPin } from 'lucide-react-native';
import { useState } from 'react';
import { Modal, View } from 'react-native';
import { useCitizen } from '@/citizen-context';
import { Dropdown, SegmentedControl } from '@/components/Controls';
import { SupportingText } from '@/components/Feedback';
import { displayCoordinateLabel, LocationField, localityName, locationName } from '@/components/LocationField';
import { Screen } from '@/components/Screen';
import { ScreenHeader } from '@/components/ScreenHeader';
import { TextAction } from '@/components/TextAction';
import { alertRadii, type AlertRadius } from '@/services/nearby-alerts';
import { spacing } from '@/theme';

const radiusOptions = alertRadii.map(km => ({ id: `${km}` as const, km }));

export function AlertSearchControls({ onChange }: { onChange?: () => void }) {
  const { t, errorText } = useLanguage();
  const { profile, access, alertLocation, alertRadius, selectAlertLocation, saveLocation, saveAlertRadius, savingAlertRadius } = useCitizen();
  const [notice, setNotice] = useState('');
  const [savingLocation, setSavingLocation] = useState(false);
  const [locationNotice, setLocationNotice] = useState('');
  const [choosing, setChoosing] = useState(false);
  const saved = profile?.savedAlertLocation;
  const point = alertLocation?.source === 'saved' ? null : alertLocation;
  const label = point ? displayCoordinateLabel(point.label, point, t) || t('Selected coordinates') : alertLocation && saved && locationName(saved, t);
  const shortLabel = point ? displayCoordinateLabel(localityName(point.label), point, t) || label
    : alertLocation && saved && locationName(saved, t, true);

  async function changeRadius(value: AlertRadius) {
    if (value === alertRadius && !notice) return;
    onChange?.();
    setNotice('');
    try {
      const persisted = await saveAlertRadius(value);
      if (!persisted && !access.signal?.aborted) setNotice('This radius is active for this session only.');
    } catch {
      if (!access.signal?.aborted) setNotice('The radius is active. Tap it again to retry saving your preference.');
    }
  }

  async function saveAlertLocation() {
    if (!alertLocation || alertLocation.source === 'saved' || savingLocation) return;
    setSavingLocation(true);
    setLocationNotice('');
    try {
      const { lat, lon, label } = alertLocation;
      await saveLocation({ lat, lon, label });
      selectAlertLocation({ source: 'saved' });
    } catch (error) {
      if (!access.signal?.aborted) setLocationNotice(error instanceof Error ? error.message : 'Could not save this location.');
    } finally {
      if (!access.signal?.aborted) setSavingLocation(false);
    }
  }

  return <View style={{ gap: spacing.sm }}>
    <Dropdown compact label={shortLabel || t('Choose alert location')} accessibilityLabel={shortLabel ? t('Alert location: {location}', { location: shortLabel }) : t('Choose alert location')} icon={MapPin}
      expanded={choosing} disabled={savingLocation} onPress={() => setChoosing(value => !value)} />
    <Modal visible={choosing} animationType="slide" onRequestClose={() => setChoosing(false)}>
      <Screen header={<ScreenHeader title={t('Alert location')} onBack={() => setChoosing(false)} />}>
        <View style={{ gap: spacing.md }}>
          {label && <SupportingText>{label}</SupportingText>}
          <LocationField label={t('Choose alert location')} value={null} disabled={savingLocation} onChange={(point, method) => {
            if (point.type === 'gps') selectAlertLocation({ ...point, source: method === 'gps' ? 'gps' : 'selected' });
            onChange?.();
            setLocationNotice('');
            setChoosing(false);
          }} />
          {alertLocation && alertLocation.source !== 'saved' && <TextAction label={t('Save this alert location')}
            disabled={savingLocation} loading={savingLocation} onPress={() => void saveAlertLocation()} />}
          {!!locationNotice && <SupportingText error>{errorText(locationNotice)}</SupportingText>}
          {saved && <TextAction label={t('Use saved location')} onPress={() => {
            selectAlertLocation({ source: 'saved' });
            onChange?.();
            setChoosing(false);
          }} />}
        </View>
      </Screen>
    </Modal>
    <SegmentedControl compact label={t('Alert radius')} options={radiusOptions.map(option => ({ ...option, label: t('{distance} km', { distance: option.km }) }))} value={`${alertRadius}`}
      onChange={value => void changeRadius(Number(value) as AlertRadius)} disabled={savingAlertRadius} />
    {!!notice && <SupportingText>{t(notice)}</SupportingText>}
  </View>;
}
