import { isAxiosError } from 'axios';

/** HTTP status, or 0 when the server could not be reached. */
export function httpStatus(error: unknown): number | undefined {
  if (!isAxiosError(error)) return undefined;
  return error.response ? error.response.status : 0;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function field(value: Record<string, unknown> | undefined, name: string): unknown {
  if (!value) return undefined;
  const key = Object.keys(value).find(item => item.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : value[key];
}

function plainMessage(value: unknown): string {
  if (typeof value !== 'string') return '';
  const message = value.trim();
  // Do not display proxy HTML pages, raw markup or exception stack traces.
  if (/^\s*<|<\/?[a-z][^>]*>|\n\s*at\s+[\w.$]+[.(]/i.test(message)) return '';
  return message;
}

function validationMessages(value: unknown, depth = 0): string[] {
  if (depth > 5) return [];
  if (typeof value === 'string') {
    const message = plainMessage(value);
    return message ? [message] : [];
  }
  if (Array.isArray(value)) return value.flatMap(item => validationMessages(item, depth + 1));
  const record = asRecord(value);
  if (!record) return [];
  const direct = ['errorMessage', 'message', 'detail']
    .map(key => plainMessage(field(record, key))).find(Boolean);
  if (direct) return [direct];
  return Object.values(record).flatMap(item => validationMessages(item, depth + 1));
}

/** Prefer actionable backend validation errors over a generic ProblemDetails title. */
export function backendErrorMessage(body: unknown, depth = 0): string {
  if (depth > 4) return '';
  if (typeof body === 'string') {
    const message = plainMessage(body);
    if (!message) return '';
    if (/^[{\[]/.test(message)) {
      try {
        return backendErrorMessage(JSON.parse(message), depth + 1);
      } catch {
        return '';
      }
    }
    return message;
  }
  if (Array.isArray(body)) return [...new Set(validationMessages(body))].join(' ');
  const record = asRecord(body);
  if (!record) return '';

  const validation = ['errors', 'validationErrors', 'modelState']
    .flatMap(key => validationMessages(field(record, key)));
  if (validation.length) return [...new Set(validation)].join(' ');

  const nested = ['data', 'result', 'error']
    .map(key => field(record, key))
    .filter(value => value !== null && typeof value === 'object')
    .map(value => backendErrorMessage(value, depth + 1)).find(Boolean);
  if (nested) return nested;

  return ['message', 'detail', 'errorMessage', 'error', 'title']
    .map(key => plainMessage(field(record, key))).find(Boolean) || '';
}


const selections: Record<string, string> = {
  sourceid: 'lead source', leadsourceid: 'lead source', leadid: 'linked lead',
  enquiryid: 'enquiry', branchid: 'branch', qualificationid: 'qualification',
  studentqualificationid: 'qualification', courseid: 'course', trainingcourseid: 'course',
  topicid: 'topic', trainingtopicid: 'topic', employeeid: 'employee or trainer',
  trainerid: 'trainer', studentid: 'student', registrationid: 'course registration',
  batchid: 'batch', batchscheduleid: 'lecture', scheduleattendanceid: 'attendance session',
  roleid: 'role', menuid: 'menu', userid: 'user', contentid: 'topic content', paymentid: 'payment',
};
const inputs: Record<string, string> = {
  candidatename: 'candidate name', studentname: 'student name', employeename: 'employee name',
  firstname: 'first name', lastname: 'last name', coursename: 'course name',
  topicname: 'topic name', batchname: 'batch name', contentname: 'content name',
  rolename: 'role name', emailaddress: 'email address', email: 'email address',
  mobilenumber: 'mobile number', phonenumber: 'phone number', birthdate: 'date of birth',
  dateofbirth: 'date of birth', startdate: 'start date', enddate: 'end date',
  followupdate: 'follow-up date', nextfollowupdate: 'next follow-up date',
  paymentdate: 'payment date', paymentamount: 'payment amount', feesamount: 'course fee',
  installmentpercentage: 'installment percentage', discount: 'discount',
  description: 'description', status: 'status', trainingtype: 'training type',
  paymentmode: 'payment mode', gender: 'gender', localaddress: 'address',
  currentpassword: 'current password', newpassword: 'new password',
  confirmpassword: 'confirmation password', password: 'password',
};
const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

function friendlyValidation(message: string, fieldName = ''): string {
  const text = message.trim();
  if (!text || text.length > 500 ||
      /exception|stack trace|trace\s*id|reference\s*id|sqlstate|sql server|foreign key|constraint|entity framework|system\.[a-z]|mysql|postgres|connection string|bearer\s|https?:\/\//i.test(text)) return '';
  if (/passwords?.*(?:do not match|does not match|mismatch)|confirm(?:ation)? password.*match/i.test(text)) {
    return 'New password and confirm password must match.';
  }
  if (/(?:invalid|expired|used|missing|required).*(?:reset token|token)|(?:reset token|token).*(?:invalid|expired|used|required)/i.test(text)) {
    return 'This reset link is invalid or has expired. Please request a new link.';
  }
  if (/password.*(?:incorrect|wrong)|(?:incorrect|wrong).*password/i.test(text)) {
    return /current/i.test(text) ? 'Please enter your correct current password.' : 'Please check your password and try again.';
  }
  if (/password.*(?:digit|number|uppercase|lowercase|non.?alphanumeric|special character|length|characters|too short|policy)/i.test(text)) {
    return 'Please use a password that meets the security requirements shown on the form.';
  }
  if (/(?:end date|end time|start date|start time).*(?:before|after|greater|later|less|earlier)/i.test(text)) {
    return 'Please select an end date or time that is after the start date or time.';
  }
  const key = normalize(fieldName.split('.').pop() || '');
  const compact = normalize(text);
  const find = (fields: Record<string, string>) =>
    Object.keys(fields).sort((a, b) => b.length - a.length).find(name => key === name || compact.includes(name));
  const selected = find(selections);
  if (selected && /invalid|required|not found|does not exist|must|select|missing|not valid|cannot be null/i.test(text)) {
    return 'Please select a valid ' + selections[selected] + ' and try again.';
  }
  const input = find(inputs);
  if (input && /already|duplicate|exists|in use|taken/i.test(text)) {
    return 'This ' + inputs[input] + ' is already in use. Please check the details.';
  }
  if (input && /invalid|required|not valid|must|missing|format|length|range|empty|cannot|should|enter|between|exceed/i.test(text)) {
    if (input === 'mobilenumber' || input === 'phonenumber') {
      return /10\s*[- ]?digit|exactly 10/i.test(text) ? 'Please enter a valid 10-digit mobile number.' : 'Please enter a valid mobile number.';
    }
    if (/required|missing|empty/i.test(text)) return 'Please enter your ' + inputs[input] + '.';
    return 'Please enter a valid ' + inputs[input] + '.';
  }
  if (/already (?:exists|registered|assigned|enrolled)|duplicate (?:record|entry)/i.test(text)) {
    return 'This record already exists. Please check the existing records before trying again.';
  }
  if (/cannot (?:delete|remove).*in use|(?:delete|remove).*associated|dependent records/i.test(text)) {
    return 'This record is linked to other records and cannot be deleted.';
  }
  return '';
}

function collectFriendlyErrors(body: unknown, depth = 0, fieldName = ''): string[] {
  if (depth > 5) return [];
  if (typeof body === 'string') {
    if (/^\s*[\[{]/.test(body)) {
      try { return collectFriendlyErrors(JSON.parse(body), depth + 1, fieldName); }
      catch { return []; }
    }
    const message = friendlyValidation(body, fieldName);
    return message ? [message] : [];
  }
  if (Array.isArray(body)) return body.flatMap(item => collectFriendlyErrors(item, depth + 1, fieldName));
  const record = asRecord(body);
  if (!record) return [];
  const declared = field(record, 'field') ?? field(record, 'propertyName') ?? field(record, 'fieldName');
  const currentField = typeof declared === 'string' ? declared : fieldName;
  return Object.entries(record).flatMap(([key, value]) => {
    const lower = key.toLowerCase();
    if (['status', 'statuscode', 'traceid', 'referenceid', 'code', 'field', 'fieldname', 'propertyname', 'type', 'instance'].includes(lower)) return [];
    const nextField = ['errors', 'validationerrors', 'modelstate', 'data', 'result', 'error', 'message', 'detail', 'errormessage', 'title'].includes(lower) ? currentField : key;
    return collectFriendlyErrors(value, depth + 1, nextField);
  });
}

export function friendlyBackendError(body: unknown, fallback: string): string {
  return [...new Set(collectFriendlyErrors(body))].join(' ') || fallback;
}

// Raw messages are for existing business decisions, never for display.
export function rawApiErrorMessage(error: unknown): string {
  return isAxiosError(error) ? backendErrorMessage(error.response?.data) : '';
}

/** Explicit failure envelopes must not be reported as successful saves. */
export function mutationFailureStatus(body: unknown): number | undefined {
  const record = asRecord(body);
  const status = Number(field(record, 'statusCode'));
  if (Number.isInteger(status) && status >= 400 && status <= 599) return status;
  if (field(record, 'success') === false || field(record, 'isSuccess') === false) return 400;
  return undefined;
}

export function apiErrorMessage(error: unknown, fallback: string): string {
  const safeFallback = fallback.replace(/\s*\(HTTP \d+\)/gi, '');
  if (!isAxiosError(error)) return safeFallback;
  const status = error.response && error.response.status < 400
    ? mutationFailureStatus(error.response.data) ?? error.response.status
    : error.response?.status;
  if (!error.response) return 'Unable to connect to the server. Please check your connection and try again.';
  if (status === 403) return 'You do not have permission to perform this action. Please contact your administrator.';
  if (status === 429) return 'Too many requests. Please wait a moment and try again.';
  if (status !== undefined && status >= 500) return safeFallback + ' The server encountered a problem. Please try again later.';
  return friendlyBackendError(error.response.data, safeFallback);
}
