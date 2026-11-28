import { ApiError, recoverCitizenReceipt, recoverSosReceipt, submitCitizenReport, submitWildlifeSos,
  type CitizenAccess, type SosFix } from './api';

export type EvidenceInput = { uri: string; name: string; size?: number; blob?: Blob };
type Evidence = { name: string; size: number; blob?: Blob };

export type Draft =
  | { kind: 'report'; fields: Record<string, string>; photo?: EvidenceInput; voice?: EvidenceInput }
  | { kind: 'sos'; fix: SosFix | null; callback: string };

export type QueuedSubmission = {
  id: string;
  citizenId: number;
  createdAt: string;
  state: 'waiting' | 'sending' | 'action' | 'submitted';
  attempts: number;
  nextAttemptAt: number;
  mayHaveSent: boolean;
  error?: string;
  reference?: string;
} & (
  | { kind: 'report'; fields: Record<string, string>; photo?: Evidence; voice?: Evidence }
  | { kind: 'sos'; fix: SosFix | null; callback: string }
);

export function nextSubmission(items: QueuedSubmission[], now: number, exclusive: boolean) {
  return items.filter(item => item.state === 'waiting' && item.nextAttemptAt <= now
    || item.state === 'sending' && (exclusive || item.nextAttemptAt <= now))
    .sort((a, b) => Number(b.kind === 'sos') - Number(a.kind === 'sos')
      || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0];
}

export function afterFailure(item: QueuedSubmission, error: unknown, now: number): QueuedSubmission {
  const api = error instanceof ApiError ? error : undefined;
  const permanent = api?.kind === 'invalid-input' || api?.kind === 'unavailable';
  return {
    ...item,
    state: permanent ? 'action' : 'waiting',
    nextAttemptAt: now + Math.min(300_000, 5_000 * 2 ** Math.max(0, Math.min(item.attempts - 1, 6))),
    error: error instanceof Error ? error.message : 'Could not synchronize this submission.',
  };
}

export function canRemoveSubmission(item: QueuedSubmission) {
  return item.state !== 'sending' && item.state !== 'submitted' && !item.mayHaveSent;
}

type QueueIO = {
  list: () => Promise<QueuedSubmission[]>;
  change: (previous: QueuedSubmission, next: QueuedSubmission) => Promise<boolean>;
  attach: (form: FormData, item: QueuedSubmission) => void;
  exclusive: boolean;
  mayContinue: () => boolean;
  sending: (id?: string) => void;
  delivered: (receipt: QueuedSubmission) => void;
};

export async function synchronizeSubmissions(access: CitizenAccess & { signal: AbortSignal }, io: QueueIO) {
  while (!access.signal.aborted && io.mayContinue()) {
    const rows = (await io.list()).filter(item => item.citizenId === access.citizenId);
    const now = Date.now();
    if (!io.exclusive && rows.some(item => item.state === 'sending' && item.nextAttemptAt > now)) break;
    const candidate = nextSubmission(rows, now, io.exclusive);
    if (!candidate) break;
    const claimed: QueuedSubmission = {
      ...candidate, state: 'sending', attempts: candidate.attempts + 1, nextAttemptAt: now + 180_000,
    };
    if (!await io.change(candidate, claimed)) continue;
    io.sending(claimed.id);
    let inProgress = claimed;
    let dispatching = false;
    try {
      let reference = claimed.mayHaveSent ? await recoverSubmission(claimed, access, access.signal) : null;
      if (!reference) {
        if (!io.mayContinue() || access.signal.aborted) {
          await io.change(claimed, { ...candidate, state: 'waiting', nextAttemptAt: 0 });
          break;
        }
        const started = { ...claimed, mayHaveSent: true };
        if (!await io.change(claimed, started)) continue;
        inProgress = started;
        dispatching = true;
        reference = await sendSubmission(started, access, access.signal, io.attach);
      }
      const receipt: QueuedSubmission = { ...inProgress, state: 'submitted', reference,
        nextAttemptAt: Date.now(), error: undefined };
      // Keep only the receipt and list label after acknowledgement.
      if (receipt.kind === 'report') {
        receipt.photo = undefined;
        receipt.voice = undefined;
        receipt.fields = { title: receipt.fields.title };
      } else {
        receipt.callback = '';
        receipt.fix = null;
      }
      if (await io.change(inProgress, receipt)) io.delivered(receipt);
    } catch (error) {
      const api = error instanceof ApiError ? error : undefined;
      const rejected = api && (api.kind === 'invalid-input' || (api.status != null && api.status >= 400 && api.status < 500));
      const failure = afterFailure(inProgress, error, Date.now());
      if (dispatching && rejected && !candidate.mayHaveSent) failure.mayHaveSent = false;
      if (api?.kind === 'unauthorized' || api?.kind === 'cancelled') {
        failure.nextAttemptAt = 0;
        failure.error = undefined;
      }
      await io.change(inProgress, failure);
      if (api?.kind === 'unreachable' || api?.kind === 'timeout') return 'offline';
      if (api?.kind === 'unauthorized' || api?.kind === 'cancelled') break;
    } finally {
      io.sending();
    }
  }
  return 'online';
}

export async function recoverSubmission(item: QueuedSubmission, access: CitizenAccess, signal: AbortSignal) {
  assertOwner(item, access);
  if (item.kind === 'sos') return recoverSosReceipt(access, item.id, signal);
  try {
    return (await recoverCitizenReceipt(access, item.id, signal, true)).reference_code;
  } catch (error) {
    if (error instanceof ApiError && error.kind === 'not-found') return null;
    throw error;
  }
}

export async function sendSubmission(item: QueuedSubmission, access: CitizenAccess, signal: AbortSignal,
  attach: (form: FormData, item: QueuedSubmission) => void) {
  assertOwner(item, access);
  if (item.kind === 'sos') {
    return submitWildlifeSos(access, item.id, item.fix, signal, item.createdAt, item.callback);
  }
  const form = new FormData();
  for (const [key, value] of Object.entries(item.fields)) form.append(key, value);
  form.append('event_at', item.createdAt);
  form.append('client_submission_id', item.id);
  attach(form, item);
  return (await submitCitizenReport(access, form, signal)).reference_code;
}

function assertOwner(item: QueuedSubmission, access: CitizenAccess) {
  if (item.citizenId !== access.citizenId || access.signal?.aborted) {
    throw new ApiError('cancelled', 'The request was cancelled.');
  }
}
