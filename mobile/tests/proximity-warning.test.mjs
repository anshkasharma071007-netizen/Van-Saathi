import assert from 'node:assert/strict';
import test from 'node:test';
import { readProximityWarning } from '../services/proximity-warning.ts';

const active = {
  id: 'urgent-fixture', kind: 'proximity', severity: 'high', alert_id: 21, incident_id: 6,
  species: 'tiger', distance_km: 0, expires_at: new Date(Date.now() + 60000).toISOString(),
};

test('urgent data supplies safe detail navigation and an optional coarse distance', () => {
  const warning = readProximityWarning(active);
  assert.equal(warning.alertId, 21);
  assert.equal(warning.distanceKm, 0);
  assert.equal(warning.species, 'tiger');
  assert.equal(warning.test, false);
  assert.equal(readProximityWarning({ ...active, distance_km: -1 }).distanceKm, undefined);
  assert.equal(readProximityWarning({ ...active, alert_id: 0 }), null);
});

test('expired, ordinary and malformed notifications do not open an urgent surface', () => {
  assert.equal(readProximityWarning({ ...active, expires_at: new Date(0).toISOString() }), null);
  assert.equal(readProximityWarning({ ...active, expires_at: 'invalid' }), null);
  assert.equal(readProximityWarning({ ...active, kind: 'map' }), null);
  assert.equal(readProximityWarning({ ...active, severity: 'low' }), null);
});

test('a labelled device test has zero incident navigation data', () => {
  const warning = readProximityWarning({ ...active, alert_id: undefined, test: true });
  assert.equal(warning.alertId, undefined);
  assert.equal(warning.test, true);
});
