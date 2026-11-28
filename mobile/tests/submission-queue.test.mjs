import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'expo-constants') {
      return { url: 'data:text/javascript,export default {}', shortCircuit: true };
    }
    if (specifier === 'react-native') {
      return { url: 'data:text/javascript,export const Platform={OS:"android"}', shortCircuit: true };
    }
    return nextResolve(['./api', './nearby-alerts'].includes(specifier) ? specifier + '.ts' : specifier, context);
  },
});
globalThis.__DEV__ = false;
process.env.EXPO_PUBLIC_API_URL = 'http://forestguard.test';
const { canRemoveSubmission, synchronizeSubmissions, afterFailure } = await import('../services/submission-queue.ts');
const { ApiError } = await import('../services/api.ts');
hooks.deregister();

const createdAt = '2026-11-28T00:00:00.000Z';
const report = (id, citizenId = 6) => ({
  id, citizenId, createdAt, kind: 'report', state: 'waiting', attempts: 0, nextAttemptAt: 0, mayHaveSent: false,
  fields: { title: 'An observation', category: 'sighting', lat: '25.0', lon: '77.0', location_accuracy_m: '12' },
  photo: { name: 'report.jpg', size: 12 }, voice: { name: 'report.m4a', size: 15 },
});
const sos = {
  id: 'urgent', state: 'waiting', attempts: 0, citizenId: 6, nextAttemptAt: 0, mayHaveSent: false,
  kind: 'sos', createdAt: '2026-11-28T00:01:00.000Z', callback: '+919123456788',
  fix: { lat: 25, lon: 77, accuracy_m: 37, acquired_at: createdAt, location_source: 'recent' },
};
const response = (value, code = 200) => Response.json(value, { status: code });
const reportReceipt = { reference_code: 'FG-test-voice', status: 'pending', message: 'Received' };
const session = (citizenId = 6) => {
  const controller = new AbortController();
  return { citizenId, token: 'only in memory', signal: controller.signal, expire: () => controller.abort() };
};

function storage(items) {
  const saved = new Map(items.map(item => [item.id, item]));
  const deliveries = [];
  const io = {
    list: async () => Array.from(saved.values()),
    change: async (before, after) => {
      if (saved.get(before.id) !== before) return false;
      saved.set(before.id, after);
      return true;
    },
    attach(form) {
      form.append('image', new Blob(['photo'], { type: 'image/jpeg' }), 'report.jpg');
      form.append('voice', new Blob(['voice'], { type: 'audio/mp4' }), 'report.m4a');
    },
    exclusive: true,
    mayContinue: () => true,
    sending: () => {},
    delivered: receipt => deliveries.push(receipt.id),
  };
  return { saved, deliveries, io };
}

test('synchronization prioritizes SOS, sends original location and keeps both media after an ambiguous upload', async t => {
  const { io, saved, deliveries } = storage([report('first'), sos, report('another-account', 99)]);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push(new URL(url).pathname);
    assert.equal(init.headers['X-Citizen-Account'], '6');
    if (url.endsWith('/sos')) {
      const args = JSON.parse(init.body);
      assert.equal(args.event_at, sos.createdAt);
      assert.equal(args.acquired_at, createdAt);
      assert.equal(args.callback_phone, sos.callback);
      assert.equal(args.location_source, 'recent');
      return response({ reference_code: 'SOS-test', submitted_at: createdAt });
    }
    if (url.endsWith('/report-receipt')) {
      assert.equal(init.body.get('client_submission_id'), 'first');
      return response(reportReceipt);
    }
    assert.equal(init.body.get('client_submission_id'), 'first');
    assert.equal(init.body.get('event_at'), createdAt);
    assert.equal(init.body.get('location_accuracy_m'), '12');
    assert.equal(init.body.get('image').name, 'report.jpg');
    assert.equal(init.body.get('voice').name, 'report.m4a');
    // The server committed the request, but the response was interrupted.
    throw new TypeError('Connection closed');
  });
  assert.equal(await synchronizeSubmissions(session(), io), 'offline');
  assert.deepEqual(calls, ['/api/citizen/sos', '/api/citizen/reports']);
  assert.deepEqual(deliveries, ['urgent']);
  assert.ok(saved.get('first').photo && saved.get('first').voice);
  assert.equal(saved.get('first').mayHaveSent, true);
  assert.equal(canRemoveSubmission(saved.get('first')), false);
  assert.equal(saved.get('another-account').state, 'waiting');
  saved.set('first', { ...saved.get('first'), nextAttemptAt: 0 });
  await synchronizeSubmissions(session(), io);
  assert.equal(calls.at(-1), '/api/citizen/report-receipt');
  assert.deepEqual(deliveries, ['urgent', 'first']);
  assert.equal(saved.get('first').reference, reportReceipt.reference_code);
  assert.equal(saved.get('first').voice, undefined);
});

test('a rejected request pauses on expiry and does not use another citizen session', async t => {
  const { io, saved } = storage([report('first'), report('next')]);
  const requests = t.mock.method(globalThis, 'fetch', async () => response({ detail: 'Citizen session expired. Sign in again.' }, 401));
  const access = session();
  await synchronizeSubmissions(access, io);
  assert.equal(access.signal.aborted, true);
  assert.equal(requests.mock.callCount(), 1);
  assert.equal(saved.get('first').state, 'waiting');
  assert.equal(saved.get('first').mayHaveSent, false);
  await synchronizeSubmissions(session(99), io);
  assert.equal(requests.mock.callCount(), 1);
  requests.mock.mockImplementation(async () => response(reportReceipt, 201));
  await synchronizeSubmissions(session(), io);
  assert.equal(requests.mock.callCount(), 3);
  assert.equal(saved.get('next').state, 'submitted');
});

test('backoff is bounded and a definitive first validation rejection remains removable', async t => {
  const { io, saved } = storage([sos]);
  t.mock.method(globalThis, 'fetch', async () => response({ detail: 'Check location.' }, 422));
  assert.equal(canRemoveSubmission(sos), true);
  await synchronizeSubmissions(session(), io);
  assert.equal(saved.get('urgent').state, 'action');
  assert.equal(canRemoveSubmission(saved.get('urgent')), true);
  const later = afterFailure({ ...sos, attempts: 20 }, new ApiError('request-failed', 'Retry shortly.'), 1000);
  assert.equal(later.nextAttemptAt, 301000);
  assert.equal(later.state, 'waiting');
  assert.equal(later.error, 'Retry shortly.');
});
