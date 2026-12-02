import { Link } from 'react-router-dom';

type StudentRow = Record<string, unknown>;

interface StudentDashboardProps {
  studentRecordLoaded: boolean;
  loading: boolean;
  courseRows: StudentRow[];
  batchRows: StudentRow[];
  batchesLoading: boolean;
  batchesResolved: boolean;
  batchesError: string;
  paymentRows: StudentRow[];
  totalPaid: number;
}

function field(row: StudentRow, ...keys: string[]): unknown {
  for (const key of keys) {
    const value = row[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return null;
}

function detail(value: unknown): string {
  if (value === null || value === undefined) return 'Not available';
  const text = String(value).trim();
  return !text || /^(string|null|undefined)$/i.test(text) ? 'Not available' : text;
}

function paymentDate(row: StudentRow): string | null {
  const value = field(row, 'paymentDate', 'payment_Date', 'payment_date', 'PaymentDate');
  if (typeof value !== 'string' || !value.trim()) return null;
  const iso = /^\d{4}-\d{2}-\d{2}/.exec(value);
  return iso ? iso[0] : value.trim();
}

function paymentDateOrder(row: StudentRow): number {
  const value = paymentDate(row);
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

const money = (amount: number) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount);

export default function StudentDashboard({
  studentRecordLoaded,
  loading,
  courseRows,
  batchRows,
  batchesLoading,
  batchesResolved,
  batchesError,
  paymentRows,
  totalPaid,
}: StudentDashboardProps) {
  const recentPayments = [...paymentRows]
    .sort((first, second) => paymentDateOrder(second) - paymentDateOrder(first))
    .slice(0, 3);

  const dataUnavailable = loading
    ? 'Loading your student information…'
    : studentRecordLoaded
      ? ''
      : 'Your student information is currently unavailable.';

  return (
    <div className="sp-section-page sp-dashboard sp-dashboard-mosaic">
      <div id="student-overview" className="sp-mosaic-grid" aria-label="Student account summary">
        <section className="sp-panel sp-dashboard-panel sp-mosaic-courses" aria-labelledby="sp-dashboard-courses-title">
          <div className="sp-dashboard-panel-heading">
            <div>
              <div className="sp-mosaic-summary">
                <span className="sp-dashboard-item-icon" aria-hidden="true"><i className="bi bi-book" /></span>
                <div>
                  <strong className="sp-mosaic-value">{studentRecordLoaded ? courseRows.length : '—'}</strong>
                  <h2 id="sp-dashboard-courses-title">Enrolled courses</h2>
                </div>
              </div>
            </div>
            <Link className="sp-dashboard-view-link" to="/student-portal/courses">View all <i className="bi bi-arrow-right" aria-hidden="true" /></Link>
          </div>
          {courseRows.length ? (
            <ul className="sp-dashboard-record-list">
              {courseRows.slice(0, 3).map((course, index) => (
                <li key={String(field(course, 'registrationId', 'registration_Id', 'registration_id') ?? index)}>
                  <span className="sp-dashboard-item-icon" aria-hidden="true"><i className="bi bi-book" /></span>
                  <div className="sp-dashboard-item-copy">
                    <strong>{detail(field(course, 'courseName', 'course_Name', 'course_name'))}</strong>
                    <small>Registration: {detail(field(course, 'registrationCode', 'registration_Code', 'registration_code'))}</small>
                    {field(course, 'currentStatus', 'current_Status', 'status') !== null && (
                      <small>Status: {detail(field(course, 'currentStatus', 'current_Status', 'status'))}</small>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          ) : <p className="sp-dashboard-empty">{dataUnavailable || 'No registered courses are available in your student record.'}</p>}
          {courseRows.length > 3 && <p className="sp-dashboard-extra">Showing 3 of {courseRows.length} registered courses.</p>}
        </section>

        <div className="sp-mosaic-side">
          <section className="sp-panel sp-dashboard-panel sp-mosaic-finance" aria-labelledby="sp-dashboard-finance-title">
            <div className="sp-mosaic-summary">
              <span className="sp-dashboard-item-icon" aria-hidden="true"><i className="bi bi-wallet2" /></span>
              <div>
                <h2 id="sp-dashboard-finance-title">Payment total</h2>
                <strong className="sp-mosaic-value">{paymentRows.length ? money(totalPaid) : '—'}</strong>
                <p className="sp-dashboard-extra">{studentRecordLoaded ? paymentRows.length : '—'} recorded payments</p>
              </div>
            </div>
          </section>

          <section className="sp-panel sp-dashboard-panel sp-mosaic-batches" aria-labelledby="sp-dashboard-batches-title">
            <div className="sp-dashboard-panel-heading">
              <div>
                <div className="sp-mosaic-summary">
                  <span className="sp-dashboard-item-icon" aria-hidden="true"><i className="bi bi-calendar3" /></span>
                  <div>
                    <strong className="sp-mosaic-value">{studentRecordLoaded && !batchesLoading && (batchesResolved || batchRows.length > 0) ? batchRows.length : '—'}</strong>
                    <h2 id="sp-dashboard-batches-title">Assigned batches</h2>
                  </div>
                </div>
              </div>
              <Link className="sp-dashboard-view-link" to="/student-portal/batches">View all <i className="bi bi-arrow-right" aria-hidden="true" /></Link>
            </div>
            {!batchesLoading && batchRows.length ? (
              <ul className="sp-dashboard-record-list">
                {batchRows.slice(0, 2).map((batch, index) => (
                  <li key={String(field(batch, 'batchId', 'batch_Id', 'batch_id') ?? index)}>
                    <span className="sp-dashboard-item-icon" aria-hidden="true"><i className="bi bi-calendar3" /></span>
                    <div className="sp-dashboard-item-copy">
                      <strong>{detail(field(batch, 'batchName', 'batch_Name', 'batch_name'))}</strong>
                      {field(batch, 'batchTime', 'batch_Time', 'batch_time') !== null && (
                        <small>Time: {detail(field(batch, 'batchTime', 'batch_Time', 'batch_time'))}</small>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="sp-dashboard-empty" role="status">{batchesError || dataUnavailable || (batchesLoading || !batchesResolved ? 'Loading assigned batches…' : 'No batches have been assigned to your account yet.')}</p>
            )}
          {batchesError && batchRows.length > 0 && !batchesLoading && <p className="sp-dashboard-extra" role="status">Showing available batch records. {batchesError}</p>}
          </section>
        </div>
      </div>

      <section className="sp-panel sp-dashboard-panel sp-mosaic-payments" aria-labelledby="sp-dashboard-payments-title">
        <div className="sp-dashboard-panel-heading">
          <div>
            <h2 id="sp-dashboard-payments-title">Recent Payments</h2>
            <p>Your latest recorded transactions.</p>
          </div>
          <Link className="sp-dashboard-view-link" to="/student-portal/payments">View all <i className="bi bi-arrow-right" aria-hidden="true" /></Link>
        </div>
        {recentPayments.length ? (
          <ul className="sp-dashboard-record-list">
            {recentPayments.map((payment, index) => {
              const amount = field(payment, 'paymentAmount', 'payment_Amount', 'payment_amount');
              const numericAmount = amount === null ? NaN : Number(amount);
              return (
                <li key={String(field(payment, 'paymentId', 'payment_Id', 'payment_id') ?? index)}>
                  <span className="sp-dashboard-item-icon" aria-hidden="true"><i className="bi bi-receipt" /></span>
                  <div className="sp-dashboard-item-copy">
                    <strong>{paymentDate(payment) ?? 'Payment date not available'}</strong>
                    <small>{detail(field(payment, 'paymentMode', 'payment_Mode', 'payment_mode'))}</small>
                  </div>
                  <strong className="sp-dashboard-payment-amount">{Number.isFinite(numericAmount) ? money(numericAmount) : '—'}</strong>
                </li>
              );
            })}
          </ul>
        ) : <p className="sp-dashboard-empty">{dataUnavailable || 'No payment records are available yet.'}</p>}
      </section>

      <aside className="sp-panel sp-mosaic-learning" aria-labelledby="sp-dashboard-learning-title">
        <i className="bi bi-info-circle" aria-hidden="true" />
        <div>
          <h2 id="sp-dashboard-learning-title">Learning updates</h2>
          <p>Attendance can be viewed in assigned batch details when available. Upcoming class dates and course completion percentages are not available from the current student API.</p>
        </div>
      </aside>
    </div>
  );
}
