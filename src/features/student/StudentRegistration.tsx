import { dateOfBirthError, localToday, MIN_BIRTH_DATE } from '@/core/validation/dateOfBirth';
import { useAutoDismissMessage } from '@/core/notifications/useAutoDismissMessage';
import { AutoDismissAlert } from '@/components/AutoDismissAlert';
import { Link, useNavigate } from 'react-router-dom';
import { TablePagination, useTablePage } from '@/components/TablePagination';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { FormEvent, ReactNode } from 'react';
import { API_ENDPOINTS } from '@/core/config/api-endpoints';
import { http } from '@/core/http/httpClient';
import { apiErrorMessage } from '@/core/http/errors';
import { courseApi, type TrainingCourseRecord } from '@/api/courseApi';
import { directoryApi, type BranchOption } from '@/api/directoryApi';
import { studentApi, type RegistrationRequest, type StudentRow } from '@/api/studentApi';
import { enquiryApi, type EnquiryRecord } from '@/api/enquiryApi';
import { sendAutomaticEmail } from '@/core/notifications/automaticEmail';
import './StudentRegistration.css';

type Row = Record<string, unknown>;
type Qualification = { qualificationId: number; qualification: string };
type Lookup = 'branches' | 'qualifications' | 'courses' | 'enquiries';
type LookupStatus = 'loading' | 'ready' | 'failed';
const today = localToday;
const pick = (row: Row, ...keys: string[]) => keys.map((key) => row[key]).find((v) => v !== undefined && v !== null && v !== '');
const show = (v: unknown) => v === undefined || v === null || v === '' ? '—' : String(v);
const currencyFormatter = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const money = (v: unknown) => currencyFormatter.format(Number(v) || 0);
// Keep entered calendar dates unchanged; converting local midnight to UTC can change the day.
const iso = (value: string): string => `${value}T00:00:00`;
const freshForm = () => ({
  branchId: 0, registrationDate: today(), studentName: '', lastName: '', gender: '', birthDate: '',
  emailAddress: '', mobileNumber: '', whatsappNumber: '', parentName: '', parentNumber: '',
  aadharCardNumber: '', aadharCardPhoto: '', localAddress: '', permanentAddress: '',
  qualification: '', university: '', passingYear: 0, medium: '', percentage: 0, discount: 0,
  currentStatus: 'Active', courseId: 0, paymentDate: today(), paymentAmount: 0,
  paymentMode: 'Cash', paymentDescription: '',
});

function Modal({ title, subtitle, onClose, children, large = true }: { title: string; subtitle: string; onClose: () => void; children: ReactNode; large?: boolean }) {
  return createPortal(<div className="ciit-modal-backdrop ciit-registration-modal" onMouseDown={onClose}>
    <div className="ciit-modal-window" role="dialog" aria-modal="true" aria-labelledby="student-modal-title" onMouseDown={(e) => e.stopPropagation()}>
      <div className="ciit-modal-dialog" style={{ maxWidth: large ? 980 : 620 }}>
        <div className="modal-content ciit-glass-modal">
          <div className="modal-header"><div><span className="ciit-modal-kicker">CIIT · STUDENT MANAGEMENT</span><h2 id="student-modal-title" className="modal-title fs-5">{title}</h2><p className="small text-muted mb-0">{subtitle}</p></div><button className="btn-close" aria-label="Close" onClick={onClose} /></div>
          <div className="modal-body">{children}</div>
        </div>
      </div>
    </div>
  </div>, document.body);
}

