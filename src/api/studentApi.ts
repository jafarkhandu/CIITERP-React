import { http } from '@/core/http/httpClient';
import { API_ENDPOINTS } from '@/core/config/api-endpoints';
import { courseApi } from '@/api/courseApi';

export interface StudentRow {
  studentId: number;
  studentName: string;
  lastName?: string;
  studentCode?: string;
  mobileNumber?: string;
  emailAddress?: string;
  qualification?: string;
  branchName?: string;
  [key: string]: unknown;
}

export interface PaymentRow {
  paymentId: number;
  paymentDate?: string;
  paymentAmount?: number;
  paymentMode?: string;
  paymentDescription?: string;
  registrationId?: number;
  registrationCode?: string;
  studentId?: number;
  studentName?: string;
  lastName?: string;
  mobileNumber?: string;
  courseName?: string;
  branchName?: string;
  [key: string]: unknown;
}

export function extractRows(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object');
  if (!value || typeof value !== 'object') return [];
  const record = value as Record<string, unknown>;
  for (const key of ['data', 'result', 'items', 'records', 'list', 'batches', 'students', 'schedules', 'value', '$values']) {
    const nested = record[key];
    if (Array.isArray(nested)) return extractRows(nested);
    if (nested && typeof nested === 'object') {
      const rows = extractRows(nested);
      if (rows.length) return rows;
    }
  }
  return [];
}

export interface RegistrationRequest {
  branchId: number;
  registrationDate: string;
  studentName: string;
  lastName: string;
  gender: string;
  birthDate: string;
  emailAddress: string;
  mobileNumber: string;
  whatsappNumber: string;
  parentName: string;
  parentNumber: string;
  aadharCardNumber: string;
  aadharCardPhoto: string;
  localAddress: string;
  permanentAddress: string;
  qualification: string;
  university: string;
  passingYear: number;
  medium: string;
  percentage: number;
  discount: number;
  currentStatus: string;
  courseId: number;
  leadId?: number | null;
  paymentDate: string;
  paymentAmount: number;
  paymentMode: string;
  paymentDescription: string;
}

/** Swagger model for PUT /StudentDetails/update-student-profile. */
export interface StudentMyProfilePayload {
  studentId: number;
  studentName: string;
  gender: string;
  mobileNumber: string;
  emailAddress: string;
  birthDate: string;
  qualification: string;
  parentName: string;
  parentNumber: string;
  lastName: string;
  whatsappNumber: string;
  localAddress: string;
  permanentAddress: string;
  aadharCardNumber: string;
  aadharCardPhoto: string;
  branchId: number;
}

/** Staff update DTO from StudentDetails/update-student-details Swagger. */
export interface StudentStaffProfilePayload {
  studentName: string;
  gender: string;
  birthDate: string;
  qualification: string | null;
  parentName: string | null;
  parentNumber: string | null;
  lastName: string | null;
  whatsappNumber: string | null;
  localAddress: string | null;
  permanentAddress: string | null;
  aadharCardNumber: string | null;
  aadharCardPhoto: string | null;
}

export interface PaymentRequest {
  paymentDate: string;
  paymentAmount: number;
  paymentMode: string;
  paymentDescription: string;
  registrationId: number;
}

const registrationBase = API_ENDPOINTS.studentRegistration;
const paymentBase = API_ENDPOINTS.studentPayment;

