import { http } from '@/core/http/httpClient';
import { API_ENDPOINTS } from '@/core/config/api-endpoints';
import { extractRows } from '@/api/studentApi';
import { mutationFailureStatus } from '@/core/http/errors';
import { trainingTopicApi } from '@/api/developerTrainingApi';

export interface CreateBatchRequest {
  batch_name: string;
  topic_id: number;
  employee_id: number;
  start_date: string;
  end_date: string;
  batch_time: string;
  branch_id: number;
  playlist_title: string;
  playlist_key: string;
}

export interface AddBatchStudentRequest {
  batch_id: number;
  registration_id: number;
}

export interface BatchScheduleAttendanceRequest {
  batch_schedule_id: number;
  attendance_date: string;
}

const baseUrl = API_ENDPOINTS.batchManagement;
const batchUrl = `${baseUrl}/Batch`;
const studentUrl = `${baseUrl}/BatchStudent`;
const scheduleUrl = `${baseUrl}/BatchSchedule`;
const scheduleAttendanceUrl = `${baseUrl}/BatchScheduleAttendance`;
const attendanceUrl = `${baseUrl}/ScheduleAttendance`;

function requirePositiveId(id: number, name: string): void {
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error(`${name} must be a positive integer.`);
  }
}

export const batchApi = {
  getAll: async () => extractRows((await http.get(`${batchUrl}/get-all-batches`)).data),
  getById: async (id: number) => {
    requirePositiveId(id, 'batchId');
    return (await http.get(`${batchUrl}/get-batch-by-id/${id}`)).data;
  },
  create: async (body: CreateBatchRequest) => (await http.post(`${batchUrl}/create-batch`, body)).data,
  update: async (id: number, body: Partial<CreateBatchRequest>) => {
    requirePositiveId(id, 'batchId');
    return (await http.put(`${batchUrl}/update/${id}`, body)).data;
  },
  remove: async (id: number) => {
    requirePositiveId(id, 'batchId');
    return (await http.delete(`${batchUrl}/delete/${id}`)).data;
  },
  restore: async (id: number) => {
    requirePositiveId(id, 'batchId');
    return (await http.put(`${batchUrl}/restore/${id}`, {})).data;
  },
};

export const batchStudentApi = {
  create: async (body: AddBatchStudentRequest) => (await http.post(`${studentUrl}/add-student`, body)).data,
  getAll: async () => extractRows((await http.get(`${studentUrl}/get-all-batch-students`)).data),
  getById: async (id: number) => {
    requirePositiveId(id, 'batchStudentId');
    return (await http.get(`${studentUrl}/get-batchstudent-by-id/${id}`)).data;
  },
  update: async (id: number, body: Partial<AddBatchStudentRequest>) => {
    requirePositiveId(id, 'batchStudentId');
    return (await http.put(`${studentUrl}/${id}`, body)).data;
  },
  remove: async (id: number) => {
    requirePositiveId(id, 'batchStudentId');
    return (await http.delete(`${studentUrl}/${id}`)).data;
  },
  getByBatch: async (batchId: number, fresh = false) => {
    requirePositiveId(batchId, 'batchId');
    const { data } = await http.get(`${studentUrl}/get-students-by-batchId/${batchId}`,
      fresh ? { headers: { 'Cache-Control': 'no-cache' } } : undefined);
    return fresh ? verifiedAssignmentRows(data) : extractRows(data);
  },
  restore: async (id: number) => {
    requirePositiveId(id, 'batchStudentId');
    return (await http.put(`${studentUrl}/${id}/restore`, {})).data;
  },
  getRegistrations: async (batchId: number) => {
    requirePositiveId(batchId, 'batchId');
    const { data } = await http.get(`${API_ENDPOINTS.registration}/all-eligible-students-for-the-batch/${batchId}`, {
      headers: { 'Cache-Control': 'no-cache' },
    });
    return verifiedAssignmentRows(data);
  },
};

/** Do not interpret a failed or malformed eligibility/roster response as an empty list. */
function verifiedAssignmentRows(value: unknown, depth = 0): Record<string, unknown>[] {
  if (depth > 6 || mutationFailureStatus(value) !== undefined) {
    throw new Error('Batch student lookup was unsuccessful.');
  }
  if (Array.isArray(value)) {
    if (value.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
      throw new Error('Batch student lookup returned invalid records.');
    }
    return value as Record<string, unknown>[];
  }
  if (value && typeof value === 'object') {
    const row = value as Record<string, unknown>;
    for (const key of ['data', 'result', 'items', 'records', 'list', 'students', 'value', '$values']) {
      if (row[key] && typeof row[key] === 'object') return verifiedAssignmentRows(row[key], depth + 1);
    }
  }
  throw new Error('Batch student lookup returned an unrecognized response.');
}

/**
 * Student-scoped batch assignments. The backend must derive the current
 * student from the authenticated JWT; never request a global roster here.
 */
export const studentBatchApi = {
  getByRegistration: async (registrationId: number): Promise<Record<string, unknown>[]> => {
    requirePositiveId(registrationId, 'registrationId');
    const config = { headers: { 'Cache-Control': 'no-cache' } };
    const { data } = await http.get(`${API_ENDPOINTS.studentBatch}/get-student-batches/${registrationId}`, config);
    const rows = verifiedAttendanceRows(data);
    if (rows.length) return rows;

    // An empty student-service result can disagree with the assignment service.
    // Query only this verified registration, using the same student JWT.
    // Never fall back after an authorization error or request a global roster.
    const assignmentResponse = await http.get(
      `${studentUrl}/GetStudentsByRegistrationId/${registrationId}`,
      config,
    );
    return verifiedAttendanceRows(assignmentResponse.data);
  },
};