export default function StudentRegistration() {
  const [students, setStudents] = useState<StudentRow[]>([]);
  const [registrationRows, setRegistrationRows] = useState<Row[]>([]);
  const [registrationRowsLoading, setRegistrationRowsLoading] = useState(true);
  const [registrationRowsError, setRegistrationRowsError] = useState('');
  const navigate = useNavigate();
  const [branches, setBranches] = useState<BranchOption[]>([]);
  const [qualifications, setQualifications] = useState<Qualification[]>([]);
  const [courses, setCourses] = useState<TrainingCourseRecord[]>([]);
  const [enquiries, setEnquiries] = useState<EnquiryRecord[]>([]);
  const [selectedEnquiryId, setSelectedEnquiryId] = useState(0);
  const [search, setSearch] = useState('');
  const [studentsLoading, setStudentsLoading] = useState(true);
  const [recordsError, setRecordsError] = useAutoDismissMessage();
  const [lookupStatus, setLookupStatus] = useState<Partial<Record<Lookup, LookupStatus>>>({});
  const [lookupErrors, setLookupErrors] = useState<Partial<Record<Lookup, string>>>({});
  const loadingLookups = useRef(new Set<Lookup>());
  const dataRevision = useRef(0);
  const feeRevision = useRef(0);
  const feeTimer = useRef<number>();
  const [saving, setSaving] = useState(false);
  const [feeLoading, setFeeLoading] = useState(false);
  const [error, setError] = useAutoDismissMessage();
  const [success, setSuccess] = useAutoDismissMessage();
  const [modal, setModal] = useState<'new' | 'existing' | null>(null);
  const [form, setForm] = useState(freshForm);
  const [existingStudentId, setExistingStudentId] = useState(0);
  const [existingCourseId, setExistingCourseId] = useState(0);
  const [existingDiscount, setExistingDiscount] = useState(0);
  const [existingPayment, setExistingPayment] = useState({ paymentAmount: 0, paymentDate: today(), paymentMode: 'Cash', paymentDescription: '' });
  const [feeInfo, setFeeInfo] = useState<{ actualFees: number; finalFees: number } | null>(null);

  const loadData = useCallback(async () => {
    const revision = ++dataRevision.current;
    setStudentsLoading(true);
    setRegistrationRowsLoading(true);
    setRegistrationRowsError('');
    setRecordsError('');

    const load = async <T,>(request: Promise<T>, assign: (rows: T) => void, finish: () => void) => {
      try {
        const rows = await request;
        if (dataRevision.current === revision) assign(rows);
      } catch (requestError) {
        if (dataRevision.current !== revision) return;
        console.error('Student data refresh failed:', requestError);
        setRecordsError(apiErrorMessage(requestError, 'Some student data could not be refreshed. Successfully loaded records remain visible.'));
      } finally {
        if (dataRevision.current === revision) finish();
      }
    };

    await Promise.all([
      load(studentApi.getStudents(), setStudents, () => setStudentsLoading(false)),
      studentApi.getRegistrations().then(rows => {
        if (dataRevision.current === revision) setRegistrationRows(rows);
      }).catch((cause: unknown) => {
        if (dataRevision.current === revision) {
          setRegistrationRows([]);
          setRegistrationRowsError(apiErrorMessage(cause, 'Course and registration dates could not be loaded.'));
        }
      }).finally(() => {
        if (dataRevision.current === revision) setRegistrationRowsLoading(false);
      }),
    ]);
  }, []);

  function loadLookup<T>(key: Lookup, request: () => Promise<T>, assign: (rows: T) => void) {
    if (lookupStatus[key] === 'ready' || loadingLookups.current.has(key)) return;
    loadingLookups.current.add(key);
    setLookupStatus((current) => ({ ...current, [key]: 'loading' }));
    setLookupErrors(current => ({ ...current, [key]: undefined }));
    void request()
      .then((rows) => {
        assign(rows);
        setLookupStatus((current) => ({ ...current, [key]: 'ready' }));
      })
      .catch((requestError: unknown) => {
        console.error(`Student registration ${key} lookup failed:`, requestError);
        setLookupStatus((current) => ({ ...current, [key]: 'failed' }));
        setLookupErrors(current => ({ ...current, [key]: apiErrorMessage(requestError, 'Some form options could not be loaded. Reopen the form to retry.') }));
      })
      .finally(() => loadingLookups.current.delete(key));
  }

  function loadEnquiries() {
    loadLookup('enquiries', async () => (await enquiryApi.getAll()).filter((item) => !item.deletedAt), setEnquiries);
  }

  useEffect(() => {
    void loadData();
    return () => {
      dataRevision.current += 1;
      feeRevision.current += 1;
      window.clearTimeout(feeTimer.current);
    };
  }, [loadData]);

  const registrationsByStudent = useMemo(() => {
    const grouped = new Map<number, Row[]>();
    for (const row of registrationRows) {
      const owner = Number(pick(row, 'studentId', 'student_id', 'student_Id', 'StudentId'));
      if (!Number.isSafeInteger(owner) || owner <= 0) continue;
      const current = grouped.get(owner) ?? [];
      current.push(row);
      grouped.set(owner, current);
    }
    return grouped;
  }, [registrationRows]);

  const visibleStudents = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return students;
    return students.filter((s) => [s.studentId, s.studentName, s.lastName, s.studentCode, s.mobileNumber, s.emailAddress, s.qualification, s.branchName,
      ...(registrationsByStudent.get(s.studentId) ?? []).map(row => pick(row, 'courseName', 'course_name', 'course_Name'))].some((v) => String(v ?? '').toLowerCase().includes(q)));
  }, [students, search, registrationsByStudent]);
  const { pageRows: studentPage, pagination: studentPagination } = useTablePage(visibleStudents, search);

  function resetFees() {
    feeRevision.current += 1;
    window.clearTimeout(feeTimer.current);
    setFeeInfo(null);
    setFeeLoading(false);
  }

  function closeForm() {
    resetFees();
    setModal(null);
  }

  function openForm(kind: 'new' | 'existing', studentId = 0) {
    setError('');
    setSuccess('');
    resetFees();
    setModal(kind);
    loadLookup('courses', courseApi.getAll, setCourses);
    if (kind === 'new') {
      setForm(freshForm());
      setSelectedEnquiryId(0);
      if (!loadingLookups.current.has('enquiries')) {
        setEnquiries([]);
        setLookupStatus((current) => ({ ...current, enquiries: undefined }));
      }
      loadLookup('branches', directoryApi.getBranches, setBranches);
      loadLookup('qualifications', async () => {
        const { data } = await http.get(`${API_ENDPOINTS.studentQualification}/get-all-studnet-qualifications`);
        const rows: Row[] = Array.isArray(data) ? data : data?.data ?? data?.result ?? data?.items ?? data?.$values ?? [];
        return rows.map((row) => ({
          qualificationId: Number(pick(row, 'qualificationId', 'qualification_Id', 'qualification_id', 'QualificationId', 'id') ?? 0),
          qualification: String(pick(row, 'qualification', 'qualificationName', 'qualification_Name', 'qualification_name', 'QualificationName', 'name') ?? ''),
        })).filter((row) => row.qualification);
      }, setQualifications);
    } else {
      setExistingStudentId(studentId);
      setExistingCourseId(0);
      setExistingDiscount(0);
      setExistingPayment({ paymentAmount: 0, paymentDate: today(), paymentMode: 'Cash', paymentDescription: '' });
    }
  }

  function loadFees(courseId: number, discount: number, delay = 0) {
    resetFees();
    if (!courseId) return;
    const revision = feeRevision.current;
    setFeeLoading(true);
    setError('');
    const fetch = async () => {
      try {
        const data = await studentApi.getCourseFees(courseId, discount);
        if (feeRevision.current !== revision) return;
        setFeeInfo({ actualFees: Number(pick(data, 'actualFees', 'actual_Fees') ?? 0), finalFees: Number(pick(data, 'finalFees', 'final_Fees') ?? 0) });
      } catch (requestError) {
        if (feeRevision.current !== revision) return;
        console.error('Course fee lookup failed:', requestError);
        setError(apiErrorMessage(requestError, 'Could not load the selected course fees. Please retry.'));
      } finally {
        if (feeRevision.current === revision) setFeeLoading(false);
      }
    };
    if (delay) feeTimer.current = window.setTimeout(() => void fetch(), delay);
    else void fetch();
  }

  const setField = (key: keyof ReturnType<typeof freshForm>, value: string | number) => setForm((f) => ({ ...f, [key]: value }));
  function prefillFromEnquiry(enquiryId: number) {
    setSelectedEnquiryId(enquiryId);
    const enquiry = enquiries.find((item) => Number(item.enquiryId) === enquiryId);
    if (!enquiry) return;
    const birthDate = String(pick(enquiry as unknown as Row, 'birthDate', 'birth_Date') ?? '');
    setForm((previous) => ({
      ...previous,
      studentName: String(pick(enquiry as unknown as Row, 'candidateName', 'candidate_name', 'studentName', 'name') ?? previous.studentName).trim().split(/\s+/)[0] || previous.studentName,
      lastName: String(pick(enquiry as unknown as Row, 'candidateName', 'candidate_name', 'studentName', 'name') ?? previous.studentName).trim().split(/\s+/).slice(1).join(' ') || previous.lastName,
      gender: String(pick(enquiry as unknown as Row, 'gender') ?? previous.gender),
      emailAddress: String(pick(enquiry as unknown as Row, 'emailAddress', 'email_address') ?? previous.emailAddress),
      mobileNumber: String(pick(enquiry as unknown as Row, 'mobileNumber', 'mobile_number', 'mobile', 'phone') ?? previous.mobileNumber).replace(/\D/g, '').slice(-10) || previous.mobileNumber,
      localAddress: String(pick(enquiry as unknown as Row, 'localAddress', 'local_address') ?? previous.localAddress),
      birthDate: birthDate ? birthDate.slice(0, 10) : previous.birthDate,
      qualification: String(pick(enquiry as unknown as Row, 'qualification', 'qualificationName') ?? previous.qualification),
      branchId: Number(pick(enquiry as unknown as Row, 'branchId', 'branch_id') ?? previous.branchId),
    }));
  }

  async function submitNew(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setError('');
    if (!form.studentName.trim() || !form.lastName.trim() || !form.branchId || !form.courseId || !form.gender || !form.birthDate) { setError('Complete all required student, branch, course, gender and date fields.'); return; }
    const birthError = dateOfBirthError(form.birthDate);
    if (birthError) { setError(birthError); return; }
    if (!/^\d{10}$/.test(form.mobileNumber)) { setError('Mobile number must contain exactly 10 digits.'); return; }
    if (form.whatsappNumber && !/^\d{10}$/.test(form.whatsappNumber)) { setError('WhatsApp number must contain exactly 10 digits.'); return; }
    if (form.parentNumber && !/^\d{10}$/.test(form.parentNumber)) { setError('Parent number must contain exactly 10 digits.'); return; }
    if (form.aadharCardNumber && !/^\d{12}$/.test(form.aadharCardNumber)) { setError('Aadhaar number must contain exactly 12 digits.'); return; }
    if (form.emailAddress && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.emailAddress)) { setError('Enter a valid email address.'); return; }
    if (feeLoading) { setError('Wait until the course fee calculation finishes.'); return; }
    if (form.courseId && !feeInfo) { setError('Course fee details are not available. Please select the course again.'); return; }
    if (feeInfo && (form.discount > feeInfo.actualFees || form.paymentAmount > feeInfo.finalFees)) { setError('Discount or initial payment exceeds the applicable course fee.'); return; }
    const payload: RegistrationRequest = { ...form, registrationDate: iso(form.registrationDate), birthDate: iso(form.birthDate), paymentDate: iso(form.paymentDate), leadId: null };
    setSaving(true);
    try { await studentApi.registerStudent(payload); setSuccess('Student registered successfully.'); setModal(null); await loadData(); }
    catch (err) {
      console.error('Student registration failed:', err);
      setError(apiErrorMessage(err, 'Registration failed. Please verify the details and try again.'));
    }
    finally { setSaving(false); }
  }
  async function submitExisting(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setError('');
    if (!existingStudentId || !existingCourseId || !feeInfo) { setError('Select a student and course, and wait for course fees to load.'); return; }
    if (existingDiscount < 0 || existingDiscount > feeInfo.actualFees || existingPayment.paymentAmount < 0 || existingPayment.paymentAmount > feeInfo.finalFees) { setError('Check the discount and payment amount.'); return; }
    setSaving(true);
    try {
      await studentApi.registerExistingStudentCourse({ studentId: existingStudentId, courseId: existingCourseId, discount: existingDiscount, paymentAmount: existingPayment.paymentAmount, paymentDate: iso(existingPayment.paymentDate), paymentMode: existingPayment.paymentMode, paymentDescription: existingPayment.paymentDescription, leadId: 0 });
      const student = students.find((item) => item.studentId === existingStudentId);
      const course = courses.find((item) => item.courseId === existingCourseId);
      sendAutomaticEmail(
        student?.emailAddress,
        'CIIT new course enrolment',
        `Hello ${student?.studentName ?? 'Student'},\n\nYou have been enrolled in ${course?.courseName ?? 'your selected course'} at CIIT Training Institute.\n\nCIIT Training Institute`,
      );
      setSuccess('Existing student enrolled successfully.'); setModal(null); await loadData();
    } catch (err) { console.error('Existing student registration failed:', err); setError(apiErrorMessage(err, 'Could not register this student for the selected course.')); }
    finally { setSaving(false); }
  }

  return <section className="container-fluid py-2 ciit-data-page ciit-student-registration">
    {modal !== 'new' && <>
    <div className="ciit-page-heading mb-3">
      <div><h1 className="h4 mb-0">Student Registration</h1></div><div className="d-flex flex-wrap gap-2"><button className="btn btn-outline-primary" onClick={() => { setError(''); void loadData(); }} disabled={studentsLoading || saving}><i className="bi bi-arrow-clockwise me-1" />Refresh</button><button className="btn btn-outline-primary" onClick={() => openForm('existing')}><i className="bi bi-person-plus me-1" />Register Existing Student</button><button className="btn btn-primary" onClick={() => openForm('new')}><i className="bi bi-plus-lg me-1" />Register New Student</button></div></div>
    {(error || recordsError) && !modal && <div className="alert alert-warning" role="status">{error || recordsError}</div>}{success && <div className="alert alert-success">{success}</div>}
    <div className="card ciit-data-card">
      <div className="card-header">
        <div>
          <h2 className="h6 mb-1">Student Records</h2>
          <span className="small text-muted">{studentsLoading ? 'Loading students…' : `${visibleStudents.length} of ${students.length} students`}</span>
        </div>
        <div className="ciit-table-search">
          <i className="bi bi-search" aria-hidden="true" />
          <input aria-label="Search student records" className="form-control" value={search}
            onChange={(e) => setSearch(e.target.value)} placeholder="Search student, mobile, email or course..." />
        </div>
      </div>
      {registrationRowsError && <div className="alert alert-warning m-2 py-1" role="status">{registrationRowsError}</div>}
      <div className="table-responsive">
        <table className="table table-hover align-middle ciit-professional-table ciit-student-records-table mb-0">
          <thead>
            <tr>
              <th>#</th><th>Registration Date</th><th>Student Name</th><th>Gender</th>
              <th>Birth Date</th><th>Mobile Number</th><th>Branch</th><th>Course</th><th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {studentsLoading ? <tr><td colSpan={9} className="ciit-table-state">Loading students...</td></tr> : studentPage.length ? studentPage.map((s, i) => {
              const detailPath = `/main/student-registration/${s.studentId}`;
              const enrolled = registrationsByStudent.get(s.studentId) ?? [];
              const dates = enrolled.map(row => String(pick(row, 'registrationDate', 'registration_date', 'registration_Date') ?? '').slice(0, 10))
                .filter(value => /^\d{4}-\d{2}-\d{2}$/.test(value)).sort();
              const registrationDate = dates[dates.length - 1] ?? pick(s, 'registrationDate', 'registration_date', 'registration_Date');
              const courseNames = [...new Set(enrolled.map(row => String(pick(row, 'courseName', 'course_name', 'course_Name') ?? '')).filter(Boolean))];
              const birthDate = String(pick(s, 'birthDate', 'birth_date', 'birth_Date', 'dateOfBirth') ?? '').slice(0, 10);
              return (
                <tr key={s.studentId} className="ciit-student-record-row" onClick={(event) => {
                  if (!(event.target as Element).closest('a, button, input, select, textarea')) navigate(detailPath);
                }}>
                  <td>{studentPagination.firstRow + i}</td>
                  <td>{registrationRowsLoading ? '…' : show(String(registrationDate ?? '').slice(0, 10))}</td>
                  <td><Link className="ciit-student-record-link" to={detailPath}>{s.studentName} {s.lastName}</Link></td>
                  <td>{show(pick(s, 'gender', 'Gender'))}</td>
                  <td>{show(birthDate)}</td>
                  <td>{show(s.mobileNumber)}</td>
                  <td>{show(s.branchName)}</td>
                  <td>{registrationRowsLoading ? '…' : courseNames.length ? courseNames.join(', ') : '—'}</td>
                  <td><div className="ciit-student-list-actions">
                    <Link className="btn btn-sm btn-outline-primary" to={detailPath}>View</Link>
                    <Link className="btn btn-sm btn-outline-secondary" to={detailPath + '?changeCourse=1'}>Change Course</Link>
                  </div></td>
                </tr>
              );
            }) : <tr><td colSpan={9} className="ciit-table-state">No student records found.</td></tr>}
          </tbody>
        </table>
      </div>
      {!studentsLoading && <TablePagination {...studentPagination} label="students" />}
    </div>

    </>}

    {modal === 'new' && <div className="ciit-registration-form-page">
      <div className="ciit-page-heading mb-2">
        <div><h1 className="h4 mb-0">Register New Student</h1></div><button type="button" className="btn btn-outline-secondary" disabled={saving} onClick={closeForm}>Back to Student Registration</button></div><div className="card ciit-data-card"><div className="card-body">
      {(lookupStatus.branches === 'loading' || lookupStatus.courses === 'loading') && <div className="alert alert-info py-2" role="status">Loading branches and courses...</div>}
      {(lookupStatus.branches === 'failed' || lookupStatus.courses === 'failed' || lookupStatus.qualifications === 'failed') && <AutoDismissAlert className="alert alert-warning py-2" role="status" message={[...new Set([lookupErrors.branches, lookupErrors.courses, lookupErrors.qualifications].filter(Boolean))].join(' ') || 'Some form options could not be loaded. Reopen the form to retry.'} />}
      <form onSubmit={submitNew}>
        <div className="ciit-registration-columns">
            <div className="ciit-form-section ciit-registration-personal"><h3>Personal & Address Details</h3><div className="row g-2">
              <div className="col-12"><label className="form-label">Search Enquiry Student</label>{lookupStatus.enquiries === 'ready' ? <select className="form-select" value={selectedEnquiryId} onChange={(e) => prefillFromEnquiry(Number(e.target.value))}><option value={0}>{enquiries.length ? 'Select enquiry to auto-fill details (optional)' : 'No enquiries available'}</option>{enquiries.map((item) => <option key={item.enquiryId} value={item.enquiryId}>{item.candidateName} · {item.mobileNumber}</option>)}</select> : <div><button type="button" className="btn btn-outline-secondary btn-sm" onClick={loadEnquiries} disabled={lookupStatus.enquiries === 'loading'}>{lookupStatus.enquiries === 'loading' ? 'Loading enquiries...' : 'Load enquiry options'}</button>{lookupStatus.enquiries === 'failed' && <span className="text-muted small ms-2" role="status">Enquiries are unavailable. You can still enter details manually.</span>}</div>}<small className="ciit-registration-enquiry-hint text-muted">Optional: select an enquiry to auto-fill editable details.</small></div>
              <div className="col-md-6"><label className="form-label">First Name *</label><input className="form-control" required value={form.studentName} onChange={(e) => setField('studentName', e.target.value)} /></div>
              <div className="col-md-6"><label className="form-label">Last Name *</label><input className="form-control" required value={form.lastName} onChange={(e) => setField('lastName', e.target.value)} /></div>
              <div className="col-md-4"><label className="form-label">Gender *</label><select className="form-select" required value={form.gender} onChange={(e) => setField('gender', e.target.value)}><option value="">Select</option><option>Male</option><option>Female</option><option>Other</option></select></div>
              <div className="col-md-4">
                <label className="form-label" htmlFor="student-birth-date">Date of Birth *</label>
                <input id="student-birth-date" type="date" required className="form-control"
                  min={MIN_BIRTH_DATE} max={localToday()} value={form.birthDate}
                  onChange={(e) => setField('birthDate', e.target.value)}
                  aria-invalid={Boolean(form.birthDate && dateOfBirthError(form.birthDate))}
                  aria-describedby={form.birthDate && dateOfBirthError(form.birthDate) ? 'student-birth-date-error' : undefined} />
                {form.birthDate && dateOfBirthError(form.birthDate) && (
                  <small id="student-birth-date-error" className="text-danger" role="alert">{dateOfBirthError(form.birthDate)}</small>
                )}
              </div>
              <div className="col-md-4"><label className="form-label">Mobile *</label><input required maxLength={10} inputMode="numeric" className="form-control" value={form.mobileNumber} onChange={(e) => setField('mobileNumber', e.target.value.replace(/\D/g, '').slice(0, 10))} /></div>
              <div className="col-md-6"><label className="form-label">Email</label><input type="email" className="form-control" value={form.emailAddress} onChange={(e) => setField('emailAddress', e.target.value)} /></div>
              <div className="col-md-6"><label className="form-label">WhatsApp</label><input maxLength={10} className="form-control" value={form.whatsappNumber} onChange={(e) => setField('whatsappNumber', e.target.value.replace(/\D/g, '').slice(0, 10))} /></div>
              <div className="col-md-6"><label className="form-label">Parent Name</label><input className="form-control" value={form.parentName} onChange={(e) => setField('parentName', e.target.value)} /></div>
              <div className="col-md-6"><label className="form-label">Parent Mobile</label><input maxLength={10} className="form-control" value={form.parentNumber} onChange={(e) => setField('parentNumber', e.target.value.replace(/\D/g, '').slice(0, 10))} /></div>
              <div className="col-md-6"><label className="form-label">Aadhaar Number</label><input maxLength={12} className="form-control" value={form.aadharCardNumber} onChange={(e) => setField('aadharCardNumber', e.target.value.replace(/\D/g, '').slice(0, 12))} /></div>
              <div className="col-md-6"><label className="form-label">Qualification</label><select className="form-select" value={form.qualification} onChange={(e) => setField('qualification', e.target.value)}><option value="">Select</option>{qualifications.map((q) => <option key={q.qualificationId || q.qualification}>{q.qualification}</option>)}</select></div>
              <div className="col-md-6"><label className="form-label">Local Address</label><textarea className="form-control" rows={2} value={form.localAddress} onChange={(e) => setField('localAddress', e.target.value)} /></div>
              <div className="col-md-6"><label className="form-label">Permanent Address</label><textarea className="form-control" rows={2} value={form.permanentAddress} onChange={(e) => setField('permanentAddress', e.target.value)} /></div>
            </div></div>
          <div className="ciit-registration-right">
            <div className="ciit-form-section ciit-registration-course"><h3>Course & Fee Details</h3><div className="row g-2">
              <div className="col-md-6"><label className="form-label">Branch *</label><select className="form-select" required value={form.branchId} onChange={(e) => setField('branchId', Number(e.target.value))}><option value={0}>Select branch</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
              <div className="col-md-6"><label className="form-label">Course *</label><select className="form-select" required value={form.courseId} onChange={(e) => { const id = Number(e.target.value); setField('courseId', id); loadFees(id, form.discount); }}><option value={0}>Select course</option>{courses.map((c) => <option key={c.courseId} value={c.courseId}>{c.courseName}</option>)}</select></div>
              <div className="col-md-4"><label className="form-label">Registration Date *</label><input type="date" required className="form-control" value={form.registrationDate} onChange={(e) => setField('registrationDate', e.target.value)} /></div>
              <div className="col-md-4"><label className="form-label">Discount</label><input type="number" min="0" className="form-control" value={form.discount || ''} onChange={(e) => { const d = Number(e.target.value); setField('discount', d); if (form.courseId) loadFees(form.courseId, d, 250); }} /></div>
              <div className="col-md-4"><label className="form-label">Initial Payment</label><input type="number" min="0" className="form-control" value={form.paymentAmount || ''} onChange={(e) => setField('paymentAmount', Number(e.target.value))} /></div>
              {feeLoading && <div className="col-12 small text-muted">Calculating course fees...</div>}{feeInfo && <div className="col-12"><div className="ciit-fee-summary"><span>Course Fee <strong>{money(feeInfo.actualFees)}</strong></span><span>Final Fee <strong>{money(feeInfo.finalFees)}</strong></span></div></div>}
              <div className="col-md-4"><label className="form-label">Payment Date</label><input type="date" required className="form-control" value={form.paymentDate} onChange={(e) => setField('paymentDate', e.target.value)} /></div>
              <div className="col-md-4"><label className="form-label">Payment Mode</label><select className="form-select" value={form.paymentMode} onChange={(e) => setField('paymentMode', e.target.value)}><option>Cash</option><option>UPI</option><option>Online</option><option>Card</option><option>Bank Transfer</option><option>Cheque</option></select></div>
              <div className="col-md-4"><label className="form-label">Payment Description</label><input className="form-control" value={form.paymentDescription} onChange={(e) => setField('paymentDescription', e.target.value)} /></div>
            </div></div>
            <div className="ciit-form-section ciit-registration-academic"><h3>Academic Details</h3><div className="row g-2"><div className="col-md-6"><label className="form-label">University / Board</label><input className="form-control" value={form.university} onChange={(e) => setField('university', e.target.value)} /></div>
              <div className="col-md-3"><label className="form-label">Passing Year</label><input type="number" min="0" className="form-control" value={form.passingYear || ''} onChange={(e) => setField('passingYear', Number(e.target.value))} /></div>
              <div className="col-md-3"><label className="form-label">Medium</label><input className="form-control" value={form.medium} onChange={(e) => setField('medium', e.target.value)} /></div>
              <div className="col-md-3"><label className="form-label">Percentage</label><input type="number" min="0" max="100" className="form-control" value={form.percentage || ''} onChange={(e) => setField('percentage', Number(e.target.value))} /></div>
              <div className="col-md-3"><label className="form-label">Status</label><select className="form-select" value={form.currentStatus} onChange={(e) => setField('currentStatus', e.target.value)}><option>Active</option><option>Inactive</option></select></div>
            </div></div>
          </div>
        </div>
        {error && <div className="alert alert-danger mt-3">{error}</div>}<div className="ciit-registration-actions d-flex justify-content-end gap-2 mt-2"><button type="button" className="btn btn-light" disabled={saving} onClick={closeForm}>Cancel</button><button type="submit" className="btn btn-primary" disabled={saving || lookupStatus.branches === 'loading' || lookupStatus.courses === 'loading' || feeLoading}>{saving ? 'Registering...' : 'Register Student'}</button></div>
      </form>
    </div></div></div>}

    {modal === 'existing' && <Modal title="Register Existing Student" subtitle="Enroll an existing student in another course." onClose={() => !saving && closeForm()} large={false}>
      {lookupStatus.courses === 'loading' && <div className="alert alert-info py-2" role="status">Loading course list...</div>}
      {lookupStatus.courses === 'failed' && <AutoDismissAlert className="alert alert-warning py-2" role="status" message={lookupErrors.courses || 'The course list could not be loaded. Reopen the form to retry.'} />}
      <form onSubmit={submitExisting}><div className="row g-3">
        <div className="col-12"><label className="form-label">Student *</label><select required className="form-select" value={existingStudentId} onChange={(e) => setExistingStudentId(Number(e.target.value))}><option value={0}>Choose student</option>{students.map((s) => <option key={s.studentId} value={s.studentId}>{s.studentName} {s.lastName} · {s.mobileNumber}</option>)}</select></div>
        <div className="col-md-7"><label className="form-label">Course *</label><select required className="form-select" value={existingCourseId} onChange={(e) => { const id = Number(e.target.value); setExistingCourseId(id); loadFees(id, existingDiscount); }}><option value={0}>Select course</option>{courses.map((c) => <option key={c.courseId} value={c.courseId}>{c.courseName}</option>)}</select></div>
        <div className="col-md-5"><label className="form-label">Discount</label><input type="number" min="0" className="form-control" value={existingDiscount || ''} onChange={(e) => { const d = Number(e.target.value); setExistingDiscount(d); if (existingCourseId) loadFees(existingCourseId, d, 250); }} /></div>
        {feeInfo && <div className="col-12"><div className="ciit-fee-summary"><span>Course Fee <strong>{money(feeInfo.actualFees)}</strong></span><span>Final Fee <strong>{money(feeInfo.finalFees)}</strong></span></div></div>}{feeLoading && <div className="col-12 small text-muted">Loading fees...</div>}
        <div className="col-md-6"><label className="form-label">Payment Amount</label><input type="number" min="0" className="form-control" value={existingPayment.paymentAmount || ''} onChange={(e) => setExistingPayment((p) => ({ ...p, paymentAmount: Number(e.target.value) }))} /></div>
        <div className="col-md-6"><label className="form-label">Payment Date *</label><input type="date" required className="form-control" value={existingPayment.paymentDate} onChange={(e) => setExistingPayment((p) => ({ ...p, paymentDate: e.target.value }))} /></div>
        <div className="col-md-6"><label className="form-label">Payment Mode *</label><select required className="form-select" value={existingPayment.paymentMode} onChange={(e) => setExistingPayment((p) => ({ ...p, paymentMode: e.target.value }))}><option>Cash</option><option>UPI</option><option>Online</option><option>Card</option><option>Bank Transfer</option><option>Cheque</option></select></div>
        <div className="col-12"><label className="form-label">Description</label><input className="form-control" value={existingPayment.paymentDescription} onChange={(e) => setExistingPayment((p) => ({ ...p, paymentDescription: e.target.value }))} /></div>
      </div>{error && <div className="alert alert-danger mt-3">{error}</div>}<div className="d-flex justify-content-end gap-2 mt-4"><button type="button" className="btn btn-light" disabled={saving} onClick={closeForm}>Cancel</button><button type="submit" className="btn btn-primary" disabled={saving || studentsLoading || lookupStatus.courses === 'loading' || feeLoading}>{saving ? 'Registering...' : 'Register Existing Student'}</button></div></form>
    </Modal>}
  </section>;
}