export const studentApi = {
  async getBatchAttendance(batchId: number): Promise<unknown> {
    if (!Number.isSafeInteger(batchId) || batchId <= 0) throw new Error('Valid batch ID required.');
    const { data } = await http.get(
      `${API_ENDPOINTS.studentAttendance}/get-student-batch-attendance/${batchId}/attendance`,
      { headers: { 'Cache-Control': 'no-cache' } },
    );
    return data;
  },

  async getStudentDetailsById(studentId: number, fresh = false): Promise<unknown> {
    if (!Number.isSafeInteger(studentId) || studentId <= 0) throw new Error('Valid student ID required.');
    const { data } = await http.get(`${API_ENDPOINTS.studentDetails}/get-student-details-by-id/${studentId}`,
      fresh ? { headers: { 'Cache-Control': 'no-cache' } } : undefined);
    return data;
  },

  async updateStudentDetails(studentId: number, payload: StudentStaffProfilePayload): Promise<unknown> {
    if (!Number.isSafeInteger(studentId) || studentId <= 0) throw new Error('Valid student ID required.');
    const { data } = await http.put(`${API_ENDPOINTS.studentDetails}/update-student-details/${studentId}`, payload);
    return data;
  },

  async updateMyProfile(payload: StudentMyProfilePayload): Promise<unknown> {
    if (!Number.isSafeInteger(payload.studentId) || payload.studentId <= 0) throw new Error('Valid student ID required.');
    const { data } = await http.put(`${API_ENDPOINTS.studentDetails}/update-student-profile`, payload);
    return data;
  },

  async uploadMyProfilePhoto(file: File): Promise<unknown> {
    const form = new FormData();
    form.append('profilePhoto', file, file.name);
    const { data } = await http.put(`${API_ENDPOINTS.studentDetails}/update-student-profile/photo`, form);
    return data;
  },

  async getStudents(): Promise<StudentRow[]> {
    const { data } = await http.get(`${API_ENDPOINTS.studentDetails}/get-all-students`);
    return extractRows(data).map((row) => ({
      ...row,
      studentId: Number(row.studentId ?? row.student_id ?? row.student_Id ?? row.StudentId ?? 0),
      studentName: String(row.studentName ?? row.student_name ?? row.student_Name ?? row.StudentName ?? ''),
      lastName: String(row.lastName ?? row.last_name ?? row.last_Name ?? row.LastName ?? ''),
      studentCode: String(row.studentCode ?? row.student_code ?? row.student_Code ?? ''),
      mobileNumber: String(row.mobileNumber ?? row.mobile_number ?? row.mobile_Number ?? ''),
      emailAddress: String(row.emailAddress ?? row.email_address ?? row.email_Address ?? ''),
      qualification: String(row.qualification ?? ''),
      branchName: String(row.branchName ?? row.branch_name ?? row.branch_Name ?? ''),
    })).filter((row) => row.studentId > 0);
  },

  async registerStudent(payload: RegistrationRequest): Promise<unknown> {
    const { data } = await http.post(`${registrationBase}/NewStudentRegistration`, payload);
    return data;
  },

  async registerExistingStudentCourse(payload: {
    studentId: number;
    courseId: number;
    discount: number;
    paymentAmount: number;
    paymentDate: string;
    paymentMode: string;
    paymentDescription: string;
    leadId: number;
  }): Promise<unknown> {
    const { data } = await http.post(`${registrationBase}/register-existing-student-course`, payload);
    return data;
  },

  async getCourseFees(courseId: number, discount: number): Promise<Record<string, unknown>> {
    if (!Number.isSafeInteger(courseId) || courseId <= 0) {
      throw new Error('Select a valid course.');
    }
    if (!Number.isFinite(discount) || discount < 0) {
      throw new Error('Enter a valid discount amount.');
    }

    // The student service no longer exposes a fee lookup in Swagger.
    // Use the developer course record and retain the amount-based discount.
    const course = await courseApi.getById(courseId);
    if (!course || Number(course.courseId) !== courseId || course.deletedAt) {
      throw new Error('The selected course is unavailable.');
    }
    const actualFees = course.feesAmount;
    if (typeof actualFees !== 'number' || !Number.isFinite(actualFees) || actualFees < 0) {
      throw new Error('Course fees are not available.');
    }
    if (discount > actualFees) {
      throw new Error('Discount cannot exceed the course fee.');
    }

    return { actualFees, finalFees: Math.round((actualFees - discount) * 100) / 100 };
  },

  async getRegistrationById(studentId: number, fresh = false): Promise<unknown> {
    if (!Number.isInteger(studentId) || studentId <= 0) throw new Error('studentId must be a positive integer.');
    const { data } = await http.get(`${registrationBase}/GetNewRegisteredStudentByStudentId/${studentId}`,
      fresh ? { headers: { 'Cache-Control': 'no-cache' } } : undefined);
    return data;
  },

  async getRegistrations(): Promise<Record<string, unknown>[]> {
    const { data } = await http.get(`${API_ENDPOINTS.registration}/get-all-registrations`);
    const rows = extractRows(data);

    // The registration endpoint may return student records with registrations
    // nested under each student, rather than a flat registration list.
    const flattened = rows.flatMap((student) => {
      const nestedRegistrations = student.registrations ?? student.Registrations;
      if (!Array.isArray(nestedRegistrations)) return [student];

      return nestedRegistrations
        .filter((registration): registration is Record<string, unknown> =>
          !!registration && typeof registration === 'object',
        )
        .map((registration) => {
          const payments = registration.payments ?? registration.Payments;
          const paymentRows = Array.isArray(payments)
            ? payments.filter((payment): payment is Record<string, unknown> =>
                !!payment && typeof payment === 'object',
              )
            : [];

          // Registration payments are recorded amounts even when is_Paid is 0.
          // The payment API confirms these amounts in totalPaid.
          const amounts = paymentRows.flatMap((payment) => {
            const value = payment.payment_Amount ?? payment.paymentAmount ?? payment.payment_amount ?? payment.PaymentAmount;
            if (value === null || value === undefined || value === '') return [];
            const amount = Number(value);
            return Number.isFinite(amount) ? [amount] : [];
          });
          const registrationPaymentAmount = registration.paymentAmount ?? registration.payment_Amount ??
            registration.payment_amount ?? registration.PaymentAmount;
          const paidAmount = amounts.length
            ? amounts.reduce((total, amount) => total + amount, 0)
            : registrationPaymentAmount;

          return {
            ...student,
            ...registration,
            studentId: student.studentId ?? student.student_Id ?? student.student_id,
            studentName: student.studentName ?? student.student_Name ?? student.student_name,
            lastName: student.lastName ?? student.last_Name ?? student.last_name,
            registrationId: registration.registrationId ?? registration.registration_Id ?? registration.registration_id,
            courseName: registration.courseName ?? registration.course_Name ?? registration.course_name,
            registrationCode: registration.registrationCode ?? registration.registration_Code ?? registration.registration_code,
            currentStatus: registration.currentStatus ?? registration.current_Status ?? registration.status,
            registrationPaymentAmount,
            paymentAmount: paidAmount,
          };
        });
    });

    return flattened;
  },

  async getRegistrationDropdowns(): Promise<unknown> {
    const { data } = await http.get(`${API_ENDPOINTS.studentRegistration}/dropdown-data`);
    return data;
  },

  async createPayment(payload: PaymentRequest): Promise<unknown> {
    const { data } = await http.post(`${paymentBase}/create-student-payment`, payload);
    return data;
  },

  async downloadInvoice(registrationId: number, paymentId: number): Promise<Blob> {
    const response = await http.get(
      `${paymentBase}/registration/${registrationId}/payment/${paymentId}/invoice/download-invoice`,
      { responseType: 'blob' },
    );
    return response.data as Blob;
  },

  async getPaymentById(paymentId: number): Promise<PaymentRow> {
    if (!Number.isInteger(paymentId) || paymentId <= 0) throw new Error('paymentId must be a positive integer.');
    const { data } = await http.get(`${paymentBase}/get-student-payment-by-paymentId/${paymentId}`, {
      headers: { 'Cache-Control': 'no-cache' },
    });
    return (data?.data ?? data?.result ?? data) as PaymentRow;
  },

  async updatePayment(paymentId: number, payload: PaymentRequest): Promise<unknown> {
    if (!Number.isInteger(paymentId) || paymentId <= 0) throw new Error('paymentId must be a positive integer.');
    const { data } = await http.put(`${paymentBase}/update-student-payment/${paymentId}`, payload);
    return data;
  },

  async removePayment(paymentId: number): Promise<void> {
    if (!Number.isInteger(paymentId) || paymentId <= 0) throw new Error('paymentId must be a positive integer.');
    await http.delete(`${paymentBase}/delete-student-payment/${paymentId}`);
  },

  async restorePayment(paymentId: number): Promise<void> {
    if (!Number.isInteger(paymentId) || paymentId <= 0) throw new Error('paymentId must be a positive integer.');
    await http.put(`${paymentBase}/restore-student-payment/${paymentId}`, {});
  },

  async getPayments(): Promise<PaymentRow[]> {
    const { data } = await http.get(`${API_ENDPOINTS.studentPayment}/get-all-student-payments`);
    return extractRows(data).map((row) => ({
      ...row,
      paymentId: Number(row.paymentId ?? row.payment_id ?? row.payment_Id ?? row.PaymentId ?? 0),
      paymentDate: String(row.paymentDate ?? row.payment_date ?? row.payment_Date ?? ''),
      registrationCode: String(row.registrationCode ?? row.registration_code ?? row.registration_Code ?? ''),
      paymentAmount: Number(row.paymentAmount ?? row.payment_amount ?? row.payment_Amount ?? 0),
      studentId: Number(row.studentId ?? row.student_id ?? 0),
      registrationId: Number(row.registrationId ?? row.registration_id ?? row.registration_Id ?? 0),
      studentName: String(row.studentName ?? row.student_name ?? ''),
      lastName: String(row.lastName ?? row.last_name ?? ''),
      paymentMode: String(row.paymentMode ?? row.payment_mode ?? row.payment_Mode ?? ''),
      paymentDescription: String(row.paymentDescription ?? row.payment_description ?? row.payment_Description ?? ''),
      courseName: String(row.courseName ?? row.course_name ?? row.course_Name ?? ''),
      branchName: String(row.branchName ?? row.branch_name ?? ''),
    })).filter((row) => row.paymentId > 0 || row.registrationId > 0);
  },
};

