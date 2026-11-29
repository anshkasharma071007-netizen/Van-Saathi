import { useLanguage } from '@/i18n';
import { requireOptionalNativeModule } from 'expo';
import { router } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { Camera, CircleCheck, ImageIcon, Mic, PawPrint, PencilLine, Send, TriangleAlert } from 'lucide-react-native';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Linking, Platform, StyleSheet, Text, View } from 'react-native';
import { InputField, SegmentedControl } from '@/components/Controls';
import { Feedback, SupportingText } from '@/components/Feedback';
import { PhotoPreview } from '@/components/PhotoPreview';
import { ReferenceCode } from '@/components/ReferenceCode';
import { IdentificationResult } from '@/components/IdentificationResult';
import { PhotoViewer } from '@/components/PhotoViewer';
import { SectionTitle } from '@/components/SectionTitle';
import { SpeciesSelector } from '@/components/SpeciesSelector';
import { PrimaryButton, SecondaryButton } from '@/components/PrimaryButton';
import { Screen } from '@/components/Screen';
import { ScreenHeader } from '@/components/ScreenHeader';
import { Surface } from '@/components/Surface';
import { TextAction } from '@/components/TextAction';
import { LocationField, locationInput, type LocationChoice } from '@/components/LocationField';
import { otherSpecies, speciesOptions, unknownSpecies, type CatalogSpecies } from '@/data';
import type { IdentificationState } from '@/identification';
import { getCommunityGuidance, isApiConfigured } from '@/services/api';
import { useSubmissionQueue } from '@/submission-context';
import type { EvidenceInput } from '@/services/submission-queue';
import { radius, spacing, typeScale, useTheme } from '@/theme';

const categories = [
  { id: 'sighting', label: 'Sighting', icon: PawPrint },
  { id: 'conflict', label: 'Conflict', icon: TriangleAlert },
] as const;
type Category = typeof categories[number]['id'];
type PhotoAsset = ImagePicker.ImagePickerAsset;
type Attachment = { original: PhotoAsset; analysis: IdentificationState };
const descriptionLimit = 4000;
const VoiceRecorder = lazy(() => import('@/components/VoiceRecorder'));
const voiceAvailable = Platform.OS === 'web' || Boolean(requireOptionalNativeModule('ExpoAudio'));
const descriptionModes = [
  { id: 'write', label: 'Write report', icon: PencilLine },
  { id: 'voice', label: 'Record voice', icon: Mic },
] as const;

function photoEvidence(photo: PhotoAsset): EvidenceInput {
  const extension = photo.mimeType === 'image/png' ? 'png' : photo.mimeType === 'image/webp' ? 'webp' : 'jpg';
  const name = /\.(jpe?g|png|webp)$/i.test(photo.fileName ?? '') ? photo.fileName! : `wildlife-report.${extension}`;
  return { uri: photo.uri, name, size: photo.fileSize, blob: photo.file };
}

