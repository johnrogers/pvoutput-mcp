import type { RateLimitHeaders } from '../http/client.js';
import { FieldReader } from './csv.js';

export interface SystemInfo {
  name: string | null;
  system_size_w: number | null;
  postcode: string | null;
  panels: number | null;
  panel_power_w: number | null;
  panel_brand: string | null;
  inverters: number | null;
  inverter_power_w: number | null;
  inverter_brand: string | null;
  orientation: string | null;
  array_tilt_deg: number | null;
  shade: string | null;
  install_date: string | null;
  latitude: number | null;
  longitude: number | null;
  status_interval_min: number | null;
  timeZone: string | null;
  donor: boolean | null;
}

const BASE_FIELDS = 16;
const DONOR_RATE_LIMIT = 300;

// Call with tz=1 and without array2/array3, so the time zone is the field after the status interval.
export function parseSystem(body: string, rateLimit: RateLimitHeaders | null): SystemInfo {
  const firstBlock = body.trim().split(';')[0] ?? '';
  const fields = firstBlock.split(',');
  const r = new FieldReader('getsystem', fields, BASE_FIELDS);
  return {
    name: r.text(0),
    system_size_w: r.number(1),
    postcode: r.text(2),
    panels: r.number(3),
    panel_power_w: r.number(4),
    panel_brand: r.text(5),
    inverters: r.number(6),
    inverter_power_w: r.number(7),
    inverter_brand: r.text(8),
    orientation: r.text(9),
    array_tilt_deg: r.number(10),
    shade: r.text(11),
    install_date: r.date(12),
    latitude: r.number(13),
    longitude: r.number(14),
    status_interval_min: r.number(15),
    timeZone: fields.length > BASE_FIELDS ? validTimeZone(r.text(fields.length - 1)) : null,
    donor: rateLimit === null ? null : rateLimit.limit >= DONOR_RATE_LIMIT,
  };
}

function validTimeZone(zone: string | null): string | null {
  if (zone === null) return null;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return zone;
  } catch {
    return null;
  }
}
