import AsyncStorage from '@react-native-async-storage/async-storage';
import { uuid } from 'expo';
import { newRequestId } from './request-id';
import { recoverCitizenReceipt, type CitizenAccess } from './api';

const legacyKey = 'forest-guard-ai.report-references';
const citizenPrefix = (id: number) => `forest-guard.citizen-drafts.${id}.`;


let pendingWrite = Promise.resolve();

function write<T>(operation: () => Promise<T>): Promise<T> {
  const next = pendingWrite.then(operation);
  pendingWrite = next.then(() => undefined, () => undefined);
  return next;
}

// Store only a salted fingerprint and a retry key, scoped to the active citizen.
export function submissionKey(draft: string, citizenId: number, signal: AbortSignal) {
  return write(async () => {
    if (signal.aborted) throw new Error('Sign in again to submit a report.');
    const prefix = citizenPrefix(citizenId);
    for (const storageKey of (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith(prefix))) {
      const key = storageKey.slice(prefix.length);
      if (await AsyncStorage.getItem(storageKey) === uuid.v5(draft, key)) return key;
    }
    if (signal.aborted) throw new Error('Sign in again to submit a report.');
    const key = newRequestId();
    await AsyncStorage.setItem(prefix + key, uuid.v5(draft, key));
    return key;
  });
}

export function finishSubmission(key: string, citizenId: number) {
  return AsyncStorage.removeItem(citizenPrefix(citizenId) + key);
}

export function clearCitizenSubmissions(citizenId: number) {
  return write(async () => {
    const keys = (await AsyncStorage.getAllKeys()).filter((key) => key.startsWith(citizenPrefix(citizenId)));
    if (keys.length) await AsyncStorage.multiRemove(keys);
  });
}

export async function clearLegacyReferences() {
  const keys = (await AsyncStorage.getAllKeys()).filter((key) => key === legacyKey || key.startsWith(legacyKey + '.pending.'));
  if (keys.length) await AsyncStorage.multiRemove(keys);
}

export async function recoverCitizenSubmissions(access: CitizenAccess, citizenId: number, signal: AbortSignal) {
  const prefix = citizenPrefix(citizenId);
  const keys = (await AsyncStorage.getAllKeys()).filter((key) => key.startsWith(prefix));
  let recovered = false;
  for (const storageKey of keys) {
    if (signal.aborted || access.signal?.aborted) break;
    try {
      await recoverCitizenReceipt(access, storageKey.slice(prefix.length), signal);
      recovered = true;
      await AsyncStorage.removeItem(storageKey);
    } catch { /* Leave ambiguous attempts available for a later connection. */ }
  }
  return recovered;
}
