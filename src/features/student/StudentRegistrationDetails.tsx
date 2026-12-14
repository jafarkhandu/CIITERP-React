import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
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
  const savedTotal = paymentSummaryAmount(registration, payments, 'totalPaid', 'total_Paid', 'total_paid', 'TotalPaid');
  fields.push(['Total Paid', money(savedTotal ?? (
    !paymentError && valid.length === matched.length && matched.length
      ? valid.reduce((sum, row) => sum + Number(amountOf(row)), 0)
      : pick(registration, 'totalPaid', 'total_Paid', 'total_paid')
  ))]);
  return fields;
}

function Section({ title, children, expanded, onToggle }: {
  title: string;
  children: ReactNode;
  expanded?: boolean;
  onToggle?: () => void;
}) {
  return (
    <section className="ciit-student-form-section">
      <div className="ciit-student-form-heading">
        <h2 className="mb-0">
          {onToggle ? (
            <button type="button" className="ciit-student-section-toggle"
              aria-expanded={expanded} onClick={onToggle}>
              <i className={'bi ' + (expanded ? 'bi-chevron-down' : 'bi-chevron-right')} aria-hidden="true" />
              {title}
            </button>
          ) : title}
        </h2>
      </div>
      {expanded !== false && <div className="ciit-student-form-body">{children}</div>}
    </section>
  );
}

