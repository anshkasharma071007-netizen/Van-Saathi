import type { ProximitySeverity } from './api';

export type ProximityWarning = {
  id: string;
  alertId?: number;
  severity: ProximitySeverity;
  species?: string;
  distanceKm?: number;
  test: boolean;
  expiresAt: number;
};

export function readProximityWarning(data?: Record<string, unknown>): ProximityWarning | null {
  if (!data || data.kind !== 'proximity' || typeof data.id !== 'string'
      || (data.severity !== 'moderate' && data.severity !== 'high')) return null;
  const expiresAt = typeof data.expires_at === 'string' ? Date.parse(data.expires_at) : NaN;
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
  const test = data.test === true;
  const alertId = typeof data.alert_id === 'number' && Number.isSafeInteger(data.alert_id) && data.alert_id > 0
    ? data.alert_id : undefined;
  if (!test && !alertId) return null;
  return {
    id: data.id, severity: data.severity, alertId, expiresAt, test,
    species: typeof data.species === 'string' ? data.species : undefined,
    distanceKm: typeof data.distance_km === 'number' && Number.isFinite(data.distance_km) && data.distance_km >= 0
      ? data.distance_km : undefined,
  };
}
