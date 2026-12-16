import { mutationFailureStatus } from '@/core/http/errors';
import { attendanceCalendarDate, calendarInput } from '@/core/validation/editValues';
import { deletedRecordDate } from '@/core/validation/deletedRecord';

type Row = Record<string, unknown>;
export type SavedAttendance = { date: string; status: 'Present' | 'Absent' };
type Lecture = { id: number; topic: string; expectedDate: string; unique: boolean };

const normalize = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, '');
const childKeys = new Set(['data', 'result', 'attendance', 'attendancerecords', 'attendancedetails',
  'attendancelist', 'lectures', 'sessions', 'records', 'items', 'list', 'values', 'students',
  'studentattendance', 'studentattendances', 'scheduleattendance', 'batchschedules', 'schedules']);
const attendanceIdKeys = ['attendanceId', 'studentAttendanceId'];
const statusKeys = ['isPresent', 'present', 'attendanceStatus', 'status'];

function read(row: Row, ...keys: string[]): unknown {
  for (const key of keys) {
    const match = Object.keys(row).find(field => normalize(field) === normalize(key));
    if (match !== undefined && row[match] !== undefined && row[match] !== null && row[match] !== '') return row[match];
  }
  return undefined;
}

function statusOf(value: unknown): SavedAttendance['status'] | undefined {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (['true', '1', 'present', 'p'].includes(normalized)) return 'Present';
  if (['false', '0', 'absent', 'a'].includes(normalized)) return 'Absent';
  return undefined;
}

// A roster checkbox value alone is not proof of saved attendance.
function explicitlySaved(row: Row): boolean {
  const marked = read(row, 'isAttendanceMarked', 'attendanceMarked', 'isMarked', 'isSubmitted', 'attendanceSubmitted');
  return marked === true || marked === 1 || ['true', '1'].includes(String(marked).toLowerCase()) ||
    attendanceIdKeys.some(key => Number(read(row, key)) > 0);
}

export function readSavedAttendance(response: unknown, registrationId: number, batchId: number,
  lecture: Lecture, scheduleScoped = false): SavedAttendance[] {
  const found = new Map<string, SavedAttendance>();
  let recognized = false;

  function visit(value: unknown, depth: number, inheritedSchedule = 0, inheritedOwner = 0,
    inheritedDate = '', inheritedSaved = false): void {
    if (depth > 8) throw new Error('Attendance response is too deeply nested.');
    if (Array.isArray(value)) {
      if (!value.length) recognized = true;
      value.forEach(item => visit(item, depth + 1, inheritedSchedule, inheritedOwner, inheritedDate, inheritedSaved));
      return;
    }
    if (!value || typeof value !== 'object') return;
    const row = value as Row;
    if (mutationFailureStatus(row) !== undefined) throw new Error('Attendance lookup failed.');
    if (deletedRecordDate(row)) return;
    const owner = read(row, 'registrationId', 'studentRegistrationId');
    const batch = read(row, 'batchId');
    const registration = owner === undefined ? inheritedOwner : Number(owner);
    if ((registration && registration !== registrationId) ||
        (batch !== undefined && Number(batch) !== batchId)) return;
    const explicitSchedule = read(row, 'batchScheduleId', 'scheduleId', 'lectureScheduleId');
    let schedule = explicitSchedule === undefined ? inheritedSchedule : Number(explicitSchedule);
    if (explicitSchedule !== undefined && (!Number.isSafeInteger(schedule) || schedule <= 0)) return;
    if (schedule && schedule !== lecture.id) {
      recognized = true;
      return;
    }
    // Some attendance projections only expose the lecture topic and expected date.
    // Match both, and only when this pair identifies exactly one schedule in the batch.
    const topic = String(read(row, 'contentName', 'topicName', 'lectureName', 'topic', 'content', 'title') ?? '').trim().toLowerCase();
    const expectedDate = calendarInput(read(row, 'expectedDate', 'scheduledDate', 'lectureDate'));
    if (!schedule && lecture.unique && topic && expectedDate &&
        topic === lecture.topic.trim().toLowerCase() && expectedDate === lecture.expectedDate) schedule = lecture.id;

    const date = attendanceCalendarDate(read(row, 'attendanceDate', 'sessionDate', 'actualDate', 'date')) || inheritedDate;
    const saved = explicitlySaved(row) || inheritedSaved;
    const children = Object.keys(row).filter(key => childKeys.has(normalize(key)) && row[key] && typeof row[key] === 'object');
    if (children.length) {
      children.forEach(key => visit(row[key], depth + 1, schedule, registration, date, registration > 0 && saved));
      return;
    }
    if (schedule !== lecture.id || (scheduleScoped && registration !== registrationId)) return;
    if (!Object.keys(row).some(key => statusKeys.some(statusKey => normalize(key) === normalize(statusKey)))) return;
    recognized = true;
    const status = statusOf(read(row, ...statusKeys));
    if (!status) return;
    const hasNullId = Object.keys(row).some(key => attendanceIdKeys.some(idKey => normalize(idKey) === normalize(key)) &&
      !(Number(row[key]) > 0));
    if (hasNullId && !saved) return;
    if (scheduleScoped && !saved) return;
    const previous = found.get(date);
    if (previous && previous.status !== status) throw new Error('Conflicting attendance records.');
    found.set(date, { date, status });
  }

  visit(response, 0, scheduleScoped ? lecture.id : 0);
  if (!recognized && !found.size) throw new Error('Attendance response could not be matched to this lecture.');
  return [...found.values()].sort((a, b) => a.date.localeCompare(b.date));
}
