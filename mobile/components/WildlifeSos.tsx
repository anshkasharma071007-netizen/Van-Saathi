import { createContext, useCallback, useContext, useEffect, useRef, useState, type PropsWithChildren } from 'react';
import * as Haptics from 'expo-haptics';
import { AppState, Modal, Platform } from 'react-native';
import { useCitizen } from '@/citizen-context';
import { useLanguage } from '@/i18n';
import { useAppActive } from '@/hooks/useAppActive';
import { newRequestId } from '@/services/request-id';
import { getEmergencyFix, sosTile } from '@/services/wildlife-sos';
import { ApiError, recoverSosReceipt, submitWildlifeSos, type CitizenAccess } from '@/services/api';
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
  const [sending, setSending] = useState(false);
  const canSend = profile?.wildlifeSosEnabled && profile.phone;
  return <Modal animationType="none" onShow={() => setShown(true)} onRequestClose={() => { if (!sending) close(); }}>
    <Screen header={<ScreenHeader title={t('Wildlife SOS')} />}>
      <Surface>
        {loading ? <Feedback title={t('Restoring your session…')} kind="loading" />
          : restoreError ? <Feedback title={t('Could not restore your session')} detail={restoreError} kind="error" retry={retry} />
          : !profile ? <Feedback title={t('SOS not delivered')} detail={t('Sign in to your citizen account.')} kind="error" />
          : !canSend ? <Feedback title={t('SOS not delivered')} detail={t('Set up Wildlife SOS and add a mobile number first.')} kind="error" />
          : shown && <SosAttempt key={profile.id} requestId={requestId} access={access} setSending={setSending} close={close} />}
        {(!canSend || loading || restoreError) && <SecondaryButton label={t('Close')} onPress={close} />}
        <SupportingText>{t('Move to safety and contact official emergency services if you are in danger. A response is not guaranteed.')}</SupportingText>
      </Surface>
    </Screen>
  </Modal>;
}

type Status = { kind: 'waiting' } | { kind: 'locating'; seconds: number } | { kind: 'sending' }
  | { kind: 'delivered'; reference: string } | { kind: 'error'; message: string; unconfirmed: boolean };

function SosAttempt({ requestId, access, setSending, close }: {
  requestId: string; access: CitizenAccess; setSending: (sending: boolean) => void; close: () => void;
}) {
  const { t } = useLanguage();
  const foreground = useAppActive();
  const [status, setStatus] = useState<Status>({ kind: 'waiting' });
  const [attempt, setAttempt] = useState(0);
  const running = useRef<{ attempt: number; controller: AbortController } | null>(null);
  const completed = useRef(-1);
  const possiblyDelivered = useRef(false);

  useEffect(() => {
    if (!foreground || running.current || completed.current === attempt) return;
    const controller = new AbortController();
    running.current = { attempt, controller };
    let requestStarted = false;
    let timer: ReturnType<typeof setInterval>;
    let finishCountdown: ReturnType<typeof setTimeout>;
    let interrupted = false;
    const appState = AppState.addEventListener('change', state => {
      if (state !== 'active' && !requestStarted) {
        interrupted = true;
        controller.abort();
      }
    });
    setStatus({ kind: 'locating', seconds: 3 });
    if (Platform.OS !== 'web') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
    const nextSend = Date.now() + 3000;
    const countdown = new Promise<void>(resolve => {
      timer = setInterval(() => setStatus({ kind: 'locating', seconds: Math.max(0, Math.ceil((nextSend - Date.now()) / 1000)) }), 200);
      finishCountdown = setTimeout(() => {
        clearInterval(timer);
        setStatus({ kind: 'locating', seconds: 0 });
        resolve();
      }, 3000);
      controller.signal.addEventListener('abort', () => resolve(), { once: true });
    });
    async function send() {
      if (possiblyDelivered.current) {
        const reference = await recoverSosReceipt(access, requestId, controller.signal);
        if (controller.signal.aborted) return;
        if (reference) {
          setStatus({ kind: 'delivered', reference });
          return;
        }
      }
      const [fix] = await Promise.all([getEmergencyFix(controller.signal), countdown]);
      if (controller.signal.aborted) return;
      if (AppState.currentState && AppState.currentState !== 'active') {
        interrupted = true;
        return;
      }
      requestStarted = true;
      possiblyDelivered.current = true;
      setSending(true);
      setStatus({ kind: 'sending' });
      const reference = await submitWildlifeSos(access, requestId, fix, controller.signal);
      if (!controller.signal.aborted) setStatus({ kind: 'delivered', reference });
    }
    void send().catch(error => {
      if (controller.signal.aborted) return;
      if (requestStarted && error instanceof ApiError && error.kind === 'invalid-input') {
        possiblyDelivered.current = false;
      }
      setStatus({ kind: 'error', message: error instanceof Error ? error.message : '', unconfirmed: possiblyDelivered.current });
    }).finally(() => {
      clearInterval(timer);
      clearTimeout(finishCountdown);
      appState.remove();
      if (running.current?.controller !== controller) return;
      running.current = null;
      completed.current = attempt;
      setSending(false);
      if (interrupted) setStatus({ kind: 'error', message: 'Keep Forest Guard open while sending an SOS.', unconfirmed: possiblyDelivered.current });
    });
  }, [access, attempt, foreground, requestId, setSending]);

  useEffect(() => () => {
    running.current?.controller.abort();
    running.current = null;
    setSending(false);
  }, [setSending]);

  const cancel = () => {
    running.current?.controller.abort();
    close();
  };
  if (status.kind === 'sending') return <Feedback title={t('Sending SOS…')} kind="loading" />;
  if (status.kind === 'delivered') return <>
    <Feedback title={t('SOS delivered')} detail={t('Emergency reference: {reference}', { reference: status.reference })} />
    <SecondaryButton label={t('Close')} onPress={close} />
  </>;
  if (status.kind === 'error') return <>
    <Feedback title={t(status.unconfirmed ? 'SOS delivery could not be confirmed' : 'SOS not delivered')} detail={status.message} kind="error" />
    <PrimaryButton label={t('Retry SOS')} onPress={() => setAttempt(value => value + 1)} />
    <SecondaryButton label={t('Close')} onPress={close} />
  </>;
  return <>
    <Feedback title={t('Acquiring current location…')} kind="loading" />
    <SecondaryButton label={status.kind === 'locating' && status.seconds
      ? t('Cancel SOS ({seconds})', { seconds: status.seconds }) : t('Cancel SOS')} onPress={cancel} />
  </>;
}