export const studentDetailsApi = {
  getAll: async (): Promise<StudentRow[]> => studentApi.getStudents(),
  refresh: async (): Promise<StudentRow[]> => studentApi.getStudents(),
};

export const trainerApi = {
  async getMyBatches(): Promise<Record<string, unknown>[]> {
    const { data } = await http.get(`${API_ENDPOINTS.trainer}/Trainer/assigned-batches`);
    return extractRows(data);
  },
  async getBatchDetails(batchId: number): Promise<Record<string, unknown>> {
    const { data } = await http.get(`${API_ENDPOINTS.trainer}/Trainer/get-batch-details/${batchId}`);
    return data && typeof data === 'object' ? data as Record<string, unknown> : {};
  },
  async getBatchStudents(batchId: number): Promise<Record<string, unknown>[]> {
    const { data } = await http.get(`${API_ENDPOINTS.trainer}/Trainer/get-batch-students/${batchId}`);
    return extractRows(data);
  },
  async getBatchSchedules(batchId: number): Promise<Record<string, unknown>[]> {
    const { data } = await http.get(`${API_ENDPOINTS.trainer}/Trainer/get-batch-schedules/${batchId}`);
    return extractRows(data);
  },
  async getAttendanceStudents(scheduleId: number): Promise<Record<string, unknown>[]> {
    return extractRows(await this.getAttendanceRosterResponse(scheduleId));
  },
  async getAttendanceRosterResponse(scheduleId: number): Promise<unknown> {
    if (!Number.isSafeInteger(scheduleId) || scheduleId <= 0) throw new Error('Valid schedule ID required.');
    const { data } = await http.get(
      `${API_ENDPOINTS.trainer}/Attendance/get-students-for-attendance/${scheduleId}`,
      { headers: { 'Cache-Control': 'no-cache' } },
    );
    return data;
  },
  async getStudentAttendanceDetails(registrationId: number, batchId: number): Promise<unknown> {
    if (!Number.isSafeInteger(registrationId) || registrationId <= 0 ||
        !Number.isSafeInteger(batchId) || batchId <= 0) {
      throw new Error('Valid registration and batch IDs are required.');
    }
    const { data } = await http.get(
      `${API_ENDPOINTS.trainer}/Attendance/get-student-attendance-details/${registrationId}/batch/${batchId}`,
      { headers: { 'Cache-Control': 'no-cache' } },
    );
    return data;
  },
  async submitAttendance(payload: { batchScheduleId: number; attendanceDate: string; students: { registrationId: number; isPresent: boolean }[] }) {
    const { data } = await http.post(`${API_ENDPOINTS.trainer}/Attendance/mark-students-attendance`, payload);
    return data;
  },
};
