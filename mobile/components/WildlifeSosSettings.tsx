import * as Location from 'expo-location';
import { ShieldAlert } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { useCitizen } from '@/citizen-context';
import { useLanguage } from '@/i18n';
import { openLocationSettings } from '@/services/device-location';
import { sosTile } from '@/services/wildlife-sos';
import { InputField } from './Controls';
import { SupportingText, StatusPill } from './Feedback';
import { PrimaryButton, SecondaryButton } from './PrimaryButton';
import { SectionTitle } from './SectionTitle';
import { Surface } from './Surface';
import { useWildlifeSos } from './WildlifeSos';

export function WildlifeSosSettings() {
  const { profile, saveWildlifeSos } = useCitizen();
  const { t, errorText } = useLanguage();
  const openSos = useWildlifeSos();
  const [phone, setPhone] = useState(profile?.phone ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tileMessage, setTileMessage] = useState('');
  const enabled = profile?.wildlifeSosEnabled === true;
  useEffect(() => setPhone(profile?.phone ?? ''), [profile?.phone]);

  async function save(enable: boolean) {
    setBusy(true);
    setError('');
    try {
      await saveWildlifeSos(enable, phone);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save Wildlife SOS settings.');
    } finally {
      setBusy(false);
    }
  }

  async function grantPermission() {
    setError('');
    try {
      const current = await Location.getForegroundPermissionsAsync();
      if (current.granted) {
        setTileMessage('Location access is allowed.');
      } else if (current.canAskAgain) {
        const result = await Location.requestForegroundPermissionsAsync();
        setTileMessage(result.granted ? 'Location access is allowed.' : 'Location access was denied.');
      } else {
        await openLocationSettings();
      }
    } catch {
      setError('Could not change location permissions.');
    }
  }

  async function addTile() {
    setTileMessage('');
    try {
      const result = await sosTile?.addTile(t('Wildlife SOS'));
      if (result === 'added') setTileMessage('Wildlife SOS is in Quick Settings.');
      if (result === 'manual') setTileMessage('Open Quick Settings and use Edit to add Wildlife SOS.');
    } catch {
      setTileMessage('Open Quick Settings and use Edit to add Wildlife SOS.');
    }
  }

  return <Surface>
    <SectionTitle title={t('Emergency SOS')} />
    <StatusPill label={t(enabled ? 'Wildlife SOS enabled' : 'Wildlife SOS disabled')} tone={enabled ? 'success' : 'neutral'} />
    <SupportingText>{t('Wildlife SOS shares your current location and this number with forest officers.')}</SupportingText>
    <InputField label={t('Emergency callback number')} value={phone} onChangeText={setPhone}
      keyboardType="phone-pad" autoComplete="tel" maxLength={40} />
    <PrimaryButton icon={ShieldAlert} label={t(enabled ? 'Save callback number' : 'Enable Wildlife SOS')}
      onPress={() => void save(true)} loading={busy} />
    {error && <SupportingText error>{errorText(error)}</SupportingText>}
    {enabled && <>
      <SecondaryButton label={t('Allow location access')} onPress={() => void grantPermission()} />
      {Platform.OS === 'android' && <>
        {sosTile ? <>
          <SecondaryButton label={t('Add Quick Settings tile')} onPress={() => void addTile()} />
          <SupportingText>{t('Swipe down twice to open Quick Settings. Use Edit to add Wildlife SOS, then tap the tile in an emergency.')}</SupportingText>
        </> : <SupportingText>{t('The Quick Settings tile requires a new Android build. Use the in-app SOS button on this build.')}</SupportingText>}
      </>}
      {tileMessage && <SupportingText>{t(tileMessage)}</SupportingText>}
      <SecondaryButton icon={ShieldAlert} label={t('Wildlife SOS')} onPress={openSos} />
      <SecondaryButton label={t('Disable Wildlife SOS')} disabled={busy} onPress={() => void save(false)} />
    </>}
  </Surface>;
}