export default function ReportScreen() {
  const { t } = useLanguage();
  const queue = useSubmissionQueue();
  const [descriptionMode, setDescriptionMode] = useState<'write' | 'voice'>('write');
  const [voiceOpened, setVoiceOpened] = useState(false);
  const [voice, setVoice] = useState<EvidenceInput>();
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [savedId, setSavedId] = useState<string>();
  const saved = queue.items.find(item => item.id === savedId);
  const { colors } = useTheme();
  const [category, setCategory] = useState<Category | null>(null);
  const [title, setTitle] = useState('');
  const [species, setSpecies] = useState<CatalogSpecies>(unknownSpecies);
  const [otherName, setOtherName] = useState('');
  const [catalog, setCatalog] = useState<readonly CatalogSpecies[]>(speciesOptions);
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [animalId, setAnimalId] = useState<string>();
  const [photoError, setPhotoError] = useState('');
  const [photoSettings, setPhotoSettings] = useState(false);
  const [picking, setPicking] = useState(false);
  const [location, setLocation] = useState<LocationChoice | null>(null);
  const [locating, setLocating] = useState(false);
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const submitting = Boolean(progress);
  const submissionInProgress = useRef(false);
  const photo = attachment?.original;
  const analysis = attachment?.analysis ?? { kind: 'idle' };
  const result = 'result' in analysis ? analysis.result : undefined;
  const activeAnimal = result?.animals.find((animal) => animal.id === animalId) ?? result?.animals[0];
  const animalNote = species.id === otherSpecies.id && otherName.trim() ? `Reported animal: ${otherName.trim()}` : '';
  const descriptionBudget = descriptionLimit - (animalNote ? animalNote.length + 2 : 0);
  const clearError = () => { if (error) setError(''); };

  useEffect(() => {
    const controller = new AbortController();
    // Keep the checked-in backend catalogue available on slow or offline connections.
    void getCommunityGuidance(controller.signal).then(({ species: items }) => {
      if (!controller.signal.aborted && items.length) setCatalog(items);
    }).catch(() => {});
    return () => controller.abort();
  }, []);

  async function choosePhoto(source: 'camera' | 'gallery') {
    setPhotoError('');
    setPhotoSettings(false);
    setPicking(true);
    try {
      if (Platform.OS !== 'web') {
        const permission = source === 'camera'
          ? await ImagePicker.requestCameraPermissionsAsync()
          : await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (permission.status !== 'granted') {
          setPhotoSettings(!permission.canAskAgain);
          setPhotoError(source === 'camera' ? 'Camera permission was not granted.' : 'Photo library permission was not granted.');
          return;
        }
      }
      const options: ImagePicker.ImagePickerOptions = {
        mediaTypes: ['images'],
        allowsEditing: false,
        quality: 1,
        preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
      };
      const result = source === 'camera' ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
      if (!result.canceled) {
        const [original] = result.assets;
        setAttachment({ original, analysis: { kind: 'idle' } });
        setAnimalId(undefined);
        clearError();
      }
    } catch {
      setPhotoError('The photo could not be selected. Please try again.');
    } finally {
      setPicking(false);
    }
  }

  async function submitReport() {
    if (submissionInProgress.current || locating || picking || voiceBusy || savedId) return;
    setError('');
    const isVoice = descriptionMode === 'voice';
    if (isVoice && !voice) { setError('Record your description before submitting.'); return; }
    if (!title.trim() && !isVoice) { setError('Enter a report title.'); return; }
    if (!category) { setError('Choose an incident category.'); return; }
    if (!isApiConfigured) {
      setError('Set EXPO_PUBLIC_API_URL to the Forest Guard API address and reopen the app.');
      return;
    }
    if (!isVoice && description.trim().length > descriptionBudget) {
      setError(`Shorten the description to ${descriptionBudget.toLocaleString('en-IN')} characters to fit the animal name.`);
      return;
    }
    if (![unknownSpecies.id, otherSpecies.id].some(id => id === species.id) && !catalog.some(({ id }) => id === species.id)) {
      setError('The animal list changed. Choose an animal from the current list.');
      return;
    }
    if (!location) {
      setError('Choose and confirm the incident location before submitting.');
      return;
    }
    const fields: Record<string, string> = {
      title: title.trim() || t('Voice wildlife report'),
      category, species: species.id,
      description: [isVoice ? '' : description.trim(), animalNote].filter(Boolean).join('\n\n'),
    };
    for (const [key, value] of Object.entries(locationInput(location))) {
      if (value !== undefined) fields[key] = String(value);
    }
    if (location.type === 'gps') {
      if (location.accuracyM !== undefined) fields.location_accuracy_m = String(location.accuracyM);
      if (location.acquiredAt) fields.location_acquired_at = location.acquiredAt;
    }

    submissionInProgress.current = true;
    setProgress('Saving report on this device…');
    try {
      const id = await queue.enqueue({ kind: 'report', fields, photo: photo && photoEvidence(photo), voice: isVoice ? voice : undefined });
      setSavedId(id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The report could not be submitted. Please try again.');
    } finally {
      setProgress('');
      submissionInProgress.current = false;
    }
  }

  if (saved?.reference) return <Confirmation reference={saved.reference} />;

  if (savedId) return <Screen header={<ScreenHeader title={t('Report saved on this device')} onBack={() => router.dismissTo('/')} />}>
    <View style={styles.form}>
      <Surface>
        <Feedback title={t(queue.sending === savedId ? 'Sending report…' : saved?.state === 'action' ? 'Action required' : 'Saved offline — not yet sent')}
          detail={saved?.state === 'action' ? saved.error : t('Forest Guard will try to deliver this report when the service is reachable.')}
          kind={queue.sending === savedId ? 'loading' : saved?.state === 'action' ? 'error' : 'info'} />
      </Surface>
      <PrimaryButton label={t('Pending submissions')} onPress={() => router.replace('/pending-submissions')} />
      <TextAction label={t('Back to home')} onPress={() => router.dismissTo('/')} />
    </View>
  </Screen>;

  return (
    <Screen header={<ScreenHeader title={t('Report a sighting')} back />}>
      <View style={styles.form}>
        <View style={styles.field}>
          <SectionTitle title={t('Photo (optional)')} />
          {photo ? <PhotoPreview photo={photo} label={t('Selected incident photograph')} onExpand={() => setViewerOpen(true)}
            overlay={result ? { ...result, activeId: activeAnimal?.id } : undefined} /> :
            <View style={[styles.upload, { backgroundColor: colors.card }]}>
              <Camera size={24} color={colors.accent} strokeWidth={1.7} />
              <Text style={[typeScale.supporting, styles.centered, { color: colors.secondaryText }]}>
                {t('Keep your distance when taking a photo.')}
              </Text>
            </View>}
          <View style={styles.actions}>
            {Platform.OS !== 'web' && <View style={styles.action}>
              <SecondaryButton icon={Camera} label={photo ? t('Retake photo') : t('Camera')}
                onPress={() => void choosePhoto('camera')} disabled={submitting || picking} />
            </View>}
            <View style={styles.action}>
              <SecondaryButton icon={ImageIcon} label={photo ? t('Replace photo') : t('Gallery')}
                onPress={() => void choosePhoto('gallery')} disabled={submitting || picking} />
            </View>
          </View>
          {photo && <TextAction label={t('Remove photo')} onPress={() => {
            setAttachment(null);
            setAnimalId(undefined);
            setPhotoError('');
            setPhotoSettings(false);
          }} disabled={submitting || picking} />}
          {picking && <Feedback title={t('Opening photo picker…')} kind="loading" />}
          {!!photoError && <SupportingText error>{t(photoError)}</SupportingText>}
          {photoSettings && <TextAction label={t('Open device settings')} onPress={() => {
            void Linking.openSettings().catch(() => setPhotoError('Open device settings to allow photo access.'));
          }} />}
        </View>
        <IdentificationResult state={analysis} catalog={catalog} activeId={activeAnimal?.id} onSelect={setAnimalId} />
        <View style={styles.field}>
          <SectionTitle title={t('Animal observed')} />
          <SpeciesSelector catalog={catalog} selection={species} prediction={activeAnimal} disabled={submitting}
            onSelect={value => { setSpecies(value); clearError(); }} />
          {species.id === otherSpecies.id && <InputField label={t('Animal name (optional)')} value={otherName}
            onChangeText={value => { setOtherName(value); clearError(); }} editable={!submitting} maxLength={80} />}
        </View>
        <View style={styles.field}>
          <SectionTitle title={t('Description')} />
          {voiceAvailable && <SegmentedControl compact label={t('Description')}
            options={descriptionModes.map(option => ({ ...option, label: t(option.label) }))} value={descriptionMode}
            onChange={mode => { setDescriptionMode(mode); if (mode === 'voice') setVoiceOpened(true); clearError(); }}
            disabled={submitting || voiceBusy} />}
          {!voiceAvailable && <SupportingText>{t('Voice recording requires an updated app.')}</SupportingText>}
          <InputField label={t(descriptionMode === 'voice' ? 'Title (optional)' : 'Title (required)')} value={title}
            onChangeText={value => { setTitle(value); clearError(); }} placeholder={t('Briefly describe the sighting')} editable={!submitting} maxLength={120} />
          {descriptionMode === 'write' && <InputField label={t('Additional details (optional)')} value={description}
            onChangeText={value => { setDescription(value); clearError(); }} editable={!submitting}
            multiline maxLength={descriptionBudget} placeholder={t('Describe what you observed')} />}
          {voiceOpened && <View style={{ display: descriptionMode === 'voice' ? 'flex' : 'none' }}>
            <Suspense fallback={<Feedback title={t('Loading voice recorder…')} kind="loading" />}>
              <VoiceRecorder onChange={setVoice} onBusy={setVoiceBusy} visible={descriptionMode === 'voice'} disabled={submitting} />
            </Suspense>
          </View>}
        </View>
        <View style={styles.field}>
          <SectionTitle title={t('Incident category (required)')} />
          <SegmentedControl label={t('Incident category')} options={categories.map(option => ({ ...option, label: t(option.label) }))} value={category}
            onChange={value => { setCategory(value); clearError(); }} disabled={submitting} />
        </View>
        <View style={styles.field}>
          <SectionTitle title={t('Sighting location (required)')} />
          <LocationField label={t('Sighting location')} value={location} onChange={value => { setLocation(value); clearError(); }}
            onLocating={setLocating} disabled={submitting} />
        </View>
        {queue.reachability === 'offline' && <SupportingText>{t('Your report will be saved offline and sent when the service is reachable.')}</SupportingText>}
        {!isApiConfigured && <SupportingText>{t('Reporting is unavailable on this device.')}</SupportingText>}
        {!!error && <Feedback title={t('Check your report')} detail={error} kind="error" />}
        {!!progress && <Feedback title={t(progress)} kind="loading" />}
        <PrimaryButton label={t('Submit report')} icon={Send} onPress={() => void submitReport()}
          loading={submitting} disabled={locating || picking || voiceBusy} />
      </View>
      {photo && viewerOpen && <PhotoViewer photo={photo} onClose={() => setViewerOpen(false)} />}
    </Screen>
  );
}

function Confirmation({ reference }: { reference: string }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  return (
    <Screen header={<ScreenHeader title={t('Report submitted')} onBack={() => router.dismissTo('/')} />}>
      <View style={styles.form}>
        <Surface style={styles.receipt}>
          <CircleCheck size={34} color={colors.successText} />
          <SectionTitle title={t('Your report was received')} />
          <SupportingText>{t('Use this reference to follow your report.')}</SupportingText>
          <ReferenceCode code={reference} />
        </Surface>
        <PrimaryButton label={t('View report')} onPress={() => router.replace({
          pathname: '/report-detail', params: { code: reference },
        })} />
        <TextAction label={t('Back to home')} onPress={() => router.dismissTo('/')} />
        <SupportingText>{t('Immediate danger? Call 112 or the forest helpline (1926).')}</SupportingText>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  form: { gap: spacing.xl },
  field: { gap: spacing.sm },
  upload: { minHeight: 76, padding: spacing.md, gap: spacing.xs, borderWidth: 0,
    borderRadius: radius.card, alignItems: 'center', justifyContent: 'center' },
  centered: { textAlign: 'center' },
  receipt: { padding: spacing.lg },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  action: { flexGrow: 1, flexBasis: '40%' },
});
