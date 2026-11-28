import AsyncStorage from '@react-native-async-storage/async-storage';
import { uuid } from 'expo';
import { Directory, File, Paths } from 'expo-file-system';
import { copyAsync } from 'expo-file-system/legacy';
import { Platform } from 'react-native';
import { newRequestId } from './request-id';
import type { Draft, EvidenceInput, QueuedSubmission } from './submission-queue';
import { ApiError, citizenApiOrigin } from './api';

const web = Platform.OS === 'web';
const originScope = uuid.v5(citizenApiOrigin, '9a96d07c-9e93-45d6-a419-6355cf3c38a2');
const prefix = `forest-guard.pending.v1.${originScope}.`;
const accountKey = (owner: number) => `${prefix}${owner}.`;
const rowKey = ({ citizenId, id }: QueuedSubmission) => accountKey(citizenId) + id;
const accountMedia = (owner: number) => new Directory(Paths.document, 'pending-submissions', originScope, String(owner));
const mediaDirectory = (owner: number, id: string) => new Directory(accountMedia(owner), id);
const attachment = (owner: number, id: string, part: 'photo' | 'voice', name: string) => {
  const extension = /\.(jpe?g|png|webp|m4a|webm)$/i.exec(name)?.[1].toLowerCase();
  return new File(mediaDirectory(owner, id), extension ? `${part}.${extension}` : part);
};
const mib = 1024 * 1024;
let database: Promise<IDBDatabase> | undefined;
const running = new Set<string>();

async function lock<T>(name: string, work: () => Promise<T>, skipBusy: boolean): Promise<T | undefined> {
  if (web && navigator.locks) {
    return navigator.locks.request(name, skipBusy ? { ifAvailable: true } : {}, held => held ? work() : undefined);
  }
  // Native runs in a single JS runtime. Browsers without Web Locks additionally
  // claim each row in a single IndexedDB transaction before any network request.
  if (skipBusy && running.has(name)) return;
  if (!skipBusy && running.has(name)) throw new Error('Please wait for the current save to finish.');
  running.add(name);
  try { return await work(); }
  finally { running.delete(name); }
}

export function withSyncLock<T>(owner: number, work: () => Promise<T>) {
  return lock(`${accountKey(owner)}sync`, work, true);
}

export function hasExclusiveSync() {
  return !web || Boolean(navigator.locks);
}

function openDatabase() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('forest-guard-submissions', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('items');
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); database = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  });
  return database.catch(error => { database = undefined; throw error; });
}

async function browserTransaction<T>(mode: IDBTransactionMode,
  change: (store: IDBObjectStore, result: (value: T) => void) => void): Promise<T> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('items', mode, mode === 'readwrite' ? { durability: 'strict' } : undefined);
    let output: T;
    tx.oncomplete = () => resolve(output);
    tx.onabort = () => reject(tx.error ?? new Error('Submissions could not be saved on this device.'));
    change(tx.objectStore('items'), value => { output = value; });
  });
}

export async function listSubmissions(owner: number): Promise<QueuedSubmission[]> {
  const start = accountKey(owner);
  if (web) return browserTransaction('readonly', (store, done) => {
    const query = store.getAll(IDBKeyRange.bound(start, start + '\uffff'));
    query.onsuccess = () => done(query.result);
  });
  const keys = (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(start));
  if (!keys.length) return [];
  const rows = await AsyncStorage.multiGet(keys);
  return rows.flatMap(([, value]) => value ? [JSON.parse(value) as QueuedSubmission] : []);
}

// Compare the saved snapshot before modifying it, including across browser tabs.
export async function changeSubmission(previous: QueuedSubmission, next: QueuedSubmission | null) {
  const key = rowKey(previous);
  function matches(saved?: QueuedSubmission) {
    return saved && saved.state === previous.state && saved.attempts === previous.attempts
      && saved.nextAttemptAt === previous.nextAttemptAt && saved.mayHaveSent === previous.mayHaveSent;
  }
  if (web) return browserTransaction<boolean>('readwrite', (store, done) => {
    const query = store.get(key);
    query.onsuccess = () => {
      if (!matches(query.result)) { done(false); return; }
      if (next) store.put(next, key);
      else store.delete(key);
      done(true);
    };
  });
  return nativeChange(async () => {
    const value = await AsyncStorage.getItem(key);
    if (!value || !matches(JSON.parse(value))) return false;
    if (next) await AsyncStorage.setItem(key, JSON.stringify(next));
    else await AsyncStorage.removeItem(key);
    return true;
  });
}

let nativeWrites = Promise.resolve();
function nativeChange<T>(operation: () => Promise<T>) {
  const next = nativeWrites.then(operation);
  nativeWrites = next.then(() => undefined, () => undefined);
  return next;
}

