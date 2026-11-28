import { createContext, useCallback, useContext, useEffect, useRef, useState, type PropsWithChildren } from 'react';
import { Platform } from 'react-native';
import { useCitizen } from '@/citizen-context';
import { useAppActive } from '@/hooks/useAppActive';
import { getBackendHealth } from '@/services/api';
import { canRemoveSubmission, synchronizeSubmissions,
  type Draft, type QueuedSubmission } from '@/services/submission-queue';
import { appendQueuedEvidence, changeSubmission, cleanSubmissions, hasExclusiveSync, listSubmissions,
  removeMedia, saveSubmission, withSyncLock } from '@/services/submission-store';

function useQueue() {
  const { access } = useCitizen();
  const owner = access.citizenId;
  const active = useAppActive();
  const foreground = useRef(active);
  foreground.current = active;
  const [items, setItems] = useState<QueuedSubmission[]>([]);
  const [reachability, setReachability] = useState<'unknown' | 'online' | 'offline'>('unknown');
  const [sending, setSending] = useState<string>();
  const [recentDelivery, setRecentDelivery] = useState<QueuedSubmission>();
  const [storageError, setStorageError] = useState(false);

  useEffect(() => {
    setItems([]);
    setSending(undefined);
    setRecentDelivery(undefined);
    setStorageError(false);
    setReachability('unknown');
  }, [access]);

  const sync = useCallback(async () => {
    if (!owner || access.signal.aborted || !foreground.current) return;
    const update = async () => {
      const rows = await listSubmissions(owner);
      if (!access.signal.aborted) {
        setItems(rows);
        setStorageError(false);
      }
      return rows;
    };
    try {
      await withSyncLock(owner, async () => {
        await cleanSubmissions(owner);
        await update();
        try {
          const status = await getBackendHealth(access.signal, 4000);
          if (status.status !== 'ok') throw new Error();
          if (!access.signal.aborted) setReachability('online');
        } catch {
          if (!access.signal.aborted) setReachability('offline');
          return;
        }
        const result = await synchronizeSubmissions(access, {
          list: update,
          change: changeSubmission,
          attach: appendQueuedEvidence,
          exclusive: hasExclusiveSync(),
          mayContinue: () => foreground.current,
          sending: id => { if (!access.signal.aborted) setSending(id); },
          delivered: receipt => {
            removeMedia(receipt);
            if (!access.signal.aborted) setRecentDelivery(receipt);
          },
        });
        if (result === 'offline' && !access.signal.aborted) setReachability('offline');
        if (!access.signal.aborted) await update();
      });
    } catch {
      if (!access.signal.aborted) setStorageError(true);
    }
  }, [access, owner]);

  useEffect(() => {
    if (!owner || !active) return;
    void sync();
    const timer = setInterval(() => { void sync(); }, 8000);
    const online = () => { void sync(); };
    const offline = () => setReachability('offline');
    if (Platform.OS === 'web') {
      window.addEventListener('online', online);
      window.addEventListener('offline', offline);
    }
    return () => {
      clearInterval(timer);
      if (Platform.OS === 'web') {
        window.removeEventListener('online', online);
        window.removeEventListener('offline', offline);
      }
    };
  }, [active, owner, sync]);

  useEffect(() => {
    if (!recentDelivery) return;
    const timeout = setTimeout(() => setRecentDelivery(undefined), 6000);
    return () => clearTimeout(timeout);
  }, [recentDelivery]);

  async function enqueue(draft: Draft, id?: string, createdAt?: string) {
    if (!owner) throw new Error('Sign in again to save your submission.');
    const saved = await saveSubmission(owner, draft, access.signal, id, createdAt);
    if (!access.signal.aborted) {
      setItems(previous => [...previous.filter(item => item.id !== saved.id), saved]);
      void sync();
    }
    return saved.id;
  }

  async function retry(target?: QueuedSubmission) {
    if (!owner || access.signal.aborted) return;
    try {
      const rows = await listSubmissions(owner);
      for (const item of rows) {
        if (item.state === 'sending' || item.state === 'submitted' || (target ? item.id !== target.id : item.state === 'action')) continue;
        await changeSubmission(item, { ...item, state: 'waiting', nextAttemptAt: 0 });
      }
      await sync();
    } catch {
      if (!access.signal.aborted) setStorageError(true);
    }
  }

  async function cancel(id: string) {
    if (!owner || access.signal.aborted) return false;
    try {
      const item = (await listSubmissions(owner)).find(row => row.id === id);
      if (!item || !canRemoveSubmission(item) || !await changeSubmission(item, null)) return false;
      removeMedia(item);
      if (!access.signal.aborted) setItems(previous => previous.filter(row => row.id !== id));
      return true;
    } catch {
      if (!access.signal.aborted) setStorageError(true);
      return false;
    }
  }

  return { items: items.filter(item => item.citizenId === owner && !access.signal.aborted),
    reachability, sending, enqueue, retry, cancel,
    recentDelivery: recentDelivery?.citizenId === owner && !access.signal.aborted ? recentDelivery : undefined, storageError };
}

const QueueContext = createContext<ReturnType<typeof useQueue> | null>(null);

export function SubmissionQueueProvider({ children }: PropsWithChildren) {
  return <QueueContext.Provider value={useQueue()}>{children}</QueueContext.Provider>;
}

export function useSubmissionQueue() {
  const queue = useContext(QueueContext);
  if (!queue) throw new Error('SubmissionQueueProvider is required');
  return queue;
}
