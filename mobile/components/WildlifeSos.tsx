import { createContext, useCallback, useContext, useEffect, useRef, useState, type PropsWithChildren } from 'react';
import * as Haptics from 'expo-haptics';
import { AppState, Modal, Platform } from 'react-native';
import { useCitizen } from '@/citizen-context';
import { useLanguage } from '@/i18n';
import { useAppActive } from '@/hooks/useAppActive';
import { newRequestId } from '@/services/request-id';
import { getEmergencyFix, sosTile } from '@/services/wildlife-sos';
import { useSubmissionQueue } from '@/submission-context';
import { canRemoveSubmission } from '@/services/submission-queue';
import type { CitizenAccess } from '@/services/api';
import { Feedback, SupportingText } from './Feedback';
import { PrimaryButton, SecondaryButton } from './PrimaryButton';
import { Screen } from './Screen';
import { ScreenHeader } from './ScreenHeader';
import { Surface } from './Surface';

const SosContext = createContext(() => {});
export const useWildlifeSos = () => useContext(SosContext);

export function WildlifeSosProvider({ children }: PropsWithChildren) {
  const [requestId, setRequestId] = useState<string>();
  const open = useCallback(() => setRequestId(current => current ?? newRequestId()), []);
  const close = () => setRequestId(undefined);
  useEffect(() => {
    if (!sosTile) return;
    const tile = sosTile;
    const check = () => { if (tile.consumeActivation()) open(); };
    const subscription = tile.addListener('onActivation', check);
    check();
    return () => subscription.remove();
  }, [open]);
  return <SosContext.Provider value={open}>
    {children}
    {requestId && <SosModal key={requestId} requestId={requestId} close={close} />}
  </SosContext.Provider>;
}

function SosModal({ requestId, close }: { requestId: string; close: () => void }) {
  const { t } = useLanguage();
  const { profile, loading, restoreError, retry, access } = useCitizen();
  const [shown, setShown] = useState(Platform.OS === 'web');
  const canSend = profile?.wildlifeSosEnabled && profile.phone;
  return <Modal animationType="none" onShow={() => setShown(true)} onRequestClose={close}>
    <Screen header={<ScreenHeader title={t('Wildlife SOS')} />}>
      <Surface>
        {loading ? <Feedback title={t('Restoring your session…')} kind="loading" />
          : restoreError ? <Feedback title={t('Could not restore your session')} detail={restoreError} kind="error" retry={retry} />
          : !profile ? <Feedback title={t('SOS not delivered')} detail={t('Sign in to your citizen account.')} kind="error" />
          : !canSend ? <Feedback title={t('SOS not delivered')} detail={t('Set up Wildlife SOS and add a mobile number first.')} kind="error" />
          : shown && <SosAttempt key={profile.id} requestId={requestId} access={access} callback={profile.phone!} close={close} />}
        {(!canSend || loading || restoreError) && <SecondaryButton label={t('Close')} onPress={close} />}
        <SupportingText>{t('Move to safety and contact official emergency services if you are in danger. A response is not guaranteed.')}</SupportingText>
      </Surface>
    </Screen>
  </Modal>;
}

