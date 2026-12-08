import ForgotPassword from '@/features/account/ForgotPassword/ForgotPassword';
import ResetPassword from '@/features/account/ResetPassword/ResetPassword';

export function StudentForgotPassword() {
  return <ForgotPassword student />;
}

export function StudentResetPassword() {
  return <ResetPassword student />;
}
