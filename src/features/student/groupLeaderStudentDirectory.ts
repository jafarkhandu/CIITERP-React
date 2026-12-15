import type { StudentRow } from '@/api/studentApi';
import { deletedRecordDate } from '@/core/validation/deletedRecord';

type Row = Record<string, unknown>;
type CourseOption = { key: string; name: string };
type DirectoryStudent = {
  id: number;
  name: string;
  code: string;
  branch: string;
  courses: CourseOption[];
};

function value(row: Row, ...keys: string[]): string {
  for (const key of keys) {
    const item = row[key];
    if (typeof item === 'string' || typeof item === 'number') {
      const text = String(item).trim();
      if (text) return text;
    }
  }
  return '';
}

function positiveId(row: Row, ...keys: string[]): number {
  const id = Number(value(row, ...keys));
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

export function buildStudentDirectory(students: StudentRow[], registrations: Row[]) {
  const byStudent = new Map<number, DirectoryStudent>();
  for (const student of students) {
    const id = positiveId(student, 'studentId', 'student_id', 'student_Id', 'StudentId');
    if (!id || deletedRecordDate(student) || byStudent.has(id)) continue;
    byStudent.set(id, {
      id,
      name: [student.studentName, student.lastName].map(part => part?.trim() || '').filter(Boolean).join(' '),
      code: student.studentCode?.trim() || '',
      branch: student.branchName?.trim() || '',
      courses: [],
    });
  }

  const records = registrations.filter(row => !deletedRecordDate(row));
  const knownNames = new Map<number, string>();
  const idsByName = new Map<string, Set<number>>();
  const courseId = (row: Row) => positiveId(row, 'courseId', 'course_id', 'course_Id', 'CourseId', 'trainingCourseId');
  const courseName = (row: Row) => value(row, 'courseName', 'course_name', 'course_Name', 'CourseName');

  for (const row of records) {
    const id = courseId(row);
    const name = courseName(row);
    if (!id || !name) continue;
    if (!knownNames.has(id)) knownNames.set(id, name);
    const normalized = name.toLowerCase();
    const matches = idsByName.get(normalized) ?? new Set<number>();
    matches.add(id);
    idsByName.set(normalized, matches);
  }

  const options = new Map<string, CourseOption>();
  let incomplete = 0;
  for (const row of records) {
    const owner = positiveId(row, 'studentId', 'student_id', 'student_Id', 'StudentId');
    const student = byStudent.get(owner);
    if (!student) {
      // Never match registrations by a person's name.
      incomplete++;
      continue;
    }
    let id = courseId(row);
    const rawName = courseName(row);
    const matches = idsByName.get(rawName.toLowerCase());
    if (!id && matches?.size === 1) id = [...matches][0];
    if (!id && matches && matches.size > 1) {
      incomplete++;
      continue;
    }
    const name = knownNames.get(id) || rawName;
    if (!name) {
      incomplete++;
      continue;
    }
    const key = id ? 'id:' + id : 'name:' + name.toLowerCase();
    const course = options.get(key) ?? { key, name };
    options.set(key, course);
    if (!student.courses.some(item => item.key === key)) student.courses.push(course);
  }

  const compare = (a: CourseOption, b: CourseOption) => a.name.localeCompare(b.name);
  const rows = [...byStudent.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  for (const row of rows) row.courses.sort(compare);
  return { rows, courses: [...options.values()].sort(compare), incomplete };
}

export function filterStudentDirectory(rows: DirectoryStudent[], search: string, courseKey = '') {
  const query = search.trim().toLowerCase();
  return rows.filter(row =>
    (!courseKey || row.courses.some(course => course.key === courseKey)) &&
    (!query || [row.name, row.code, row.branch, ...row.courses.map(course => course.name)]
      .some(text => text.toLowerCase().includes(query))),
  );
}
