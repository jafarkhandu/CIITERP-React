export const ACTION_SUCCESS_EVENT = 'ciit:action-success';

/** Report a completed user action, not an individual HTTP request. */
export function showSuccess(message: string): void {
  window.dispatchEvent(new CustomEvent<string>(ACTION_SUCCESS_EVENT, { detail: message }));
}
