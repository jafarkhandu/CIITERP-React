import { http } from '@/core/http/httpClient';
import { API_ENDPOINTS } from '@/core/config/api-endpoints';

export const practiceExamsEnabled = import.meta.env.VITE_STUDENT_PRACTICE_EXAMS === 'true';

export interface PracticeTopic {
  topicId: number;
  topicName: string;
  canStart: boolean;
}

export interface PracticeCourse {
  registrationId: number;
  courseId: number;
  courseName: string;
  topics: PracticeTopic[];
}

export interface PracticeSelection {
  registrationId: number;
  courseId: number;
  topicId: number;
}

export interface PracticeQuestion {
  questionId: number;
  question: string;
  options: string[];
}

export type PracticeAnswers = Record<string, number>;

interface AttemptIdentity extends PracticeSelection {
  attemptId: number;
}

export interface ActivePracticeAttempt extends AttemptIdentity {
  state: 'active';
  serverNowUtc: string;
  expiresAtUtc: string;
  questions: PracticeQuestion[];
  savedAnswers: PracticeAnswers;
}

export interface PracticeResult extends AttemptIdentity {
  state: 'submitted';
  score: number;
  totalQuestions: number;
}

export type PracticeAttempt = ActivePracticeAttempt | PracticeResult;

function invalid(): never {
  throw new Error('Unexpected practice exam response.');
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}

function id(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return invalid();
  return value;
}

function label(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return invalid();
  return value;
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) return invalid();
  return value;
}

function unwrap(value: unknown): unknown {
  const body = object(value);
  if (typeof body.statusCode === 'number' && (body.statusCode < 200 || body.statusCode >= 300)) {
    return invalid();
  }
  if (body.success === false) return invalid();
  return 'data' in body ? body.data : body;
}

function utc(value: unknown): string {
  const text = label(value);
  if (!/(Z|\+00:00)$/i.test(text) || !Number.isFinite(Date.parse(text))) return invalid();
  return text;
}

function selection(value: Record<string, unknown>): PracticeSelection {
  return {
    registrationId: id(value.registrationId),
    courseId: id(value.courseId),
    topicId: id(value.topicId),
  };
}

function sameSelection(first: PracticeSelection, second: PracticeSelection): boolean {
  return first.registrationId === second.registrationId &&
    first.courseId === second.courseId && first.topicId === second.topicId;
}

export function parsePracticeCatalog(value: unknown): PracticeCourse[] {
  const data = object(unwrap(value));
  const courses = array(data.courses).map(entry => {
    const row = object(entry);
    const topics = array(row.topics).map(item => {
      const topic = object(item);
      if (typeof topic.canStart !== 'boolean') return invalid();
      return { topicId: id(topic.topicId), topicName: label(topic.topicName), canStart: topic.canStart };
    });
    if (new Set(topics.map(topic => topic.topicId)).size !== topics.length) return invalid();
    return {
      registrationId: id(row.registrationId),
      courseId: id(row.courseId),
      courseName: label(row.courseName),
      topics,
    };
  });
  if (new Set(courses.map(course => course.registrationId)).size !== courses.length) return invalid();
  return courses;
}

export function parsePracticeAttempt(value: unknown, expected: PracticeSelection, expectedAttemptId?: number): PracticeAttempt {
  const row = object(unwrap(value));
  const identity = { ...selection(row), attemptId: id(row.attemptId) };
  if (!sameSelection(identity, expected) ||
      (expectedAttemptId !== undefined && identity.attemptId !== expectedAttemptId)) return invalid();

  if (row.state === 'submitted') {
    const totalQuestions = id(row.totalQuestions);
    const score = row.score;
    if (totalQuestions > 20 || typeof score !== 'number' || !Number.isInteger(score) ||
        score < 0 || score > totalQuestions) return invalid();
    return { ...identity, state: 'submitted', score, totalQuestions };
  }

  if (row.state !== 'active') return invalid();
  const questions = array(row.questions).map(item => {
    const question = object(item);
    const options = array(question.options).map(label);
    if (options.length !== 4) return invalid();
    return { questionId: id(question.questionId), question: label(question.question), options };
  });
  const questionIds = new Set(questions.map(question => String(question.questionId)));
  if (!questions.length || questions.length > 20 || questionIds.size !== questions.length) return invalid();
  const savedAnswers: PracticeAnswers = {};
  for (const [key, answer] of Object.entries(object(row.savedAnswers))) {
    if (!questionIds.has(key) || typeof answer !== 'number' || !Number.isInteger(answer) ||
        answer < 1 || answer > 4) return invalid();
    savedAnswers[key] = answer;
  }
  const serverNowUtc = utc(row.serverNowUtc);
  const expiresAtUtc = utc(row.expiresAtUtc);
  if (Date.parse(expiresAtUtc) - Date.parse(serverNowUtc) > 30 * 60 * 1000) return invalid();
  return { ...identity, state: 'active', serverNowUtc, expiresAtUtc, questions, savedAnswers };
}

function root(): string {
  if (!practiceExamsEnabled) throw new Error('Practice exams are not enabled.');
  return API_ENDPOINTS.studentPracticeExam;
}

export const studentPracticeExamApi = {
  async catalog(signal: AbortSignal): Promise<PracticeCourse[]> {
    const { data } = await http.get(root() + '/my-courses', {
      signal, headers: { 'Cache-Control': 'no-cache' },
    });
    return parsePracticeCatalog(data);
  },

  async start(input: PracticeSelection): Promise<PracticeAttempt> {
    const { data } = await http.post(root() + '/start', input);
    return parsePracticeAttempt(data, input);
  },

  async save(attempt: ActivePracticeAttempt, answers: PracticeAnswers): Promise<void> {
    const response = await http.put(root() + '/attempts/' + attempt.attemptId + '/answers', { answers });
    if (response.status !== 204) {
      const body = object(response.data);
      unwrap(body);
      if (body.statusCode !== 200 && body.success !== true) return invalid();
    }
  },

  async submit(attempt: ActivePracticeAttempt, answers: PracticeAnswers): Promise<PracticeResult> {
    const { data } = await http.post(root() + '/attempts/' + attempt.attemptId + '/submit', { answers });
    const result = parsePracticeAttempt(data, attempt, attempt.attemptId);
    if (result.state !== 'submitted') return invalid();
    return result;
  },
};
