import type { Endpoint } from '../http/client.js';
import { PvoutputError } from '../http/errors.js';

export function splitRecords(body: string): string[][] {
  let trimmed = body.trim();
  if (trimmed === '') return [];
  // PVOutput may end a record list with one terminating ';'.
  if (trimmed.length > 1 && trimmed.endsWith(';')) trimmed = trimmed.slice(0, -1);
  return trimmed.split(';').map((record) => record.split(','));
}

export class FieldReader {
  constructor(
    private readonly endpoint: Endpoint,
    private readonly fields: readonly string[],
    minFields: number,
  ) {
    if (fields.length < minFields) throw this.unparsable();
  }

  unparsable(): PvoutputError {
    return new PvoutputError('unparsable', this.endpoint, null);
  }

  private raw(index: number): string | null {
    const value = this.fields[index]?.trim() ?? '';
    return value === '' || value === 'NaN' ? null : value;
  }

  text(index: number): string | null {
    return this.raw(index);
  }

  number(index: number): number | null {
    const value = this.raw(index);
    if (value === null) return null;
    const n = Number(value);
    if (!Number.isFinite(n)) throw this.unparsable();
    return n;
  }

  date(index: number): string | null {
    const value = this.raw(index);
    if (value === null) return null;
    const m = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
    if (!m || !validDate(Number(m[1]), Number(m[2]), Number(m[3]))) throw this.unparsable();
    return `${m[1]}-${m[2]}-${m[3]}`;
  }

  requiredDate(index: number): string {
    const value = this.date(index);
    if (value === null) throw this.unparsable();
    return value;
  }

  period(index: number): string {
    const value = this.raw(index);
    const month = value === null ? null : /^(\d{4})(\d{2})$/.exec(value);
    if (month && validMonth(month[2]!)) return `${month[1]}-${month[2]}`;
    if (value !== null && /^\d{4}$/.test(value)) return value;
    throw this.unparsable();
  }

  time(index: number): string | null {
    const value = this.raw(index);
    if (value === null) return null;
    const m = /^(\d{1,2}):(\d{2})$/.exec(value);
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw this.unparsable();
    return `${m[1]!.padStart(2, '0')}:${m[2]}`;
  }

  requiredTime(index: number): string {
    const value = this.time(index);
    if (value === null) throw this.unparsable();
    return value;
  }
}

function validDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!;
  return day <= daysInMonth;
}

function validMonth(mm: string): boolean {
  const n = Number(mm);
  return n >= 1 && n <= 12;
}
