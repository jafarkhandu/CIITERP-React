import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { accountApi } from '@/api/accountApi';
import { apiErrorMessage, friendlyBackendError, mutationFailureStatus } from '@/core/http/errors';
import { studentPasswordValidation } from '@/features/student/studentPasswordValidation';
import '@/features/account/ForgotPassword/ForgotPassword.css';
import './ResetPassword.css';

export default function ResetPassword({ student = false }: { student?: boolean }) {
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const initialEmail = (location.state as { emailAddress?: unknown } | null)?.emailAddress;
  const linkEmail = params.get('email') || params.get('emailAddress') || '';
  const linkToken = params.get('token') || '';
  const [email, setEmail] = useState(linkEmail || (typeof initialEmail === 'string' ? initialEmail : ''));
  const [credential, setCredential] = useState(linkToken);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmation, setShowConfirmation] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [completed, setCompleted] = useState(false);
  const pending = useRef(false);
  const forgotPath = student ? '/student-forgot-password' : '/forgot-password';

  useEffect(() => {
    if (!completed) return;
    const timer = window.setTimeout(() => {
      navigate('/login', {
        replace: true,
        state: student ? { from: '/student-portal' } : undefined,
      });
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [completed, navigate, student]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || completed) return;
    setError('');
    if (!/^[^\s@]+@[^\s@]+$/.test(email.trim())) {
      setError('Enter your registered email address.');
      return;
    }
    if (!credential.trim()) {
      setError('Request a new reset link or enter the token from your email.');
      return;
    }
    const validation = studentPasswordValidation(newPassword, confirmPassword);
    if (validation || newPassword.length < 8) {
      setError(validation || 'Password must contain at least 8 characters.');
      return;
    }

    pending.current = true;
    setSaving(true);
    try {
      const response = await accountApi.resetPassword({
        emailAddress: email.trim(),
        token: credential.trim(),
        newPassword,
        confirmPassword,
      });
      if (mutationFailureStatus(response) !== undefined) {
        setError(friendlyBackendError(response, 'Unable to reset password. Please request a new link and try again.'));
        return;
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
          <p className="rp-sub">Create a new password for your account.</p>
          {completed ? (
            <div className="success-message" role="status">Password reset successfully. Sign in using your new password.</div>
          ) : (
            <form onSubmit={submit} noValidate>
              {linkEmail ? (
                <p className="rp-account">Account: {linkEmail}</p>
              ) : (
                <div className="form-group">
                  <label htmlFor="reset-email">Email Address</label>
                  <input id="reset-email" type="email" autoComplete="email" value={email}
                    placeholder="Enter your registered email"
                    disabled={saving} onChange={event => setEmail(event.target.value)} required />
                </div>
              )}
              {!linkToken && (
                <div className="form-group">
                  <label htmlFor="reset-credential">Reset Token</label>
                  <input id="reset-credential" type="password"
                    autoComplete="off" value={credential}
                    onChange={event => setCredential(event.target.value)} disabled={saving} required />
                </div>
              )}
              <div className="form-group">
                <label htmlFor="newPassword">New Password</label>
                <div className="rp-password-field">
                  <input id="newPassword" type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={newPassword}
                    onChange={event => setNewPassword(event.target.value)} disabled={saving} required />
                  <button type="button" className="rp-password-toggle" disabled={saving}
                    aria-label={`${showPassword ? 'Hide' : 'Show'} new password`}
                    onClick={() => setShowPassword(previous => !previous)}>
                    <i className={showPassword ? 'bi bi-eye-slash' : 'bi bi-eye'} aria-hidden="true" />
                  </button>
                </div>
              </div>
              <div className="form-group">
                <label htmlFor="confirmPassword">Confirm Password</label>
                <div className="rp-password-field">
                  <input id="confirmPassword" type={showConfirmation ? 'text' : 'password'} autoComplete="new-password" value={confirmPassword}
                    onChange={event => setConfirmPassword(event.target.value)} disabled={saving} required />
                  <button type="button" className="rp-password-toggle" disabled={saving}
                    aria-label={`${showConfirmation ? 'Hide' : 'Show'} confirm password`}
                    onClick={() => setShowConfirmation(previous => !previous)}>
                    <i className={showConfirmation ? 'bi bi-eye-slash' : 'bi bi-eye'} aria-hidden="true" />
                  </button>
                </div>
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