export const batchScheduleApi = {
  generate: async (batchId: number) => {
    requirePositiveId(batchId, 'batchId');
    return (await http.post(`${scheduleUrl}/generate-batch-schedule/${batchId}`, {})).data;
  },
  getAll: async () => extractRows((await http.get(`${scheduleUrl}/get-all-batch-schedule`)).data),
  getById: async (id: number) => {
    requirePositiveId(id, 'batchScheduleId');
    return (await http.get(`${scheduleUrl}/get-batchschedule-by-id/${id}`)).data;
  },
  update: async (id: number, body: unknown) => {
    requirePositiveId(id, 'batchScheduleId');
    return (await http.put(`${scheduleUrl}/${id}`, body)).data;
  },
  remove: async (id: number) => {
    requirePositiveId(id, 'batchScheduleId');
    return (await http.delete(`${scheduleUrl}/${id}`)).data;
  },
  getByBatch: async (batchId: number, fresh = false) => {
    requirePositiveId(batchId, 'batchId');
    const { data } = await http.get(`${scheduleUrl}/get-batch-by-batchId/${batchId}`,
      fresh ? { headers: { 'Cache-Control': 'no-cache' } } : undefined);
    return fresh ? verifiedAttendanceRows(data) : extractRows(data);
  },
  restore: async (id: number) => {
    requirePositiveId(id, 'batchScheduleId');
    return (await http.put(`${scheduleUrl}/${id}/restore`, {})).data;
  },
  getContents: async () => (await http.get(`${scheduleUrl}/contents`)).data,
};

/** A malformed lookup must not be treated as an empty list before a write. */
function verifiedAttendanceRows(value: unknown, depth = 0): Record<string, unknown>[] {
  if (depth > 6) throw new Error('Attendance lookup returned an unrecognized response.');
  if (Array.isArray(value)) {
    if (value.some((row) => !row || typeof row !== 'object' || Array.isArray(row))) {
      throw new Error('Attendance lookup returned invalid records.');
    }
    return value as Record<string, unknown>[];
  }
  if (value && typeof value === 'object') {
    const row = value as Record<string, unknown>;
    if (row.success === false || row.isSuccess === false) throw new Error('Attendance lookup was unsuccessful.');
    for (const key of ['data', 'result', 'items', 'records', 'list', 'batches', 'students', 'schedules', 'value', '$values']) {
      if (row[key] && typeof row[key] === 'object') return verifiedAttendanceRows(row[key], depth + 1);
    }
  }
  throw new Error('Attendance lookup returned an unrecognized response.');
}

async function getAttendanceRows(url: string, fresh: boolean): Promise<Record<string, unknown>[]> {
  const { data } = await http.get(url, fresh ? { headers: { 'Cache-Control': 'no-cache' } } : undefined);
  return fresh ? verifiedAttendanceRows(data) : extractRows(data);
}

export const batchScheduleAttendanceApi = {
  create: async (body: BatchScheduleAttendanceRequest) =>
    (await http.post(`${scheduleAttendanceUrl}/create`, body)).data,
  getAll: async (fresh = false) => getAttendanceRows(`${scheduleAttendanceUrl}/get-all`, fresh),
  getById: async (id: number) => {
    requirePositiveId(id, 'batchScheduleAttendanceId');
    return (await http.get(`${scheduleAttendanceUrl}/${id}`)).data;
  },
  update: async (id: number, body: unknown) => {
    requirePositiveId(id, 'batchScheduleAttendanceId');
    return (await http.put(`${scheduleAttendanceUrl}/${id}`, body)).data;
  },
  remove: async (id: number) => {
    requirePositiveId(id, 'batchScheduleAttendanceId');
    return (await http.delete(`${scheduleAttendanceUrl}/${id}`)).data;
  },
  restore: async (id: number) => {
    requirePositiveId(id, 'batchScheduleAttendanceId');
    return (await http.put(`${scheduleAttendanceUrl}/${id}/restore`, {})).data;
  },
  getBatchSchedules: async () => extractRows((await http.get(`${scheduleAttendanceUrl}/batch-schedules`)).data),
};

export const scheduleAttendanceApi = {
  create: async (body: unknown) => (await http.post(`${attendanceUrl}/create`, body)).data,
  getAll: async (fresh = false) => getAttendanceRows(`${attendanceUrl}/get-all`, fresh),
  getById: async (id: number) => {
    requirePositiveId(id, 'scheduleAttendanceId');
    return (await http.get(`${attendanceUrl}/get-by-id/${id}`)).data;
  },
  update: async (id: number, body: unknown) => {
    requirePositiveId(id, 'scheduleAttendanceId');
    return (await http.put(`${attendanceUrl}/update/${id}`, body)).data;
  },
  remove: async (id: number) => {
    requirePositiveId(id, 'scheduleAttendanceId');
    return (await http.delete(`${attendanceUrl}/delete/${id}`)).data;
  },
  restore: async (id: number) => {
    requirePositiveId(id, 'scheduleAttendanceId');
    return (await http.put(`${attendanceUrl}/restore/${id}`, {})).data;
  },
};

export const batchDirectoryApi = {
  getTopics: async () => (await trainingTopicApi.getAll(true))
    .filter((topic) => !topic.isDeleted)
    .map((topic) => ({ topic_id: topic.topicId, topic_name: topic.topicName })),
  getEmployees: async () => extractRows((await http.get(`${API_ENDPOINTS.user}/get-trainers`)).data),
};
