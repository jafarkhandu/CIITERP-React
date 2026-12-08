import { useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { accountApi } from '@/api/accountApi';
import { studentPasswordApi } from '@/api/studentPasswordApi';
import { apiErrorMessage } from '@/core/http/errors';
import { backendErrorMessage } from '@/core/http/errors';
import { studentPasswordValidation } from '@/features/student/studentPasswordValidation';
import '@/features/account/ForgotPassword/ForgotPassword.css';
import './ResetPassword.css';

export default function ResetPassword({ student = false }: { student?: boolean }) {
  const [params] = useSearchParams();
  const location = useLocation();
  const initialEmail = (location.state as { emailAddress?: unknown } | null)?.emailAddress;
  const linkEmail = params.get('email') || params.get('emailAddress') || '';
  const linkToken = params.get('token') || '';
  const [email, setEmail] = useState(linkEmail || (typeof initialEmail === 'string' ? initialEmail : ''));
  const [credential, setCredential] = useState(linkToken);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [completed, setCompleted] = useState(false);
  const pending = useRef(false);
  const tokenMode = student || Boolean(linkToken);
  const forgotPath = student ? '/student-forgot-password' : '/forgot-password';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || completed) return;
    setError('');
    if (!/^[^\s@]+@[^\s@]+$/.test(email.trim())) {
      setError('Enter your registered email address.');
      return;
    }
    if (!credential.trim()) {
      setError(tokenMode ? 'Request a new reset link or enter the token from your email.' : 'Enter the OTP from your email.');
      return;
    }
    const validation = studentPasswordValidation(newPassword, confirmPassword);
    if (validation || (!student && newPassword.length < 8)) {
      setError(validation || 'Password must contain at least 8 characters.');
      return;
    }

    pending.current = true;
    setSaving(true);
    try {
      if (student) {
        await studentPasswordApi.resetPassword({
          emailAddress: email.trim(), token: credential.trim(), newPassword, confirmPassword,
        });
      } else {
        const response = await accountApi.resetPassword({
          email: email.trim(),
          ...(tokenMode ? { token: credential.trim() } : { otp: credential.trim() }),
          newPassword, confirmPassword,
        });
        if (response && (Number(response.statusCode ?? response.StatusCode) >= 400 ||
          response.success === false || response.isSuccess === false ||
          response.Success === false || response.IsSuccess === false)) {
          setError(backendErrorMessage(response) || 'Unable to reset password.');
          return;
        }
      }
      setNewPassword('');
      setConfirmPassword('');
      setCredential('');
      setCompleted(true);
    } catch (cause) {
      setError(apiErrorMessage(cause, 'Unable to reset password. Request a new reset link and try again.'));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <div className="ciit-host cmp-reset-password cmp-forgot-password">
      <div className="rp-page">
        <div className="rp-card">
          <div className="rp-brand"><span>CIIT</span> Training Institute</div>
          <h1>Reset Password</h1>
          <p className="rp-sub">Create a new password for your {student ? 'student' : 'employee'} account.</p>
          {completed ? (
            <div className="success-message" role="status">Password reset successfully. Sign in using your new password.</div>
          ) : (
            <form onSubmit={submit} noValidate>
              <div className="form-group">
                <label htmlFor="reset-email">Email Address</label>
                <input id="reset-email" type="email" autoComplete="email" value={email}
                  readOnly={Boolean(linkEmail)} disabled={saving} onChange={event => setEmail(event.target.value)} required />
              </div>
              {!linkToken && (
                <div className="form-group">
                  <label htmlFor="reset-credential">{tokenMode ? 'Reset Token' : 'Email OTP'}</label>
                  <input id="reset-credential" type={tokenMode ? 'password' : 'text'}
                    autoComplete={tokenMode ? 'off' : 'one-time-code'} value={credential}
                    onChange={event => setCredential(event.target.value)} disabled={saving} required />
                </div>
              )}
              <div className="form-group">
                <label htmlFor="newPassword">New Password</label>
                <input id="newPassword" type="password" autoComplete="new-password" value={newPassword}
                  onChange={event => setNewPassword(event.target.value)} disabled={saving} required />
              </div>
              <div className="form-group">
                <label htmlFor="confirmPassword">Confirm Password</label>
                <input id="confirmPassword" type="password" autoComplete="new-password" value={confirmPassword}
                  onChange={event => setConfirmPassword(event.target.value)} disabled={saving} required />
              </div>
              {error && <div className="error-message" role="alert">{error}</div>}
              <button type="submit" className="rp-btn" disabled={saving}>{saving ? 'Resetting…' : 'Reset Password'}</button>
            </form>
          )}
          {!completed && <Link to={forgotPath} className="fp-back">Request a new reset link</Link>}
          <Link to="/login" state={student ? { from: '/student-portal' } : undefined} className="fp-back">← Back to Login</Link>
        </div>
      </div>
    </div>
  );
}
