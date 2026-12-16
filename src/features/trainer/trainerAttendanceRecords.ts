import { mutationFailureStatus } from '@/core/http/errors';
import { attendanceCalendarDate } from '@/core/validation/editValues';
import { deletedRecordDate } from '@/core/validation/deletedRecord';

type Row = Record<string, unknown>;
export type SavedAttendance = { date: string; status: 'Present' | 'Absent' };
const childKeys = ['data', 'result', 'attendance', 'attendanceRecords', 'attendance_records',
  'attendanceDetails', 'attendanceList', 'lectures', 'sessions', 'records', 'items', 'list', '$values'];

function read(row: Row, ...keys: string[]): unknown {
  return keys.map(key => row[key]).find(value => value !== undefined && value !== null && value !== '');
}

function statusOf(value: unknown): SavedAttendance['status'] | undefined {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (['true', '1', 'present', 'p'].includes(normalized)) return 'Present';
  if (['false', '0', 'absent', 'a'].includes(normalized)) return 'Absent';
  return undefined;
}

// Only display statuses actually returned for this registration, batch and lecture.
// Unknown response shapes or conflicting records must not be interpreted as absent.
export function readSavedAttendance(response: unknown, registrationId: number, batchId: number, scheduleId: number): SavedAttendance[] {
  const found = new Map<string, SavedAttendance>();
  let recognized = false;

  function visit(value: unknown, depth: number, inheritedSchedule = 0): void {
    if (depth > 8) throw new Error('Attendance response is too deeply nested.');
    if (Array.isArray(value)) {
      if (!value.length) recognized = true;
      value.forEach(item => visit(item, depth + 1, inheritedSchedule));
      return;
    }
    if (!value || typeof value !== 'object') return;
    const row = value as Row;
    if (mutationFailureStatus(row) !== undefined) throw new Error('Attendance lookup failed.');
    if (deletedRecordDate(row)) return;

    const owner = read(row, 'registrationId', 'registration_id', 'registration_Id', 'RegistrationId', 'studentRegistrationId', 'student_registration_id');
    const batch = read(row, 'batchId', 'batch_id', 'batch_Id', 'BatchId');
    if ((owner !== undefined && Number(owner) !== registrationId) ||
        (batch !== undefined && Number(batch) !== batchId)) return;

    const explicitSchedule = read(row, 'batchScheduleId', 'batch_schedule_id', 'batchSchedule_Id', 'BatchScheduleId');
    const schedule = explicitSchedule === undefined ? inheritedSchedule : Number(explicitSchedule);
    if (schedule && schedule !== scheduleId) return;

    const children = childKeys.filter(key => row[key] && typeof row[key] === 'object');
    if (children.length) {
      children.forEach(key => visit(row[key], depth + 1, schedule));
      return;
    }
    if (schedule !== scheduleId) return;
    recognized = true;
    const status = statusOf(read(row, 'isPresent', 'is_present', 'IsPresent', 'present', 'attendanceStatus', 'attendance_status', 'status'));
    if (!status) return;
    // Some lecture projections expose a null attendanceId for unmarked entries.
    if (['attendanceId', 'attendance_id'].some(key => key in row && !(Number(row[key]) > 0))) return;
    const date = attendanceCalendarDate(read(row, 'attendanceDate', 'attendance_date', 'attendance_Date', 'sessionDate', 'session_date', 'actualDate', 'actual_date', 'date'));
    const previous = found.get(date);
    if (previous && previous.status !== status) throw new Error('Conflicting attendance records.');
    found.set(date, { date, status });
  }

  visit(response, 0);
  if (!recognized && !found.size) return [];
  return [...found.values()].sort((a, b) => a.date.localeCompare(b.date));
}