function SosAttempt({ requestId, access, callback, close }: {
  requestId: string; access: CitizenAccess; callback: string; close: () => void;
}) {
  const { t } = useLanguage();
  const foreground = useAppActive();
  const queue = useSubmissionQueue();
  const enqueue = useRef(queue.enqueue);
  enqueue.current = queue.enqueue;
  const callbackAtActivation = useRef(callback);
  const saved = queue.items.find(item => item.id === requestId && item.kind === 'sos');
  const [saving, setSaving] = useState(false);
  const [seconds, setSeconds] = useState(3);
  const [message, setMessage] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [started, setStarted] = useState(false);
  const [savedLocally, setSavedLocally] = useState(false);
  const [locationSource, setLocationSource] = useState<'fresh' | 'recent' | 'unavailable'>();
  const running = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!foreground || started || savedLocally || message) return;
    const controller = new AbortController();
    running.current = controller;
    setStarted(true);
    const clock = Date.now();
    const deadline = clock + 3000;
    if (Platform.OS !== 'web') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
    const ticker = setInterval(() => setSeconds(Math.max(0, Math.ceil((deadline - Date.now()) / 1000))), 200);
    let timer: ReturnType<typeof setTimeout>;
    const wait = new Promise<void>(resolve => {
      timer = setTimeout(resolve, 3000);
      controller.signal.addEventListener('abort', () => resolve(), { once: true });
    });
    const foregroundListener = AppState.addEventListener('change', state => {
      if (state === 'active') return;
      controller.abort();
      setMessage('Keep Forest Guard open while saving an SOS.');
    });
    void Promise.all([getEmergencyFix(controller.signal).catch(() => null), wait])
      .then(async ([fix]) => {
        if (controller.signal.aborted || access.signal?.aborted) return;
        setLocationSource(fix ? fix.location_source ?? 'fresh' : 'unavailable');
        setSaving(true);
        await enqueue.current({ kind: 'sos', fix, callback: callbackAtActivation.current }, requestId, new Date(clock).toISOString());
        if (!controller.signal.aborted) setSavedLocally(true);
      }).catch(() => {
        if (!controller.signal.aborted) setMessage('Could not save the SOS on this device.');
      }).finally(() => {
        clearInterval(ticker);
        clearTimeout(timer);
        foregroundListener.remove();
        if (!controller.signal.aborted) setSaving(false);
      });
  }, [access, attempt, foreground, message, requestId, savedLocally, started]);

  useEffect(() => () => running.current?.abort(), []);

  const closeAttempt = () => {
    running.current?.abort();
    close();
  };

  if (saved?.reference) return <>
    <Feedback title={t('SOS delivered')} detail={t('Emergency reference: {reference}', { reference: saved.reference })} />
    {locationSource === 'unavailable' && <SupportingText>{t('No GPS fix was available for this SOS.')}</SupportingText>}
    {locationSource === 'recent' && <SupportingText>{t('A recent GPS fix was saved for this SOS.')}</SupportingText>}
    <SecondaryButton label={t('Close')} onPress={closeAttempt} />
  </>;
  if (saved?.kind === 'sos' || savedLocally) {
    const sending = queue.sending === requestId;
    return <>
      <Feedback title={t(sending ? 'Sending SOS…' : saved?.mayHaveSent
        ? 'SOS delivery could not be confirmed' : 'SOS saved — not delivered')} kind={sending ? 'loading' : 'error'} />
      <SupportingText>{t('Do not rely on an unconfirmed SOS for immediate assistance.')}</SupportingText>
      {saved?.kind === 'sos' && !saved.fix && <SupportingText>{t('No GPS fix was available for this SOS.')}</SupportingText>}
      {saved?.kind === 'sos' && saved.fix?.location_source === 'recent' && <SupportingText>{t('A recent GPS fix was saved for this SOS.')}</SupportingText>}
      {!sending && saved?.state !== 'action' && <SupportingText>{t('Forest Guard will try again when the service is reachable.')}</SupportingText>}
      {!sending && saved?.error && <Feedback title={t('Check your SOS')} detail={saved.error} kind="error" />}
      {!sending && saved?.state !== 'sending' && saved && <PrimaryButton label={t('Retry SOS')} onPress={() => void queue.retry(saved)} />}
      {saved && canRemoveSubmission(saved) && <SecondaryButton label={t('Cancel pending SOS')} onPress={() => {
        void queue.cancel(requestId).then(cancelled => { if (cancelled) closeAttempt(); });
      }} />}
      <SecondaryButton label={t('Close')} onPress={closeAttempt} />
    </>;
  }
  if (message) return <>
    <Feedback title={t('SOS not delivered')} detail={message} kind="error" />
    <PrimaryButton label={t('Retry SOS')} onPress={() => { setSeconds(3); setMessage(''); setStarted(false); setAttempt(value => value + 1); }} />
    <SecondaryButton label={t('Close')} onPress={closeAttempt} />
  </>;
  if (saving) return <Feedback title={t('Saving SOS on this device…')} kind="loading" />;
  return <>
    <Feedback title={t('Acquiring current location…')} kind="loading" />
    <SecondaryButton label={seconds ? t('Cancel SOS ({seconds})', { seconds }) : t('Cancel SOS')} onPress={closeAttempt} />
  </>;
}
