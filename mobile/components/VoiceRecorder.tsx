import { File } from 'expo-file-system';
import {
  RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioPlayer,
  useAudioPlayerStatus, useAudioRecorder, useAudioRecorderState, type RecordingStatus,
} from 'expo-audio';
import { useIsFocused } from 'expo-router';
import { Mic, Pause, Play, Square, Trash2 } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { AppState, Linking, Platform, View } from 'react-native';
import { useLanguage } from '@/i18n';
import { type EvidenceInput } from '@/services/submission-queue';
import { spacing } from '@/theme';
import { Feedback, SupportingText } from './Feedback';
import { PrimaryButton, SecondaryButton } from './PrimaryButton';
import { TextAction } from './TextAction';

const maxSeconds = Math.min(60, Math.max(1, Number.parseInt(process.env.EXPO_PUBLIC_VOICE_MAX_SECONDS ?? '', 10) || 60));
const web = Platform.OS === 'web';
const supportedMime = typeof MediaRecorder === 'undefined' ? undefined
  : ['audio/webm;codecs=opus', 'audio/mp4'].find(type => MediaRecorder.isTypeSupported(type));
const options = {
  ...RecordingPresets.HIGH_QUALITY,
  sampleRate: 44100,
  numberOfChannels: 1,
  bitRate: 64000,
  web: { mimeType: supportedMime ?? 'audio/webm', bitsPerSecond: 64000 },
};

type Recording = EvidenceInput & { seconds: number };
type Phase = 'idle' | 'preparing' | 'recording' | 'finalizing';

function releaseRecording(uri: string) {
  try {
    if (web) URL.revokeObjectURL(uri);
    else {
      const file = new File(uri);
      if (file.exists) file.delete();
    }
  } catch { /* Unsubmitted native recordings use the platform cache directory. */ }
}

