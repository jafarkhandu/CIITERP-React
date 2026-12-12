import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { courseApi, type TrainingCourseRecord } from '@/api/courseApi';
import { studentApi } from '@/api/studentApi';
import { batchApi, batchStudentApi } from '@/api/batchApi';
import { apiErrorMessage } from '@/core/http/errors';
import './StudentRegistration.css';

type Row = Record<string, unknown>;
type Field = [string, unknown];
type Source<T> = { data: T; error: string };
type StudentData = {
  profile: Source<Row | null>;
  academic: Source<Row | null>;
  registrations: Source<Row[]>;
  payments: Source<Row[]>;
  batches: Source<Row[]>;
  assignments: Source<Row[]>;
  courses: Source<TrainingCourseRecord[]>;
};

const pick = (row: Row | null, ...keys: string[]): unknown =>
  keys.map(key => row?.[key]).find(value => value !== undefined && value !== null && value !== '');
const id = (row: Row | null, ...keys: string[]): number => Number(pick(row, ...keys) ?? 0);
const studentIdOf = (row: Row | null) => id(row, 'studentId', 'student_Id', 'student_id', 'StudentId');
const registrationIdOf = (row: Row | null) => id(row, 'registrationId', 'registration_Id', 'registration_id', 'RegistrationId');
const batchIdOf = (row: Row | null) => id(row, 'batchId', 'batch_Id', 'batch_id', 'BatchId');
const asRow = (value: unknown): Row | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Row : null;
const show = (value: unknown): string =>
  typeof value === 'number' || typeof value === 'string' ? String(value) || '—' : '—';
const date = (value: unknown): string => {
  const text = show(value);
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : text;
};
const currency = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
const money = (value: unknown): string =>
  value === undefined || value === null || value === '' || !Number.isFinite(Number(value))
    ? '—' : currency.format(Number(value));

function verifiedStudent(response: unknown, studentId: number): Row {
  const root = asRow(response);
  const record = asRow(pick(root, 'data', 'result', 'student', 'studentDetails')) ?? root;
  if (!record || studentIdOf(record) !== studentId) {
    throw new Error('Student details could not be verified.');
  }
  return record;
}

function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.map(asRow).filter((row): row is Row => row !== null) : [];
}

// Use saved amounts only. Receipt order is based on the recorded payment ID,
// not a user-editable payment date. Never infer an initial amount from a total.
function coursePaymentFields(registration: Row, payments: Row[], paymentError: string): Field[] {
  const registrationId = registrationIdOf(registration);
  const matched = registrationId > 0
    ? payments.filter(row => registrationIdOf(row) === registrationId)
    : [];
  const amountOf = (row: Row) => pick(row, 'paymentAmount', 'payment_Amount', 'payment_amount', 'PaymentAmount');
  const valid = matched.filter(row => {
    const amount = amountOf(row);
    return amount !== undefined && Number.isFinite(Number(amount));
  });
  const explicitInitial = pick(registration, 'initialPaymentAmount', 'initial_payment_amount', 'initial_Payment_Amount', 'InitialPaymentAmount');
  const ordered = [...valid].filter(row => id(row, 'paymentId', 'payment_Id', 'payment_id', 'PaymentId') > 0)
    .sort((a, b) => id(a, 'paymentId', 'payment_Id', 'payment_id', 'PaymentId') -
      id(b, 'paymentId', 'payment_Id', 'payment_id', 'PaymentId'));
  const recorded = pick(registration, 'registrationPaymentAmount', 'paymentAmount', 'payment_Amount', 'payment_amount', 'PaymentAmount');
  const fields: Field[] = [['Initial Payment', money(explicitInitial)]];
  if (explicitInitial === undefined) {
    if (ordered.length && !paymentError) {
      fields[0] = ['First Recorded Payment', money(amountOf(ordered[0]))];
    } else if (recorded !== undefined && !Array.isArray(registration.payments ?? registration.Payments)) {
      fields[0] = ['Recorded Registration Payment', money(recorded)];
    } else if (registration.registrationPaymentAmount !== undefined) {
      fields[0] = ['Recorded Registration Payment', money(registration.registrationPaymentAmount)];
    }
  }
  fields.push(['Total Paid', !paymentError && valid.length === matched.length && matched.length
    ? money(valid.reduce((sum, row) => sum + Number(amountOf(row)), 0))
    : money(pick(registration, 'totalPaid', 'total_Paid', 'total_paid'))]);
  return fields;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card ciit-data-card ciit-registration-detail-section">
      <div className="card-header"><h2 className="mb-0">{title}</h2></div>
      <div className="card-body">{children}</div>
    </section>
  );
}

