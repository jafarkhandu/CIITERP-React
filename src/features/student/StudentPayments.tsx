import { showSuccess } from '@/core/notifications/actionSuccess';
import { withSavedOption } from '@/core/validation/editValues';
import { apiErrorMessage } from '@/core/http/errors';
import { useAutoDismissMessage } from '@/core/notifications/useAutoDismissMessage';
import { AutoDismissAlert } from '@/components/AutoDismissAlert';
import { TablePagination, useTablePage } from '@/components/TablePagination';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { FormEvent } from 'react';
import { studentApi, type PaymentRequest, type PaymentRow } from '@/api/studentApi';
import { createPaymentReceiptPdf } from './paymentReceiptPdf';
import './StudentPayments.css';

type Row = Record<string, unknown>;
type Registration = { registrationId: number; studentId: number; courseId: number; registrationCode: string; courseName: string; discount: number; studentName: string; lastName: string; mobileNumber: string };
const currencyFormatter = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
const money = (v: unknown) => currencyFormatter.format(Number(v) || 0);
const dateKey = (value: unknown): string => {
  if (!value) return '';

  // Payment dates are calendar dates, not timestamps to shift between timezones.
  const text = String(value);
  const datePart = text.match(/^(\d{4}-\d{2}-\d{2})(?:$|T|\s)/);
  if (datePart) return datePart[1];

  const date = new Date(text);
  return Number.isNaN(date.getTime())
    ? ''
    : [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
};

const dateLabel = (value: unknown): string => {
  const date = dateKey(value);
  if (!date) return '—';

  const [year, month, day] = date.split('-');
  return `${day}/${month}/${year}`;
};
const pick = (r: Row, ...keys: string[]) => keys.map((k) => r[k]).find((v) => v !== undefined && v !== null && v !== '');
// Empty and null descriptions are saved values, not missing fields.
function readPaymentField(row: Row, ...keys: string[]): unknown {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(row, key) && row[key] !== undefined) {
      return row[key];
    }
  }
  return undefined;
}

function paymentUpdateMismatches(row: Row, paymentId: number, expected: PaymentRequest): string[] {
  const field = (...keys: string[]) => readPaymentField(row, ...keys);
  if (Number(field('paymentId', 'payment_id', 'payment_Id', 'PaymentId')) !== paymentId ||
      Number(field('registrationId', 'registration_id', 'registration_Id', 'RegistrationId')) !== expected.registrationId) {
    return ['payment identity'];
  }

  const mismatches: string[] = [];
  const amount = field('paymentAmount', 'payment_amount', 'payment_Amount', 'PaymentAmount');
  const date = field('paymentDate', 'payment_date', 'payment_Date', 'PaymentDate');
  const mode = field('paymentMode', 'payment_mode', 'payment_Mode', 'PaymentMode');
  const description = field('paymentDescription', 'payment_description', 'payment_Description', 'PaymentDescription');

  if (amount === null || amount === undefined || amount === '' || Number(amount) !== expected.paymentAmount) {
    mismatches.push('amount');
  }
  if (dateKey(date) !== dateKey(expected.paymentDate)) mismatches.push('payment date');
  if (typeof mode !== 'string' || mode.trim().toLowerCase() !== expected.paymentMode.trim().toLowerCase()) {
    mismatches.push('payment mode');
  }
  if (description === undefined || String(description ?? '') !== expected.paymentDescription) {
    mismatches.push('description');
  }
  return mismatches;
}

function mapRegistrations(rows: Row[]): Registration[] {
  const mapped: Registration[] = [];
  for (const row of rows) {
    const registrationId = Number(pick(row, 'registrationId', 'registration_id', 'registration_Id') ?? 0);
    const courseId = Number(pick(row, 'courseId', 'course_id', 'course_Id') ?? 0);
    if (!registrationId || !courseId) continue;
    mapped.push({
      registrationId,
      courseId,
      studentId: Number(pick(row, 'studentId', 'student_id', 'student_Id') ?? 0),
      registrationCode: String(pick(row, 'registrationCode', 'registration_code', 'registration_Code') ?? ''),
      courseName: String(pick(row, 'courseName', 'course_name', 'course_Name') ?? ''),
      discount: Number(pick(row, 'discount', 'Discount') ?? 0),
      studentName: String(pick(row, 'studentName', 'student_name', 'student_Name') ?? ''),
      lastName: String(pick(row, 'lastName', 'last_name', 'last_Name') ?? ''),
      mobileNumber: String(pick(row, 'mobileNumber', 'mobile_number', 'mobile_Number') ?? ''),
    });
  }
  return mapped;
}