function time(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export default function VoiceRecorder({ onChange, onBusy, disabled, visible }: {
  onChange: (evidence?: EvidenceInput) => void;
  onBusy: (busy: boolean) => void;
  disabled: boolean;
  visible: boolean;
}) {
  const { t, errorText } = useLanguage();
  const focused = useIsFocused();
  const [phase, setPhase] = useState<Phase>('idle');
  const [recording, setRecording] = useState<Recording>();
  const [error, setError] = useState('');
  const [settings, setSettings] = useState(false);
  const recordingRef = useRef<Recording | undefined>(undefined);
  const mounted = useRef(true);
  const current = useRef<Phase>('idle');
  const interrupted = useRef(false);
  const startedAt = useRef(0);
  const stoppedAt = useRef(0);
  const listener = useRef<(status: RecordingStatus) => void>(() => {});
  const recorder = useAudioRecorder(options, status => listener.current(status));
  const recorderState = useAudioRecorderState(recorder, 200);
  const player = useAudioPlayer(null);
  const playback = useAudioPlayerStatus(player);

  function transition(next: Phase) {
    current.current = next;
    if (!mounted.current) return;
    setPhase(next);
    onBusy(next !== 'idle');
  }

  function resetAudioMode() {
    return setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
  }

  function remove() {
    const old = recordingRef.current;
    if (old) {
      player.pause();
      player.replace(null);
      releaseRecording(old.uri);
    }
    recordingRef.current = undefined;
    setRecording(undefined);
    onChange(undefined);
  }

  async function complete(uri: string | null, failed = false) {
    if (current.current === 'idle') return;
    if (!mounted.current || interrupted.current) {
      if (uri) releaseRecording(uri);
      await resetAudioMode();
      transition('idle');
      return;
    }
    transition('finalizing');
    try {
      const duration = Math.min(maxSeconds, Math.max(0, (stoppedAt.current || Date.now()) - startedAt.current) / 1000);
      if (!uri || failed || duration < 1) throw new Error('Record at least one second of audio and try again.');
      const blob = web ? await fetch(uri).then(response => response.blob()) : undefined;
      const size = blob?.size ?? new File(uri).size;
      if (!size) throw new Error('Could not save the voice recording.');
      if (size > 2 * 1024 * 1024) throw new Error('Voice recording exceeds the 2 MB limit.');
      if (!mounted.current) { releaseRecording(uri); return; }
      const name = blob?.type.startsWith('audio/webm') ? 'wildlife-report.webm' : 'wildlife-report.m4a';
      const evidence = { uri, name, size, blob, seconds: Math.ceil(duration) };
      player.replace(uri);
      recordingRef.current = evidence;
      setRecording(evidence);
      onChange(evidence);
    } catch (failure) {
      if (uri) releaseRecording(uri);
      if (mounted.current) setError(failure instanceof Error ? failure.message : 'Could not save the voice recording.');
    } finally {
      await resetAudioMode();
      transition('idle');
    }
  }

  listener.current = status => {
    if (current.current === 'recording' && (status.isFinished || status.hasError || status.mediaServicesDidReset)) {
      void complete(status.url, status.hasError || status.mediaServicesDidReset);
    }
  };

  async function stop() {
    if (current.current !== 'recording') return;
    stoppedAt.current = Date.now();
    transition('finalizing');
    try {
      await recorder.stop();
      await complete(recorder.uri);
    } catch {
      await complete(null, true);
    }
  }

  async function start() {
    if (current.current !== 'idle' || disabled) return;
    setError('');
    setSettings(false);
    interrupted.current = false;
    transition('preparing');
    let started = false;
    try {
      player.pause();
      if (web && (!supportedMime || !navigator.mediaDevices)) {
        throw new Error('Voice recording requires a supported browser on HTTPS or localhost.');
      }
      const access = await requestRecordingPermissionsAsync();
      if (!access.granted) {
        setSettings(!access.canAskAgain && !web);
        throw new Error('Microphone permission was denied.');
      }
      if (!mounted.current || interrupted.current) return;
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true, allowsBackgroundRecording: false });
      if (!mounted.current || interrupted.current) return;
      await recorder.prepareToRecordAsync();
      if (!mounted.current || interrupted.current) {
        // Expo's browser recorder acquires a stream during preparation and releases it on stop.
        if (web) { recorder.record(); await recorder.stop(); if (recorder.uri) releaseRecording(recorder.uri); }
        return;
      }
      if (recordingRef.current) remove();
      startedAt.current = Date.now();
      stoppedAt.current = 0;
      recorder.record({ forDuration: maxSeconds });
      transition('recording');
      started = true;
    } catch (failure) {
      if (mounted.current && !interrupted.current) {
        const message = failure instanceof Error && [
          'Voice recording requires a supported browser on HTTPS or localhost.', 'Microphone permission was denied.',
        ].includes(failure.message) ? failure.message : 'Could not start voice recording.';
        setError(message);
      }
    } finally {
      if (!started) {
        await resetAudioMode();
        transition('idle');
      }
    }
  }

  const stopRef = useRef(stop);
  stopRef.current = stop;
  useEffect(() => {
    mounted.current = true;
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') return;
      player.pause();
      if (current.current === 'recording') void stopRef.current();
      if (state === 'background' && current.current === 'preparing') interrupted.current = true;
    });
    return () => {
      mounted.current = false;
      interrupted.current = true;
      subscription.remove();
      if (current.current === 'recording') void stopRef.current();
      const draft = recordingRef.current;
      if (draft) releaseRecording(draft.uri);
    };
  }, [player]);

  useEffect(() => {
    if (visible && focused && !disabled) return;
    player.pause();
    if (current.current === 'recording') void stopRef.current();
    if (current.current === 'preparing') interrupted.current = true;
  }, [visible, focused, disabled, player]);

  async function togglePlayback() {
    if (playback.playing) { player.pause(); return; }
    try {
      if (playback.didJustFinish || (playback.duration > 0 && playback.currentTime >= playback.duration)) await player.seekTo(0);
      player.play();
    } catch {
      setError('Could not play the voice recording.');
    }
  }

  return <View style={{ gap: spacing.sm }}>
    {phase === 'recording' ? <>
      <SupportingText>{t('Recording {elapsed} / {limit}', {
        elapsed: time(Math.min(maxSeconds, Math.floor(recorderState.durationMillis / 1000))), limit: time(maxSeconds),
      })}</SupportingText>
      <PrimaryButton label={t('Stop recording')} icon={Square} onPress={() => void stop()} />
    </> : phase !== 'idle' ? <Feedback title={t(phase === 'preparing' ? 'Preparing microphone…' : 'Saving recording…')} kind="loading" />
      : <>
        {recording && <>
          <SupportingText>{t('Recording ready · {duration}', { duration: time(recording.seconds) })}</SupportingText>
          {!playback.isLoaded && !playback.error && <SupportingText>{t('Loading voice recording…')}</SupportingText>}
          {playback.error && <SupportingText error>{t('Could not play the voice recording.')}</SupportingText>}
          <SecondaryButton label={t(playback.playing ? 'Pause preview' : 'Play preview')} icon={playback.playing ? Pause : Play}
            onPress={() => void togglePlayback()} disabled={disabled || !playback.isLoaded} />
          <SecondaryButton label={t('Delete recording')} icon={Trash2} onPress={remove} disabled={disabled} />
        </>}
        <PrimaryButton label={t(recording ? 'Record again' : 'Start recording')} icon={Mic}
          onPress={() => void start()} disabled={disabled} />
        {!recording && <SupportingText>{t('Record up to {seconds} seconds.', { seconds: maxSeconds })}</SupportingText>}
      </>}
    {!!error && <SupportingText error>{errorText(error)}</SupportingText>}
    {settings && <TextAction label={t('Open device settings')} onPress={() => {
      void Linking.openSettings().catch(() => setError('Open device settings to allow microphone access.'));
    }} />}
  </View>;
}
