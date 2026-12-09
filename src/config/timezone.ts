import type { SystemInfo } from '../parse/system.js';

export type TimeZoneError = { error: 'tz_required' | 'tz_invalid' };

export function isValidTimeZone(zone: string): boolean {
  if (zone.trim() === '') return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export function resolveTimeZone(info: Pick<SystemInfo, 'timeZone'> | null, override: string | null): string | TimeZoneError {
  if (override !== null) return isValidTimeZone(override) ? override : { error: 'tz_invalid' };
  return info?.timeZone ?? { error: 'tz_required' };
}
