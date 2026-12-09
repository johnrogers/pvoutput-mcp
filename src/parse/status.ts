import { FieldReader, splitRecords } from './csv.js';

export interface StatusReading {
  date: string;
  time: string;
  energy_wh: number | null;
  efficiency_kwh_kw: number | null;
  power_w: number | null;
  average_power_w: number | null;
  normalised_output_kw_kw: number | null;
  energy_consumption_wh: number | null;
  power_consumption_w: number | null;
  temperature_c: number | null;
  voltage_v: number | null;
}

export function parseStatusReadings(body: string): StatusReading[] {
  return splitRecords(body).map((fields) => {
    const r = new FieldReader('getstatus', fields, 11);
    return {
      date: r.requiredDate(0),
      time: r.requiredTime(1),
      energy_wh: r.number(2),
      efficiency_kwh_kw: r.number(3),
      power_w: r.number(4),
      average_power_w: r.number(5),
      normalised_output_kw_kw: r.number(6),
      energy_consumption_wh: r.number(7),
      power_consumption_w: r.number(8),
      temperature_c: r.number(9),
      voltage_v: r.number(10),
    };
  });
}
