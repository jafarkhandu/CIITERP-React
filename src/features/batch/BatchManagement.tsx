import { attendanceCalendarDate, calendarInput, parseBatchTime } from '@/core/validation/editValues';
import { apiErrorMessage, httpStatus } from '@/core/http/errors';
import { useAutoDismissMessage } from '@/core/notifications/useAutoDismissMessage';
import { AutoDismissAlert } from '@/components/AutoDismissAlert';
import type { RowActionItem } from '@/components/RowActionsMenu';
import { TablePagination, useTablePage } from '@/components/TablePagination';
import { Fragment, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  batchApi,
  batchDirectoryApi,
  batchScheduleApi,
  batchScheduleAttendanceApi,
  batchStudentApi,
  scheduleAttendanceApi,
  type CreateBatchRequest,
} from '@/api/batchApi';
import { directoryApi, type BranchOption } from '@/api/directoryApi';
import { emailAddressFrom, sendUniqueAutomaticEmails } from '@/core/notifications/automaticEmail';
import { emailApi } from '@/api/emailApi';
import { studentApi } from '@/api/studentApi';
import { localToday } from '@/core/validation/dateOfBirth';
import './BatchManagement.css';

type Row = Record<string, any>;
type BatchRow = Row & { batchId: number; batchName: string };
type RegistrationRow = Row & { registrationId: number; studentName: string; selected: boolean };
type StudentRow = Row & { batchStudentId: number; registrationId: number; studentName: string; isPresent: boolean };
type ScheduleTab = 'schedule' | 'students' | 'sessions' | 'records';
type ScheduleGenerationStatus = 'checking' | 'available' | 'generated' | 'unavailable';

type BatchAction = RowActionItem & { icon: string };

