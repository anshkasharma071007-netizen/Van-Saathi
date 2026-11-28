import AsyncStorage from '@react-native-async-storage/async-storage';
import { recoverCitizenReceipt, type CitizenAccess } from './api';

// Keep receipt recovery for reports sent before the persistent queue was introduced.
const legacyKey = 'forest-guard-ai.report-references';
const citizenPrefix = (id: number) => `forest-guard.citizen-drafts.${id}.`;

export async function clearCitizenSubmissions(citizenId: number) {
  const keys = (await AsyncStorage.getAllKeys()).filter((key) => key.startsWith(citizenPrefix(citizenId)));
  if (keys.length) await AsyncStorage.multiRemove(keys);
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
