import { FieldReader, splitRecords } from './csv.js';

export interface DayOutput {
  date: string;
  generated_wh: number | null;
  efficiency_kwh_kw: number | null;
  exported_wh: number | null;
  used_wh: number | null;
  peak_power_w: number | null;
  peak_time: string | null;
  condition: string | null;
  min_temperature_c: number | null;
  max_temperature_c: number | null;
  peak_import_wh: number | null;
  off_peak_import_wh: number | null;
  shoulder_import_wh: number | null;
  high_shoulder_import_wh: number | null;
}

export interface PeriodOutput {
  period: string;
  outputs: number | null;
  generated_wh: number | null;
  efficiency_kwh_kw: number | null;
  exported_wh: number | null;
  consumed_wh: number | null;
  peak_import_wh: number | null;
  off_peak_import_wh: number | null;
  shoulder_import_wh: number | null;
  high_shoulder_import_wh: number | null;
}

export function parseDayOutputs(body: string): DayOutput[] {
  return splitRecords(body).map((fields) => {
    const r = new FieldReader('getoutput', fields, 14);
    return {
      date: r.requiredDate(0),
      generated_wh: r.number(1),
      efficiency_kwh_kw: r.number(2),
      exported_wh: r.number(3),
      used_wh: r.number(4),
      peak_power_w: r.number(5),
      peak_time: r.time(6),
      condition: r.text(7),
      min_temperature_c: r.number(8),
      max_temperature_c: r.number(9),
      peak_import_wh: r.number(10),
      off_peak_import_wh: r.number(11),
      shoulder_import_wh: r.number(12),
      high_shoulder_import_wh: r.number(13),
    };
  });
}

export function parsePeriodOutputs(body: string): PeriodOutput[] {
  return splitRecords(body).map((fields) => {
    const r = new FieldReader('getoutput', fields, 10);
    return {
      period: r.period(0),
      outputs: r.number(1),
      generated_wh: r.number(2),
      efficiency_kwh_kw: r.number(3),
      exported_wh: r.number(4),
      consumed_wh: r.number(5),
      peak_import_wh: r.number(6),
      off_peak_import_wh: r.number(7),
      shoulder_import_wh: r.number(8),
      high_shoulder_import_wh: r.number(9),
    };
  });
}
