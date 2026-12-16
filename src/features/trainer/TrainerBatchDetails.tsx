import { apiErrorMessage } from '@/core/http/errors';
import { useAutoDismissMessage } from '@/core/notifications/useAutoDismissMessage';
import { AutoDismissAlert } from '@/components/AutoDismissAlert';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { trainerApi } from '@/api/studentApi';
import { TablePagination, useTablePage } from '@/components/TablePagination';
import { emailAddressFrom, sendUniqueAutomaticEmails } from '@/core/notifications/automaticEmail';
import { localToday } from '@/core/validation/dateOfBirth';
import { calendarInput } from '@/core/validation/editValues';
import { permissionService, PERMISSIONS } from '@/core/services/permissionService';
import { usePermissionVersion } from '@/core/auth/hooks';
import { readSavedAttendance, type SavedAttendance } from './trainerAttendanceRecords';
import './Trainer.css';

type Row = Record<string, unknown>;
type SavedStudentAttendance = { registrationId: number; studentName: string; records: SavedAttendance[]; error?: string };
const val = (row: Row, ...keys: string[]) => keys.map((key) => row[key]).find((value) => value !== undefined && value !== null && value !== '');
const text = (row: Row, ...keys: string[]) => String(val(row, ...keys) ?? '');
const number = (row: Row, ...keys: string[]) => Number(val(row, ...keys) ?? 0);
function isPresentValue(value: unknown): boolean {
  return value === true || value === 1 ||
    (typeof value === 'string' && ['true', '1', 'present'].includes(value.trim().toLowerCase()));
}

const initialPending = { details: true, students: true, schedules: true };
type BatchSource = keyof typeof initialPending;

export default function TrainerBatchDetails() {
  const { batchId: rawId } = useParams();
  return <TrainerBatch key={rawId} batchId={Number(rawId)} />;
}