function Fields({ fields }: { fields: Field[] }) {
  return (
    <dl className="ciit-registration-detail-fields">
      {fields.map(([label, value]) => (
        <div key={label}><dt>{label}</dt><dd>{show(value)}</dd></div>
      ))}
    </dl>
  );
}

function Notice({ message }: { message: string }) {
  return message ? <p className="alert alert-warning py-2 mb-2" role="status">{message}</p> : null;
}

type CourseSection = 'Details' | 'Payment' | 'Batch' | 'Exams';
const courseSections: CourseSection[] = ['Details', 'Payment', 'Batch', 'Exams'];
const courseName = (row: Row) => show(pick(row, 'courseName', 'course_Name', 'course_name'));
const courseIdOf = (row: Row) => id(row, 'courseId', 'course_Id', 'course_id', 'CourseId');

function feeAmount(value: unknown): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  if (typeof value === 'string' && !value.trim()) return undefined;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? amount : undefined;
}

function courseFeeFields(registration: Row, courses: TrainingCourseRecord[]): Field[] {
  const saved = feeAmount(pick(registration, 'actualFees', 'actual_Fees', 'actual_fees', 'feesAmount', 'fees_Amount', 'fees_amount', 'courseFees', 'course_Fees'));
  const courseId = courseIdOf(registration);
  const normalize = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
  const matches = courses.filter(course => courseId > 0
    ? course.courseId === courseId
    : normalize(course.courseName) === normalize(courseName(registration)));
  const catalog = matches.length === 1 ? feeAmount(matches[0].feesAmount) : undefined;
  const discount = feeAmount(pick(registration, 'discount', 'Discount'));
  const final = feeAmount(pick(registration, 'finalFees', 'final_Fees', 'final_fees'));
  const fields: Field[] = [
    [saved === undefined ? 'Course Fee (current)' : 'Course Fee', money(saved ?? catalog)],
    ['Discount', money(discount)],
    ['Final Fee', money(final ?? (saved !== undefined && discount !== undefined && discount <= saved
      ? Math.round((saved - discount) * 100) / 100 : undefined))],
  ];
  return fields;
}

