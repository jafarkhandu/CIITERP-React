import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { courseApi, type TrainingCourseRecord } from '@/api/courseApi';
import { studentApi, type StudentStaffProfilePayload } from '@/api/studentApi';
import { batchApi, batchStudentApi } from '@/api/batchApi';
import { apiErrorMessage } from '@/core/http/errors';
import { calendarInput } from '@/core/validation/editValues';
import { dateOfBirthError } from '@/core/validation/dateOfBirth';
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

function Section({ title, children, expanded, onToggle, actions }: {
  title: string;
  children: ReactNode;
  expanded?: boolean;
  onToggle?: () => void;
  actions?: ReactNode;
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
        {actions && <div className="ciit-student-form-actions">{actions}</div>}
      </div>
      {expanded !== false && <div className="ciit-student-form-body">{children}</div>}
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

function AcademicFields({ fields }: { fields: Field[] }) {
  const pairs = fields.filter((_, index) => index % 2 === 0)
    .map((_, index) => fields.slice(index * 2, index * 2 + 2));

  return (
    <div className="ciit-student-profile-table-wrap">
      <table className="ciit-student-profile-table" aria-label="Academic details">
        <colgroup>
          <col className="ciit-profile-label-col" />
          <col className="ciit-profile-value-col" />
          <col className="ciit-profile-label-col" />
          <col className="ciit-profile-value-col" />
        </colgroup>
        <tbody>
          {pairs.map(items => (
            <tr key={items[0][0]}>
              {items.map(([label, value]) => (
                <Fragment key={label}>
                  <th scope="row">{label}</th>
                  <td colSpan={items.length === 1 ? 3 : undefined}>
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

function Notice({ message }: { message: string }) {
  return message ? <p className="alert alert-warning py-2 mb-2" role="status">{message}</p> : null;
}

type ProfileField = {
  key: string;
  label: string;
  aliases: string[];
  type?: 'date' | 'email' | 'tel';
  multiline?: boolean;
};

const profileFields: ProfileField[] = [
  { key: 'studentName', label: 'First Name', aliases: ['studentName', 'student_Name', 'student_name', 'StudentName', 'name'] },
  { key: 'lastName', label: 'Last Name', aliases: ['lastName', 'last_Name', 'last_name', 'LastName'] },
  { key: 'gender', label: 'Gender', aliases: ['gender', 'Gender'] },
  { key: 'birthDate', label: 'Date of Birth', aliases: ['birthDate', 'birth_Date', 'birth_date', 'BirthDate'], type: 'date' },
  { key: 'mobileNumber', label: 'Mobile', aliases: ['mobileNumber', 'mobile_Number', 'mobile_number'], type: 'tel' },
  { key: 'emailAddress', label: 'Email', aliases: ['emailAddress', 'email_Address', 'email_address'], type: 'email' },
  { key: 'whatsappNumber', label: 'WhatsApp', aliases: ['whatsappNumber', 'whatsapp_Number', 'whatsapp_number'], type: 'tel' },
  { key: 'parentName', label: 'Parent Name', aliases: ['parentName', 'parent_Name', 'parent_name'] },
  { key: 'parentNumber', label: 'Parent Mobile', aliases: ['parentNumber', 'parent_Number', 'parent_number'], type: 'tel' },
  { key: 'localAddress', label: 'Local Address', aliases: ['localAddress', 'local_Address', 'local_address'], multiline: true },
  { key: 'permanentAddress', label: 'Permanent Address', aliases: ['permanentAddress', 'permanent_Address', 'permanent_address'], multiline: true },
];

const pairedProfileFields = new Set([
  'studentName', 'lastName',
  'mobileNumber', 'whatsappNumber',
  'emailAddress', 'gender',
  'parentName', 'parentNumber',
  'localAddress', 'permanentAddress',
]);

// Use the same field order and row pairs in both profile modes.
const profileEditOrder = [
  'studentName', 'lastName',
  'birthDate',
  'mobileNumber', 'whatsappNumber',
  'emailAddress', 'gender',
  'parentName', 'parentNumber',
  'localAddress', 'permanentAddress',
];

const profileEditFields = [...profileFields].sort(
  (a, b) => profileEditOrder.indexOf(a.key) - profileEditOrder.indexOf(b.key),
);

const profileTableRows = profileEditFields.reduce<ProfileField[][]>((result, item) => {
  const previous = result[result.length - 1];
  if (pairedProfileFields.has(item.key) && previous?.length === 1 &&
      pairedProfileFields.has(previous[0].key)) {
    previous.push(item);
  } else {
    result.push([item]);
  }
  return result;
}, []);

function profileGenderOptions(saved: unknown): string[] {
  const options = ['Male', 'Female', 'Other'];
  if (typeof saved === 'string' && saved.trim() &&
      !options.some(option => option.toLowerCase() === saved.trim().toLowerCase())) {
    options.push(saved);
  }
  return options;
}

type ProfileDraft = Record<string, string>;

function makeProfileDraft(field: (...keys: string[]) => unknown): ProfileDraft {
  return Object.fromEntries(profileFields.map(item => {
    const value = field(...item.aliases);
    return [item.key, item.type === 'date' ? calendarInput(value) : value == null ? '' : String(value)];
  }));
}

// The staff DTO does not accept mobile, email, branch or student code.
const staffEditableKeys = [
  'studentName', 'lastName', 'gender', 'birthDate', 'whatsappNumber',
  'parentName', 'parentNumber', 'localAddress', 'permanentAddress',
] as const;
type StaffEditableKey = typeof staffEditableKeys[number];
const staffEditable = new Set<string>(staffEditableKeys);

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

function staffProfilePayload(
  profile: Row,
  academic: Row | null,
  initial: ProfileDraft,
  draft: ProfileDraft,
): { payload: StudentStaffProfilePayload; changed: StaffEditableKey[] } {
  const read = (...keys: string[]) => readProfileValue(profile, academic, ...keys);
  const savedDraft = makeProfileDraft(read);
  const changed = staffEditableKeys.filter(key => draft[key] !== initial[key]);
  if (!changed.length) throw new Error('No profile changes to save.');
  if (changed.some(key => savedDraft[key] !== initial[key])) {
    throw new Error('This profile changed since you started editing. Cancel and refresh before saving.');
  }

  function existing(label: string, ...keys: string[]): string | null {
    const value = read(...keys);
    if (value === null) return null;
    if (typeof value === 'string' || typeof value === 'number') return String(value);
    throw new Error('The server did not return the existing ' + label + '. Saving could overwrite it. Refresh or contact support.');
  }

  function editable(key: StaffEditableKey): string | null {
    const item = profileFields.find(field => field.key === key);
    if (!item) throw new Error('Invalid profile field.');
    return changed.includes(key) ? draft[key].trim() : existing(item.label, ...item.aliases);
  }

  const studentName = editable('studentName');
  const gender = editable('gender');
  const birthDate = changed.includes('birthDate')
    ? draft.birthDate + 'T00:00:00'
    : editable('birthDate');
  if (!studentName?.trim() || !gender?.trim() || !birthDate) {
    throw new Error('First name, gender and date of birth are required.');
  }
  const birthError = dateOfBirthError(calendarInput(birthDate));
  if (birthError) throw new Error(birthError);
  for (const key of ['whatsappNumber', 'parentNumber'] as const) {
    if (changed.includes(key) && draft[key].trim() && !/^\+?[0-9 -]{7,16}$/.test(draft[key].trim())) {
      throw new Error(key === 'whatsappNumber' ? 'Enter a valid WhatsApp number.' : 'Enter a valid parent mobile number.');
    }
  }

  const aadharCardNumber = existing('Aadhaar number', 'aadharCardNumber', 'aadhar_CardNumber',
    'aadhar_card_number', 'AadharCardNumber', 'aadhaarCardNumber');
  if (aadharCardNumber && /[*•xX]/.test(aadharCardNumber)) {
    throw new Error('The server returned a masked Aadhaar number. Saving could overwrite it.');
  }

  return {
    changed,
    payload: {
      studentName,
      gender,
      birthDate,
      qualification: existing('qualification', 'qualification', 'Qualification', 'qualificationName', 'qualification_Name'),
      parentName: editable('parentName'),
      parentNumber: editable('parentNumber'),
      lastName: editable('lastName'),
      whatsappNumber: editable('whatsappNumber'),
      localAddress: editable('localAddress'),
      permanentAddress: editable('permanentAddress'),
      aadharCardNumber,
      aadharCardPhoto: existing('Aadhaar document', 'aadharCardPhoto', 'aadhar_CardPhoto',
        'aadhar_card_photo', 'AadharCardPhoto', 'aadhaarCardPhoto'),
    },
  };
}

function staffProfileMismatches(saved: Row, payload: StudentStaffProfilePayload, changed: StaffEditableKey[]): string[] {
  return changed.flatMap(key => {
    const item = profileFields.find(field => field.key === key);
    if (!item) return [key];
    const value = readProfileValue(saved, null, ...item.aliases);
    const actual = key === 'birthDate' ? calendarInput(value) : String(value ?? '');
    const expected = key === 'birthDate' ? calendarInput(payload[key]) : String(payload[key] ?? '');
    return value === undefined || actual !== expected ? [item.label] : [];
  });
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
  const [profileOpen, setProfileOpen] = useState(true);
  const [academicOpen, setAcademicOpen] = useState(false);
  const [profileDraft, setProfileDraft] = useState<ProfileDraft | null>(null);
  const [initialProfileDraft, setInitialProfileDraft] = useState<ProfileDraft | null>(null);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMessage, setProfileMessage] = useState<{ kind: 'success' | 'warning' | 'danger'; text: string } | null>(null);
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

  function cancelProfileEdit() {
    setProfileDraft(null);
    setInitialProfileDraft(null);
    setProfileMessage(null);
  }

  async function saveProfile() {
    if (!profileDraft || !initialProfileDraft || !profile || profileSaving) return;
    setProfileSaving(true);
    setProfileMessage(null);
    let acknowledged = false;
    try {
      const [current, currentAcademic] = await Promise.all([
        studentApi.getStudentDetailsById(studentId, true).then(response => verifiedStudent(response, studentId)),
        studentApi.getRegistrationById(studentId, true).then(response => verifiedStudent(response, studentId)).catch(() => null),
      ]);
      let update: ReturnType<typeof staffProfilePayload>;
      try {
        update = staffProfilePayload(current, currentAcademic, initialProfileDraft, profileDraft);
      } catch (error) {
        // Only local DTO validation errors are shown directly; network errors
        // still use the shared sanitized API error handler below.
        setProfileMessage({
          kind: 'danger',
          text: error instanceof Error ? error.message : 'Invalid profile details.',
        });
        return;
      }
      const { payload, changed } = update;
      await studentApi.updateStudentDetails(studentId, payload);
      acknowledged = true;
      const saved = verifiedStudent(await studentApi.getStudentDetailsById(studentId, true), studentId);
      setData(previous => previous ? { ...previous, profile: { data: saved, error: '' } } : previous);
      const mismatches = staffProfileMismatches(saved, payload, changed);
      setProfileDraft(null);
      setInitialProfileDraft(null);
      setProfileMessage(mismatches.length ? {
        kind: 'warning',
        text: 'Update acknowledged, but these fields were not confirmed: ' + mismatches.join(', ') + '. Check the saved profile.',
      } : { kind: 'success', text: 'Student profile updated successfully.' });
    } catch (error) {
      if (acknowledged) {
        setProfileDraft(null);
        setInitialProfileDraft(null);
        setProfileMessage({ kind: 'warning', text: 'Update acknowledged, but the saved profile could not be verified. Refresh before retrying.' });
        setRevision(value => value + 1);
      } else {
        setProfileMessage({ kind: 'danger', text: apiErrorMessage(error, 'Student profile could not be updated.') });
      }
    } finally {
      setProfileSaving(false);
    }
  }

  return (
    <section className="container-fluid py-2 ciit-data-page ciit-student-registration ciit-student-detail-page">
      <div className="ciit-page-heading ciit-student-detail-heading mb-2">
        <div>
          <Link className="ciit-student-record-link" to="/main/student-registration">← Back to Student Records</Link>
          <h1 className="mt-1 mb-0">{name || 'Student Details'}</h1>
          <span className="text-muted">Student ID: {studentId}</span>
        </div>
        <button type="button" className="btn btn-outline-primary"
          disabled={!data || profileDraft !== null} onClick={() => setRevision(value => value + 1)}>
          Refresh
        </button>
      </div>
      {!data ? <p role="status">Loading student details…</p> : (
        <div className="ciit-student-course-layout">
          <Section title="Student Profile" expanded={profileOpen}
            onToggle={() => setProfileOpen(value => !value)}
            actions={profileDraft ? (
              <button type="button" className="btn btn-outline-secondary"
                disabled={profileSaving} onClick={cancelProfileEdit}>Cancel</button>
            ) : (
              <button type="button" className="btn btn-outline-primary" disabled={!profile}
                onClick={() => {
                  const initial = makeProfileDraft(profileField);
                  setInitialProfileDraft(initial);
                  setProfileDraft({ ...initial });
                  setProfileMessage(null);
                  setProfileOpen(true);
                }}>Edit</button>
            )}>
            <Notice message={data.profile.error} />
            {profileMessage && <p className={'alert alert-' + profileMessage.kind + ' py-2 mb-2'} role="status">{profileMessage.text}</p>}
            <div className="ciit-student-profile-table-wrap">
              <table className="ciit-student-profile-table" aria-label="Student profile">
                <colgroup>
                  <col className="ciit-profile-label-col" />
                  <col className="ciit-profile-value-col" />
                  <col className="ciit-profile-label-col" />
                  <col className="ciit-profile-value-col" />
                </colgroup>
                <tbody>
                  {profileTableRows.map(items => (
                    <tr key={items[0].key}>
                      {items.map(item => (
                        <Fragment key={item.key}>
                          <th id={'student-profile-label-' + item.key} scope="row">
                            {profileDraft && staffEditable.has(item.key) && item.key !== 'gender' ? (
                              <label htmlFor={'student-profile-' + item.key}>{item.label}</label>
                            ) : item.label}
                          </th>
                          <td headers={'student-profile-label-' + item.key} colSpan={items.length === 1 ? 3 : undefined}>
                            {!profileDraft || !staffEditable.has(item.key) ? (
                              <span className={'ciit-profile-value' + (item.multiline ? ' ciit-profile-address' : '')}>
                                {item.type === 'date' ? date(profileField(...item.aliases)) : show(profileField(...item.aliases))}
                              </span>
                            ) : item.key === 'gender' ? (
                              <div className="ciit-student-gender-options" role="group" aria-labelledby="student-profile-label-gender">
                                {profileGenderOptions(profileField(...item.aliases)).map((option, index) => (
                                  <label className="ciit-student-gender-option" key={option}
                                    htmlFor={'student-profile-gender-' + index}>
                                    <input id={'student-profile-gender-' + index} type="checkbox" className="form-check-input" disabled={profileSaving}
                                      checked={profileDraft.gender.trim().toLowerCase() === option.trim().toLowerCase()}
                                      onChange={event => {
                                        const value = event.target.checked ? option : '';
                                        setProfileDraft(current => current ? { ...current, gender: value } : current);
                                      }} />
                                    {option}
                                  </label>
                                ))}
                              </div>
                            ) : item.multiline ? (
                              <textarea id={'student-profile-' + item.key} className="form-control ciit-profile-address" rows={2} disabled={profileSaving}
                                value={profileDraft[item.key]}
                                onChange={event => setProfileDraft(current => current ? {
                                  ...current, [item.key]: event.target.value,
                                } : current)} />
                            ) : (
                              <input id={'student-profile-' + item.key} className="form-control"
                                type={item.type ?? 'text'} value={profileDraft[item.key]} disabled={profileSaving}
                                onChange={event => setProfileDraft(current => current ? {
                                  ...current, [item.key]: event.target.value,
                                } : current)} />
                            )}
                          </td>
                        </Fragment>
                      ))}
                    </tr>
                  ))}
                  <tr>
                    <th id="student-profile-label-code" scope="row">Student Code</th>
                    <td headers="student-profile-label-code">
                      <span className="ciit-profile-value">{show(field('studentCode', 'student_Code', 'student_code'))}</span>
                    </td>
                    <th id="student-profile-label-branch" scope="row">Branch</th>
                    <td headers="student-profile-label-branch">
                      <span className="ciit-profile-value">{show(field('branchName', 'branch_Name', 'branch_name'))}</span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            {profileDraft && (
              <div className="ciit-profile-save-actions">
                <p className="text-muted mb-0">Mobile, email, student code and branch are read-only.</p>
                <button type="button" className="btn btn-primary" disabled={profileSaving}
                  onClick={() => void saveProfile()}>{profileSaving ? 'Saving…' : 'Save'}</button>
              </div>
            )}
          </Section>
          <Section title="Academic Details" expanded={academicOpen}
            onToggle={() => setAcademicOpen(value => !value)}>
            <Notice message={data.academic.error} />
            {qualifications.length ? qualifications.map((row, index) => (
              <div className="ciit-student-form-record" key={index}>
                <AcademicFields fields={[
                  ['Qualification', pick(row, 'qualification', 'qualificationName', 'qualification_Name')],
                  ['University / Board', pick(row, 'university', 'University')],
                  ['Passing Year', pick(row, 'passingYear', 'passing_Year', 'passing_year')],
                  ['Medium', pick(row, 'medium', 'Medium')], ['Percentage', pick(row, 'percentage', 'Percentage')],
                ]} />
              </div>
            )) : <AcademicFields fields={[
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
                <h3>Course Details</h3>
                <Notice message={data.courses.error} />
                <Fields fields={[
                  ['Course', courseName(selected)],
                  ['Registration Date', date(pick(selected, 'registrationDate', 'registration_Date', 'registration_date'))],
                  ['Status', pick(selected, 'currentStatus', 'current_Status', 'status')],
                  ...courseFeeFields(selected, data.courses.data, coursePayments),
                  ...coursePaymentFields(selected, coursePayments, paymentError),
                  ['Remaining Balance', money(
                    paymentSummaryAmount(selected, coursePayments, 'remainingBalance', 'remaining_Balance', 'remaining_balance', 'RemainingBalance')
                    ?? feeAmount(pick(selected, 'remainingBalance', 'remaining_Balance', 'remaining_balance', 'RemainingBalance'))
                  )],
                ]} />

                <h3>Payments</h3>
                <Notice message={paymentError} />
                {coursePayments.length ? coursePayments.map((row, index) => (
                  <div className="ciit-student-form-record" key={id(row, 'paymentId', 'payment_id', 'payment_Id') || index}>
                    <Fields fields={[
                      ['Date', date(pick(row, 'paymentDate', 'payment_Date', 'payment_date'))],
                      ['Amount', money(pick(row, 'paymentAmount', 'payment_Amount', 'payment_amount'))],
                      ['Mode', pick(row, 'paymentMode', 'payment_Mode', 'payment_mode')],
                      ['Description', pick(row, 'paymentDescription', 'payment_Description', 'payment_description')],
                    ]} />
                  </div>
                )) : !paymentError && <p className="text-muted mb-0">No payments found for this course.</p>}

                <h3>Batches</h3>
                <Notice message={batchError || (assignmentIds.size > batches.length ? 'Some assigned batch details are unavailable.' : '')} />
                {batches.length ? batches.map(row => (
                  <div className="ciit-student-form-record" key={batchIdOf(row)}>
                    <Fields fields={[
                      ['Batch', pick(row, 'batchName', 'batch_Name', 'batch_name')],
                      ['Topic', pick(row, 'topicName', 'topic_name')],
                      ['Trainer', pick(row, 'trainerName', 'trainer_name')],
                      ['Time', pick(row, 'batchTime', 'batch_time')],
                      ['Start Date', date(pick(row, 'startDate', 'start_date'))],
                      ['End Date', date(pick(row, 'endDate', 'end_date'))],
                    ]} />
                  </div>
                )) : !batchError && !assignmentIds.size && <p className="text-muted mb-0">No assigned batches for this course.</p>}

                <h3>Exams</h3>
                <p className="text-muted mb-0">Exam records are not available from the current APIs.</p>
              </div>
            )}
          </Section>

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