function DetailFieldsTable({ fields, label, singleColumn = false }: { fields: Field[]; label: string; singleColumn?: boolean }) {
  const columns = singleColumn ? 1 : 2;
  const pairs = fields.filter((_, index) => index % columns === 0)
    .map((_, index) => fields.slice(index * columns, index * columns + columns));

  return (
    <div className="ciit-student-profile-table-wrap">
      <table className={'ciit-student-profile-table' + (singleColumn ? ' ciit-detail-single-column' : '')} aria-label={label}>
        <colgroup>
          <col className="ciit-profile-label-col" />
          <col className="ciit-profile-value-col" />
          {!singleColumn && <><col className="ciit-profile-label-col" /><col className="ciit-profile-value-col" /></>}
        </colgroup>
        <tbody>
          {pairs.map(items => (
            <tr key={items[0][0]}>
              {items.map(([label, value]) => (
                <Fragment key={label}>
                  <th scope="row">{label}</th>
                  <td colSpan={!singleColumn && items.length === 1 ? 3 : undefined}>
                    <span className="ciit-profile-value">{show(value)}</span>
                  </td>
                </Fragment>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function combinedProfileValue(separator: string, ...values: unknown[]): string {
  return values.filter(value => typeof value === 'string' || typeof value === 'number')
    .map(value => String(value).trim()).filter(Boolean).join(separator) || '—';
}

// Recorded payment IDs are used for stable receipt order even if a date is edited.
function orderedInstallments(payments: Row[]): Row[] {
  const paymentId = (row: Row) => id(row, 'paymentId', 'payment_Id', 'payment_id', 'PaymentId');
  return [...payments].sort((a, b) => {
    const aId = paymentId(a);
    const bId = paymentId(b);
    const aValid = Number.isSafeInteger(aId) && aId > 0;
    const bValid = Number.isSafeInteger(bId) && bId > 0;
    if (aValid && bValid) return aId - bId;
    if (aValid !== bValid) return aValid ? -1 : 1;
    const aDate = Date.parse(String(pick(a, 'paymentDate', 'payment_Date', 'payment_date') ?? ''));
    const bDate = Date.parse(String(pick(b, 'paymentDate', 'payment_Date', 'payment_date') ?? ''));
    return (Number.isFinite(aDate) ? aDate : Infinity) - (Number.isFinite(bDate) ? bDate : Infinity) || 0;
  });
}

function installmentStatus(row: Row): { label: string; recorded: boolean } {
  const amount = feeAmount(pick(row, 'paymentAmount', 'payment_Amount', 'payment_amount', 'PaymentAmount'));
  const paid = pick(row, 'isPaid', 'is_paid', 'is_Paid', 'IsPaid');
  if (amount === undefined) return { label: 'Unavailable', recorded: false };
  if (amount === 0) return { label: 'No amount', recorded: false };
  return { label: paid === true || paid === 1 || paid === '1' || paid === 'true' ? 'Paid' : 'Recorded', recorded: true };
}

function InstallmentTable({ payments }: { payments: Row[] }) {
  return (
    <div className="ciit-installment-table-wrap">
      <table className="ciit-installment-table" aria-label="Course payment installments">
        <thead>
          <tr>
            <th scope="col">Installment</th>
            <th scope="col">Payment Date</th>
            <th scope="col" className="text-end">Amount</th>
            <th scope="col">Mode</th>
            <th scope="col">Description</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {orderedInstallments(payments).map((row, index) => {
            const status = installmentStatus(row);
            return (
              <tr key={id(row, 'paymentId', 'payment_Id', 'payment_id', 'PaymentId') || 'receipt-' + index}>
                <th scope="row" className={status.recorded ? 'ciit-installment-recorded' : undefined}>
                  Installment {index + 1}
                </th>
                <td>{date(pick(row, 'paymentDate', 'payment_Date', 'payment_date'))}</td>
                <td className="text-end">{money(pick(row, 'paymentAmount', 'payment_Amount', 'payment_amount', 'PaymentAmount'))}</td>
                <td>{show(pick(row, 'paymentMode', 'payment_Mode', 'payment_mode'))}</td>
                <td>{show(pick(row, 'paymentDescription', 'payment_Description', 'payment_description'))}</td>
                <td className={status.recorded ? 'ciit-installment-recorded' : undefined}>{status.label}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Notice({ message }: { message: string }) {
  return message ? <p className="alert alert-warning py-2 mb-2" role="status">{message}</p> : null;
}

function readProfileValue(profile: Row | null, academic: Row | null, ...keys: string[]): unknown {
  for (const record of [profile, academic]) {
    if (!record) continue;
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(record, key) && record[key] !== undefined) {
        return record[key];
      }
    }
  }
  return undefined;
}

const courseName = (row: Row) => show(pick(row, 'courseName', 'course_Name', 'course_name'));
const courseIdOf = (row: Row) => id(row, 'courseId', 'course_Id', 'course_id', 'CourseId');

function feeAmount(value: unknown): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  if (typeof value === 'string' && !value.trim()) return undefined;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? amount : undefined;
}

// Payment rows contain registration-level fee summaries, repeated for each
// receipt. Read a consistent saved value, never sum these summary fields.
function paymentSummaryAmount(registration: Row, payments: Row[], ...keys: string[]): number | undefined {
  const registrationId = registrationIdOf(registration);
  const studentId = studentIdOf(registration);
  const courseId = courseIdOf(registration);
  if (!Number.isSafeInteger(registrationId) || registrationId <= 0) return undefined;

  const amounts = new Set<number>();
  for (const payment of payments) {
    if (registrationIdOf(payment) !== registrationId) continue;
    const owner = studentIdOf(payment);
    const paymentCourse = courseIdOf(payment);
    if (studentId > 0 && owner > 0 && owner !== studentId) continue;
    if (courseId > 0 && paymentCourse > 0 && paymentCourse !== courseId) continue;

    const amount = feeAmount(pick(payment, ...keys));
    if (amount !== undefined) amounts.add(amount);
  }
  return amounts.size === 1 ? amounts.values().next().value : undefined;
}

function courseFeeFields(registration: Row, courses: TrainingCourseRecord[], payments: Row[]): Field[] {
  const saved = paymentSummaryAmount(registration, payments, 'courseFees', 'course_Fees', 'course_fees', 'CourseFees', 'actualFees', 'actual_Fees')
    ?? feeAmount(pick(registration, 'actualFees', 'actual_Fees', 'actual_fees', 'feesAmount', 'fees_Amount', 'fees_amount', 'courseFees', 'course_Fees'));
  const courseId = courseIdOf(registration);
  const normalize = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
  const matches = courses.filter(course => courseId > 0
    ? course.courseId === courseId
    : normalize(course.courseName) === normalize(courseName(registration)));
  const catalog = matches.length === 1 ? feeAmount(matches[0].feesAmount) : undefined;
  const discount = paymentSummaryAmount(registration, payments, 'discount', 'Discount')
    ?? feeAmount(pick(registration, 'discount', 'Discount'));
  const final = paymentSummaryAmount(registration, payments, 'finalFees', 'final_Fees', 'final_fees', 'FinalFees')
    ?? feeAmount(pick(registration, 'finalFees', 'final_Fees', 'final_fees'));
  const fields: Field[] = [
    [saved === undefined ? 'Course Fee (current)' : 'Course Fee', money(saved ?? catalog)],
    ['Discount', money(discount)],
    ['Final Fee', money(final ?? (saved !== undefined && discount !== undefined && discount <= saved
      ? Math.round((saved - discount) * 100) / 100 : undefined))],
  ];
  return fields;
}

function Details({ studentId }: { studentId: number }) {
  const [data, setData] = useState<StudentData | null>(null);
  const [revision, setRevision] = useState(0);
  const [selectedCourse, setSelectedCourse] = useState<number | null>(null);
  const [profileOpen, setProfileOpen] = useState(true);
  const [academicOpen, setAcademicOpen] = useState(false);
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
  const profileField = (...keys: string[]) => readProfileValue(profile ?? null, academic ?? null, ...keys);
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
      <div className="ciit-page-heading ciit-student-detail-heading mb-2">
        <div>
          <Link className="ciit-student-record-link" to="/main/student-registration">← Back to Student Records</Link>
          <h1 className="mt-1 mb-0">{name || 'Student Details'}</h1>
          <span className="text-muted">Student ID: {studentId}</span>
        </div>
        <button type="button" className="btn btn-outline-primary"
          disabled={!data} onClick={() => setRevision(value => value + 1)}>
          Refresh
        </button>
      </div>
      {!data ? <p role="status">Loading student details…</p> : (
        <div className="ciit-student-course-layout">
          <div className="ciit-student-overview-grid">
            <div className="ciit-student-overview-column">
              <Section title="Profile Details" expanded={profileOpen}
                onToggle={() => setProfileOpen(value => !value)}>
                <Notice message={data.profile.error} />
                <DetailFieldsTable label="Student profile" singleColumn fields={[
                  ['Student Name', combinedProfileValue(' ',
                    profileField('studentName', 'student_Name', 'student_name', 'StudentName', 'name'),
                    profileField('lastName', 'last_Name', 'last_name', 'LastName'))],
                  ['Student Code', field('studentCode', 'student_Code', 'student_code')],
                  ['Date of Birth', date(profileField('birthDate', 'birth_Date', 'birth_date', 'BirthDate'))],
                  ['Gender', profileField('gender', 'Gender')],
                  ['Contact', combinedProfileValue(', ',
                    profileField('mobileNumber', 'mobile_Number', 'mobile_number'),
                    profileField('whatsappNumber', 'whatsapp_Number', 'whatsapp_number'))],
                  ['Email', profileField('emailAddress', 'email_Address', 'email_address')],
                  ['Parent Info', combinedProfileValue(', ',
                    profileField('parentName', 'parent_Name', 'parent_name'),
                    profileField('parentNumber', 'parent_Number', 'parent_number'))],
                  ['Local Address', profileField('localAddress', 'local_Address', 'local_address')],
                  ['Permanent Address', profileField('permanentAddress', 'permanent_Address', 'permanent_address')],
                  ['Branch', field('branchName', 'branch_Name', 'branch_name')],
                ]} />
              </Section>
              <Section title="Academic Details" expanded={academicOpen}
                onToggle={() => setAcademicOpen(value => !value)}>
                <Notice message={data.academic.error} />
                {qualifications.length ? qualifications.map((row, index) => (
                  <div className="ciit-student-form-record" key={index}>
                    <DetailFieldsTable label="Academic details" singleColumn fields={[
                      ['Qualification', pick(row, 'qualification', 'qualificationName', 'qualification_Name')],
                      ['University / Board', pick(row, 'university', 'University')],
                      ['Passing Year', pick(row, 'passingYear', 'passing_Year', 'passing_year')],
                      ['Medium', pick(row, 'medium', 'Medium')], ['Percentage', pick(row, 'percentage', 'Percentage')],
                    ]} />
                  </div>
                )) : <DetailFieldsTable label="Academic details" singleColumn fields={[
                  ['Qualification', field('qualification', 'qualificationName', 'qualification_Name')],
                  ['University / Board', field('university', 'University')],
                  ['Passing Year', field('passingYear', 'passing_Year', 'passing_year')],
                  ['Medium', field('medium', 'Medium')], ['Percentage', field('percentage', 'Percentage')],
                ]} />}
              </Section>
            </div>
            <div className="ciit-student-overview-column">
              <Section title="Course Details">
                <Notice message={registrationError} />
                {registrations.length ? (
                  <div className="ciit-student-course-tabs" role="group" aria-label="Select course">
                    {registrations.map((row, index) => {
                      const registration = registrationIdOf(row);
                      const active = registration > 0 && selectedCourse === registration;
                      return (
                        <button key={registration || index} type="button"
                          className={'ciit-student-course-tab' + (active ? ' is-selected' : '')}
                          disabled={registration <= 0}
                          aria-expanded={active}
                          onClick={() => setSelectedCourse(active ? null : registration)}>
                          {courseName(row)}
                        </button>
                      );
                    })}
                  </div>
                ) : !registrationError && <p className="text-muted mb-0">No course registrations found.</p>}
                {selected && (
                  <div className="ciit-student-course-form">
                    <Notice message={data.courses.error} />
                    <DetailFieldsTable label="Course details" singleColumn fields={[
                      ['Course Name', courseName(selected)],
                      ['Registration Date', date(pick(selected, 'registrationDate', 'registration_Date', 'registration_date'))],
                      ['Status', pick(selected, 'currentStatus', 'current_Status', 'status')],
                      ...courseFeeFields(selected, data.courses.data, coursePayments),
                      ...coursePaymentFields(selected, coursePayments, paymentError),
                      ['Remaining Balance', money(
                        paymentSummaryAmount(selected, coursePayments, 'remainingBalance', 'remaining_Balance', 'remaining_balance', 'RemainingBalance')
                        ?? feeAmount(pick(selected, 'remainingBalance', 'remaining_Balance', 'remaining_balance', 'RemainingBalance'))
                      )],
                    ]} />
                  </div>
                )}
              </Section>
            </div>
          </div>
          {selected && (
            <>
              <Section title="Payment Details">
                <Notice message={paymentError} />
                {coursePayments.length ? <InstallmentTable payments={coursePayments} />
                  : !paymentError && <p className="text-muted mb-0">No payments found for this course.</p>}
              </Section>
              <Section title="Batch Details">
                <Notice message={batchError || (assignmentIds.size > batches.length ? 'Some assigned batch details are unavailable.' : '')} />
                {batches.length ? batches.map(row => (
                  <div className="ciit-student-form-record" key={batchIdOf(row)}>
                    <DetailFieldsTable label="Batch details" fields={[
                      ['Batch', pick(row, 'batchName', 'batch_Name', 'batch_name')],
                      ['Topic', pick(row, 'topicName', 'topic_name')],
                      ['Trainer', pick(row, 'trainerName', 'trainer_name')],
                      ['Time', pick(row, 'batchTime', 'batch_time')],
                      ['Start Date', date(pick(row, 'startDate', 'start_date'))],
                      ['End Date', date(pick(row, 'endDate', 'end_date'))],
                    ]} />
                  </div>
                )) : !batchError && !assignmentIds.size && <p className="text-muted mb-0">No assigned batches for this course.</p>}
              </Section>
              <Section title="Exams">
                <p className="text-muted mb-0">Exam records are not available from the current APIs.</p>
              </Section>
            </>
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