function ChangeCoursePanel({ registrations, onClose }: { registrations: Row[]; onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [target, setTarget] = useState('');
  const [options, setOptions] = useState<TrainingCourseRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void courseApi.getAll(true).then(items => {
      if (active) setOptions(items.filter(item => !item.deletedAt));
    }).catch((cause: unknown) => {
      if (active) setError(apiErrorMessage(cause, 'Courses could not be loaded.'));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);

  const selected = registrations.find(row => String(registrationIdOf(row)) === current);
  const enrolledIds = new Set(registrations.map(courseIdOf));
  const targets = options.filter(item => !enrolledIds.has(item.courseId));
  return (
    <Section title="Change Course">
      <Notice message={error} />
      <div className="row g-2 align-items-end">
        <div className="col-md-6">
          <label className="form-label" htmlFor="current-enrollment">Current course</label>
          <select id="current-enrollment" className="form-select" value={current} onChange={event => {
            setCurrent(event.target.value);
            setTarget('');
          }}>
            <option value="">Select current course</option>
            {registrations.filter(row => registrationIdOf(row) > 0).map(row => (
              <option key={registrationIdOf(row)} value={registrationIdOf(row)}>
                {courseName(row)}{pick(row, 'registrationDate', 'registration_date', 'registration_Date') ? ' · ' + date(pick(row, 'registrationDate', 'registration_date', 'registration_Date')) : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="col-md-6">
          <label className="form-label" htmlFor="replacement-course">New course</label>
          <select id="replacement-course" className="form-select" value={target} disabled={!selected || loading || !!error} onChange={event => setTarget(event.target.value)}>
            <option value="">{loading ? 'Loading courses…' : 'Select new course'}</option>
            {targets.map(item => <option key={item.courseId} value={item.courseId}>{item.courseName}</option>)}
          </select>
        </div>
      </div>
      <p className="alert alert-warning mt-2 mb-2 py-1" role="status">Course replacement is not available until backend support is confirmed. Existing enrollments and payments will not be changed.</p>
      <div className="d-flex justify-content-end gap-2">
        <button type="button" className="btn btn-outline-secondary" onClick={onClose}>Close</button>
        <button type="button" className="btn btn-primary" disabled>Change Course</button>
      </div>
    </Section>
  );
}

function Details({ studentId }: { studentId: number }) {
  const [data, setData] = useState<StudentData | null>(null);
  const [revision, setRevision] = useState(0);
  const [selectedCourse, setSelectedCourse] = useState<number | null>(null);
  const [section, setSection] = useState<CourseSection>('Details');
  const [params, setParams] = useSearchParams();

  useEffect(() => {
    let active = true;
    setData(null);
    async function source<T>(load: () => Promise<T>, fallback: T, label: string): Promise<Source<T>> {
      try {
        return { data: await load(), error: '' };
      } catch (error) {
        return { data: fallback, error: apiErrorMessage(error, `Unable to load ${label}.`) };
      }
    }

    // The existing staff APIs are used only on this protected details page.
    // Filter every registration, payment and assignment before rendering.
    void Promise.all([
      source<Row | null>(async () => verifiedStudent(await studentApi.getStudentDetailsById(studentId), studentId), null, 'personal details'),
      source<Row | null>(async () => verifiedStudent(await studentApi.getRegistrationById(studentId), studentId), null, 'academic details'),
      source(async () => (await studentApi.getRegistrations()).filter(row => studentIdOf(row) === studentId), [] as Row[], 'course registrations'),
      source<Row[]>(() => studentApi.getPayments(), [], 'payments'),
      source(() => batchApi.getAll(), [] as Row[], 'batches'),
      source(() => batchStudentApi.getAll(), [] as Row[], 'batch assignments'),
      source(() => courseApi.getAll(true), [] as TrainingCourseRecord[], 'course fees'),
    ]).then(([profile, academic, registrations, payments, batches, assignments, courses]) => {
      if (active) setData({ profile, academic, registrations, payments, batches, assignments, courses });
    });
    return () => { active = false; };
  }, [studentId, revision]);

  const profile = data?.profile.data;
  const academic = data?.academic.data;
  const field = (...keys: string[]) => pick(profile ?? null, ...keys) ?? pick(academic ?? null, ...keys);
  const name = [field('studentName', 'student_Name', 'student_name', 'StudentName', 'name'),
    field('lastName', 'last_Name', 'last_name', 'LastName')].filter(Boolean).join(' ');
  const registrations = data?.registrations.data ?? [];
  const registrationIds = new Set(registrations.map(registrationIdOf).filter(value => Number.isSafeInteger(value) && value > 0));
  const payments = (data?.payments.data ?? []).filter(row => {
    const owner = studentIdOf(row);
    const registration = registrationIdOf(row);
    return (!owner || owner === studentId) &&
      (registrationIds.has(registration) || (!registration && owner === studentId));
  });
  const selected = registrations.find(row => registrationIdOf(row) === selectedCourse && registrationIdOf(row) > 0);
  const coursePayments = selected ? payments.filter(row => registrationIdOf(row) === registrationIdOf(selected)) : [];
  const assignmentIds = new Set((data?.assignments.data ?? []).filter(row => {
    const owner = studentIdOf(row);
    return !!selected && (!owner || owner === studentId) &&
      registrationIdOf(row) === registrationIdOf(selected) &&
      !pick(row, 'isDeleted', 'is_deleted', 'deletedAt', 'deleted_at') &&
      pick(row, 'isActive', 'is_active') !== false;
  }).map(batchIdOf).filter(value => value > 0));
  const batches = (data?.batches.data ?? []).filter(row => assignmentIds.has(batchIdOf(row)));
  const qualifications = rows(pick(academic ?? null, 'qualifications', 'Qualifications'));
  const registrationError = data?.registrations.error ?? '';
  const paymentError = data?.payments.error || registrationError;
  const batchError = data?.batches.error || data?.assignments.error || registrationError;

  return (
    <section className="container-fluid py-2 ciit-data-page ciit-student-registration ciit-student-detail-page">
      <div className="ciit-page-heading ciit-student-detail-heading mb-3">
        <div>
          <Link className="ciit-student-record-link" to="/main/student-registration"><i className="bi bi-arrow-left me-1" aria-hidden="true" />Back to Student Records</Link>
          <div className="ciit-student-identity mt-2">
            <span className="ciit-student-avatar" aria-hidden="true"><i className="bi bi-person-fill" /></span>
            <div><h1 className="mb-0">{name || 'Student Details'}</h1>
          <span className="text-muted">Student ID: {studentId}</span></div>
          </div>
        </div>
        <button type="button" className="btn btn-outline-primary" disabled={!data} onClick={() => setRevision(value => value + 1)}>
          <i className="bi bi-arrow-clockwise me-1" aria-hidden="true" />Refresh
        </button>
      </div>
      {!data ? <div className="card ciit-data-card card-body" role="status">Loading student details…</div> : (
        <div className="ciit-student-course-layout">
          <Section title="Student Profile">
            <Notice message={data.profile.error || data.academic.error} />
            <Fields fields={[
              ['Name', name], ['Student Code', field('studentCode', 'student_Code', 'student_code')],
              ['Gender', field('gender', 'Gender')], ['Date of Birth', date(field('birthDate', 'birth_Date', 'birth_date'))],
              ['Mobile', field('mobileNumber', 'mobile_Number', 'mobile_number')], ['Email', field('emailAddress', 'email_Address', 'email_address')],
              ['WhatsApp', field('whatsappNumber', 'whatsapp_Number', 'whatsapp_number')], ['Branch', field('branchName', 'branch_Name', 'branch_name')],
              ['Parent Name', field('parentName', 'parent_Name', 'parent_name')], ['Parent Mobile', field('parentNumber', 'parent_Number', 'parent_number')],
              ['Local Address', field('localAddress', 'local_Address', 'local_address')], ['Permanent Address', field('permanentAddress', 'permanent_Address', 'permanent_address')],
            ]} />
            <h3 className="mt-2 mb-2">Academic Details</h3>
            {qualifications.length ? qualifications.map((row, index) => (
              <Fields key={index} fields={[
                ['Qualification', pick(row, 'qualification', 'qualificationName', 'qualification_Name')],
                ['University / Board', pick(row, 'university', 'University')],
                ['Passing Year', pick(row, 'passingYear', 'passing_Year', 'passing_year')],
                ['Medium', pick(row, 'medium', 'Medium')], ['Percentage', pick(row, 'percentage', 'Percentage')],
              ]} />
            )) : <Fields fields={[
              ['Qualification', field('qualification', 'qualificationName', 'qualification_Name')],
              ['University / Board', field('university', 'University')],
              ['Passing Year', field('passingYear', 'passing_Year', 'passing_year')],
              ['Medium', field('medium', 'Medium')], ['Percentage', field('percentage', 'Percentage')],
            ]} />}
          </Section>
          {params.get('changeCourse') === '1' && (
            <ChangeCoursePanel registrations={registrations} onClose={() => setParams(previous => {
              const next = new URLSearchParams(previous);
              next.delete('changeCourse');
              return next;
            }, { replace: true })} />
          )}

          <Section title="Courses">
            <Notice message={registrationError} />
            {registrations.length ? (
              <div className="ciit-course-card-grid">
                {registrations.map((row, index) => {
                  const registration = registrationIdOf(row);
                  const active = registration > 0 && selectedCourse === registration;
                  return (
                    <button key={registration || index} type="button"
                      className={'ciit-course-card' + (active ? ' is-selected' : '')}
                      disabled={registration <= 0}
                      aria-expanded={active}
                      onClick={() => {
                        setSelectedCourse(active ? null : registration);
                        setSection('Details');
                      }}>
                      <span className="ciit-course-card-top"><i className="bi bi-book" aria-hidden="true" /><span className="ciit-course-status">{show(pick(row, 'currentStatus', 'current_Status', 'status'))}</span></span>
                      <strong>{courseName(row)}</strong>
                      <span>{date(pick(row, 'registrationDate', 'registration_Date', 'registration_date'))}</span>
                      <span className="ciit-course-card-view">{active ? 'Hide details' : 'View course'} <i className={'bi ' + (active ? 'bi-chevron-up' : 'bi-arrow-right')} aria-hidden="true" /></span>
                    </button>
                  );
                })}
              </div>
            ) : !registrationError && <p className="text-muted mb-0">No course registrations found.</p>}
          </Section>

          {selected && (
            <Section title={courseName(selected)}>
              <div className="ciit-course-section-tabs" role="group" aria-label="Course information">
                {courseSections.map(item => (
                  <button key={item} type="button" aria-pressed={section === item}
                    className={'btn btn-sm ' + (section === item ? 'btn-primary' : 'btn-outline-primary')}
                    onClick={() => setSection(item)}>{item}</button>
                ))}
              </div>
              {section === 'Details' && (<>
                <Notice message={data.courses.error} />
                <Fields fields={[
                  ['Course', courseName(selected)],
                  ['Registration Date', date(pick(selected, 'registrationDate', 'registration_Date', 'registration_date'))],
                  ['Status', pick(selected, 'currentStatus', 'current_Status', 'status')],
                  ...courseFeeFields(selected, data.courses.data),
                  ...coursePaymentFields(selected, coursePayments, paymentError),
                  ['Remaining Balance', money(pick(selected, 'remainingBalance', 'remaining_Balance'))],
                ]} />
              </>)}
              {section === 'Payment' && <>
                <Notice message={paymentError} />
                <Fields fields={coursePaymentFields(selected, coursePayments, paymentError)} />
                {coursePayments.length ? (
                  <div className="table-responsive mt-2">
                    <table className="table table-sm align-middle ciit-professional-table mb-0">
                      <thead><tr><th>Date</th><th>Amount</th><th>Mode</th><th>Description</th></tr></thead>
                      <tbody>{coursePayments.map((row, index) => (
                        <tr key={id(row, 'paymentId', 'payment_id', 'payment_Id') || index}>
                          <td>{date(pick(row, 'paymentDate', 'payment_Date', 'payment_date'))}</td>
                          <td>{money(pick(row, 'paymentAmount', 'payment_Amount', 'payment_amount'))}</td>
                          <td>{show(pick(row, 'paymentMode', 'payment_Mode', 'payment_mode'))}</td>
                          <td>{show(pick(row, 'paymentDescription', 'payment_Description', 'payment_description'))}</td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                ) : !paymentError && <p className="text-muted mt-2 mb-0">No payments found for this course.</p>}
              </>}
              {section === 'Batch' && <>
                <Notice message={batchError || (assignmentIds.size > batches.length ? 'Some assigned batch details are unavailable.' : '')} />
                {batches.length ? <div className="ciit-registration-detail-list">{batches.map(row => (
                  <article className="ciit-registration-detail-record" key={batchIdOf(row)}>
                    <h3>{show(pick(row, 'batchName', 'batch_Name', 'batch_name'))}</h3>
                    <Fields fields={[
                      ['Topic', pick(row, 'topicName', 'topic_name')],
                      ['Trainer', pick(row, 'trainerName', 'trainer_name')],
                      ['Time', pick(row, 'batchTime', 'batch_time')],
                      ['Start Date', date(pick(row, 'startDate', 'start_date'))],
                      ['End Date', date(pick(row, 'endDate', 'end_date'))],
                    ]} />
                  </article>
                ))}</div> : !batchError && !assignmentIds.size && <p className="text-muted mb-0">No assigned batches for this course.</p>}
              </>}
              {section === 'Exams' && (
                <p className="text-muted mb-0">Exam records are not available from the current APIs.</p>
              )}
            </Section>
          )}

        </div>
      )}
    </section>
  );
}

export default function StudentRegistrationDetails() {
  const { studentId: value } = useParams<{ studentId: string }>();
  const studentId = Number(value);
  if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(studentId) || studentId <= 0) {
    return <section className="ciit-student-registration"><p role="alert">Invalid student ID.</p><Link to="/main/student-registration">Back to Student Records</Link></section>;
  }
  return <Details key={studentId} studentId={studentId} />;
}
