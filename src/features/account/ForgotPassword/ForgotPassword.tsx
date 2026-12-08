import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { studentPasswordApi } from '@/api/studentPasswordApi';
import { apiErrorMessage, httpStatus } from '@/core/http/errors';
import { useAutoDismissMessage } from '@/core/notifications/useAutoDismissMessage';
import { accountApi } from '@/api/accountApi';
import './ForgotPassword.css';


const EMAIL_RE = /^[^\s@]+@[^\s@]+$/;
const loginState = { from: '/student-portal' };

function forgotPasswordError(cause: unknown): string {
  const status = httpStatus(cause);
  // Do not log request bodies, student email addresses, tokens or server response bodies.
  if (status === 0) return 'Could not reach the password reset service. Check your connection and try again.';
  if (status === 429) return 'Too many reset requests. Please try again later. (HTTP 429)';
  if (status !== undefined && status >= 500) {
    return `The password reset service is currently unavailable. Please try again later. (HTTP ${status})`;
  }
  if (status !== undefined && status >= 400) {
    return apiErrorMessage(cause, `The password reset request was rejected. Please try again or contact your institute. (HTTP ${status})`);
  }
  return apiErrorMessage(cause, 'Unable to request a password reset. Please try again.');
}

export default function ForgotPassword({ student = false }: { student?: boolean }) {
  const [emailAddress, setEmailAddress] = useState('');
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const [sentEmail, setSentEmail] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useAutoDismissMessage();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    setError('');
    setSuccess('');
    setSentEmail('');
    const email = emailAddress.trim();
    if (!EMAIL_RE.test(email)) {
      setError('Please enter a valid registered email address.');
      return;
    }
    pending.current = true;
    setSaving(true);
    try {
      const message = student
        ? await studentPasswordApi.forgotPassword({ emailAddress: email })
        : await accountApi.forgotPassword({ emailAddress: email }).then(body => {
          if (body && (Number(body.statusCode ?? body.StatusCode) >= 400 || body.success === false ||
            body.isSuccess === false || body.Success === false || body.IsSuccess === false)) {
            throw new Error('Password reset request rejected.');
          }
          return '';
        });
      setSentEmail(email);
      setSuccess(message || 'Password reset requested. Check your registered email.');
    } catch (cause) {
      setError(forgotPasswordError(cause));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <div className="ciit-host cmp-forgot-password">
      <div className="fp-page"><div className="fp-card">
        <h1>Forgot Password</h1>
        <p className="fp-sub">Enter your registered email to request a password reset.</p>
        <form onSubmit={submit} noValidate>
          <div className="form-group">
            <label htmlFor="student-recovery-email">Email Address</label>
            <input id="student-recovery-email" type="email" autoComplete="email" value={emailAddress}
              onChange={event => { setEmailAddress(event.target.value); setSentEmail(''); setSuccess(''); setError(''); }} required disabled={saving} />
          </div>
          {error && <div className="error-message" role="alert">{error}</div>}
          {success && <div className="success-message" role="status">{success}</div>}
          <button type="submit" className="fp-btn" disabled={saving}>{saving ? 'Sending…' : 'Request Reset'}</button>
        </form>
        <Link to={student ? "/student-reset-password" : "/reset-password"} state={{ emailAddress: sentEmail || emailAddress.trim() }} className="fp-back">
          {student ? 'Already have a reset token?' : 'Already have an email OTP?'}
        </Link>
        <Link to="/login" state={student ? loginState : undefined} className="fp-back">← Back to Login</Link>
      </div></div>
    </div>
  );
}

