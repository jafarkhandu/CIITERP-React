import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ACTION_SUCCESS_EVENT } from '@/core/notifications/actionSuccess';
import { ALERT_DISMISS_MS } from '@/core/notifications/useAutoDismissMessage';

export default function ActionSuccess() {
  const [notice, setNotice] = useState<{ message: string } | null>(null);

  useEffect(() => {
    const receive = (event: Event) => {
      const message = (event as CustomEvent<string>).detail;
      if (typeof message === 'string' && message) setNotice({ message });
    };
    window.addEventListener(ACTION_SUCCESS_EVENT, receive);
    return () => window.removeEventListener(ACTION_SUCCESS_EVENT, receive);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), ALERT_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  if (!notice) return null;
  return createPortal(
    <div className="alert alert-success d-flex align-items-center gap-3 shadow" role="status"
      style={{ position: 'fixed', top: '1rem', right: '1rem', zIndex: 11000, maxWidth: 'min(420px, calc(100vw - 2rem))' }}>
      <i className="bi bi-check-circle" aria-hidden="true" />
      <span>{notice.message}</span>
      <button type="button" className="btn-close ms-auto" aria-label="Dismiss message" onClick={() => setNotice(null)} />
    </div>, document.body,
  );
}
