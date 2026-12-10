# Student practice exams — backend integration contract (proposed, not deployed)

Reference: CiitStackLab's PracticeExamsController, PracticeAssessment, TakeExam and Result views. StackLab uses ASP.NET MVC, cookie authentication, anti-forgery forms and its own database. Do not redirect ERP students to those endpoints, reuse its cookies, assume matching database IDs, or send ERP tokens to StackLab.

## Activation

The ERP UI is isolated under the existing student-only /student-portal/practice-exams route. VITE_STUDENT_PRACTICE_EXAMS defaults to false; no exam requests are made until it is explicitly set to true in a new build. The course registration lookup is unchanged. The paths and DTOs below are a proposal for the student API team, not claims that these routes already exist. Confirm actual Swagger, DTOs and CORS before enabling.

## Proposed API

Host: existing student API, https://student.ciitstudent.com. All routes below require the existing authenticated Student JWT. Use the current student service and local Vite proxy; no new authentication scheme.

- GET /api/PracticeExam/my-courses — return { data: { courses: [{ registrationId, courseId, courseName, topics: [{ topicId, topicName, canStart }] }] } }. Catalog is derived from the authenticated student's eligible registrations and their mapped topics; never accept a client-supplied student ID. canStart is true when a new or resumable attempt/result is available. Empty array is valid.
- POST /api/PracticeExam/start — body { registrationId, courseId, topicId }. Create or resume an attempt idempotently for this student and topic. Return an active or submitted attempt DTO below. When an active attempt has expired, finalize it using saved answers and return its result. An explicit subsequent start can create the next practice attempt when eligible.
- PUT /api/PracticeExam/attempts/{attemptId}/answers — body { answers: { "questionId": optionNumber } }, a full snapshot; return 204 or { statusCode: 200 }. Reject unowned, closed or expired attempts. Validate question IDs and options 1–4.
- POST /api/PracticeExam/attempts/{attemptId}/submit — same answers body. Score on the server; repeated submissions must return the same stored result. After expiry, use the last server-saved answers only. Atomically finalize the attempt.

Active response data: { state: "active", attemptId, registrationId, courseId, topicId, serverNowUtc, expiresAtUtc, questions: [{ questionId, question, options: [option1, option2, option3, option4] }], savedAnswers: {} }.
Submitted response data: { state: "submitted", attemptId, registrationId, courseId, topicId, score, totalQuestions }.
All IDs are positive JSON integers. Times are ISO UTC strings ending in Z or +00:00. Use an HTTP 2xx success response, and a non-2xx status for failures. An optional numeric statusCode envelope must match the outcome. Never send the correct option, answer keys, or private question-bank details to the client in an active attempt.

## Server requirements

- Use the JWT's immutable user identity to resolve the student; check registration ownership, registration eligibility and course/topic mapping at start, save and submit. Protect against ID substitution and cross-student access. The frontend filters catalog registration IDs as an extra check, not authorization.
- Store the attempt, selected questions (and stable grading snapshot), answer snapshots, deadline, score and submission time persistently. Use a single active attempt per student/course/topic, with a concurrency constraint and transactional finalization.
- StackLab behavior: 30 minutes, maximum 20 questions, four options, prioritize unseen questions; at most five repeat questions per attempt and match the source repeat-limit policy after verifying requirements. Do not invent a new question bank or treat ERP course IDs as StackLab IDs; migrate/map approved question content to ERP course/topic IDs on the server.
- Backend is the authority for time, eligibility, scores and retries. Handle expiry even when the browser is closed, and rate-limit mutation endpoints. Use no-store for sensitive responses, allow the ERP production origin and Authorization header in CORS/preflight, keep tokens out of logs.
- Return 401 for missing/invalid JWT, 403 for unauthorized ownership, 404 for missing resources, 409 for closed/expired writes, and actionable messages without exposing internals. No existing login, registration, payment, batch or course endpoint changes are required.

## Verification checklist before release

1. Verify API routes, shapes, exact ID mapping and CORS in Swagger using a dedicated test student; check that a different student cannot access an attempt or registration by ID.
2. Test one student with multiple registered courses, no courses, and a course with no questions. Try unrelated and inactive registrations.
3. Start, save, refresh/reopen to resume, navigate questions, submit, repeat submission, expire, and retry after a failed save or submit. Compare scores with the server.
4. Build ERP using npm ci and npm run build. Test disabled and enabled builds, mobile, dark mode, logout/login, and regressions in existing student dashboard, profile, courses, batches, payments and employee pages.
5. Only enable VITE_STUDENT_PRACTICE_EXAMS=true after backend and frontend verification. No production deployment or backend implementation is included in this frontend change.
