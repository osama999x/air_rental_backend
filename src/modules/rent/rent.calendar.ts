import { zonedParts } from '../../common/utils/dates.util';

export interface RentReminders {
  enabled: boolean;
  daysBefore: number[];
  onDueDate: boolean;
  daysAfter: number[];
}

export const DEFAULT_REMINDERS: RentReminders = {
  enabled: true,
  daysBefore: [3, 1],
  onDueDate: true,
  daysAfter: [1, 3, 7],
};

export function isoToday(timeZone?: string | null): string {
  const zone = timeZone || 'UTC';
  try {
    const parts = zonedParts(new Date(), zone);
    return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function addIsoDays(iso: string, days: number): string {
  const [year, month, day] = iso.slice(0, 10).split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function isoDaysBetween(from: string, to: string): number {
  const start = Date.parse(`${from.slice(0, 10)}T00:00:00Z`);
  const end = Date.parse(`${to.slice(0, 10)}T00:00:00Z`);
  return Math.round((end - start) / 86400000);
}

export function monthBounds(year: number, month: number): { start: string; end: string } {
  const start = `${year}-${String(month).padStart(2, '0')}-01`;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { start, end: `${year}-${String(month).padStart(2, '0')}-${String(last).padStart(2, '0')}` };
}

export function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const date = new Date(Date.UTC(year, month - 1 + delta, 1));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 };
}

export function dueDateFor(year: number, month: number, dueDay: number): string {
  const day = Math.min(Math.max(dueDay, 1), 28);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function dueWindowDays(reminders?: RentReminders | null): number {
  if (!reminders?.enabled) return 0;
  return Math.max(0, ...(reminders.daysBefore || [0]));
}