function TrainerBatch({ batchId }: { batchId: number }) {
  const [details, setDetails] = useState<Row>({});
  const [students, setStudents] = useState<Row[]>([]);
  const [schedules, setSchedules] = useState<Row[]>([]);
  const [attendance, setAttendance] = useState<Row[]>([]);
  const [attendanceMode, setAttendanceMode] = useState<'mark' | 'view'>('mark');
  const [savedAttendance, setSavedAttendance] = useState<SavedStudentAttendance[]>([]);
  const [savedAttendanceError, setSavedAttendanceError] = useState('');
  usePermissionVersion();
  const canViewAttendance = permissionService.hasPermission(PERMISSIONS.TRAINER_ATTENDANCE_VIEW);
  const canSubmitAttendance = permissionService.hasPermission(PERMISSIONS.TRAINER_ATTENDANCE_SUBMIT);
  const [selectedSchedule, setSelectedSchedule] = useState<Row | null>(null);
  const [attendanceDate, setAttendanceDate] = useState(localToday);
  const [studentSearch, setStudentSearch] = useState('');
  const [batchTab, setBatchTab] = useState<'schedule' | 'students'>('schedule');
  const [pending, setPending] = useState(initialPending);
  const [failedSources, setFailedSources] = useState<BatchSource[]>([]);
  const [sourceErrors, setSourceErrors] = useState<Partial<Record<BatchSource, string>>>({});
  const loadVersion = useRef(0);
  const attendanceVersion = useRef(0);
  const rosterRequest = useRef<Promise<Row[]> | null>(null);
  const [attendanceLoading, setAttendanceLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useAutoDismissMessage();
  const [success, setSuccess] = useAutoDismissMessage();

  async function loadBatch() {
    if (!Number.isInteger(batchId) || batchId <= 0) {
      setError('Invalid batch selected.');
      setPending({ details: false, students: false, schedules: false });
      return;
    }

    const version = ++loadVersion.current;
    setPending(initialPending); setFailedSources([]); setSourceErrors({}); setError('');
    const roster = trainerApi.getBatchStudents(batchId);
    rosterRequest.current = roster;

    async function load<T>(source: BatchSource, request: Promise<T>, update: (data: T) => void) {
      try {
        const data = await request;
        if (version === loadVersion.current) update(data);
      } catch (err) {
        if (version !== loadVersion.current) return;
        console.error(`Trainer batch ${source} load failed:`, err);
        setFailedSources(previous => [...previous, source]);
        setSourceErrors(previous => ({ ...previous, [source]: apiErrorMessage(err, `Unable to load batch ${source}.`) }));
      } finally {
        if (version === loadVersion.current) setPending(previous => ({ ...previous, [source]: false }));
      }
    }

    await Promise.all([
      load('details', trainerApi.getBatchDetails(batchId), setDetails),
      load('students', roster, (rows) => setStudents(rows.map((row) => ({ ...row, registrationId: number(row, 'registrationId', 'registration_id'), studentName: text(row, 'studentName', 'student_name', 'name') || 'Student' })))),
      load('schedules', trainerApi.getBatchSchedules(batchId), (rows) => setSchedules(rows.map((row) => ({ ...row, batchScheduleId: number(row, 'batchScheduleId', 'batch_schedule_id', 'id'), topicName: text(row, 'topicName', 'topic_name', 'contentName', 'content_name', 'title') || 'Scheduled Topic', expectedDate: text(row, 'expectedDate', 'expected_date'), actualDate: text(row, 'actualDate', 'actual_date'), status: text(row, 'status') })))),
    ]);
  }
  useEffect(() => {
    void loadBatch();
    return () => { loadVersion.current += 1; attendanceVersion.current += 1; };
  }, [batchId]);

  async function openAttendance(schedule: Row) {
    const id = number(schedule, 'batchScheduleId');
    if (!id || !canSubmitAttendance) return;
    const version = ++attendanceVersion.current;
    setAttendanceMode('mark');
    setSelectedSchedule(schedule); setAttendanceLoading(true); setAttendance([]); setError(''); setSuccess('');
    try {
      const rows = await trainerApi.getAttendanceStudents(id);
      if (version === attendanceVersion.current) setAttendance(rows.map((row) => ({ ...row, registrationId: number(row, 'registrationId', 'registration_id'), studentName: text(row, 'studentName', 'student_name', 'name') || 'Student', isPresent: isPresentValue(val(row, 'isPresent', 'is_present')) })));
    } catch (err) {
      if (version === attendanceVersion.current) {
        console.error('Attendance roster load failed:', err);
        setError(apiErrorMessage(err, 'Unable to load the attendance roster.'));
      }
    } finally {
      if (version === attendanceVersion.current) setAttendanceLoading(false);
    }
  }

  async function viewAttendance(schedule: Row, submittedRoster?: Row[]) {
    const scheduleId = number(schedule, 'batchScheduleId');
    if (!Number.isSafeInteger(scheduleId) || scheduleId <= 0 || !canViewAttendance) return;
    const version = ++attendanceVersion.current;
    setAttendanceMode('view');
    setSelectedSchedule(schedule);
    setAttendanceLoading(true);
    setSavedAttendance([]);
    setSavedAttendanceError('');
    setError('');
    try {
      const [roster, scoped] = await Promise.all([
        submittedRoster ? Promise.resolve(submittedRoster) : trainerApi.getBatchStudents(batchId),
        trainerApi.getAttendanceRosterResponse(scheduleId).then(
          response => ({ response }),
          () => ({ response: undefined }),
        ),
      ]);
      const topic = text(schedule, 'topicName');
      const expectedDate = calendarInput(text(schedule, 'expectedDate'));
      const lecture = {
        id: scheduleId, topic, expectedDate,
        unique: Boolean(topic && expectedDate) && schedules.filter(item =>
          text(item, 'topicName').trim().toLowerCase() === topic.trim().toLowerCase() &&
          calendarInput(text(item, 'expectedDate')) === expectedDate).length === 1,
      };
      if (version !== attendanceVersion.current) return;
      const unique = new Map<number, Row>();
      for (const student of roster) {
        const registrationId = number(student, 'registrationId', 'registration_id', 'registration_Id', 'RegistrationId');
        if (!Number.isSafeInteger(registrationId) || registrationId <= 0) {
          setSavedAttendanceError('Some student records have no valid registration ID.');
          continue;
        }
        unique.set(registrationId, student);
      }
      const entries = [...unique.entries()];
      const results: SavedStudentAttendance[] = [];
      // Bound concurrent calls; never use another role's credentials or staff-only endpoints.
      for (let offset = 0; offset < entries.length; offset += 5) {
        if (version !== attendanceVersion.current) return;
        const chunk = await Promise.all(entries.slice(offset, offset + 5).map(async ([registrationId, student]) => {
          const studentName = text(student, 'studentName', 'student_name', 'name') || 'Student';
          let lookupError = '';
          try {
            const response = await trainerApi.getStudentAttendanceDetails(registrationId, batchId);
            const records = readSavedAttendance(response, registrationId, batchId, lecture);
            if (records.length) return { registrationId, studentName, records };
          } catch (cause) {
            lookupError = apiErrorMessage(cause, 'Saved attendance could not be verified.');
          }
          if (scoped.response !== undefined) {
            try {
              const records = readSavedAttendance(scoped.response, registrationId, batchId, lecture, true);
              if (records.length) return { registrationId, studentName, records };
            } catch {
              // An unverified roster must never override an attendance lookup failure.
            }
          }
          return { registrationId, studentName, records: [], error: lookupError || undefined };
        }));
        results.push(...chunk);
      }
      if (version === attendanceVersion.current) setSavedAttendance(results);
    } catch (cause) {
      if (version === attendanceVersion.current) setSavedAttendanceError(apiErrorMessage(cause, 'Unable to load saved attendance.'));
    } finally {
      if (version === attendanceVersion.current) setAttendanceLoading(false);
    }
  }

  function closeAttendance() {
    attendanceVersion.current += 1;
    setSelectedSchedule(null);
  }

  async function saveAttendance() {
    if (!selectedSchedule || !canSubmitAttendance || saving || attendanceLoading || attendanceMode !== 'mark') return;
    setSaving(true); setError(''); setSuccess('');
    try {
      await trainerApi.submitAttendance({
        batchScheduleId: number(selectedSchedule, 'batchScheduleId'),
        attendanceDate,
        students: attendance.map((student) => ({ registrationId: number(student, 'registrationId'), isPresent: Boolean(student.isPresent) })),
      });
      const absent = attendance.filter((student) => !student.isPresent);
      const sendAttendanceEmails = (roster: Row[]) => {
        const emailsByRegistration = new Map<number, string>();
        for (const student of roster) {
          const registrationId = number(student, 'registrationId', 'registration_id');
          if (registrationId > 0 && !emailsByRegistration.has(registrationId)) emailsByRegistration.set(registrationId, emailAddressFrom(student));
        }
        sendUniqueAutomaticEmails(
          absent.map((student) => emailAddressFrom(student) || emailsByRegistration.get(number(student, 'registrationId')) || ''),
          'CIIT attendance notification',
          `Your attendance for ${text(selectedSchedule, 'topicName', 'topic_name') || 'your scheduled training'} on ${attendanceDate} was marked absent. Please contact CIIT Training Institute if you believe this is incorrect.`,
        );
      };
      if (absent.some((student) => !emailAddressFrom(student)) && rosterRequest.current) {
        void rosterRequest.current.then(sendAttendanceEmails, () => sendAttendanceEmails(students));
      } else if (absent.length) {
        sendAttendanceEmails([]);
      }
      setSuccess('Attendance submitted successfully.');
      if (canViewAttendance) await viewAttendance(selectedSchedule, attendance);
      else closeAttendance();
      await loadBatch();
    } catch (err) { console.error('Attendance submission failed:', err); setError(apiErrorMessage(err, 'Attendance could not be submitted. Please verify the date and try again.')); }
    finally { setSaving(false); }
  }

  const filteredStudents = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    return q ? students.filter((student) => `${text(student, 'studentName')} ${text(student, 'registrationId')} ${text(student, 'email')} ${text(student, 'mobileNumber')}`.toLowerCase().includes(q)) : students;
  }, [students, studentSearch]);
  const studentPage = useTablePage(filteredStudents, studentSearch);
  const schedulePage = useTablePage(schedules);
  const loading = Object.values(pending).some(Boolean);
  const studentsFailed = failedSources.includes('students');
  const schedulesFailed = failedSources.includes('schedules');

  return <section className="container-fluid py-3 trainer-workspace trainer-batch-details">
    <div className="mb-3"><Link to="/main/trainer" className="text-decoration-none"><i className="bi bi-arrow-left me-1" />Back to batches</Link></div>
    <div className="trainer-page-heading d-flex flex-wrap align-items-center justify-content-between gap-3 mb-3"><div><span className="trainer-eyebrow">TRAINING WORKSPACE</span><h2 className="h3 mb-1">{text(details, 'batchName', 'batch_name', 'name') || 'Batch Details'}</h2><p className="text-muted mb-0">{text(details, 'courseName', 'course_name', 'course')}</p></div><button className="btn btn-outline-primary" disabled={loading || saving} onClick={() => { setSuccess(''); void loadBatch(); }}><i className="bi bi-arrow-clockwise me-1" />Refresh</button></div>
    {error && <div className="alert alert-danger" role="alert">{error}</div>}{success && <div className="alert alert-success" role="status">{success}</div>}
    {failedSources.length > 0 && <AutoDismissAlert className="alert alert-warning" role="status" message={[...new Set(failedSources.map(source => sourceErrors[source] || `Unable to load batch ${source}.`))].join(' ')} />}
    {!selectedSchedule && (
      <div className="d-flex gap-2 mb-2" aria-label="Batch sections">
        <button type="button" className={`btn btn-sm ${batchTab === 'schedule' ? 'btn-primary' : 'btn-outline-primary'}`}
          aria-pressed={batchTab === 'schedule'} onClick={() => setBatchTab('schedule')}>Batch Schedule</button>
        <button type="button" className={`btn btn-sm ${batchTab === 'students' ? 'btn-primary' : 'btn-outline-primary'}`}
          aria-pressed={batchTab === 'students'} onClick={() => setBatchTab('students')}>Students</button>
      </div>
    )}
    {!selectedSchedule && batchTab === 'students' && <div className="card trainer-panel-card" aria-busy={pending.students}><div className="card-header bg-white d-flex justify-content-between align-items-center"><h3 className="h6 mb-0">Students</h3><input className="form-control form-control-sm" style={{maxWidth:220}} value={studentSearch} onChange={(event) => setStudentSearch(event.target.value)} placeholder="Search students" /></div><div className="table-responsive"><table className="table table-hover mb-0"><thead className="table-light"><tr><th>Student</th><th>Registration</th><th>Mobile</th></tr></thead><tbody>
        {!pending.students && !studentsFailed && studentPage.pageRows.map((student, index) => <tr key={number(student, 'registrationId') || index}><td>{text(student, 'studentName')}</td><td>{text(student, 'registrationId') || '—'}</td><td>{text(student, 'mobileNumber', 'mobile_number') || '—'}</td></tr>)}
        {(pending.students || studentsFailed || !filteredStudents.length) && <tr><td colSpan={3} className="text-center text-muted py-4">{pending.students ? 'Loading students…' : studentsFailed ? 'Student roster unavailable.' : 'No students found.'}</td></tr>}
      </tbody></table></div>{!pending.students && !studentsFailed && <TablePagination {...studentPage.pagination} label="students" />}</div>}
    {!selectedSchedule && batchTab === 'schedule' && <div className="card trainer-panel-card" aria-busy={pending.schedules}><div className="card-header bg-white"><h3 className="h6 mb-0">Batch Schedule</h3></div><div className="table-responsive trainer-schedule-list" role="region" aria-label="Batch schedule entries" tabIndex={0}>
        <table className="table table-hover mb-0">
          <thead><tr><th>Topic</th><th>Expected Date</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>
            {!pending.schedules && !schedulesFailed && schedulePage.pageRows.map((schedule, index) => (
              <tr key={number(schedule, 'batchScheduleId') || index}>
                <td>{text(schedule, 'topicName')}</td>
                <td>{calendarInput(text(schedule, 'expectedDate')).split('-').reverse().join('/') || '—'}</td>
                <td>{text(schedule, 'status') || 'Pending'}</td>
                <td><div className="d-flex flex-wrap gap-1">
                  {canSubmitAttendance && <button className="btn btn-sm btn-outline-primary" disabled={saving} onClick={() => void openAttendance(schedule)}>Attendance</button>}
                  {canViewAttendance && <button className="btn btn-sm btn-outline-primary" disabled={saving} onClick={() => { setSuccess(''); void viewAttendance(schedule); }}>View Attendance</button>}
                </div></td>
              </tr>
            ))}
            {(pending.schedules || schedulesFailed || !schedules.length) && <tr><td colSpan={4} className="text-center text-muted py-3">
              {pending.schedules ? 'Loading schedules…' : schedulesFailed ? 'Schedules unavailable.' : 'No schedules found.'}
            </td></tr>}
          </tbody>
        </table>
      </div>{!pending.schedules && !schedulesFailed && <TablePagination {...schedulePage.pagination} label="schedules" />}</div>}
    {selectedSchedule && <div className="card trainer-attendance-panel mt-3"><div className="card-header bg-white d-flex flex-wrap justify-content-between align-items-center gap-2"><h3 className="h6 mb-0">{attendanceMode === 'view' ? 'Saved Attendance' : 'Attendance'} · {text(selectedSchedule, 'topicName')}</h3><button className="btn btn-sm btn-outline-secondary" disabled={saving} onClick={closeAttendance}>Back to Schedule</button></div><div className="card-body">
      {attendanceMode === 'view' ? (
        <>
          {savedAttendanceError && <div className="alert alert-warning" role="alert">{savedAttendanceError}</div>}
          {!attendanceLoading && savedAttendance.some(student => student.error) && (
            <div className="alert alert-warning" role="alert">
              {[...new Set(savedAttendance.map(student => student.error).filter(Boolean))].join(' ')}
            </div>
          )}
          <div className="d-flex justify-content-end mb-2">
            <button className="btn btn-sm btn-outline-primary" disabled={attendanceLoading || saving}
              onClick={() => void viewAttendance(selectedSchedule)}>Refresh Attendance</button>
          </div>
          <div className="table-responsive">
            <table className="table align-middle mb-0" aria-label="Saved student attendance">
              <thead><tr><th>Student</th><th>Registration</th><th>Attendance Date</th><th>Status</th></tr></thead>
              <tbody>
                {attendanceLoading ? <tr><td colSpan={4}>Loading saved attendance…</td></tr>
                  : savedAttendance.length ? savedAttendance.flatMap(student => student.records.length
                    ? student.records.map((record, index) => (
                      <tr key={student.registrationId + ':' + index}>
                        <td>{student.studentName}</td><td>{student.registrationId}</td>
                        <td>{record.date ? record.date.split('-').reverse().join('/') : '—'}</td>
                        <td className={record.status === 'Present' ? 'text-success' : 'text-danger'}>{record.status}</td>
                      </tr>
                    )) : [
                      <tr key={student.registrationId}>
                        <td>{student.studentName}</td><td>{student.registrationId}</td><td>—</td>
                        <td>{student.error ? 'Unavailable' : 'Not marked / no saved record'}</td>
                      </tr>,
                    ])
                    : <tr><td colSpan={4}>No student attendance records available.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <>
      <div className="row g-2 mb-3"><div className="col-sm-4"><label className="form-label" htmlFor="attendanceDate">Attendance date</label><input id="attendanceDate" className="form-control" type="date" value={attendanceDate} onChange={(event) => setAttendanceDate(event.target.value)} /></div></div>
      {attendanceLoading ? <div className="text-muted">Loading attendance roster...</div> : <><div className="table-responsive"><table className="table align-middle"><thead><tr><th>Student</th><th>Registration</th><th>Present</th></tr></thead><tbody>{attendance.map((student, index) => <tr key={number(student, 'registrationId') || index}><td>{text(student, 'studentName')}</td><td>{number(student, 'registrationId')}</td><td><input type="checkbox" className="form-check-input" checked={Boolean(student.isPresent)} onChange={(event) => setAttendance((rows) => rows.map((row, i) => i === index ? {...row, isPresent:event.target.checked} : row))} aria-label={`Mark ${text(student, 'studentName')} present`} /></td></tr>)}</tbody></table></div><button className="btn btn-primary" disabled={saving || !attendance.length} onClick={() => void saveAttendance()}>{saving ? 'Saving...' : 'Submit Attendance'}</button></>}
        </>
      )}
    </div></div>}
  </section>;
}