function BatchActionButtons({
  actions,
  label,
  disabled = false,
}: {
  actions: BatchAction[];
  label: string;
  disabled?: boolean;
}) {
  return (
    <div className="batch-actions batch-direct-actions" role="group" aria-label={label}>
      {actions.map(action => (
        <button
          key={action.label}
          type="button"
          className={action.danger ? 'remove' : action.icon === 'arrow-counterclockwise' ? 'restore' : undefined}
          title={action.label}
          aria-label={action.label}
          disabled={disabled || Boolean(action.disabled)}
          onClick={action.onSelect}
        >
          <i className={`bi bi-${action.icon}`} aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}

const read = (row: Row, ...keys: string[]) => keys.map((key) => row?.[key]).find((value) => value !== undefined && value !== null && value !== '');
const idOf = (row: Row) => Number(read(row, 'batch_id', 'batchId', 'BatchId', 'id') ?? 0);
const deleted = (row: Row) => Boolean(read(row, 'is_deleted', 'isDeleted', 'deleted', 'deletedAt', 'deleted_at')) || read(row, 'is_active', 'isActive') === false;
const formatDate = (value: unknown) => value && !Number.isNaN(new Date(String(value)).getTime()) ? new Date(String(value)).toLocaleDateString('en-GB') : '—';
const dateInput = (value: unknown) => value ? String(value).slice(0, 10) : '';

// Batch boundaries are calendar dates, not instants in UTC.
const batchDatePayload = (value: string) => `${value}T00:00:00`;
const formatBatchDate = (value: unknown): string => {
  const date = dateInput(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return formatDate(value);
  const [year, month, day] = date.split('-');
  return `${day}/${month}/${year}`;
};
const formatAttendanceDate = (value: unknown): string => {
  const date = attendanceCalendarDate(value);
  return date ? date.split('-').reverse().join('/') : '—';
};
const time12 = (value: string) => {
  const [hour, minute] = value.split(':').map(Number);
  return `${String(hour % 12 || 12).padStart(2, '0')}:${String(minute).padStart(2, '0')} ${hour >= 12 ? 'PM' : 'AM'}`;
};

const attendanceSessionId = (row: Row) => Number(read(row, 'schedule_attendance_id', 'scheduleAttendanceId', 'batch_schedule_attendance_id', 'batchScheduleAttendanceId') ?? 0);
const attendanceRegistrationId = (row: Row) => Number(read(row, 'registration_id', 'registrationId', 'registration_Id', 'student_registration_id', 'studentRegistrationId') ?? 0);
const attendanceName = (row: Row): string => {
  const name = String(read(row, 'student_name', 'studentName', 'student_Name', 'candidateName', 'fullName', 'full_name', 'name') ?? '').trim();
  const firstName = String(read(row, 'firstName', 'first_name') ?? '').trim();
  const lastName = String(read(row, 'lastName', 'last_name', 'last_Name') ?? '').trim();
  return name || [firstName, lastName].filter(Boolean).join(' ');
};
function attendanceStatusValue(value: unknown): boolean | null {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  if (typeof value === 'string') {
    const status = value.trim().toLowerCase();
    if (['true', '1', 'present'].includes(status)) return true;
    if (['false', '0', 'absent'].includes(status)) return false;
  }
  return null;
}

const attendancePresent = (row: Row) => attendanceStatusValue(read(row, 'is_present', 'isPresent')) === true;

function groupAttendanceRecords(records: Row[]): [number, Row[]][] {
  const groups = new Map<number, Row[]>();
  for (const record of records) {
    const sessionId = attendanceSessionId(record);
    const existing = groups.get(sessionId);
    if (existing) existing.push(record);
    else groups.set(sessionId, [record]);
  }
  return Array.from(groups.entries());
}

const emptyForm = (): CreateBatchRequest => ({
  batch_name: '', topic_id: 0, employee_id: 0, start_date: '', end_date: '',
  batch_time: '', branch_id: 0, playlist_title: '', playlist_key: '',
});

interface AssignmentEmailResult {
  requested: number;
  missing: number;
  failed: number;
}

/**
 * The batch registration dropdown can omit email addresses. Resolve missing
 * recipients by exact registration ID, then by exact student ID; never by name.
 * Email failures must not undo completed batch assignments.
 */
async function notifyBatchAssignments(assigned: RegistrationRow[], batchName: string, batchId: number): Promise<AssignmentEmailResult> {
  const emails = new Map<number, string>();
  const registrationsById = new Map<number, Row>();

  for (const student of assigned) {
    const email = emailAddressFrom(student);
    if (email) emails.set(student.registrationId, email);
  }

  if (emails.size < assigned.length) {
    try {
      const roster = await batchStudentApi.getByBatch(batchId);
      for (const record of roster) {
        const id = Number(read(record, 'registrationId', 'registration_id', 'registration_Id') ?? 0);
        if (id <= 0) continue;
        registrationsById.set(id, record);
        if (!assigned.some((student) => student.registrationId === id) || emails.has(id)) continue;
        const email = emailAddressFrom(record);
        if (email) emails.set(id, email);
      }
    } catch (error: any) {
      console.warn('Batch assignment roster email lookup failed:', error?.response?.status ?? 'network error');
    }
  }

  if (emails.size < assigned.length) {
    try {
      const records = await studentApi.getRegistrations();
      for (const record of records) {
        const id = Number(read(record, 'registrationId', 'registration_id', 'registration_Id', 'RegistrationId') ?? 0);
        if (id > 0) registrationsById.set(id, { ...registrationsById.get(id), ...record });
      }

      for (const student of assigned) {
        if (emails.has(student.registrationId)) continue;
        const registration = registrationsById.get(student.registrationId);
        if (!registration) continue;

        const selectedStudentId = Number(read(student, 'studentId', 'student_id', 'student_Id') ?? 0);
        const registeredStudentId = Number(read(registration, 'studentId', 'student_id', 'student_Id') ?? 0);
        if (selectedStudentId > 0 && registeredStudentId > 0 && selectedStudentId !== registeredStudentId) continue;

        const email = emailAddressFrom(registration);
        if (email) emails.set(student.registrationId, email);
      }
    } catch (error: any) {
      console.warn('Batch assignment registration email lookup failed:', error?.response?.status ?? 'network error');
    }
  }

  if (emails.size < assigned.length) {
    const missingStudentIds = assigned.some((student) => {
      if (emails.has(student.registrationId)) return false;
      const registration = registrationsById.get(student.registrationId);
      return Number(read(student, 'studentId', 'student_id', 'student_Id') ??
        read(registration ?? {}, 'studentId', 'student_id', 'student_Id') ?? 0) > 0;
    });

    if (missingStudentIds) {
      try {
        const students = await studentApi.getStudents();
        const emailsByStudentId = new Map<number, string>(
          students.map((student): [number, string] => [student.studentId, emailAddressFrom(student)]),
        );

        for (const student of assigned) {
          if (emails.has(student.registrationId)) continue;
          const registration = registrationsById.get(student.registrationId);
          const studentId = Number(read(student, 'studentId', 'student_id', 'student_Id') ??
            read(registration ?? {}, 'studentId', 'student_id', 'student_Id') ?? 0);
          const email = emailsByStudentId.get(studentId);
          if (studentId > 0 && email) emails.set(student.registrationId, email);
        }
      } catch (error: any) {
        console.warn('Batch assignment student email lookup failed:', error?.response?.status ?? 'network error');
      }
    }
  }

  const requests = assigned
    .filter((student) => emails.has(student.registrationId))
    .map((student) => emailApi.send({
      toEmail: emails.get(student.registrationId)!,
      subject: 'CIIT batch assignment confirmation',
      body: `Hello ${student.studentName},\n\nYou have been assigned to ${batchName}. Please check your training timetable for more details.\n\nCIIT Training Institute`,
      isHtml: false,
    }));

  const results = await Promise.allSettled(requests);
  const failed = results.filter((result) => result.status === 'rejected').length;
  if (failed) console.warn('Batch assignment email API requests failed:', failed);

  return { requested: requests.length, missing: assigned.length - requests.length, failed };
}

type StudentLectureAttendance = {
  key: string;
  topic: string;
  expectedDate: string;
  actualDate: string;
  status: 'Present' | 'Absent' | 'Not marked';
};

/** Join only persisted attendance belonging to the selected student and batch. */
function studentLectureAttendance(batchId: number, registrationId: number, schedules: Row[], sessions: Row[],
  records: Row[]): StudentLectureAttendance[] {
  const scheduleIdOf = (row: Row) => Number(read(row, 'batch_schedule_id', 'batchScheduleId', 'id') ?? 0);
  const sessionScheduleId = (row: Row) => Number(read(row, 'batch_schedule_id', 'batchScheduleId') ?? 0);
  const sessionIdOf = (row: Row) => attendanceSessionId(row) || Number(read(row, 'id') ?? 0);
  const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
  const belongsToBatch = (row: Row) => {
    const owner = read(row, 'batch_id', 'batchId', 'BatchId');
    return owner === undefined || Number(owner) === batchId;
  };
  if (!validId(batchId) || !validId(registrationId)) throw new Error('Invalid batch or registration.');
  const lectures = schedules.filter(row => !deleted(row) && belongsToBatch(row));
  const ids = lectures.map(scheduleIdOf);
  if (ids.some(id => !validId(id)) || new Set(ids).size !== ids.length) {
    throw new Error('Lecture identities could not be verified.');
  }
  const batchSessions = sessions.filter(row => !deleted(row) && belongsToBatch(row) && ids.includes(sessionScheduleId(row)));
  const sessionIds = batchSessions.map(sessionIdOf);
  if (sessionIds.some(id => !validId(id)) || new Set(sessionIds).size !== sessionIds.length) {
    throw new Error('Attendance session identities could not be verified.');
  }
  return lectures.flatMap((lecture): StudentLectureAttendance[] => {
    const lectureId = scheduleIdOf(lecture);
    const topic = String(read(lecture, 'content_name', 'contentName', 'topic_name', 'topicName') ?? '—');
    const expectedDate = formatBatchDate(read(lecture, 'expected_date', 'expectedDate'));
    const actualDate = formatBatchDate(read(lecture, 'actual_date', 'actualDate'));
    const matchingSessions = batchSessions.filter(session => sessionScheduleId(session) === lectureId);
    if (!matchingSessions.length) {
      return [{ key: `lecture-${lectureId}`, topic, expectedDate, actualDate, status: 'Not marked' }];
    }
    return matchingSessions.map(session => {
      const sessionId = sessionIdOf(session);
      const matches = records.filter(record => !deleted(record) && belongsToBatch(record) &&
        attendanceSessionId(record) === sessionId && attendanceRegistrationId(record) === registrationId);
      if (matches.length > 1) throw new Error('Duplicate attendance records found. Review Attendance Records before continuing.');
      const status = matches.length ? attendanceStatusValue(read(matches[0], 'is_present', 'isPresent')) : null;
      if (matches.length && status === null) throw new Error('Saved attendance status could not be verified.');
      return {
        key: `session-${sessionId}`, topic, expectedDate,
        actualDate: formatAttendanceDate(read(session, 'attendance_date', 'attendanceDate')),
        status: status === true ? 'Present' : status === false ? 'Absent' : 'Not marked',
      };
    });
  });
}

/** Selected batch details and student actions. */
function BatchOverview({ batch, schedules, scheduleReady, studentCount, roster, rosterLoading, rosterError,
  saving, onAddStudents, onStudentAttendance, onRemoveStudent, onRetry }: {
  batch: BatchRow;
  schedules: Row[];
  scheduleReady: boolean;
  studentCount: number | null | undefined;
  roster: StudentRow[];
  rosterLoading: boolean;
  rosterError: string;
  saving: boolean;
  onAddStudents: () => void;
  onStudentAttendance: (student: StudentRow) => void;
  onRemoveStudent: (student: StudentRow) => void;
  onRetry: () => void;
}) {
  const activeSchedules = schedules.filter(row => !deleted(row));
  const conducted = activeSchedules.filter(row => String(read(row, 'status') ?? '').trim().toLowerCase() === 'conducted').length;
  const total = activeSchedules.length;
  const progress = scheduleReady && total > 0 ? Math.round(conducted * 100 / total) : null;
  const fields: [string, string | number][] = [
    ['Batch Name', batch.batchName],
    ['Batch ID', batch.batchId],
    ['Topic', String(read(batch, 'topic_name', 'topicName') ?? '—')],
    ['Trainer', String(read(batch, 'employee_name', 'employeeName') ?? '—')],
    ['Branch', String(read(batch, 'branch_name', 'branchName') ?? '—')],
    ['Start Date', formatBatchDate(read(batch, 'start_date', 'startDate'))],
    ['End Date', formatBatchDate(read(batch, 'end_date', 'endDate'))],
    ['Timing', String(read(batch, 'batch_time', 'batchTime') ?? '—')],
    ['Students', studentCount ?? '—'],
    ['Lectures Conducted', scheduleReady ? `${conducted} / ${total}` : '—'],
    ['Playlist Title', String(read(batch, 'playlist_title', 'playlistTitle') ?? '—')],
    ['Playlist Key', String(read(batch, 'playlist_key', 'playlistKey') ?? '—')],
    ['Status', deleted(batch) ? 'Deleted' : 'Active'],
  ];

  return (
    <div className="batch-overview-layout">
      <section className="batch-overview-panel">
        <header className="batch-overview-heading"><h3>Batch Details</h3></header>
        <dl className="batch-overview-fields">
          {fields.map(([label, value]) => (
            <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
          ))}
        </dl>
        {progress !== null && (
          <div className="batch-overview-progress">
            <div><span>Lecture completion</span><strong>{progress}%</strong></div>
            <progress max={100} value={progress} aria-label="Lecture completion" />
          </div>
        )}
      </section>
      <section className="batch-overview-panel" aria-busy={rosterLoading}>
        <header className="batch-overview-heading">
          <h3>Assigned Students</h3>
          <button type="button" className="batch-primary batch-text-action" disabled={saving} onClick={onAddStudents}>Add Students</button>
        </header>
        {rosterError ? (
          <div className="batch-overview-message" role="alert">
            {rosterError}{' '}
            <button type="button" className="batch-secondary" disabled={saving || rosterLoading} onClick={onRetry}>Retry</button>
          </div>
        ) : (
          <div className="batch-overview-roster">
            <table className="batch-table batch-overview-table">
              <thead><tr><th scope="col">#</th><th scope="col">Student Name</th><th scope="col">Course</th><th scope="col">Actions</th></tr></thead>
              <tbody>
                {!rosterLoading && roster.map((student, index) => (
                  <tr key={student.batchStudentId || student.registrationId || index}>
                    <td>{index + 1}</td><td>{student.studentName}</td>
                    <td>{String(read(student, 'course_name', 'courseName') ?? '—')}</td>
                    <td>
                      <div className="batch-student-row-actions">
                        <button type="button" className="batch-secondary batch-text-action" disabled={saving || student.registrationId <= 0}
                          onClick={() => onStudentAttendance(student)}>Attendance</button>
                        <button type="button" className="batch-secondary batch-text-action batch-danger-action" disabled={saving || student.batchStudentId <= 0}
                          onClick={() => onRemoveStudent(student)}>Remove</button>
                      </div>
                    </td>
                  </tr>
                ))}
                {(rosterLoading || !roster.length) && (
                  <tr><td colSpan={4} className="batch-empty">{rosterLoading ? 'Loading assigned students…' : 'No students assigned.'}</td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function mapBatchRoster(rows: Row[]): StudentRow[] {
  return rows.map(item => ({
    ...item,
    batchStudentId: Number(read(item, 'batch_student_id', 'batchStudentId', 'id') ?? 0),
    registrationId: Number(read(item, 'registration_id', 'registrationId') ?? 0),
    studentName: String(read(item, 'student_name', 'studentName', 'candidateName', 'name') ?? 'Student'),
    isPresent: true,
  }));
}

export default function BatchManagement() {
  const [batches, setBatches] = useState<BatchRow[]>([]);
  const [counts, setCounts] = useState<Record<number, number | null>>({});
  const [topics, setTopics] = useState<Row[]>([]);
  const [employees, setEmployees] = useState<Row[]>([]);
  const [branches, setBranches] = useState<BranchOption[]>([]);
  const [loadingOptions, setLoadingOptions] = useState(false);
  const [optionError, setOptionError] = useState('');
  const optionsRequested = useRef(false);
  const [loading, setLoading] = useState(true);
  const [loadingCounts, setLoadingCounts] = useState(true);
  const loadVersion = useRef(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useAutoDismissMessage();
  const [tab, setTab] = useState<'active' | 'deleted'>('active');
  const [scheduleBatch, setScheduleBatch] = useState<BatchRow | null>(null);
  const [scheduleViewTab, setScheduleViewTab] = useState<ScheduleTab>('schedule');
  const [loadingSchedule, setLoadingSchedule] = useState(false);
  const [scheduleError, setScheduleError] = useState('');
  const [scheduleCounts, setScheduleCounts] = useState<Partial<Record<ScheduleTab, number>>>({});
  const scheduleVersion = useRef(0);
  const generationLock = useRef(false);
  const [generationStatus, setGenerationStatus] = useState<ScheduleGenerationStatus>('checking');
  const [schedules, setSchedules] = useState<Row[]>([]);
  const [roster, setRoster] = useState<StudentRow[]>([]);
  const [overviewRosterLoading, setOverviewRosterLoading] = useState(false);
  const [overviewRosterError, setOverviewRosterError] = useState('');
  const [attendanceSessions, setAttendanceSessions] = useState<Row[]>([]);
  const [studentAttendanceRecords, setStudentAttendanceRecords] = useState<Row[]>([]);
  const [attendanceNames, setAttendanceNames] = useState<Map<number, string>>(() => new Map());
  const [expandedAttendanceSession, setExpandedAttendanceSession] = useState<number | null>(null);
  const attendanceGroups = useMemo(() => groupAttendanceRecords(studentAttendanceRecords), [studentAttendanceRecords]);
  const [editingSessionId, setEditingSessionId] = useState(0);
  const [sessionEditDate, setSessionEditDate] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [studentHistory, setStudentHistory] = useState<{ batch: BatchRow; student: StudentRow } | null>(null);
  const [studentHistoryRows, setStudentHistoryRows] = useState<StudentLectureAttendance[]>([]);
  const [studentHistoryLoading, setStudentHistoryLoading] = useState(false);
  const [studentHistoryError, setStudentHistoryError] = useState('');
  const studentHistoryVersion = useRef(0);
  const [editingBatchId, setEditingBatchId] = useState(0);
  const [form, setForm] = useState<CreateBatchRequest>(emptyForm());
  const [startTime, setStartTime] = useState('09:00');
  const [endTime, setEndTime] = useState('11:00');
  const [studentBatch, setStudentBatch] = useState<BatchRow | null>(null);
  const [registrations, setRegistrations] = useState<RegistrationRow[]>([]);
  const [registrationSearch, setRegistrationSearch] = useState('');
  const [registrationLoading, setRegistrationLoading] = useState(false);
  const [registrationLoadError, setRegistrationLoadError] = useState('');
  const [attendanceBatch, setAttendanceBatch] = useState<BatchRow | null>(null);
  const [attendanceScheduleId, setAttendanceScheduleId] = useState(0);
  const [attendanceSchedules, setAttendanceSchedules] = useState<Row[]>([]);
  const [attendanceDate, setAttendanceDate] = useState(localToday);
  const [attendanceStudents, setAttendanceStudents] = useState<StudentRow[]>([]);
  const attendanceSaveLock = useRef(false);
  const [editingScheduleId, setEditingScheduleId] = useState(0);
  const [scheduleEdit, setScheduleEdit] = useState<Row>({});

  async function load() {
    const version = ++loadVersion.current;
    setLoading(true); setLoadingCounts(true); setError('');
    const batchRequest = batchApi.getAll();
    const studentsRequest = batchStudentApi.getAll().then(
      (students) => ({ students, ok: true } as const),
      (error: unknown) => ({ error, ok: false } as const),
    );
    let mapped: BatchRow[];
    try {
      const records = await batchRequest;
      if (version !== loadVersion.current) return;
      mapped = records.map((row) => ({ ...row, batchId: idOf(row), batchName: String(read(row, 'batch_name', 'batchName', 'BatchName') ?? 'Unnamed Batch') }))
        .filter((row) => row.batchId > 0) as BatchRow[];
      setBatches(mapped);
    } catch (requestError: any) {
      if (version !== loadVersion.current) return;
      setError(apiErrorMessage(requestError, 'Unable to load batches.'));
      setLoading(false);
      setLoadingCounts(false);
      return;
    }
    setLoading(false);
    try {
      const result = await studentsRequest;
      if (version !== loadVersion.current) return;
      if (!result.ok) throw result.error;
      const nextCounts: Record<number, number | null> = {};
      result.students.forEach((student) => {
        const nestedBatch: Record<string, unknown> = student.batch && typeof student.batch === 'object'
          ? student.batch as Record<string, unknown>
          : {};
        const batchId = Number(read(student, 'batch_id', 'batchId') ?? nestedBatch.batch_id ?? nestedBatch.batchId ?? 0);
        if (batchId > 0) nextCounts[batchId] = (nextCounts[batchId] ?? 0) + 1;
      });
      mapped.filter((row) => !deleted(row)).forEach((row) => {
        if (nextCounts[row.batchId] === undefined) nextCounts[row.batchId] = 0;
      });
      setCounts(nextCounts);
    } catch (requestError: any) {
      const unavailableCounts: Record<number, number | null> = {};
      mapped.filter((row) => !deleted(row)).forEach((row) => { unavailableCounts[row.batchId] = null; });
      setCounts(unavailableCounts);
      setError(apiErrorMessage(requestError, 'Loaded batches, but student counts could not be retrieved.'));
    }
    setLoadingCounts(false);
  }

  useEffect(() => {
    void load();
    return () => { loadVersion.current += 1; scheduleVersion.current += 1; studentHistoryVersion.current += 1; };
  }, []);

  const active = useMemo(() => batches.filter((row) => !deleted(row)), [batches]);
  const removed = useMemo(() => batches.filter(deleted), [batches]);
  const displayed = tab === 'active' ? active : removed;
  const { pageRows, pagination } = useTablePage(displayed, tab);
  const filteredRegistrations = useMemo(() => {
    const search = registrationSearch.trim().toLowerCase();
    if (!search) return registrations;
    return registrations.filter((item) =>
      `${item.studentName} ${read(item, 'lastName', 'last_name') ?? ''} ${read(item, 'registrationCode', 'registration_code') ?? ''} ${read(item, 'emailAddress', 'email_address') ?? ''} ${read(item, 'mobileNumber', 'mobile_number') ?? ''}`
        .toLowerCase().includes(search));
  }, [registrations, registrationSearch]);
  const visibleRegistrationIds = useMemo(() => new Set(filteredRegistrations.map(item => item.registrationId)), [filteredRegistrations]);
  const registrationPage = useTablePage(filteredRegistrations, `${studentBatch?.batchId ?? ''}:${registrationSearch}`);

  function loadBatchOptions() {
    if (optionsRequested.current) return;
    optionsRequested.current = true;
    setLoadingOptions(true);
    setOptionError('');
    Promise.allSettled([batchDirectoryApi.getTopics(), batchDirectoryApi.getEmployees(), directoryApi.getBranches()])
      .then(([topicResult, employeeResult, branchResult]) => {
        if (topicResult.status === 'fulfilled') setTopics(topicResult.value);
        if (employeeResult.status === 'fulfilled') setEmployees(employeeResult.value);
        if (branchResult.status === 'fulfilled') setBranches(branchResult.value);
        if ([topicResult, employeeResult, branchResult].some(result => result.status === 'rejected')) {
          optionsRequested.current = false;
          setOptionError([...new Set([topicResult, employeeResult, branchResult].flatMap(result => result.status === 'rejected' ? [apiErrorMessage(result.reason, 'Some batch form options could not be loaded.')] : []))].join(' '));
        }
        setLoadingOptions(false);
      });
  }

  function openCreate() {
    setEditingBatchId(0); setForm(emptyForm()); setStartTime('09:00'); setEndTime('11:00');
    setError(''); setShowCreate(true);
    loadBatchOptions();
  }

  async function openEdit(row: BatchRow) {
    setError(''); setSaving(true);
    loadBatchOptions();
    try {
      const raw = await batchApi.getById(row.batchId) as Row;
      const record = raw?.data ?? raw?.result ?? raw;
      const recordId = idOf(record);
      if (!record || typeof record !== 'object' || Array.isArray(record) ||
          (recordId && recordId !== row.batchId) || !read(record, 'batch_name', 'batchName')) {
        setError('Saved batch could not be verified. Refresh and try again.');
        return;
      }
      const batchTime = String(read(record, 'batch_time', 'batchTime', 'BatchTime') ?? read(row, 'batch_time', 'batchTime', 'BatchTime') ?? '');
      const [savedStart, savedEnd] = parseBatchTime(batchTime);
      setEditingBatchId(row.batchId);
      setForm({
        batch_name: String(read(record, 'batch_name', 'batchName') ?? ''),
        topic_id: Number(read(record, 'topic_id', 'topicId') ?? 0),
        employee_id: Number(read(record, 'employee_id', 'employeeId') ?? 0),
        start_date: dateInput(read(record, 'start_date', 'startDate')),
        end_date: dateInput(read(record, 'end_date', 'endDate')),
        batch_time: batchTime,
        branch_id: Number(read(record, 'branch_id', 'branchId') ?? 0),
        playlist_title: String(read(record, 'playlist_title', 'playlistTitle') ?? ''),
        playlist_key: String(read(record, 'playlist_key', 'playlistKey') ?? ''),
      });
      setStartTime(savedStart);
      setEndTime(savedEnd);
      setShowCreate(true);
    } catch (requestError: any) { setError(apiErrorMessage(requestError, 'Unable to load batch for editing.')); }
    finally { setSaving(false); }
  }

  async function submitBatch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(''); setSuccess('');
    if (!form.batch_name.trim() || !form.topic_id || !form.employee_id || !form.branch_id || !form.start_date || !form.end_date || !startTime || !endTime) {
      setError('Complete all required batch fields.'); return;
    }
    const start = new Date(`${form.start_date}T00:00:00`);
    const end = new Date(`${form.end_date}T00:00:00`);
    const [startHour, startMinute] = startTime.split(':').map(Number);
    const [endHour, endMinute] = endTime.split(':').map(Number);
    if (end < start || (end.getTime() === start.getTime() && endHour * 60 + endMinute <= startHour * 60 + startMinute)) {
      setError('End date/time must be later than start date/time.'); return;
    }
    const [savedStart, savedEnd] = parseBatchTime(form.batch_time);
    const timingUnchanged = editingBatchId > 0 && savedStart === startTime && savedEnd === endTime;
    const payload: CreateBatchRequest = {
      ...form, batch_name: form.batch_name.trim(), topic_id: Number(form.topic_id), employee_id: Number(form.employee_id),
      branch_id: Number(form.branch_id), start_date: batchDatePayload(form.start_date), end_date: batchDatePayload(form.end_date),
      batch_time: timingUnchanged ? form.batch_time : `${time12(startTime)} - ${time12(endTime)}`, playlist_title: form.playlist_title.trim(), playlist_key: form.playlist_key.trim(),
    };
    const previousBatch = editingBatchId
      ? batches.find((batch) => batch.batchId === editingBatchId)
      : undefined;
    const previousTiming = previousBatch ? String(read(previousBatch, 'batch_time', 'batchTime') ?? '') : '';
    const previousStart = previousBatch ? dateInput(read(previousBatch, 'start_date', 'startDate')) : '';
    const previousEnd = previousBatch ? dateInput(read(previousBatch, 'end_date', 'endDate')) : '';
    const scheduleChanged = !!previousBatch && (
      (!!previousTiming && previousTiming !== payload.batch_time) ||
      (!!previousStart && previousStart !== form.start_date) ||
      (!!previousEnd && previousEnd !== form.end_date)
    );

    setSaving(true);
    try {
      if (editingBatchId) {
        await batchApi.update(editingBatchId, payload);
        if (scheduleChanged) {
          void batchStudentApi.getByBatch(editingBatchId)
            .then((students) => sendUniqueAutomaticEmails(
              students,
              'CIIT batch timing updated',
              `Your batch ${payload.batch_name} has an updated schedule.\nStart date: ${form.start_date}\nEnd date: ${form.end_date}\nTiming: ${payload.batch_time}\n\nCIIT Training Institute`,
            ))
            .catch((notificationError: unknown) => console.warn('Batch timing notification lookup failed:', notificationError));
        }
      } else {
        await batchApi.create(payload);
      }
      setShowCreate(false); setSuccess(editingBatchId ? 'Batch updated successfully.' : 'Batch created successfully.');
      setTab('active'); await load();
      if (scheduleBatch && editingBatchId === scheduleBatch.batchId) {
        try {
          const updated = await batchApi.getById(editingBatchId) as Row;
          const record = updated?.data ?? updated?.result ?? updated;
          if (idOf(record) !== editingBatchId || !read(record, 'batch_name', 'batchName')) {
            throw new Error('Refreshed batch identity could not be verified.');
          }
          await viewSchedule({ ...record, batchId: editingBatchId, batchName: String(read(record, 'batch_name', 'batchName')) }, scheduleViewTab);
        } catch {
          closeSchedule();
          setError('Batch updated, but refreshed details could not be verified. Reopen View Details.');
        }
      }
    } catch (requestError: any) { setError(apiErrorMessage(requestError, (editingBatchId ? 'Unable to update batch.' : 'Unable to create batch.'))); }
    finally { setSaving(false); }
  }

  async function removeBatch(row: BatchRow) {
    if (!window.confirm(`Remove batch “${row.batchName}”?`)) return;
    setSaving(true); setError('');
    try { await batchApi.remove(row.batchId); setSuccess('Batch removed successfully.');
      if (scheduleBatch?.batchId === row.batchId) closeSchedule();
      await load(); }
    catch (requestError: any) { setError(apiErrorMessage(requestError, 'Unable to remove batch.')); }
    finally { setSaving(false); }
  }
  async function restoreBatch(row: BatchRow) {
    setSaving(true); setError('');
    try { await batchApi.restore(row.batchId); setSuccess('Batch restored successfully.'); await load(); }
    catch (requestError: any) { setError(apiErrorMessage(requestError, 'Unable to restore batch.')); }
    finally { setSaving(false); }
  }

  async function viewSchedule(row: BatchRow, requestedTab?: ScheduleTab, afterGeneration = false) {
    const sameBatch = scheduleBatch?.batchId === row.batchId;
    const tab = requestedTab ?? (sameBatch ? scheduleViewTab : 'schedule');
    const version = ++scheduleVersion.current;
    if (!requestedTab || !sameBatch) setScheduleCounts({});
    if (!sameBatch || tab !== 'records') setExpandedAttendanceSession(null);
    setScheduleBatch(row); setScheduleViewTab(tab);
    setEditingScheduleId(0); setEditingSessionId(0); setError(''); setScheduleError('');
    setLoadingSchedule(true);
    setGenerationStatus('checking');
    // Reuse the verified schedule lookup for both the button and the selected tab.
    // Keep its error independent of the Students and attendance tab requests.
    const scheduleLookup = batchScheduleApi.getByBatch(row.batchId, true).then(
      rows => {
        if (version === scheduleVersion.current) {
          setGenerationStatus(rows.length ? 'generated' : afterGeneration ? 'unavailable' : 'available');
        }
        return { ok: true as const, rows };
      },
      (cause: unknown) => {
        if (version === scheduleVersion.current) setGenerationStatus('unavailable');
        return { ok: false as const, cause };
      },
    );
    const loadVerifiedSchedules = async () => {
      const result = await scheduleLookup;
      if (!result.ok) throw result.cause;
      return result.rows;
    };
    setOverviewRosterLoading(tab === 'schedule');
    setOverviewRosterError('');
    if (tab === 'schedule') {
      setRoster([]);
      // The reference layout shows students alongside batch details. Keep this
      // read independent so a roster error never blocks the existing schedule.
      void batchStudentApi.getByBatch(row.batchId, true).then(
        studentRows => {
          if (version !== scheduleVersion.current) return;
          setRoster(mapBatchRoster(studentRows));
          setScheduleCounts(previous => ({ ...previous, students: studentRows.length }));
        },
        cause => {
          if (version !== scheduleVersion.current) return;
          setOverviewRosterError(apiErrorMessage(cause, 'Unable to load assigned students.'));
          setScheduleCounts(previous => ({ ...previous, students: undefined }));
        },
      ).finally(() => {
        if (version === scheduleVersion.current) setOverviewRosterLoading(false);
      });
    }
    try {
      let count: number;
      if (tab === 'schedule') {
        const scheduleRows = await loadVerifiedSchedules();
        if (version !== scheduleVersion.current) return;
        setSchedules(scheduleRows);
        count = scheduleRows.length;
      } else if (tab === 'students') {
        const studentRows = await batchStudentApi.getByBatch(row.batchId);
        if (version !== scheduleVersion.current) return;
        setRoster(mapBatchRoster(studentRows));
        count = studentRows.length;
      } else {
        const [scheduleRows, allSessions, allAttendance, batchRoster] = await Promise.all([
          loadVerifiedSchedules(),
          batchScheduleAttendanceApi.getAll(),
          tab === 'records' ? scheduleAttendanceApi.getAll() : [],
          tab === 'records' ? batchStudentApi.getByBatch(row.batchId).catch(() => []) : [],
        ]);
        if (version !== scheduleVersion.current) return;
        const scheduleIds = new Set(scheduleRows.map((item) => Number(read(item, 'batch_schedule_id', 'batchScheduleId', 'id') ?? 0)));
        const batchSessions = allSessions.filter((item) => scheduleIds.has(Number(read(item, 'batch_schedule_id', 'batchScheduleId') ?? 0)));
        if (tab === 'sessions') {
          setAttendanceSessions(batchSessions);
          count = batchSessions.length;
        } else {
          const sessionIds = new Set(batchSessions.map((item) => Number(read(item, 'schedule_attendance_id', 'scheduleAttendanceId', 'batch_schedule_attendance_id', 'id') ?? 0)));
          const records = allAttendance.filter((item) => sessionIds.has(attendanceSessionId(item)));
          const names = new Map<number, string>();
          for (const student of batchRoster) {
            const registrationId = attendanceRegistrationId(student);
            const name = attendanceName(student);
            if (registrationId > 0 && name) names.set(registrationId, name);
          }
          setAttendanceNames(names);
          setStudentAttendanceRecords(records);
          setExpandedAttendanceSession(previous => previous !== null && records.some(record => attendanceSessionId(record) === previous) ? previous : null);
          count = records.length;
        }
      }
      setScheduleCounts(previous => ({ ...previous, [tab]: count }));
    } catch (requestError: any) {
      if (version !== scheduleVersion.current) return;
      setScheduleCounts(previous => ({ ...previous, [tab]: undefined }));
      setScheduleError(apiErrorMessage(requestError, 'Unable to load this batch section.'));
    } finally {
      if (version === scheduleVersion.current) setLoadingSchedule(false);
    }
  }

  function closeSchedule() {
    scheduleVersion.current += 1;
    setGenerationStatus('checking');
    closeStudentHistory();
    setScheduleBatch(null);
    setExpandedAttendanceSession(null);
  }

  async function viewStudentHistory(batch: BatchRow, student: StudentRow) {
    if (!Number.isSafeInteger(student.registrationId) || student.registrationId <= 0) return;
    const version = ++studentHistoryVersion.current;
    setStudentHistory({ batch, student });
    setStudentHistoryRows([]);
    setStudentHistoryError('');
    setStudentHistoryLoading(true);
    try {
      const [lectureRows, sessionRows, recordRows] = await Promise.all([
        batchScheduleApi.getByBatch(batch.batchId, true),
        batchScheduleAttendanceApi.getAll(true),
        scheduleAttendanceApi.getAll(true),
      ]);
      if (version !== studentHistoryVersion.current) return;
      setStudentHistoryRows(studentLectureAttendance(batch.batchId, student.registrationId, lectureRows, sessionRows, recordRows));
    } catch (cause) {
      if (version === studentHistoryVersion.current) {
        setStudentHistoryError(apiErrorMessage(cause, cause instanceof Error && !('response' in cause)
          ? cause.message : 'Unable to load student attendance.'));
      }
    } finally {
      if (version === studentHistoryVersion.current) setStudentHistoryLoading(false);
    }
  }

  function closeStudentHistory() {
    studentHistoryVersion.current += 1;
    setStudentHistory(null);
  }

  async function generateSchedule(row: BatchRow) {
    if (generationLock.current || saving || loadingSchedule || scheduleBatch?.batchId !== row.batchId) return;
    if (generationStatus === 'generated') {
      setSuccess('Schedule already generated.');
      return;
    }
    if (generationStatus !== 'available') return;
    if (!window.confirm(`Generate schedule for ${row.batchName}?`)) return;

    generationLock.current = true;
    setSaving(true);
    setError('');
    let generationRequested = false;
    try {
      // A fresh check immediately before POST protects against stale UI state.
      // Include deleted entries: restore them instead of regenerating duplicates.
      const existing = await batchScheduleApi.getByBatch(row.batchId, true);
      if (existing.length > 0) {
        setGenerationStatus('generated');
        setSuccess('Schedule already generated.');
        return;
      }

      generationRequested = true;
      await batchScheduleApi.generate(row.batchId);
      setGenerationStatus('generated');
      setSuccess('Schedule generated successfully.');
      void batchStudentApi.getByBatch(row.batchId)
        .then((students) => sendUniqueAutomaticEmails(
          students,
          'CIIT batch schedule available',
          `The schedule for your batch ${row.batchName} has been generated. Please check your CIIT training schedule.\n\nCIIT Training Institute`,
        ))
        .catch((notificationError: unknown) => console.warn('Generated schedule notification lookup failed:', notificationError));
      await viewSchedule(row, 'schedule', true);
    } catch (requestError: unknown) {
      // A failed POST may still have reached the backend. Require a fresh
      // lookup before allowing another generation attempt.
      setGenerationStatus('unavailable');
      setError(apiErrorMessage(requestError, generationRequested
        ? 'Unable to confirm schedule generation. Refresh the batch before retrying.'
        : 'Unable to verify existing schedule. Refresh the batch before retrying.'));
    } finally {
      generationLock.current = false;
      setSaving(false);
    }
  }

  async function removeStudent(student: StudentRow) {
    if (!student.batchStudentId || !window.confirm(`Remove ${student.studentName} from this batch?`)) return;
    setSaving(true); setError('');
    try {
      await batchStudentApi.remove(student.batchStudentId);
      setSuccess('Student removed from the batch successfully.');
      setRoster((previous) => previous.filter((item) => item.batchStudentId !== student.batchStudentId));
      setScheduleCounts((previous) => ({ ...previous, students: Math.max(0, (previous.students ?? 1) - 1) }));
      if (loadingCounts) {
        await load();
      } else if (scheduleBatch) {
        setCounts((previous) => ({ ...previous, [scheduleBatch.batchId]: Math.max(0, (previous[scheduleBatch.batchId] ?? 1) - 1) }));
      }
    } catch (requestError: any) { setError(apiErrorMessage(requestError, 'Unable to remove student from batch.')); }
    finally { setSaving(false); }
  }

  async function openAddStudents(row: BatchRow) {
    setStudentBatch(row);
    setRegistrationSearch('');
    setError('');
    setRegistrations([]);
    setRegistrationLoadError('');
    setRegistrationLoading(true);
    setSaving(true);
    try {
      const [available, existingStudents] = await Promise.allSettled([
        batchStudentApi.getRegistrations(row.batchId),
        batchStudentApi.getByBatch(row.batchId, true),
      ]);

      function lookupError(cause: unknown, label: string): string {
        const status = httpStatus(cause);
        if (status === 502 || status === 503 || status === 504) {
          return label + ' is temporarily unavailable (HTTP ' + status + '). Please retry.';
        }
        return apiErrorMessage(cause, 'Unable to load ' + label.toLowerCase() + '.');
      }

      if (available.status === 'rejected' || existingStudents.status === 'rejected') {
        const failures = [
          available.status === 'rejected' ? lookupError(available.reason, 'Eligible student list') : '',
          existingStudents.status === 'rejected' ? lookupError(existingStudents.reason, 'Assigned student list') : '',
        ].filter(Boolean);
        setRegistrationLoadError(failures.join(' '));
        return;
      }

      const registrationId = (item: Row) => Number(read(item,
        'registration_id', 'registrationId', 'registration_Id', 'RegistrationId',
        'student_registration_id', 'studentRegistrationId') ?? 0);
      const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
      const assigned = existingStudents.value.filter(item => !deleted(item)).map(registrationId);
      const candidates = available.value.map(item => ({
        ...item,
        registrationId: registrationId(item) || Number(read(item, 'id') ?? 0),
        studentName: String(read(item, 'student_name', 'studentName', 'candidateName', 'firstName', 'first_name') ?? 'Student'),
        selected: false,
      }));

      // A missing registration ID must not result in an unsafe duplicate assignment.
      if (assigned.some(id => !validId(id)) || candidates.some(item => !validId(item.registrationId))) {
        setRegistrationLoadError('The server returned incomplete registration records. Please retry or contact support.');
        return;
      }

      const alreadyAdded = new Set(assigned);
      const unique = new Map<number, RegistrationRow>();
      for (const item of candidates) {
        if (!alreadyAdded.has(item.registrationId) && !unique.has(item.registrationId)) {
          unique.set(item.registrationId, item);
        }
      }
      setRegistrations([...unique.values()]);
    } catch (requestError: unknown) {
      setRegistrationLoadError(apiErrorMessage(requestError, 'Unable to load eligible registrations.'));
    } finally {
      setRegistrationLoading(false);
      setSaving(false);
    }
  }

  async function addSelectedStudents(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!studentBatch || saving || registrationLoading || registrationLoadError) return;
    const selected = registrations.filter((item) => item.selected);
    if (!selected.length) { setError('Select at least one student.'); return; }
    setSaving(true); setError('');
    try {
      const outcomes = await Promise.allSettled(selected.map((item) => batchStudentApi.create({ batch_id: studentBatch.batchId, registration_id: item.registrationId })));
      const assigned = selected.filter((_, index) => outcomes[index].status === 'fulfilled');
      const successes = assigned.length;
      const partialFailure = successes !== selected.length
        ? [`${successes} of ${selected.length} students added.`, ...new Set(outcomes.flatMap(outcome => outcome.status === 'rejected' ? [apiErrorMessage(outcome.reason, 'Student assignment failed; check eligible list and retry.')] : []))].join(' ')
        : '';
      if (!partialFailure) setSuccess(`${successes} students added to ${studentBatch.batchName}.`);
      setStudentBatch(null);
      await load();
      if (scheduleBatch?.batchId === studentBatch.batchId) await viewSchedule(scheduleBatch, scheduleViewTab);
      if (partialFailure) setError(partialFailure);
      if (assigned.length) {
        void notifyBatchAssignments(assigned, studentBatch.batchName, studentBatch.batchId)
          .then(({ requested, missing, failed }) => {
            if (!missing && !failed) {
              console.info('Batch assignment email requests accepted:', requested);
              return;
            }
            const warnings = [
              missing ? `${missing} recipient email address(es) could not be resolved` : '',
              failed ? `${failed} email API request(s) failed` : '',
            ].filter(Boolean);
            setError((previous) => {
              const notice = `Batch assignment saved, but ${warnings.join(' and ')}.`;
              return previous ? `${previous} ${notice}` : notice;
            });
          })
          .catch(() => {
            setError((previous) => [previous, 'Batch assignment saved, but email notifications could not be completed.'].filter(Boolean).join(' '));
          });
      }
    } catch (requestError: any) { setError(apiErrorMessage(requestError, 'Unable to add students.')); }
    finally { setSaving(false); }
  }

  async function openAttendance(row: BatchRow) {
    setAttendanceBatch(row); setAttendanceDate(localToday()); setAttendanceScheduleId(0); setAttendanceStudents([]);
    setAttendanceSchedules([]);
    setError(''); setSaving(true);
    try {
      const [scheduleRows, students] = await Promise.all([batchScheduleApi.getByBatch(row.batchId), batchStudentApi.getByBatch(row.batchId)]);
      setAttendanceSchedules(scheduleRows);
      const firstActiveSchedule = scheduleRows.find((item) => !deleted(item));
      setAttendanceScheduleId(Number(read(firstActiveSchedule ?? {}, 'batch_schedule_id', 'batchScheduleId', 'id') ?? 0));
      setAttendanceStudents(students.map((item) => ({
        ...item, batchStudentId: Number(read(item, 'batch_student_id', 'batchStudentId', 'id') ?? 0),
        registrationId: Number(read(item, 'registration_id', 'registrationId') ?? 0),
        studentName: String(read(item, 'student_name', 'studentName', 'candidateName', 'name') ?? 'Student'),
        isPresent: true,
      })).filter((item) => item.registrationId > 0));
    } catch (requestError: any) { setError(apiErrorMessage(requestError, 'Unable to load attendance data.')); }
    finally { setSaving(false); }
  }

  async function saveAttendance(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (attendanceSaveLock.current || saving) return;
    if (!attendanceBatch || !attendanceScheduleId || calendarInput(attendanceDate) !== attendanceDate || !attendanceDate || !attendanceStudents.length) {
      setError('Select a schedule and date; batch must have assigned students.'); return;
    }
    attendanceSaveLock.current = true;
    setSaving(true); setError('');
    try {
      const attendancePayloadDate = batchDatePayload(attendanceDate);
      const batchId = attendanceBatch.batchId;
      const loadSelectedSchedule = async () => {
        const rows = await batchScheduleApi.getByBatch(batchId, true);
        const matches = rows.filter((item) =>
          Number(read(item, 'batch_schedule_id', 'batchScheduleId', 'id') ?? 0) === attendanceScheduleId,
        );
        if (matches.length !== 1 || deleted(matches[0])) {
          throw new Error('The selected lecture is no longer available in this batch. Reopen attendance and select a valid lecture.');
        }
        const ownerBatchId = read(matches[0], 'batch_id', 'batchId', 'BatchId');
        if (ownerBatchId != null && Number(ownerBatchId) !== batchId) {
          throw new Error('The selected lecture could not be verified for this batch.');
        }
        return matches[0];
      };
      // Verify the selected lecture before creating any attendance records.
      await loadSelectedSchedule();

      const findSessions = async () => {
        const rows = await batchScheduleAttendanceApi.getAll(true);
        return rows.filter((item) => {
          const scheduleId = Number(read(item, 'batch_schedule_id', 'batchScheduleId') ?? 0);
          if (!Number.isSafeInteger(scheduleId) || scheduleId <= 0) {
            throw new Error('Attendance session list contains an unverified schedule ID.');
          }
          if (scheduleId !== attendanceScheduleId) return false;
          const date = attendanceCalendarDate(read(item, 'attendance_date', 'attendanceDate'));
          if (!date) throw new Error('An existing attendance session date could not be verified.');
          return date === attendanceDate;
        });
      };
      const getSessionId = (row: Row) => attendanceSessionId(row) || Number(read(row, 'id') ?? 0);
      const existing = await findSessions();
      if (existing.length > 1 || existing.some(deleted)) {
        throw new Error('Multiple or deleted attendance sessions exist for this schedule and date. Review attendance sessions before saving.');
      }

      let sessionId = existing.length ? getSessionId(existing[0]) : 0;
      if (existing.length && (!Number.isSafeInteger(sessionId) || sessionId <= 0)) {
        throw new Error('Existing attendance session could not be verified. Review attendance sessions before saving.');
      }
      if (!existing.length) {
        const created = await batchScheduleAttendanceApi.create({ batch_schedule_id: attendanceScheduleId, attendance_date: attendancePayloadDate }) as any;
        sessionId = getSessionId(created?.data ?? created?.result ?? created ?? {});
        if (!Number.isSafeInteger(sessionId) || sessionId <= 0) {
          const createdSessions = await findSessions();
          if (createdSessions.length !== 1 || deleted(createdSessions[0])) {
            throw new Error('Attendance session could not be verified. Review attendance sessions before retrying.');
          }
          sessionId = getSessionId(createdSessions[0]);
        }
      }
      if (!Number.isSafeInteger(sessionId) || sessionId <= 0) throw new Error('Attendance session ID could not be verified.');

      const savedRows = (await scheduleAttendanceApi.getAll(true)).filter((row) => {
        const id = attendanceSessionId(row);
        if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Attendance record list contains an unverified session ID.');
        return id === sessionId;
      });
      if (savedRows.some((row) => !Number.isSafeInteger(attendanceRegistrationId(row)) || attendanceRegistrationId(row) <= 0)) {
        throw new Error('Existing attendance registration IDs could not be verified.');
      }
      if (new Set(attendanceStudents.map((student) => student.registrationId)).size !== attendanceStudents.length) {
        throw new Error('The batch roster contains duplicate registrations. Review the assigned students before saving.');
      }
      const pendingStudents: StudentRow[] = [];
      for (const student of attendanceStudents) {
        const matches = savedRows.filter((row) => attendanceRegistrationId(row) === student.registrationId);
        if (matches.length > 1 || matches.some(deleted)) {
          throw new Error('Duplicate or deleted attendance entries exist. Review attendance records before saving.');
        }
        if (!matches.length) pendingStudents.push(student);
        else if (attendanceStatusValue(read(matches[0], 'is_present', 'isPresent')) !== student.isPresent) {
          throw new Error('An existing attendance entry has a different status. Use the attendance records edit action to change it.');
        }
      }
      const outcomes = await Promise.allSettled(pendingStudents.map((student) => scheduleAttendanceApi.create({
        schedule_attendance_id: sessionId, registration_id: student.registrationId, is_present: student.isPresent ? 1 : 0,
      })));
      const newlySaved = pendingStudents.filter((_, index) => outcomes[index].status === 'fulfilled');
      sendUniqueAutomaticEmails(
        newlySaved.filter((student) => !student.isPresent),
        'CIIT attendance notification',
        `Your attendance for ${attendanceBatch?.batchName || 'your batch'} on ${attendanceDate} was marked absent. If this is incorrect, please contact CIIT Training Institute.`,
      );
      const failed = outcomes.filter((item) => item.status === 'rejected').length;
      if (failed) throw new Error([`Attendance partially saved: ${failed} entries failed. Retry to save only missing entries.`, ...new Set(outcomes.flatMap(item => item.status === 'rejected' ? [apiErrorMessage(item.reason, 'Attendance entry failed.')] : []))].join(' '));
      // Only mark the lecture conducted after all attendance entries are saved.
      // The attendance date is the actual lecture date; expected date is untouched.
      // On retry, existing attendance records are reused by the checks above.
      try {
        const schedule = await loadSelectedSchedule();
        const isConductedOnAttendanceDate = (item: Row) =>
          String(read(item, 'status') ?? '').trim().toLowerCase() === 'conducted' &&
          calendarInput(read(item, 'actual_date', 'actualDate')) === attendanceDate;

        if (!isConductedOnAttendanceDate(schedule)) {
          const payload = {
            ...schedule,
            ...('actualDate' in schedule ? { actualDate: attendancePayloadDate } : {}),
            actual_date: attendancePayloadDate,
            status: 'Conducted',
          };
          await batchScheduleApi.update(attendanceScheduleId, payload);
          const updated = await loadSelectedSchedule();
          if (!isConductedOnAttendanceDate(updated)) {
            throw new Error('The schedule service did not confirm the Conducted status and actual date.');
          }
        }
      } catch (scheduleUpdateError: unknown) {
        const detail = apiErrorMessage(scheduleUpdateError,
          scheduleUpdateError instanceof Error ? scheduleUpdateError.message : 'Schedule update could not be verified.');
        throw new Error(`Attendance was saved, but the lecture status/actual date could not be updated. Retry with the same date and attendance selections to finish without duplicating attendance. ${detail}`);
      }

      setSuccess(`Attendance saved and lecture marked Conducted. Present: ${attendanceStudents.filter((item) => item.isPresent).length}; absent: ${attendanceStudents.filter((item) => !item.isPresent).length}.`);
      setAttendanceBatch(null);
      if (scheduleBatch?.batchId === batchId) await viewSchedule(scheduleBatch);
    } catch (requestError: any) { setError(apiErrorMessage(requestError, requestError instanceof Error && !('response' in requestError) ? requestError.message : 'Unable to save attendance.')); }
    finally { attendanceSaveLock.current = false; setSaving(false); }
  }

  async function editSchedule(row: Row) {
    const id = Number(read(row, 'batch_schedule_id', 'batchScheduleId', 'id') ?? 0);
    if (!id) return;
    setEditingScheduleId(id);
    setScheduleEdit({ ...row, actual_date: read(row, 'actual_date', 'actualDate') ?? null, status: String(read(row, 'status') ?? '') });
  }
  async function submitScheduleEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError('');
    try {
      await batchScheduleApi.update(editingScheduleId, scheduleEdit);
      setSuccess('Schedule updated successfully.');
      if (scheduleBatch) {
        void batchStudentApi.getByBatch(scheduleBatch.batchId)
          .then((students) => sendUniqueAutomaticEmails(
            students,
            'CIIT batch schedule updated',
            `A training schedule entry for ${scheduleBatch.batchName} has been updated. Please check the latest date and status in your CIIT schedule.\n\nCIIT Training Institute`,
          ))
          .catch((notificationError: unknown) => console.warn('Updated schedule notification lookup failed:', notificationError));
      }
      setEditingScheduleId(0);
      if (scheduleBatch) await viewSchedule(scheduleBatch);
    }
    catch (requestError: any) { setError(apiErrorMessage(requestError, 'Unable to update schedule.')); }
    finally { setSaving(false); }
  }
  async function removeSchedule(row: Row) {
    const id = Number(read(row, 'batch_schedule_id', 'batchScheduleId', 'id') ?? 0);
    if (!id || !window.confirm('Delete this schedule entry?')) return;
    setSaving(true); setError('');
    try { await batchScheduleApi.remove(id); setSuccess('Schedule deleted successfully.'); if (scheduleBatch) await viewSchedule(scheduleBatch); }
    catch (requestError: any) { setError(apiErrorMessage(requestError, 'Unable to delete schedule.')); }
    finally { setSaving(false); }
  }
  async function restoreSchedule(row: Row) {
    const id = Number(read(row, 'batch_schedule_id', 'batchScheduleId', 'id') ?? 0);
    setSaving(true); setError('');
    try { await batchScheduleApi.restore(id); setSuccess('Schedule restored successfully.'); if (scheduleBatch) await viewSchedule(scheduleBatch); }
    catch (requestError: any) { setError(apiErrorMessage(requestError, 'Unable to restore schedule.')); }
    finally { setSaving(false); }
  }

  async function submitSessionEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingSessionId || !sessionEditDate || calendarInput(sessionEditDate) !== sessionEditDate) return;
    const row = attendanceSessions.find((item) => Number(read(item, 'schedule_attendance_id', 'scheduleAttendanceId', 'id') ?? 0) === editingSessionId);
    if (!row) return;
    setSaving(true); setError('');
    try {
      await batchScheduleAttendanceApi.update(editingSessionId, {
        ...row,
        attendance_date: batchDatePayload(sessionEditDate),
      });
      setSuccess('Attendance session updated successfully.');
      setEditingSessionId(0);
      if (scheduleBatch) await viewSchedule(scheduleBatch);
    } catch (requestError: any) { setError(apiErrorMessage(requestError, 'Unable to update attendance session.')); }
    finally { setSaving(false); }
  }
  async function removeSession(row: Row) {
    const id = Number(read(row, 'schedule_attendance_id', 'scheduleAttendanceId', 'id') ?? 0);
    if (!id || !window.confirm('Delete this attendance session?')) return;
    setSaving(true); setError('');
    try { await batchScheduleAttendanceApi.remove(id); setSuccess('Attendance session deleted successfully.'); if (scheduleBatch) await viewSchedule(scheduleBatch); }
    catch (requestError: any) { setError(apiErrorMessage(requestError, 'Unable to delete attendance session.')); }
    finally { setSaving(false); }
  }
  async function restoreSession(row: Row) {
    const id = Number(read(row, 'schedule_attendance_id', 'scheduleAttendanceId', 'id') ?? 0);
    setSaving(true); setError('');
    try { await batchScheduleAttendanceApi.restore(id); setSuccess('Attendance session restored successfully.'); if (scheduleBatch) await viewSchedule(scheduleBatch); }
    catch (requestError: any) { setError(apiErrorMessage(requestError, 'Unable to restore attendance session.')); }
    finally { setSaving(false); }
  }
  async function toggleStudentAttendance(row: Row) {
    const id = Number(read(row, 'attendance_id', 'attendanceId', 'id') ?? 0);
    if (!id) { setError('Attendance record ID is unavailable.'); return; }
    const present = attendancePresent(row);
    setSaving(true); setError('');
    try {
      await scheduleAttendanceApi.update(id, { ...row, is_present: present ? 0 : 1 });
      setSuccess('Student attendance updated successfully.');
      if (scheduleBatch) await viewSchedule(scheduleBatch);
    } catch (requestError: any) { setError(apiErrorMessage(requestError, 'Unable to update student attendance.')); }
    finally { setSaving(false); }
  }
  async function removeStudentAttendance(row: Row) {
    const id = Number(read(row, 'attendance_id', 'attendanceId', 'id') ?? 0);
    if (!id || !window.confirm('Delete this student attendance record?')) return;
    setSaving(true); setError('');
    try { await scheduleAttendanceApi.remove(id); setSuccess('Student attendance deleted successfully.'); if (scheduleBatch) await viewSchedule(scheduleBatch); }
    catch (requestError: any) { setError(apiErrorMessage(requestError, 'Unable to delete student attendance.')); }
    finally { setSaving(false); }
  }
  async function restoreStudentAttendance(row: Row) {
    const id = Number(read(row, 'attendance_id', 'attendanceId', 'id') ?? 0);
    setSaving(true); setError('');
    try { await scheduleAttendanceApi.restore(id); setSuccess('Student attendance restored successfully.'); if (scheduleBatch) await viewSchedule(scheduleBatch); }
    catch (requestError: any) { setError(apiErrorMessage(requestError, 'Unable to restore student attendance.')); }
    finally { setSaving(false); }
  }

  return <section className="batch-page">
    <header className="batch-header"><div><div className="batch-eyebrow">GROUP LEADER / BATCH MANAGEMENT</div><h1>Batch Management</h1><p>Manage active batches, students and class schedules.</p></div>
      <div className="batch-header-actions"><button className="batch-secondary" type="button" onClick={() => void (scheduleBatch ? viewSchedule(scheduleBatch) : load())} disabled={saving || (scheduleBatch ? loadingSchedule : loading || loadingCounts)}>↻ Refresh</button>{!scheduleBatch && <button className="batch-primary" type="button" onClick={openCreate} disabled={saving}>＋ New Batch</button>}</div>
    </header>
    {error && !attendanceBatch && !studentBatch && <AutoDismissAlert className="batch-error" message={error}><button type="button" onClick={() => void load()}>Retry</button></AutoDismissAlert>}
    {success && <div className="batch-success" role="status">{success}</div>}
    {scheduleBatch ? <section className="batch-table-card batch-schedule-view">
      <div className="batch-table-heading batch-schedule-heading">
        <div>
          <button className="batch-secondary" type="button" onClick={closeSchedule} disabled={saving}>← Back to Batches</button>
          <h2>Batch Details — {scheduleBatch.batchName}</h2>
        </div>
        <div className="batch-detail-toolbar" role="group" aria-label="Manage selected batch">
          <button className="batch-primary batch-text-action" type="button" disabled={saving || loadingSchedule}
            onClick={() => void openAttendance(scheduleBatch)}>Mark Attendance</button>
          <button
            className={`batch-secondary batch-text-action batch-generate-schedule${generationStatus === 'generated' ? ' is-generated' : ''}`}
            type="button"
            disabled={saving || loadingSchedule || generationStatus === 'checking' || generationStatus === 'unavailable'}
            aria-disabled={generationStatus === 'generated' || generationStatus !== 'available' || saving || loadingSchedule}
            title={generationStatus === 'generated' ? 'Schedule already generated.'
              : generationStatus === 'unavailable' ? 'Schedule status unavailable. Refresh the batch to check again.'
              : generationStatus === 'checking' ? 'Checking existing schedule…' : 'Generate Schedule'}
            onClick={() => void generateSchedule(scheduleBatch)}
          >
            Generate Schedule
          </button>
          <button className="batch-secondary batch-text-action" type="button" disabled={saving || loadingSchedule}
            onClick={() => void openEdit(scheduleBatch)}>Edit Batch / Playlist</button>
          <button className="batch-secondary batch-text-action batch-danger-action" type="button" disabled={saving}
            onClick={() => void removeBatch(scheduleBatch)}>Remove Batch</button>
        </div>
      </div>
      <div className="batch-schedule-tabs" role="group" aria-label="Batch schedule sections">
        {([['schedule', 'Schedule'], ['students', 'Students'], ['sessions', 'Attendance Sessions'], ['records', 'Attendance Records']] as const).map(([tab, label]) => (
          <button key={tab} type="button" className={scheduleViewTab === tab ? 'is-active' : ''} aria-pressed={scheduleViewTab === tab} disabled={saving}
            onClick={() => { if (scheduleViewTab !== tab) void viewSchedule(scheduleBatch, tab); }}>
            {label} {scheduleCounts[tab] !== undefined && <span className="batch-count">{scheduleCounts[tab]}</span>}
          </button>
        ))}
      </div>
      {scheduleViewTab === 'schedule' && (
        <BatchOverview
          batch={scheduleBatch}
          schedules={schedules}
          scheduleReady={!loadingSchedule && !scheduleError}
          studentCount={overviewRosterLoading || overviewRosterError
            ? loadingCounts ? undefined : counts[scheduleBatch.batchId]
            : roster.filter(student => !deleted(student)).length}
          roster={roster.filter(student => !deleted(student))}
          rosterLoading={overviewRosterLoading}
          rosterError={overviewRosterError}
          saving={saving}
          onAddStudents={() => void openAddStudents(scheduleBatch)}
          onStudentAttendance={student => void viewStudentHistory(scheduleBatch, student)}
          onRemoveStudent={student => void removeStudent(student)}
          onRetry={() => void viewSchedule(scheduleBatch, 'schedule')}
        />
      )}
      {scheduleViewTab === 'schedule' && (
        <div className="batch-table-heading batch-schedule-section-heading">
          <h2>Batch Schedule</h2>
          {scheduleCounts.schedule !== undefined && <span className="batch-count">{scheduleCounts.schedule} lectures</span>}
        </div>
      )}
      {loadingSchedule && <p className="batch-empty" role="status">Loading batch section…</p>}
      {scheduleError && <AutoDismissAlert className="batch-error" message={scheduleError}><button type="button" onClick={() => void viewSchedule(scheduleBatch, scheduleViewTab)}>Retry</button></AutoDismissAlert>}
      {!loadingSchedule && !scheduleError && scheduleViewTab === 'schedule' && <div className="batch-table-scroll batch-schedule-table-scroll"><table className="batch-table batch-schedule-table"><thead><tr><th>#</th><th>Content / Topic</th><th>Expected Date</th><th>Actual Date</th><th>Status</th><th>Actions</th></tr></thead><tbody>
        {schedules.map((row, index) => <tr key={String(read(row, 'batch_schedule_id', 'batchScheduleId', 'id') ?? index)}><td>{index + 1}</td><td>{String(read(row, 'content_name', 'contentName', 'topic_name') ?? '—')}</td><td>{formatDate(read(row, 'expected_date', 'expectedDate'))}</td><td>{formatDate(read(row, 'actual_date', 'actualDate'))}</td><td>{String(read(row, 'status') ?? '—')}</td><td><BatchActionButtons label="Schedule actions" disabled={saving} actions={deleted(row) ? [
          { label: 'Restore schedule', icon: 'arrow-counterclockwise', onSelect: () => void restoreSchedule(row) },
        ] : [
          { label: 'Edit schedule', icon: 'pencil-square', onSelect: () => void editSchedule(row) },
          { label: 'Delete schedule', icon: 'trash', danger: true, onSelect: () => void removeSchedule(row) },
        ]} /></td></tr>)}
        {!schedules.length && <tr><td colSpan={6} className="batch-empty">No schedule entries found.</td></tr>}
      </tbody></table></div>}
      {editingScheduleId > 0 && createPortal(<div className="batch-modal-backdrop" onMouseDown={() => setEditingScheduleId(0)}><form onSubmit={submitScheduleEdit} className="batch-modal batch-modal-small" role="dialog" aria-modal="true" aria-labelledby="schedule-edit-title" onMouseDown={(event) => event.stopPropagation()}><header><h2 id="schedule-edit-title">Update Schedule</h2><button type="button" aria-label="Close schedule editor" onClick={() => setEditingScheduleId(0)}>×</button></header><div className="batch-form-grid"><label>Actual Date<input type="date" value={dateInput(scheduleEdit.actual_date)} onChange={(e) => setScheduleEdit({ ...scheduleEdit, actual_date: e.target.value ? batchDatePayload(e.target.value) : null })}/></label><label>Status<input value={String(scheduleEdit.status ?? '')} onChange={(e) => setScheduleEdit({ ...scheduleEdit, status: e.target.value })}/></label></div><footer><button type="button" className="batch-secondary" onClick={() => setEditingScheduleId(0)}>Cancel</button><button type="submit" className="batch-primary" disabled={saving}>Update</button></footer></form></div>, document.body)}
      {!loadingSchedule && !scheduleError && scheduleViewTab === 'students' && <>
      <div className="batch-table-heading batch-schedule-section-heading">
        <h2>Assigned Students</h2>
        <div className="batch-detail-toolbar">
          <span className="batch-count">{roster.length} students</span>
          <button type="button" className="batch-primary batch-text-action" disabled={saving}
            onClick={() => void openAddStudents(scheduleBatch)}>Add Students</button>
        </div>
      </div>
      <div className="batch-table-scroll batch-schedule-table-scroll"><table className="batch-table batch-schedule-table batch-schedule-table-short"><thead><tr><th>#</th><th>Student</th><th>Registration ID</th><th>Action</th></tr></thead><tbody>{roster.map((student, index) => <tr key={student.batchStudentId}><td>{index + 1}</td><td>{student.studentName}</td><td>{student.registrationId}</td><td><div className="batch-student-row-actions">
          <button type="button" className="batch-secondary batch-text-action" disabled={saving || student.registrationId <= 0}
            onClick={() => void viewStudentHistory(scheduleBatch, student)}>Attendance</button>
          <button type="button" className="batch-secondary batch-text-action batch-danger-action" disabled={saving || student.batchStudentId <= 0}
            onClick={() => void removeStudent(student)}>Remove</button>
        </div></td></tr>)}{!roster.length && <tr><td colSpan={4} className="batch-empty">No students assigned.</td></tr>}</tbody></table></div>
      </>}
      {!loadingSchedule && !scheduleError && scheduleViewTab === 'sessions' && <>
      <div className="batch-table-heading batch-schedule-section-heading"><div><h2>Attendance Sessions</h2><p>Attendance session records for this batch</p></div><span className="batch-count">{attendanceSessions.length} sessions</span></div>
      <div className="batch-table-scroll batch-schedule-table-scroll"><table className="batch-table batch-schedule-table batch-schedule-table-short"><thead><tr><th>Session ID</th><th>Schedule ID</th><th>Attendance Date</th><th>Actions</th></tr></thead><tbody>{attendanceSessions.map((item, index) => { const sessionId = Number(read(item, 'schedule_attendance_id', 'scheduleAttendanceId', 'batch_schedule_attendance_id', 'id') ?? 0); const isDeleted = deleted(item); return <tr key={sessionId || index}><td>{sessionId}</td><td>{Number(read(item, 'batch_schedule_id', 'batchScheduleId') ?? 0)}</td><td>{formatAttendanceDate(read(item, 'attendance_date', 'attendanceDate'))}</td><td><BatchActionButtons label={`Actions for attendance session ${sessionId}`} disabled={saving} actions={isDeleted ? [
          { label: 'Restore session', icon: 'arrow-counterclockwise', onSelect: () => void restoreSession(item) },
        ] : [
          { label: 'Edit session', icon: 'pencil-square', onSelect: () => { setEditingSessionId(sessionId); setSessionEditDate(attendanceCalendarDate(read(item, 'attendance_date', 'attendanceDate'))); } },
          { label: 'Delete session', icon: 'trash', danger: true, onSelect: () => void removeSession(item) },
        ]} /></td></tr>; })}{!attendanceSessions.length && <tr><td colSpan={4} className="batch-empty">No attendance sessions found.</td></tr>}</tbody></table></div>
      </>}
      {editingSessionId > 0 && createPortal(<div className="batch-modal-backdrop" onMouseDown={() => setEditingSessionId(0)}><form onSubmit={submitSessionEdit} className="batch-modal batch-modal-small" role="dialog" aria-modal="true" aria-labelledby="attendance-edit-title" onMouseDown={(event) => event.stopPropagation()}><header><h2 id="attendance-edit-title">Edit Attendance Session</h2><button type="button" aria-label="Close attendance editor" onClick={() => setEditingSessionId(0)}>×</button></header><div className="batch-form-grid"><label>Attendance Date<input type="date" required value={sessionEditDate} onChange={(e) => setSessionEditDate(e.target.value)}/></label></div><footer><button type="button" className="batch-secondary" onClick={() => setEditingSessionId(0)}>Cancel</button><button type="submit" className="batch-primary" disabled={saving}>Update Session</button></footer></form></div>, document.body)}
      {!loadingSchedule && !scheduleError && scheduleViewTab === 'records' && <>
      <div className="batch-table-heading batch-schedule-section-heading">
        <div>
          <h2>Student Attendance Records</h2>
          <p>Expand a session to view and manage student attendance.</p>
        </div>
        <span className="batch-count">{studentAttendanceRecords.length} records</span>
      </div>
      <div className="batch-table-scroll batch-schedule-table-scroll">
        <table className="batch-table batch-schedule-table batch-schedule-table-short batch-attendance-sessions">
          <thead>
            <tr>
              <th>Record ID</th>
              <th>Session ID</th>
              <th>Student Name</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {attendanceGroups.map(([sessionId, records]) => {
              const expanded = expandedAttendanceSession === sessionId;
              const expandable = records.length > 1;
              const toggleSession = () => setExpandedAttendanceSession(previous => previous === sessionId ? null : sessionId);
              return (
                <Fragment key={sessionId}>
                  {(expanded ? records : records.slice(0, 1)).map((item, index) => {
                    const recordId = Number(read(item, 'attendance_id', 'attendanceId', 'id') ?? 0);
                    const registrationId = attendanceRegistrationId(item);
                    const name = attendanceName(item) || attendanceNames.get(registrationId) ||
                      (registrationId > 0 ? `Student unavailable (Reg #${registrationId})` : 'Student unavailable');
                    const isDeleted = deleted(item);
                    const isPresent = attendancePresent(item);
                    const groupStart = index === 0;
                    return (
                      <tr key={recordId || index}
                        className={groupStart && expandable
                          ? `batch-attendance-session-row${expanded ? ' is-expanded' : ''}`
                          : groupStart ? '' : 'batch-attendance-member-row'}
                        onClick={groupStart && expandable ? toggleSession : undefined}>
                        <td>{recordId}</td>
                        <td>
                          <div className="batch-attendance-session-cell">
                            {groupStart && expandable ? (
                              <button type="button" className="batch-attendance-expand" aria-expanded={expanded}
                                aria-label={`${expanded ? 'Collapse' : 'Expand'} session ${sessionId}`}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  toggleSession();
                                }}>
                                <i className={`bi bi-chevron-${expanded ? 'up' : 'down'}`} aria-hidden="true" />
                              </button>
                            ) : <span className="batch-attendance-expand-spacer" aria-hidden="true" />}
                            <span>{sessionId || '—'}</span>
                          </div>
                        </td>
                        <td>{name}</td>
                        <td>
                          <span className={`batch-attendance-badge ${isPresent ? 'is-present' : 'is-absent'}`}>
                            {isPresent ? 'Present' : 'Absent'}
                          </span>
                        </td>
                        <td onClick={(event) => event.stopPropagation()}>
                          <BatchActionButtons label={`Actions for attendance record ${recordId}`} disabled={saving} actions={isDeleted ? [
                            { label: 'Restore attendance', icon: 'arrow-counterclockwise', onSelect: () => void restoreStudentAttendance(item) },
                          ] : [
                            { label: isPresent ? 'Mark absent' : 'Mark present', icon: isPresent ? 'person-x' : 'person-check', onSelect: () => void toggleStudentAttendance(item) },
                            { label: 'Delete attendance', icon: 'trash', danger: true, onSelect: () => void removeStudentAttendance(item) },
                          ]} />
                        </td>
                      </tr>
                    );
                  })}
                </Fragment>
              );
            })}
            {!attendanceGroups.length && <tr><td colSpan={5} className="batch-empty">No individual attendance records found.</td></tr>}
          </tbody>
        </table>
      </div>
      </>}
    </section> : <>
      <div className="batch-tabs"><button type="button" className={tab === 'active' ? 'active' : ''} onClick={() => setTab('active')}>Active Batches <span>{active.length}</span></button><button type="button" className={tab === 'deleted' ? 'active' : ''} onClick={() => setTab('deleted')}>Deleted Batches <span>{removed.length}</span></button></div>
      <section className="batch-table-card batch-list-card">
        <div className="batch-table-heading">
          <div>
            <h2>{tab === 'active' ? 'Active Batches' : 'Deleted Batches'}</h2>
            <p>Batch overview and quick actions</p>
          </div>
          <span className="batch-count">{displayed.length} records</span>
        </div>
        <div className="batch-table-scroll batch-list-scroll">
          <table className="batch-table batch-list-table" role="table">
            <thead role="rowgroup">
              <tr role="row">
                <th scope="col" role="columnheader">#</th>
                <th scope="col" role="columnheader">Batch Name</th>
                <th scope="col" role="columnheader">Topic Name</th>
                <th scope="col" role="columnheader">Trainer Name</th>
                <th scope="col" role="columnheader">Start Date</th>
                <th scope="col" role="columnheader">End Date</th>
                <th scope="col" role="columnheader">Batch Time</th>
                <th scope="col" role="columnheader">Students</th>
                <th scope="col" role="columnheader">Action</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {loading ? (
                <tr role="row"><td role="cell" colSpan={9} className="batch-empty">Loading batches...</td></tr>
              ) : pageRows.map((row, i) => (
                <tr key={row.batchId} role="row">
                  <td role="cell" data-label="#">{pagination.firstRow + i}</td>
                  <td role="cell" data-label="Batch Name">
                    <strong>{row.batchName}</strong>
                    <small>ID: {row.batchId}</small>
                  </td>
                  <td role="cell" data-label="Topic Name">
                    {String(read(row, 'topic_name', 'topicName') ?? `Topic #${read(row, 'topic_id', 'topicId') ?? '—'}`)}
                  </td>
                  <td role="cell" data-label="Trainer Name">
                    {String(read(row, 'employee_name', 'employeeName') ?? `Employee #${read(row, 'employee_id', 'employeeId') ?? '—'}`)}
                  </td>
                  <td role="cell" data-label="Start Date">{formatBatchDate(read(row, 'start_date', 'startDate'))}</td>
                  <td role="cell" data-label="End Date">{formatBatchDate(read(row, 'end_date', 'endDate'))}</td>
                  <td role="cell" data-label="Batch Time">{String(read(row, 'batch_time', 'batchTime') ?? '—')}</td>
                  <td role="cell" data-label="Students">
                    <span className="batch-student-count" aria-label={loadingCounts ? 'Loading student count' : undefined}>
                      {loadingCounts ? '…' : counts[row.batchId] ?? '—'}
                    </span>
                  </td>
                  <td role="cell" data-label="Action">
                    <div className="batch-list-action-cell">
                      {tab === 'active' ? (
                        <button type="button" className="batch-primary batch-list-view-button" disabled={saving}
                          onClick={() => void viewSchedule(row, 'schedule')}>
                          <i className="bi bi-eye" aria-hidden="true" /> View Details
                        </button>
                      ) : (
                        <button type="button" className="batch-secondary batch-list-view-button" disabled={saving}
                          onClick={() => void restoreBatch(row)}>Restore</button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {!loading && !displayed.length && (
                <tr role="row">
                  <td role="cell" colSpan={9} className="batch-empty">
                    {tab === 'active' ? 'No active batches found.' : 'No deleted batches found.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {!loading && <TablePagination {...pagination} label="batches" />}
      </section>
    </>}
    {studentHistory && createPortal(
      <div className="batch-modal-backdrop" onMouseDown={event => {
        if (event.target === event.currentTarget) closeStudentHistory();
      }}>
        <section className="batch-modal batch-modal-student-history" role="dialog" aria-modal="true" aria-labelledby="batch-history-title">
          <header>
            <div>
              <h2 id="batch-history-title">Student Attendance — {studentHistory.student.studentName}</h2>
              <p className="batch-modal-subtitle">{studentHistory.batch.batchName}</p>
            </div>
            <button type="button" aria-label="Close student attendance" onClick={closeStudentHistory}>×</button>
          </header>
          {studentHistoryError ? (
            <div className="batch-error" role="alert">{studentHistoryError}
              <button type="button" onClick={() => void viewStudentHistory(studentHistory.batch, studentHistory.student)}>Retry</button>
            </div>
          ) : studentHistoryLoading ? (
            <p className="batch-empty" role="status">Loading student attendance…</p>
          ) : (
            <>
              <div className="batch-history-summary">
                <span>Present: <strong>{studentHistoryRows.filter(row => row.status === 'Present').length}</strong></span>
                <span>Absent: <strong>{studentHistoryRows.filter(row => row.status === 'Absent').length}</strong></span>
                <span>Not marked: <strong>{studentHistoryRows.filter(row => row.status === 'Not marked').length}</strong></span>
              </div>
              <div className="batch-table-scroll batch-history-scroll">
                <table className="batch-table batch-history-table">
                  <thead><tr><th>#</th><th>Content / Topic</th><th>Expected Date</th><th>Actual Date</th><th>Attendance</th></tr></thead>
                  <tbody>
                    {studentHistoryRows.map((row, index) => (
                      <tr key={row.key}>
                        <td>{index + 1}</td><td>{row.topic}</td><td>{row.expectedDate}</td><td>{row.actualDate}</td>
                        <td><span className={row.status === 'Not marked' ? 'batch-history-unmarked' :
                          `batch-attendance-badge ${row.status === 'Present' ? 'is-present' : 'is-absent'}`}>{row.status}</span></td>
                      </tr>
                    ))}
                    {!studentHistoryRows.length && <tr><td colSpan={5} className="batch-empty">No lectures found for this batch.</td></tr>}
                  </tbody>
                </table>
              </div>
            </>
          )}
          <footer><button type="button" className="batch-secondary" onClick={closeStudentHistory}>Close</button></footer>
        </section>
      </div>, document.body
    )}
    {showCreate && createPortal(<div className="batch-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) setShowCreate(false); }}><section className="batch-modal" role="dialog" aria-modal="true" aria-labelledby="batch-form-title"><header><h2 id="batch-form-title">{editingBatchId ? 'Edit Batch' : 'New Batch'}</h2><button type="button" aria-label="Close batch form" disabled={saving} onClick={() => setShowCreate(false)}>×</button></header><form onSubmit={submitBatch}>
      {loadingOptions && <p role="status">Loading topics, trainers and branches…</p>}
      {optionError && <AutoDismissAlert className="batch-error" message={optionError}><button type="button" onClick={loadBatchOptions}>Retry</button></AutoDismissAlert>}
      {error && <div className="batch-error" role="alert">{error}</div>}
      {editingBatchId > 0 && (!startTime || !endTime) && <p role="status">Saved timing could not be read ({form.batch_time || 'not available'}). Enter the correct time before updating.</p>}
      <div className="batch-form-grid">
      <label>Batch Name *<input required value={form.batch_name} onChange={(e) => setForm({ ...form, batch_name: e.target.value })}/></label>
      <label>Topic *<select required disabled={loadingOptions} value={form.topic_id} onChange={(e) => setForm({ ...form, topic_id: Number(e.target.value) })}><option value={0}>Select Topic</option>{editingBatchId > 0 && form.topic_id > 0 && !topics.some(item => Number(read(item, 'topic_id', 'topicId', 'id') ?? 0) === form.topic_id) && <option value={form.topic_id}>Saved Topic #{form.topic_id} (unavailable)</option>}{topics.map((item) => { const topicId = Number(read(item, 'topic_id', 'topicId', 'id') ?? 0); return <option key={topicId} value={topicId}>{String(read(item, 'topic_name', 'topicName', 'name') ?? 'Topic')}</option>; })}</select></label>
      <label>Trainer *<select required disabled={loadingOptions} value={form.employee_id} onChange={(e) => setForm({ ...form, employee_id: Number(e.target.value) })}><option value={0}>Select Trainer</option>{editingBatchId > 0 && form.employee_id > 0 && !employees.some(item => Number(read(item, 'employee_id', 'employeeId', 'id') ?? 0) === form.employee_id) && <option value={form.employee_id}>Saved Trainer #{form.employee_id} (unavailable)</option>}{employees.map((item) => { const employeeId = Number(read(item, 'employee_id', 'employeeId', 'id') ?? 0); return <option key={employeeId} value={employeeId}>{String(read(item, 'employee_name', 'employeeName', 'name') ?? 'Employee')}</option>; })}</select></label>
      <label>Branch *<select required disabled={loadingOptions} value={form.branch_id} onChange={(e) => setForm({ ...form, branch_id: Number(e.target.value) })}><option value={0}>Select Branch</option>{editingBatchId > 0 && form.branch_id > 0 && !branches.some(item => item.id === form.branch_id) && <option value={form.branch_id}>Saved Branch #{form.branch_id} (unavailable)</option>}{branches.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label>Start Date *<input type="date" required value={form.start_date} onChange={(e) => setForm({ ...form, start_date: e.target.value })}/></label><label>End Date *<input type="date" min={form.start_date || undefined} required value={form.end_date} onChange={(e) => setForm({ ...form, end_date: e.target.value })}/></label>
      <label>Start Time *<input type="time" required value={startTime} onChange={(e) => setStartTime(e.target.value)}/></label><label>End Time *<input type="time" required value={endTime} onChange={(e) => setEndTime(e.target.value)}/></label>
      <label>Playlist Title<input value={form.playlist_title} onChange={(e) => setForm({ ...form, playlist_title: e.target.value })}/></label><label>Playlist Key<input value={form.playlist_key} onChange={(e) => setForm({ ...form, playlist_key: e.target.value })}/></label>
    </div><footer><button className="batch-secondary" type="button" disabled={saving} onClick={() => setShowCreate(false)}>Cancel</button><button className="batch-primary" type="submit" disabled={saving || loadingOptions}>{saving ? 'Saving...' : editingBatchId ? 'Update Batch' : 'Create Batch'}</button></footer></form></section></div>, document.body)}
    {studentBatch && createPortal(
      <div className="batch-modal-backdrop" onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) setStudentBatch(null);
      }}>
        <section className="batch-modal batch-modal-student-picker" role="dialog" aria-modal="true" aria-labelledby="batch-students-title">
          <header>
            <h2 id="batch-students-title">Add Students — {studentBatch.batchName}</h2>
            <button type="button" aria-label="Close add students" disabled={saving} onClick={() => setStudentBatch(null)}>×</button>
          </header>
          <form onSubmit={addSelectedStudents}>
            {registrationLoadError && (
              <div className="batch-error" role="alert">
                {registrationLoadError}{' '}
                <button type="button" className="batch-secondary" disabled={saving}
                  onClick={() => void openAddStudents(studentBatch)}>Retry</button>
              </div>
            )}
            {error && <div className="batch-error" role="alert">{error}</div>}
            <input aria-label="Search eligible students"
              placeholder="Search name, registration, email or mobile"
              disabled={registrationLoading || Boolean(registrationLoadError) || saving}
              value={registrationSearch} onChange={(e) => setRegistrationSearch(e.target.value)} />
            <div className="batch-student-selection batch-picker-grid">
              <label className="batch-picker-select-all">
                <input type="checkbox"
                  disabled={saving || Boolean(registrationLoadError) || !filteredRegistrations.length}
                  checked={filteredRegistrations.length > 0 && filteredRegistrations.every((item) => item.selected)}
                  onChange={(e) => setRegistrations((previous) => previous.map((item) =>
                    visibleRegistrationIds.has(item.registrationId) ? { ...item, selected: e.target.checked } : item))} />
                {' '}Select all matching ({filteredRegistrations.length})
              </label>
              {registrationPage.pageRows.map((item) => (
                <label key={item.registrationId} className="batch-picker-option">
                  <input type="checkbox" disabled={saving || Boolean(registrationLoadError)}
                    checked={item.selected}
                    onChange={(e) => setRegistrations((previous) => previous.map((entry) =>
                      entry.registrationId === item.registrationId ? { ...entry, selected: e.target.checked } : entry))} />
                  <span className="batch-picker-student">
                    <strong>{item.studentName}</strong>
                    <small>Reg #{item.registrationId}{' · '}{String(read(item, 'courseName', 'course_name') ?? '—')}</small>
                  </span>
                </label>
              ))}
              {registrationLoading ? <p role="status">Loading eligible registrations…</p>
                : !registrationLoadError && !filteredRegistrations.length && (
                  <p>{registrations.length ? 'No matching registrations found.' : 'No eligible registrations found.'}</p>
                )}
            </div>
            <TablePagination {...registrationPage.pagination} label="eligible registrations" />
            <footer>
              <button className="batch-secondary" type="button" disabled={saving} onClick={() => setStudentBatch(null)}>Cancel</button>
              <button className="batch-primary" type="submit"
                disabled={saving || registrationLoading || Boolean(registrationLoadError) || !registrations.some(item => item.selected)}>
                {registrationLoading ? 'Loading…' : saving ? 'Adding...' : `Add Selected (${registrations.filter((item) => item.selected).length})`}
              </button>
            </footer>
          </form>
        </section>
      </div>, document.body
    )}
    {attendanceBatch && createPortal(<div className="batch-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) setAttendanceBatch(null); }}><section className="batch-modal" role="dialog" aria-modal="true" aria-labelledby="batch-attendance-title"><header><h2 id="batch-attendance-title">Attendance — {attendanceBatch.batchName}</h2><button type="button" aria-label="Close attendance form" disabled={saving} onClick={() => setAttendanceBatch(null)}>×</button></header><form onSubmit={saveAttendance}><label>Schedule *<select required disabled={saving} value={attendanceScheduleId} onChange={(e) => setAttendanceScheduleId(Number(e.target.value))}><option value={0}>Select Schedule</option>{attendanceSchedules.filter((item) => !deleted(item)).map((item) => { const sid = Number(read(item, 'batch_schedule_id', 'batchScheduleId', 'id') ?? 0); return <option key={sid} value={sid}>{String(read(item, 'content_name', 'contentName', 'topic_name') ?? 'Content')} — {formatDate(read(item, 'expected_date', 'expectedDate'))}</option>; })}</select></label><label>Attendance Date *<input type="date" required disabled={saving} value={attendanceDate} onChange={(e) => setAttendanceDate(e.target.value)}/></label><div style={{ maxHeight: 320, overflow: 'auto', margin: '12px 0' }}>{attendanceStudents.map((student) => <label key={student.registrationId} style={{ display: 'block', padding: 8 }}><input type="checkbox" checked={student.isPresent} disabled={saving} onChange={(e) => setAttendanceStudents((previous) => previous.map((item) => item.registrationId === student.registrationId ? { ...item, isPresent: e.target.checked } : item))}/> {student.studentName} (Registration #{student.registrationId})</label>)}</div>{error && <div className="batch-error" role="alert">{error}</div>}<footer><button className="batch-secondary" type="button" disabled={saving} onClick={() => setAttendanceBatch(null)}>Cancel</button><button className="batch-primary" type="submit" disabled={saving}>{saving ? 'Saving...' : 'Save Attendance'}</button></footer></form></section></div>, document.body)}
  </section>;
}
