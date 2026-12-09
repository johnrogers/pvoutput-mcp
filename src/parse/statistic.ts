import { FieldReader, splitRecords } from './csv.js';

export interface Statistic {
  generated_wh: number | null;
  exported_wh: number | null;
  average_generation_wh: number | null;
  minimum_generation_wh: number | null;
  maximum_generation_wh: number | null;
  average_efficiency_kwh_kw: number | null;
  outputs: number | null;
  actual_date_from: string | null;
  actual_date_to: string | null;
  record_efficiency_kwh_kw: number | null;
  record_date: string | null;
  consumed_wh: number | null;
  peak_import_wh: number | null;
  off_peak_import_wh: number | null;
  shoulder_import_wh: number | null;
  high_shoulder_import_wh: number | null;
  average_consumption_wh: number | null;
  minimum_consumption_wh: number | null;
  maximum_consumption_wh: number | null;
}

const PLAIN_FIELDS = 11;
const CONSUMPTION_FIELDS = 19;

export function parseStatistic(body: string, opts: { consumption: boolean }): Statistic | null {
  const records = splitRecords(body);
  const fields = records[0];
  if (fields === undefined) return null;
  const r = new FieldReader('getstatistic', fields, PLAIN_FIELDS);
  // A c=1 reply may be the plain 11 fields (generation-only systems, unverified); anything between is truncated.
  const hasConsumption = opts.consumption && fields.length !== PLAIN_FIELDS;
  if (hasConsumption && fields.length < CONSUMPTION_FIELDS) throw r.unparsable();
  const consumption = (index: number) => (hasConsumption ? r.number(index) : null);
  if (records.length > 1) throw r.unparsable();
  return {
    generated_wh: r.number(0),
    exported_wh: r.number(1),
    average_generation_wh: r.number(2),
    minimum_generation_wh: r.number(3),
    maximum_generation_wh: r.number(4),
    average_efficiency_kwh_kw: r.number(5),
    outputs: r.number(6),
    actual_date_from: r.date(7),
    actual_date_to: r.date(8),
    record_efficiency_kwh_kw: r.number(9),
    record_date: r.date(10),
    consumed_wh: consumption(11),
    peak_import_wh: consumption(12),
    off_peak_import_wh: consumption(13),
    shoulder_import_wh: consumption(14),
    high_shoulder_import_wh: consumption(15),
    average_consumption_wh: consumption(16),
    minimum_consumption_wh: consumption(17),
    maximum_consumption_wh: consumption(18),
  };
}