export async function saveSubmission(citizenId: number, draft: Draft, signal: AbortSignal,
  id = newRequestId(), createdAt = new Date().toISOString()): Promise<QueuedSubmission> {
  // Report saves share a storage budget. SOS has no media and never waits for that copy.
  const save = async (): Promise<QueuedSubmission> => {
    if (signal.aborted) throw new Error('Sign in again to save your submission.');
    const base = { id, citizenId, createdAt, state: 'waiting' as const, attempts: 0, nextAttemptAt: 0, mayHaveSent: false };
    if (draft.kind === 'sos') {
      const item = { ...base, ...draft };
      await insert(item);
      return item;
    }
    const items = await listSubmissions(citizenId);
    const mediaUsed = items.reduce((sum, item) => sum + (item.kind === 'report' && item.state !== 'submitted'
      ? (item.photo?.size ?? 0) + (item.voice?.size ?? 0) : 0), 0);
    if (mediaUsed >= 100 * mib || items.filter(item => item.kind === 'report' && item.state !== 'submitted').length >= 100) {
      throw new Error('Submission storage is full. Sync or remove pending reports before adding more.');
    }
    try {
      const photo = draft.photo && await persist(draft.photo, 'photo');
      const voice = draft.voice && await persist(draft.voice, 'voice');
      if (mediaUsed + (photo?.size ?? 0) + (voice?.size ?? 0) > 100 * mib) {
        throw new Error('Submission storage is full. Sync or remove pending reports before adding more.');
      }
      if (signal.aborted) throw new Error('Sign in again to save your submission.');
      const item = { ...base, kind: draft.kind, fields: draft.fields, photo, voice };
      await insert(item);
      return item;
    } catch (error) {
      if (!web) removeMedia(base);
      throw error;
    }
  };
  async function persist(input: EvidenceInput, part: 'photo' | 'voice') {
    const limit = (part === 'voice' ? 2 : 25) * mib;
    const tooLarge = () => new Error(part === 'voice' ? 'Voice recording exceeds the 2 MB limit.' : 'Photo exceeds the 25 MB limit.');
    const unreadable = () => new Error(part === 'voice' ? 'Could not save the voice recording.' : 'Could not save the selected photograph.');
    if (input.size && input.size > limit) throw tooLarge();
    if (web) {
      const blob = input.blob ?? await fetch(input.uri, { signal }).then(response => {
        if (!response.ok) throw unreadable();
        return response.blob();
      });
      if (!blob?.size) throw unreadable();
      if (blob.size > limit) throw tooLarge();
      return { name: input.name, size: blob.size, blob };
    }
    const dir = mediaDirectory(citizenId, id);
    dir.create({ intermediates: true, idempotent: true });
    const target = attachment(citizenId, id, part, input.name);
    const source = new File(input.uri);
    if (source.size > limit) throw tooLarge();
    await copyAsync({ from: input.uri, to: target.uri });
    if (!target.size) throw unreadable();
    if (target.size > limit) throw tooLarge();
    return { name: input.name, size: target.size };
  }
  if (draft.kind === 'sos') return save();
  const item = await lock(`${accountKey(citizenId)}media`, save, false);
  if (!item) throw new Error('Submissions could not be saved on this device.');
  return item;
}

async function insert(item: QueuedSubmission) {
  if (web) return browserTransaction<void>('readwrite', (store, done) => {
    store.add(item, rowKey(item));
    done(undefined);
  });
  return nativeChange(async () => {
    const key = rowKey(item);
    if (await AsyncStorage.getItem(key)) throw new Error('This submission is already saved.');
    await AsyncStorage.setItem(key, JSON.stringify(item));
  });
}

export function appendQueuedEvidence(form: FormData, item: QueuedSubmission) {
  if (item.kind !== 'report') return;
  for (const part of ['photo', 'voice'] as const) {
    const evidence = item[part];
    if (!evidence) continue;
    const file = evidence.blob ?? attachment(item.citizenId, item.id, part, evidence.name);
    if (!file.size) throw new ApiError('invalid-input', 'A saved attachment is unavailable on this device.');
    form.append(part === 'photo' ? 'image' : 'voice', file, evidence.name);
  }
}

export function removeMedia({ citizenId, id }: { citizenId: number; id: string }) {
  if (web) return;
  // If deletion is interrupted, the next account cleanup repeats it.
  try {
    const folder = mediaDirectory(citizenId, id);
    if (folder.exists) folder.delete();
  } catch { /* Retry on startup or the next synchronization. */ }
}

export async function cleanSubmissions(owner: number) {
  await lock(`${accountKey(owner)}media`, async () => {
    const items = await listSubmissions(owner);
    const receipts = items.filter(item => item.state === 'submitted')
      .sort((a, b) => b.nextAttemptAt - a.nextAttemptAt);
    for (const [index, item] of receipts.entries()) {
      if (index >= 30 || Date.now() - item.nextAttemptAt > 7 * 86_400_000) await changeSubmission(item, null);
    }
    if (web) return;
    const folder = accountMedia(owner);
    if (!folder.exists) return;
    const kept = new Set(items.filter(item => item.kind === 'report' && item.state !== 'submitted').map(item => item.id));
    for (const entry of folder.list()) {
      if (entry instanceof Directory && !kept.has(entry.name)) removeMedia({ citizenId: owner, id: entry.name });
    }
  }, true);
}
