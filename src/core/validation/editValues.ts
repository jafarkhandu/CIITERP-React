/** Date-only fields retain their calendar date, regardless of the browser timezone. */
export function calendarInput(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return [value.getFullYear(), String(value.getMonth() + 1).padStart(2, '0'),
      String(value.getDate()).padStart(2, '0')].join('-');
  }
  if (typeof value !== 'string') return '';
  const match = value.trim().match(/^(\d{4}-\d{2}-\d{2})(?:$|T|\s)/);
  if (!match) return '';
  const date = new Date(match[1] + 'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === match[1]
    ? match[1] : '';
}

/** Convert timestamp fields to the browser's local datetime input format. */
export function localDateTimeInput(value: unknown): string {
  if (typeof value !== 'string' && !(value instanceof Date)) return '';
  if (typeof value === 'string' && !value.trim()) return '';
  const dateOnly = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
  const date = new Date(dateOnly ? value + 'T00:00:00' : value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (number: number) => String(number).padStart(2, '0');
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-')
    + 'T' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

/** Supports existing 12-hour and legacy 24-hour batch timing formats. */
export function parseBatchTime(value: unknown): [string, string] {
  if (typeof value !== 'string') return ['', ''];
  const parts = value.trim().split(/\s*[-–—]\s*/);
  if (parts.length !== 2) return ['', ''];
  function parse(part: string): string {
    const match = part.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
    if (!match) return '';
    let hour = Number(match[1]);
    if (Number(match[2]) > 59) return '';
    if (match[3]) {
      if (hour < 1 || hour > 12) return '';
      hour = hour % 12 + (match[3].toUpperCase() === 'PM' ? 12 : 0);
    } else if (hour > 23) return '';
    return String(hour).padStart(2, '0') + ':' + match[2];
  }
  if (/AM|PM/i.test(parts[0]) !== /AM|PM/i.test(parts[1])) return ['', ''];
  return [parse(parts[0]), parse(parts[1])];
}

/** Include a saved select value even when it is not in today's option list. */
export function withSavedOption(options: readonly string[], value: string): string[] {
  return value && !options.includes(value) ? [...options, value] : [...options];
}

/**
 * Attendance sessions are institute calendar dates (India), not UTC instants.
 * Older Group Leader submissions stored IST midnight as 18:30 UTC on the
 * preceding day. IIS may serialize that legacy timestamp without its zone.
 */
export function attendanceCalendarDate(value: unknown): string {
  const day = calendarInput(value);
  if (!day || typeof value !== 'string') return day;
  const timestamp = value.trim().replace(' ', 'T');
  const hasZone = /T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp);
  const legacyMidnight = /T18:30:00(?:\.0+)?$/i.test(timestamp);
  if (!hasZone && !legacyMidnight) return day;

  const date = new Date(legacyMidnight ? timestamp + 'Z' : timestamp);
  if (Number.isNaN(date.getTime())) return '';
  // India has a fixed UTC+05:30 offset. Do not depend on browser timezone.
  return new Date(date.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

