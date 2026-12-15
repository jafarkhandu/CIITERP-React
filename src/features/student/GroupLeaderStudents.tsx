import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { studentApi, type StudentRow } from '@/api/studentApi';
import { apiErrorMessage } from '@/core/http/errors';
import { TablePagination, useTablePage } from '@/components/TablePagination';
import { buildStudentDirectory, filterStudentDirectory } from './groupLeaderStudentDirectory';
import './GroupLeaderStudents.css';

type Mode = 'all' | 'course';
type Row = Record<string, unknown>;

export default function GroupLeaderStudents({ mode }: { mode: Mode }) {
  const courseWise = mode === 'course';
  const title = courseWise ? 'Course-wise Students' : 'All Students';
  const [students, setStudents] = useState<StudentRow[]>([]);
  const [registrations, setRegistrations] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [courseKey, setCourseKey] = useState('');
  const revision = useRef(0);

  const load = useCallback(async () => {
    const current = ++revision.current;
    setLoading(true);
    setError('');
    try {
      const [studentRows, registrationRows] = await Promise.all([
        studentApi.getStudents(),
        studentApi.getRegistrations(),
      ]);
      if (current !== revision.current) return;
      setStudents(studentRows);
      setRegistrations(registrationRows);
    } catch (cause) {
      if (current !== revision.current) return;
      setStudents([]);
      setRegistrations([]);
      setError(apiErrorMessage(cause, 'Unable to load students and their courses. Please retry.'));
    } finally {
      if (current === revision.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => { revision.current += 1; };
  }, [load]);

  const directory = useMemo(() => buildStudentDirectory(students, registrations), [students, registrations]);
  const selected = directory.courses.find(course => course.key === courseKey);
  const visible = useMemo(() => {
    if (courseWise && !selected) return [];
    return filterStudentDirectory(directory.rows, search, courseWise ? selected?.key : '');
  }, [directory, search, courseWise, selected]);
  const { pageRows, pagination } = useTablePage(visible, JSON.stringify([mode, search, selected?.key]));

  const emptyMessage = loading ? 'Loading students…'
    : error ? 'Student records could not be loaded.'
      : courseWise && !selected
        ? directory.courses.length ? 'Select a course to view its students.' : 'No registered courses found.'
        : 'No matching students found.';

  return (
    <section className="container-fluid py-2 ciit-data-page ciit-group-student-page">
      <div className="ciit-page-heading mb-2">
        <h1 className="h6 mb-0">{title}</h1>
        <button type="button" className="btn btn-sm btn-outline-primary" disabled={loading} onClick={() => void load()}>
          <i className="bi bi-arrow-clockwise me-1" aria-hidden="true" />Refresh
        </button>
      </div>

      {error && <div className="alert alert-warning py-2" role="alert">
        {error} <button type="button" className="btn btn-sm btn-outline-secondary ms-2" onClick={() => void load()}>Retry</button>
      </div>}
      {!loading && !error && directory.incomplete > 0 && (
        <p className="alert alert-warning py-2" role="status">Some registrations could not be linked to a student or course. Course lists may be incomplete.</p>
      )}

      <div className="card ciit-data-card">
        <div className="card-header ciit-group-student-toolbar">
          <div className="ciit-group-student-count">
            <h2 className="h6 mb-1">{courseWise ? 'Students by Course' : 'Student Records'}</h2>
            <span className="text-muted" role="status">{loading ? 'Loading…' : error ? 'Unavailable' : courseWise && !selected ? 'Select a course' : visible.length + ' students'}</span>
          </div>
          <div className="ciit-group-student-filters">
            {courseWise && (
              <label className="ciit-group-student-course-filter">
                <span>Course</span>
                <select className="form-select form-select-sm" value={selected?.key ?? ''}
                  disabled={loading || Boolean(error)} onChange={event => setCourseKey(event.target.value)}>
                  <option value="">Select Course</option>
                  {directory.courses.map(course => <option key={course.key} value={course.key}>{course.name}</option>)}
                </select>
              </label>
            )}
            <div className="ciit-table-search">
              <i className="bi bi-search" aria-hidden="true" />
              <input className="form-control" type="search" aria-label="Search students" value={search}
                onChange={event => setSearch(event.target.value)} placeholder="Search student, code, branch or course…" />
            </div>
          </div>
        </div>

        <div className="table-responsive">
          <table className="table table-hover align-middle ciit-professional-table ciit-group-student-table mb-0">
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Student Name</th>
                <th scope="col">Student Code</th>
                <th scope="col">Branch</th>
                <th scope="col">{courseWise ? 'Course' : 'Registered Courses'}</th>
              </tr>
            </thead>
            <tbody>
              {!loading && !error && pageRows.length ? pageRows.map((student, index) => (
                <tr key={student.id}>
                  <td>{pagination.firstRow + index}</td>
                  <td>{student.name || '—'}</td>
                  <td>{student.code || '—'}</td>
                  <td>{student.branch || '—'}</td>
                  <td>{courseWise ? selected?.name : student.courses.map(course => course.name).join(', ') || 'No registered courses found'}</td>
                </tr>
              )) : <tr><td colSpan={5} className="ciit-table-state">{emptyMessage}</td></tr>}
            </tbody>
          </table>
        </div>
        {!loading && !error && <TablePagination {...pagination} label="students" />}
      </div>
    </section>
  );
}