export default function StudentPayments() {
  const [payments, setPayments] = useState<PaymentRow[]>([]);
  const [registrations, setRegistrations] = useState<Registration[]>([]);
  const [search, setSearch] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [mode, setMode] = useState('');
  const [paymentStatus, setPaymentStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [registrationStatus, setRegistrationStatus] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  const [paymentsError, setPaymentsError] = useState('');
  const [updateWarning, setUpdateWarning] = useState('');
  const [registrationError, setRegistrationError] = useState('');
  const loadRevision = useRef(0);
  const feeRevision = useRef(0);
  const registrationRows = useRef<Registration[] | null>(null);
  const registrationRequest = useRef<Promise<Registration[] | null> | null>(null);
  const [saving, setSaving] = useState(false);
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [receiptUrl, setReceiptUrl] = useState('');
  const receiptRevision = useRef(0);
  const receiptFrame = useRef<HTMLIFrameElement>(null);
  const [receiptError, setReceiptError] = useState('');
  const [error, setError] = useAutoDismissMessage();
  const [modal, setModal] = useState<'create' | 'receipt' | 'edit' | 'delete' | null>(null);
  const [receiptPayment, setReceiptPayment] = useState<PaymentRow | null>(null);
  const [paymentToDelete, setPaymentToDelete] = useState<PaymentRow | null>(null);
  const [editingPaymentId, setEditingPaymentId] = useState(0);
  const [originalPaymentDate, setOriginalPaymentDate] = useState('');
  const [studentId, setStudentId] = useState(0);
  const [registrationId, setRegistrationId] = useState(0);
  const [paymentForm, setPaymentForm] = useState({ paymentDate: dateKey(new Date()), paymentAmount: 0, paymentMode: 'Cash', paymentDescription: '' });
  const [fee, setFee] = useState<{ finalFees: number; actualFees: number } | null>(null);
  const [feeLoading, setFeeLoading] = useState(false);

  const loadPayments = useCallback(async () => {
    const revision = ++loadRevision.current;
    registrationRows.current = null;
    registrationRequest.current = null;
    setRegistrations([]);
    setRegistrationStatus('idle');
    setPaymentStatus('loading');
    setPaymentsError('');
    try {
      const rows = await studentApi.getPayments();
      if (loadRevision.current !== revision) return;
      const sorted = rows.map((payment) => ({
        payment,
        time: Date.parse(payment.paymentDate ?? '') || 0,
      })).sort((a, b) => b.time - a.time || b.payment.paymentId - a.payment.paymentId);
      const refreshed = sorted.map(({ payment }) => payment);
      setPayments(refreshed);
      setPaymentStatus('ready');
      return refreshed;
    } catch (requestError) {
      if (loadRevision.current !== revision) return;
      console.error('Payment page data load failed:', requestError);
      setPaymentsError(apiErrorMessage(requestError, 'Payment records could not be refreshed. Refresh to try again.'));
      setPaymentStatus('failed');
    }
  }, []);

  function loadRegistrations() {
    if (registrationRows.current) return Promise.resolve(registrationRows.current);
    if (registrationRequest.current) return registrationRequest.current;

    const revision = loadRevision.current;
    setRegistrationStatus('loading');
    setRegistrationError('');
    const request = studentApi.getRegistrations()
      .then((rows) => {
        if (loadRevision.current !== revision) return null;
        const mapped = mapRegistrations(rows);
        registrationRows.current = mapped;
        setRegistrations(mapped);
        setRegistrationStatus('ready');
        return mapped;
      })
      .catch((requestError: unknown) => {
        if (loadRevision.current !== revision) return null;
        console.error('Payment registration options failed to load:', requestError);
        setRegistrationStatus('failed');
        setRegistrationError(apiErrorMessage(requestError, 'Course registrations could not be loaded.'));
        return null;
      })
      .finally(() => {
        if (registrationRequest.current === request) registrationRequest.current = null;
      });
    registrationRequest.current = request;
    return request;
  }

  useEffect(() => {
    void loadPayments();
    return () => {
      loadRevision.current += 1;
      feeRevision.current += 1;
    };
  }, [loadPayments]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return payments.filter((p) => {
      const searchMatch = !q || [p.paymentId, p.studentId, p.studentName, p.lastName, p.mobileNumber, p.registrationCode, p.registrationId, p.courseName, p.paymentMode].some((v) => String(v ?? '').toLowerCase().includes(q));
      const d = (fromDate || toDate) && dateKey(p.paymentDate);
      return searchMatch && (!fromDate || (d && d >= fromDate)) && (!toDate || (d && d <= toDate)) && (!mode || p.paymentMode === mode);
    });
  }, [payments, search, fromDate, toDate, mode]);
  const total = useMemo(() => filtered.reduce((sum, p) => sum + (Number(p.paymentAmount) || 0), 0), [filtered]);
  const { pageRows: visiblePayments, pagination: paymentPagination } = useTablePage(
    filtered,
    JSON.stringify([search, fromDate, toDate, mode]),
  );
  useEffect(() => () => {
    if (receiptUrl) URL.revokeObjectURL(receiptUrl);
  }, [receiptUrl]);
  useEffect(() => () => { receiptRevision.current += 1; }, []);
  const selectedRegistration = registrations.find((r) => r.registrationId === registrationId);
  const eligibleRegistrations = useMemo(() => registrations.filter((r) => r.studentId === studentId), [registrations, studentId]);
  const registeredStudents = useMemo(() => Array.from(new Map(registrations.map((r) => [r.studentId, r])).values()), [registrations]);
  const { paidByRegistration, paymentStudentNames } = useMemo(() => {
    const paidByRegistration = new Map<number, number>();
    const paymentStudentNames = new Map<number, string>();
    for (const payment of payments) {
      const id = Number(payment.registrationId);
      paidByRegistration.set(id, (paidByRegistration.get(id) ?? 0) + (Number(payment.paymentAmount) || 0));
      const student = Number(payment.studentId);
      if (!paymentStudentNames.has(student)) paymentStudentNames.set(student, payment.studentName || '');
    }
    return { paidByRegistration, paymentStudentNames };
  }, [payments]);

  function resetFee() {
    feeRevision.current += 1;
    setFee(null);
    setFeeLoading(false);
  }

  function closePaymentForm(target: null) {
    resetFee();
    setModal(target);
  }

  function openCreate() {
    setError('');
    resetFee();
    setStudentId(0);
    setRegistrationId(0);
    setPaymentForm({ paymentDate: dateKey(new Date()), paymentAmount: 0, paymentMode: 'Cash', paymentDescription: '' });
    setModal('create');
    void loadRegistrations();
  }

  async function loadFee(registration: Registration, revision: number, message: string) {
    setFeeLoading(true);
    try {
      const response = await studentApi.getCourseFees(registration.courseId, registration.discount);
      if (feeRevision.current !== revision) return;
      const finalFees = Number(pick(response, 'finalFees', 'final_Fees') ?? 0);
      const actualFees = Number(pick(response, 'actualFees', 'actual_Fees') ?? 0);
      setFee({ finalFees, actualFees });
    } catch (requestError) {
      if (feeRevision.current !== revision) return;
      console.error('Payment fee lookup failed:', requestError);
      setError(apiErrorMessage(requestError, message));
    } finally {
      if (feeRevision.current === revision) setFeeLoading(false);
    }
  }

  function chooseRegistration(id: number) {
    setError('');
    setRegistrationId(id);
    resetFee();
    const registration = eligibleRegistrations.find((item) => item.registrationId === id);
    if (registration) void loadFee(registration, feeRevision.current, 'Could not load course fee details for this registration.');
  }

  async function openEditPayment(payment: PaymentRow) {
    setError('');
    resetFee();
    const revision = feeRevision.current;
    setEditingPaymentId(payment.paymentId);
    setOriginalPaymentDate('');
    setRegistrationId(0);
    setStudentId(0);
    setPaymentForm({ paymentDate: '', paymentAmount: 0, paymentMode: '', paymentDescription: '' });
    setModal('edit');
    setFeeLoading(true);

    let linkedRegistrationId: number;
    try {
      const details = await studentApi.getPaymentById(payment.paymentId);
      if (feeRevision.current !== revision) return;
      const id = Number(pick(details, 'paymentId', 'payment_id', 'payment_Id', 'PaymentId') ?? payment.paymentId);
      linkedRegistrationId = Number(pick(details, 'registrationId', 'registration_id', 'registration_Id') ?? payment.registrationId ?? 0);
      const savedDate = String(pick(details, 'paymentDate', 'payment_date', 'payment_Date') ?? '');
      const amount = Number(pick(details, 'paymentAmount', 'payment_amount', 'payment_Amount'));
      const mode = String(pick(details, 'paymentMode', 'payment_mode', 'payment_Mode') ?? '');
      if (id !== payment.paymentId || !Number.isSafeInteger(linkedRegistrationId) || linkedRegistrationId <= 0 ||
          !dateKey(savedDate) || !Number.isFinite(amount) || amount <= 0 || !mode) {
        setError('Saved payment details could not be verified. Refresh before editing.');
        setFeeLoading(false);
        return;
      }
      setOriginalPaymentDate(savedDate);
      setRegistrationId(linkedRegistrationId);
      setStudentId(Number(pick(details, 'studentId', 'student_id', 'student_Id') ?? payment.studentId ?? 0));
      setPaymentForm({
        paymentDate: dateKey(savedDate),
        paymentAmount: amount,
        paymentMode: mode,
        paymentDescription: String(readPaymentField(details, 'paymentDescription', 'payment_description', 'payment_Description', 'PaymentDescription') ?? ''),
      });
    } catch (cause) {
      if (feeRevision.current === revision) {
        setError(apiErrorMessage(cause, 'Saved payment could not be loaded. Refresh before editing.'));
        setFeeLoading(false);
      }
      return;
    }

    const availableRegistrations = await loadRegistrations();
    if (feeRevision.current !== revision) return;
    const registration = availableRegistrations?.find((item) => item.registrationId === linkedRegistrationId);
    if (!registration) {
      setFeeLoading(false);
      setError('The linked course registration is not available. Refresh the payment page before editing this record.');
      return;
    }

    await loadFee(registration, revision, 'Could not verify the course balance. Refresh the payment page and try again.');
  }

  async function updatePayment(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError('');
    if (!paymentForm.paymentMode.trim()) { setError('Select a payment mode.'); return; }
    if (!paymentForm.paymentDate || paymentForm.paymentDate > dateKey(new Date())) {
      setError('Payment date cannot be in the future.');
      return;
    }
    const payment = payments.find((item) => item.paymentId === editingPaymentId);
    const registration = registrations.find((item) => item.registrationId === registrationId);
    if (paymentStatus !== 'ready' || !payment || !registration || !fee || feeLoading || Number(payment.registrationId) !== registrationId) {
      setError('Payment, course registration, or fee details are unavailable. Refresh and try again.');
      return;
    }

    const alreadyPaidExcludingThisPayment = payments
      .filter((item) => Number(item.registrationId) === registrationId && item.paymentId !== editingPaymentId)
      .reduce((sum, item) => sum + (Number(item.paymentAmount) || 0), 0);
    const balanceAvailableForThisPayment = Math.max(0, fee.finalFees - alreadyPaidExcludingThisPayment);
    if (!Number.isFinite(paymentForm.paymentAmount) || paymentForm.paymentAmount <= 0 || paymentForm.paymentAmount > balanceAvailableForThisPayment) {
      setError('Enter an amount greater than zero and no more than the available balance (' + money(balanceAvailableForThisPayment) + ').');
      return;
    }

    const payload: PaymentRequest = {
      ...paymentForm,
      paymentDate: dateKey(originalPaymentDate) === paymentForm.paymentDate
        ? originalPaymentDate : `${paymentForm.paymentDate}T00:00:00`,
      registrationId,
    };

    setSaving(true);
    setUpdateWarning('');
    try {
      await studentApi.updatePayment(editingPaymentId, payload);
      setModal(null);
      setEditingPaymentId(0);

      // The server may acknowledge a partial write with HTTP 200. Verify the
      // saved record and refreshed list before reporting a successful update.
      // Never repeat a financial mutation automatically.
      let mismatches: string[] | undefined;
      try {
        const saved = await studentApi.getPaymentById(payment.paymentId);
        mismatches = paymentUpdateMismatches(saved, payment.paymentId, payload);
      } catch {
        setUpdateWarning('Payment #' + payment.paymentId + ': update acknowledged, but saved details could not be verified. Check the record before retrying.');
      }

      const refreshed = await loadPayments();
      const savedInList = refreshed?.find(item => item.paymentId === payment.paymentId);
      if (mismatches !== undefined) {
        if (savedInList) {
          mismatches = [...new Set([...mismatches, ...paymentUpdateMismatches(savedInList, payment.paymentId, payload)])];
        }
        if (mismatches.length) {
          setUpdateWarning('Payment #' + payment.paymentId + ': the server did not return the requested ' +
            mismatches.join(', ') + '. Check the saved record and contact support before retrying.');
        } else if (!savedInList) {
          setUpdateWarning('Payment #' + payment.paymentId + ': saved details matched, but the payment list could not be verified. Refresh before retrying.');
        } else {
          showSuccess('Payment updated successfully.');
        }
      }
    } catch (err) {
      console.error('Payment update failed:', err);
      setError(apiErrorMessage(err, 'Payment could not be updated. Verify the details and try again.'));
    } finally {
      setSaving(false);
    }
  }

  function requestDeletePayment(payment: PaymentRow) {
    setPaymentToDelete(payment);
    setError('');
    setModal('delete');
  }

  async function confirmDeletePayment() {
    if (!paymentToDelete) return;
    setSaving(true);
    setError('');
    try {
      await studentApi.removePayment(paymentToDelete.paymentId);
      showSuccess('Payment deleted successfully.');
      setPaymentToDelete(null);
      setModal(null);
      await loadPayments();
    } catch (err) {
      console.error('Payment deletion failed:', err);
      setError(apiErrorMessage(err, 'Payment could not be deleted. Please retry.'));
    } finally {
      setSaving(false);
    }
  }

  async function createPayment(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setError('');
    if (!paymentForm.paymentDate || paymentForm.paymentDate > dateKey(new Date())) { setError('Payment date cannot be in the future.'); return; }
    if (paymentStatus !== 'ready' || !selectedRegistration || !fee) { setError('Wait for current payment records and course fee details.'); return; }
    const alreadyPaid = paidByRegistration.get(registrationId) ?? 0;
    const balance = Math.max(0, fee.finalFees - alreadyPaid);
    if (!Number.isFinite(paymentForm.paymentAmount) || paymentForm.paymentAmount <= 0 || paymentForm.paymentAmount > balance) { setError('Enter an amount greater than zero and no more than the remaining balance (' + money(balance) + ').'); return; }
    const payload: PaymentRequest = { ...paymentForm, paymentDate: `${paymentForm.paymentDate}T00:00:00`, registrationId };
    setSaving(true);
    try {
      await studentApi.createPayment(payload);
      showSuccess('Payment created successfully.');
      setModal(null);
      await loadPayments();
    }
    catch (err) { console.error('Payment creation failed:', err); setError(apiErrorMessage(err, 'Payment could not be saved. Verify the details and try again.')); }
    finally { setSaving(false); }
  }
  function closeReceipt() {
    receiptRevision.current += 1;
    setReceiptUrl('');
    setReceiptPayment(null);
    setReceiptLoading(false);
    setModal(null);
  }

  async function openReceipt(payment: PaymentRow) {
    const revision = ++receiptRevision.current;
    setReceiptPayment(payment);
    setReceiptUrl('');
    setReceiptError('');
    setReceiptLoading(true);
    setModal('receipt');
    try {
      const { blob } = await createPaymentReceiptPdf({
        paymentId: payment.paymentId,
        registrationId: Number(payment.registrationId || 0),
        studentId: Number(payment.studentId || 0),
        payment,
        requirePremium: true,
      });
      if (receiptRevision.current === revision) setReceiptUrl(URL.createObjectURL(blob));
    } catch (err) {
      if (receiptRevision.current === revision) setReceiptError(apiErrorMessage(err, 'Premium receipt unavailable: payment or fee details could not be verified. Please retry.'));
    } finally {
      if (receiptRevision.current === revision) setReceiptLoading(false);
    }
  }

  function printReceipt() {
    try {
      const frame = receiptFrame.current?.contentWindow;
      if (!frame) return;
      frame.focus();
      frame.print();
    } catch {
      setReceiptError('Use Open PDF and the PDF viewer print button to print this receipt.');
    }
  }

  const clearFilters = () => { setSearch(''); setFromDate(''); setToDate(''); setMode(''); };

  return <section className="container-fluid py-2 ciit-data-page ciit-payments-compact">
    <div className="ciit-page-heading mb-2"><div><h1 className="h3 mb-0">Student Payments</h1></div><div className="d-flex flex-wrap gap-2"><button className="btn btn-outline-primary" onClick={() => { setError(''); void loadPayments(); }} disabled={paymentStatus === 'loading' || saving || modal !== null}><i className="bi bi-arrow-clockwise me-1" />Refresh</button><button className="btn btn-primary" onClick={openCreate} disabled={saving}><i className="bi bi-plus-lg me-1" />Create Payment</button></div></div>
    {!modal && updateWarning && (
      <div className="alert alert-warning d-flex align-items-start justify-content-between gap-2" role="alert">
        <span>{updateWarning}</span>
        <button type="button" className="btn-close" aria-label="Dismiss payment update warning" onClick={() => setUpdateWarning('')} />
      </div>
    )}
    {!modal && (error || paymentsError) && <AutoDismissAlert className="alert alert-warning" message={error || paymentsError} />}
    <div className="card ciit-data-card mb-2"><div className="card-header py-2"><h2 className="h6 mb-0">Payment Filters</h2><button type="button" className="btn btn-sm btn-light" onClick={clearFilters}><i className="bi bi-x-circle me-1" />Clear filters</button></div><div className="card-body py-2"><div className="ciit-payment-filter-grid"><div><label className="form-label mb-1" htmlFor="payment-filter-search">Search</label><div className="ciit-table-search w-100"><i className="bi bi-search" /><input id="payment-filter-search" className="form-control" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Student, payment ID, registration..." /></div></div><div><label className="form-label mb-1" htmlFor="payment-filter-from">From Date</label><input id="payment-filter-from" type="date" className="form-control" value={fromDate} onChange={(e) => setFromDate(e.target.value)} /></div><div><label className="form-label mb-1" htmlFor="payment-filter-to">To Date</label><input id="payment-filter-to" type="date" className="form-control" value={toDate} min={fromDate || undefined} onChange={(e) => setToDate(e.target.value)} /></div><div><label className="form-label mb-1" htmlFor="payment-filter-mode">Payment Mode</label><select id="payment-filter-mode" className="form-select" value={mode} onChange={(e) => setMode(e.target.value)}><option value="">All Modes</option>{['Cash', 'UPI', 'Online', 'Card', 'Bank Transfer', 'Cheque'].map((m) => <option key={m}>{m}</option>)}</select></div></div></div></div>
    <div className="card ciit-data-card">
      <div className="card-header">
        <div>
          <h2 className="h6 mb-1">Payment Transactions</h2>
          <span className="small text-muted">{paymentStatus === 'ready' ? `${filtered.length} transactions · Total: ${money(total)}` : paymentStatus === 'loading' ? 'Loading results…' : 'Results unavailable — refresh to retry.'}</span>
        </div>
      </div>
      <div className="table-responsive">
        <table className="table table-hover align-middle ciit-professional-table ciit-payment-transactions mb-0">
          <thead><tr><th>#</th><th>Payment Date</th><th>Receipt No.</th><th>Student ID</th><th>Student</th><th>Email</th><th>Payment Mode</th><th className="text-end">Amount</th><th className="text-end">Actions</th></tr></thead>
          <tbody>
            {paymentStatus !== 'ready' ? (
              <tr><td colSpan={9} className="ciit-table-state">{paymentStatus === 'loading' ? 'Loading payment records...' : 'Unable to load current payment records. Use Refresh to retry.'}</td></tr>
            ) : visiblePayments.length ? visiblePayments.map((payment, index) => (
              <tr key={payment.paymentId}>
                <td>{paymentPagination.firstRow + index}</td>
                <td>{dateLabel(payment.paymentDate)}</td>
                <td>#{payment.paymentId}</td>
                <td>{payment.studentId || '—'}</td>
                <td className="fw-semibold">{payment.studentName} {payment.lastName}</td>
                <td>{String(payment.emailAddress ?? '—')}</td>
                <td>{payment.paymentMode || '—'}</td>
                <td className="text-end fw-semibold">{money(payment.paymentAmount)}</td>
                <td>
                  <div className="ciit-payment-row-actions">
                    <button type="button" className="btn btn-sm btn-outline-primary" disabled={saving} onClick={() => void openEditPayment(payment)}>Edit</button>
                    <button type="button" className="btn btn-sm btn-outline-danger" disabled={saving} onClick={() => requestDeletePayment(payment)}>Delete</button>
                    <button type="button" className="btn btn-sm btn-outline-primary" disabled={saving} onClick={() => void openReceipt(payment)}>Receipt</button>
                  </div>
                </td>
              </tr>
            )) : <tr><td colSpan={9} className="ciit-table-state">No payment records match these filters.</td></tr>}
          </tbody>
        </table>
      </div>
      {paymentStatus === 'ready' && <TablePagination {...paymentPagination} label="transactions" />}
    </div>

    {modal === 'create' && createPortal(<div className="ciit-modal-backdrop ciit-payment-modal" onMouseDown={() => !saving && closePaymentForm(null)}><div className="ciit-modal-window" role="dialog" aria-modal="true" aria-labelledby="create-payment-title" onMouseDown={(e) => e.stopPropagation()}><div className="ciit-modal-dialog" style={{ maxWidth: 720 }}><div className="modal-content ciit-glass-modal"><div className="modal-header"><div><h2 className="modal-title fs-5" id="create-payment-title">Create Student Payment</h2></div><button className="btn-close" onClick={() => !saving && closePaymentForm(null)} aria-label="Close" /></div><div className="modal-body">{registrationStatus === 'loading' && <p className="small text-muted" role="status">Loading course registrations...</p>}{registrationStatus === 'failed' && <AutoDismissAlert as="p" className="small text-danger" message={registrationError}><button type="button" className="btn btn-link btn-sm p-0" onClick={() => void loadRegistrations()}>Retry</button></AutoDismissAlert>}{paymentStatus !== 'ready' && <p className="small text-muted" role="status">{paymentsError || 'Loading current payment records...'}</p>}<form onSubmit={createPayment}><div className="row g-3">
      <div className="col-12"><label className="form-label">Student *</label><select required className="form-select" value={studentId} onChange={(e) => { setStudentId(Number(e.target.value)); setRegistrationId(0); resetFee(); }}><option value={0}>Select student</option>{registeredStudents.map((r) => <option key={r.studentId} value={r.studentId}>{r.studentName || paymentStudentNames.get(r.studentId) || 'Student'} {r.lastName} · {r.mobileNumber || 'ID ' + r.studentId}</option>)}</select></div>
      <div className="col-12"><label className="form-label">Course Registration *</label><select required className="form-select" value={registrationId} onChange={(e) => chooseRegistration(Number(e.target.value))} disabled={!studentId}><option value={0}>Select registration</option>{eligibleRegistrations.map((r) => <option key={r.registrationId} value={r.registrationId}>{r.courseName || 'Course'} · {r.registrationCode || '#' + r.registrationId}</option>)}</select></div>
      {feeLoading && <div className="col-12 small text-muted">Loading course fee and balance...</div>}
      {fee && selectedRegistration && paymentStatus === 'ready' && <div className="col-12"><div className="ciit-fee-summary"><span>Final Course Fee <strong>{money(fee.finalFees)}</strong></span><span>Already Paid <strong>{money(paidByRegistration.get(registrationId) ?? 0)}</strong></span><span>Balance <strong>{money(Math.max(0, fee.finalFees - (paidByRegistration.get(registrationId) ?? 0)))}</strong></span></div></div>}
      <div className="col-md-4"><label className="form-label">Amount *</label><input type="number" min="0.01" step="0.01" required className="form-control" value={paymentForm.paymentAmount || ''} onChange={(e) => setPaymentForm((p) => ({ ...p, paymentAmount: Number(e.target.value) }))} /></div>
      <div className="col-md-4"><label className="form-label">Payment Date *</label><input type="date" required max={dateKey(new Date())} className="form-control" value={paymentForm.paymentDate} onChange={(e) => setPaymentForm((p) => ({ ...p, paymentDate: e.target.value }))} /></div>
      <div className="col-md-4"><label className="form-label">Payment Mode *</label><select className="form-select" value={paymentForm.paymentMode} onChange={(e) => setPaymentForm((p) => ({ ...p, paymentMode: e.target.value }))}><option>Cash</option><option>UPI</option><option>Online</option><option>Card</option><option>Bank Transfer</option><option>Cheque</option></select></div>
      <div className="col-12"><label className="form-label">Description</label><input className="form-control" value={paymentForm.paymentDescription} onChange={(e) => setPaymentForm((p) => ({ ...p, paymentDescription: e.target.value }))} placeholder="Installment / payment note" /></div>
    </div>{error && <div className="alert alert-danger mt-3">{error}</div>}<div className="d-flex justify-content-end gap-2 mt-4"><button type="button" className="btn btn-light" disabled={saving} onClick={() => closePaymentForm(null)}>Cancel</button><button type="submit" className="btn btn-primary" disabled={saving || feeLoading || paymentStatus !== 'ready' || registrationStatus !== 'ready' || !fee}>{saving ? 'Saving...' : 'Save Payment'}</button></div></form></div></div></div></div></div>, document.body)}

    {modal === 'edit' && createPortal(<div className="ciit-modal-backdrop ciit-payment-modal" onMouseDown={() => !saving && closePaymentForm(null)}><div className="ciit-modal-window" role="dialog" aria-modal="true" aria-labelledby="edit-payment-title" onMouseDown={(e) => e.stopPropagation()}><div className="ciit-modal-dialog" style={{ maxWidth: 650 }}><div className="modal-content ciit-glass-modal"><div className="modal-header"><div><h2 className="modal-title fs-5" id="edit-payment-title">Edit Payment #{editingPaymentId}</h2></div><button className="btn-close" type="button" onClick={() => !saving && closePaymentForm(null)} aria-label="Close" /></div><div className="modal-body"><div className="ciit-fee-summary mb-3"><span>Student<strong>{payments.find((p) => p.paymentId === editingPaymentId)?.studentName || 'Student'}</strong></span><span>Registration<strong>#{registrationId || '—'}</strong></span><span>Course Fee<strong>{fee ? money(fee.finalFees) : '—'}</strong></span></div>{feeLoading && <div className="small text-muted mb-3">Verifying course balance...</div>}<form onSubmit={updatePayment}><div className="row g-3"><div className="col-md-6"><label className="form-label">Amount *</label><input type="number" min="0.01" step="0.01" required className="form-control" value={paymentForm.paymentAmount || ''} onChange={(e) => setPaymentForm((p) => ({ ...p, paymentAmount: Number(e.target.value) }))} /></div><div className="col-md-6"><label className="form-label">Payment Date *</label><input type="date" required max={dateKey(new Date())} className="form-control" value={paymentForm.paymentDate} onChange={(e) => setPaymentForm((p) => ({ ...p, paymentDate: e.target.value }))} /></div><div className="col-md-6"><label className="form-label">Payment Mode *</label><select required className="form-select" value={paymentForm.paymentMode} onChange={(e) => setPaymentForm((p) => ({ ...p, paymentMode: e.target.value }))}><option value="">Select payment mode</option>{withSavedOption(['Cash', 'UPI', 'Online', 'Card', 'Bank Transfer', 'Cheque'], paymentForm.paymentMode).map(option => <option key={option}>{option}</option>)}</select></div><div className="col-12"><label className="form-label">Description</label><textarea className="form-control" rows={2} value={paymentForm.paymentDescription} onChange={(e) => setPaymentForm((p) => ({ ...p, paymentDescription: e.target.value }))} /></div></div>{error && <div className="alert alert-danger mt-3" role="alert">{error}</div>}<div className="d-flex justify-content-end gap-2 mt-4"><button type="button" className="btn btn-light" disabled={saving} onClick={() => closePaymentForm(null)}>Cancel</button><button type="submit" className="btn btn-primary" disabled={saving || feeLoading || !fee || paymentStatus !== 'ready'}>{saving ? 'Saving...' : 'Save Changes'}</button></div></form></div></div></div></div></div>, document.body)}

    {modal === 'delete' && paymentToDelete && createPortal(<div className="ciit-modal-backdrop ciit-payment-modal" onMouseDown={() => !saving && setModal(null)}><div className="ciit-modal-window" role="dialog" aria-modal="true" aria-labelledby="delete-payment-title" onMouseDown={(e) => e.stopPropagation()}><div className="ciit-modal-dialog" style={{ maxWidth: 480 }}><div className="modal-content ciit-glass-modal"><div className="modal-header"><div><h2 className="modal-title fs-5" id="delete-payment-title">Delete Payment #{paymentToDelete.paymentId}?</h2></div><button className="btn-close" type="button" disabled={saving} onClick={() => setModal(null)} aria-label="Close" /></div><div className="modal-body"><p className="mb-2">Delete this payment record?</p><div className="ciit-detail-field mt-3"><small>Payment summary</small><strong>{paymentToDelete.studentName || 'Student'} · {money(paymentToDelete.paymentAmount)} · {dateLabel(paymentToDelete.paymentDate)}</strong></div>{error && <div className="alert alert-danger mt-3" role="alert">{error}</div>}<div className="d-flex justify-content-end gap-2 mt-4"><button type="button" className="btn btn-light" disabled={saving} onClick={() => setModal(null)}>Cancel</button><button type="button" className="btn btn-danger" disabled={saving} onClick={() => void confirmDeletePayment()}>{saving ? 'Deleting...' : 'Delete Payment'}</button></div></div></div></div></div></div>, document.body)}

    {modal === 'receipt' && receiptPayment && createPortal(
      <div className="ciit-modal-backdrop ciit-payment-modal" onMouseDown={closeReceipt}>
        <div className="ciit-modal-window" role="dialog" aria-modal="true" aria-labelledby="receipt-title" onMouseDown={event => event.stopPropagation()}>
          <div className="ciit-modal-dialog ciit-payment-receipt-dialog" style={{ maxWidth: 1200, width: '94vw' }}>
            <div className="modal-content ciit-glass-modal">
              <div className="modal-header">
                <h2 className="modal-title fs-5 me-auto" id="receipt-title">Payment Receipt #{receiptPayment.paymentId}</h2>
                <div className="d-flex align-items-center gap-2">
                  <button type="button" className="btn btn-primary" disabled={!receiptUrl || receiptLoading} onClick={printReceipt}><i className="bi bi-printer me-1" />Print</button>
                  {receiptUrl && <a className="btn btn-outline-primary" href={receiptUrl} target="_blank" rel="noopener noreferrer">Open PDF</a>}
                  <button type="button" className="btn-close" onClick={closeReceipt} aria-label="Close" />
                </div>
              </div>
              <div className="modal-body">
                {receiptLoading && <p role="status">Loading receipt…</p>}
                {receiptError && <div className="alert alert-warning" role="alert">{receiptError} {!receiptUrl && <button type="button" className="btn btn-sm btn-outline-primary" onClick={() => void openReceipt(receiptPayment)}>Retry</button>}</div>}
                {receiptUrl && <iframe ref={receiptFrame} className="ciit-payment-receipt-preview" title="Payment receipt PDF" src={receiptUrl} />}
              </div>
            </div>
          </div>
        </div>
      </div>, document.body)}
  </section>;
}
