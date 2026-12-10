import { useCallback, useEffect, useRef, useState } from 'react';
import {
  practiceExamsEnabled, studentPracticeExamApi,
  type ActivePracticeAttempt, type PracticeAnswers, type PracticeAttempt,
  type PracticeCourse, type PracticeSelection, type PracticeTopic,
} from '@/api/studentPracticeExamApi';
import { httpStatus } from '@/core/http/errors';
import './StudentPracticeExams.css';

interface Props {
  registrationReady: boolean;
  registrationIds: ReadonlySet<number>;
  courseNames: string[];
  onRetryRegistration: () => void;
}

interface ExamSession {
  attempt: PracticeAttempt;
  courseName: string;
  topicName: string;
}

function examError(error: unknown, fallback: string): string {
  switch (httpStatus(error)) {
    case 401: return 'Your session could not be verified. Please sign in again.';
    case 403: return 'You do not have access to this practice exam.';
    case 404: return 'This practice exam is currently unavailable. Please contact your institute.';
    case 409: return 'This attempt has changed or expired. Return to the topic to resume or view the result.';
    case 429: return 'Too many requests. Please try again shortly.';
    default: return fallback;
  }
}

function remainingSeconds(attempt: ActivePracticeAttempt, offset: number): number {
  return Math.max(0, Math.ceil((Date.parse(attempt.expiresAtUtc) - Date.now() - offset) / 1000));
}

function AttemptPanel({ attempt, onResult, onBack }: {
  attempt: ActivePracticeAttempt;
  onResult: (result: PracticeAttempt) => void;
  onBack: () => void;
}) {
  const [answers, setAnswers] = useState<PracticeAnswers>(attempt.savedAnswers);
  const answersRef = useRef<PracticeAnswers>(attempt.savedAnswers);
  const [index, setIndex] = useState(0);
  const [offset] = useState(() => Date.parse(attempt.serverNowUtc) - Date.now());
  const [seconds, setSeconds] = useState(() => remainingSeconds(attempt, offset));
  const [busy, setBusy] = useState<'save' | 'submit' | null>(null);
  const lock = useRef(false);
  const autoSubmitted = useRef(false);
  const mounted = useRef(true);
  const [message, setMessage] = useState('');
  const [unsaved, setUnsaved] = useState(false);

  useEffect(() => {
    mounted.current = true;
    const tick = () => setSeconds(remainingSeconds(attempt, offset));
    tick();
    const timer = window.setInterval(tick, 250);
    return () => { mounted.current = false; window.clearInterval(timer); };
  }, [attempt, offset]);

  const submit = useCallback(async (confirm: boolean) => {
    if (lock.current) return;
    if (confirm && !window.confirm('Submit your practice exam? Unanswered questions count as incorrect.')) return;
    lock.current = true;
    setBusy('submit');
    setMessage('');
    try {
      const result = await studentPracticeExamApi.submit(attempt, answersRef.current);
      if (mounted.current) onResult(result);
    } catch (error) {
      if (mounted.current) setMessage(examError(error, 'Your exam could not be submitted. Please retry. No result has been recorded on this screen.'));
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(null);
    }
  }, [attempt, onResult]);

  useEffect(() => {
    if (seconds === 0 && !busy && !autoSubmitted.current) {
      autoSubmitted.current = true;
      void submit(false);
    }
  }, [seconds, busy, submit]);

  async function save(next: PracticeAnswers) {
    if (lock.current || remainingSeconds(attempt, offset) === 0) return;
    lock.current = true;
    answersRef.current = next;
    setAnswers(next);
    setUnsaved(true);
    setBusy('save');
    setMessage('');
    try {
      await studentPracticeExamApi.save(attempt, next);
      if (mounted.current) setUnsaved(false);
    } catch (error) {
      if (mounted.current) setMessage(examError(error, 'Your latest answer was not confirmed by the server. Retry saving before leaving.'));
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(null);
    }
  }

  const question = attempt.questions[index];
  const answered = Object.keys(answers).length;
  const timer = String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');

  return (
    <>
      <div className="pe-exam-header">
        <span>{answered} of {attempt.questions.length} answered</span>
        <strong role="timer" aria-label="Time remaining" className={seconds < 60 ? 'pe-timer pe-timer-low' : 'pe-timer'}>
          <i className="bi bi-clock" aria-hidden="true" /> {timer}
        </strong>
      </div>
      {message && <div className="sp-alert" role="alert">{message}</div>}
      {seconds === 0 && <p role="status">Time is up. Your saved answers will be used by the server.</p>}
      <div className="pe-exam-layout">
        <section className="pe-card">
          <p className="sp-muted">Question {index + 1} of {attempt.questions.length}</p>
          <fieldset className="pe-options" disabled={busy !== null || seconds === 0}>
            <legend>{question.question}</legend>
            {question.options.map((option, optionIndex) => (
              <label key={optionIndex} className={answers[question.questionId] === optionIndex + 1 ? 'pe-option pe-option-selected' : 'pe-option'}>
                <input type="radio" name={'practice-question-' + question.questionId}
                  checked={answers[question.questionId] === optionIndex + 1}
                  onChange={() => void save({ ...answersRef.current, [question.questionId]: optionIndex + 1 })} />
                <span>{option}</span>
              </label>
            ))}
          </fieldset>
          <div className="pe-actions">
            <button type="button" className="btn btn-outline-secondary" disabled={index === 0} onClick={() => setIndex(value => value - 1)}>Previous</button>
            {index < attempt.questions.length - 1 && (
              <button type="button" className="btn btn-outline-primary" onClick={() => setIndex(value => value + 1)}>Next</button>
            )}
            <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={() => void submit(seconds > 0)}>
              {busy === 'submit' ? 'Submitting…' : seconds === 0 ? 'Retry submission' : 'Submit exam'}
            </button>
          </div>
        </section>
        <aside className="pe-card">
          <h2>Question navigation</h2>
          <div className="pe-palette">
            {attempt.questions.map((item, position) => (
              <button type="button" key={item.questionId}
                aria-label={'Question ' + (position + 1) + (answers[item.questionId] ? ', answered' : ', unanswered')}
                aria-current={position === index ? 'step' : undefined}
                className={'pe-number' + (answers[item.questionId] ? ' pe-answered' : '') + (position === index ? ' pe-current' : '')}
                onClick={() => setIndex(position)}>{position + 1}</button>
            ))}
          </div>
          <progress className="pe-progress" value={answered} max={attempt.questions.length} aria-label="Answered questions" />
          <p className="sp-muted" role="status">{busy === 'save' ? 'Saving answer…' : unsaved ? 'Latest answers not confirmed' : 'Answers saved'}</p>
          {unsaved && seconds > 0 && <button type="button" className="btn btn-outline-primary btn-sm" disabled={busy !== null} onClick={() => void save(answersRef.current)}>Retry save</button>}
          <button type="button" className="btn btn-outline-secondary btn-sm" disabled={busy !== null} onClick={() => {
            if (window.confirm(unsaved ? 'Some answers may not be saved. Leave this attempt?' : 'Return to topics? The exam timer will continue.')) onBack();
          }}>Back to topics</button>
        </aside>
      </div>
    </>
  );
}

export default function StudentPracticeExams({ registrationReady, registrationIds, courseNames, onRetryRegistration }: Props) {
  const [courses, setCourses] = useState<PracticeCourse[] | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [exam, setExam] = useState<ExamSession | null>(null);
  const [starting, setStarting] = useState(false);
  const startingLock = useRef(false);
  const [startError, setStartError] = useState('');

  useEffect(() => {
    if (!practiceExamsEnabled || !registrationReady || !registrationIds.size) return;
    const controller = new AbortController();
    setCourses(null);
    setError('');
    studentPracticeExamApi.catalog(controller.signal)
      .then(items => {
        if (!controller.signal.aborted) {
          setCourses(items.filter(course => registrationIds.has(course.registrationId)));
        }
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setError(examError(reason, 'Could not load practice exams. Please try again.'));
      });
    return () => controller.abort();
  }, [registrationReady, registrationIds, retry]);

  function backToTopics() {
    setExam(null);
    setStartError('');
    setRetry(value => value + 1);
  }

  const onResult = useCallback((result: PracticeAttempt) => {
    setExam(current => current && current.attempt.attemptId === result.attemptId ? { ...current, attempt: result } : current);
  }, []);

  async function start(course: PracticeCourse, topic: PracticeTopic) {
    if (!practiceExamsEnabled || !registrationReady || !registrationIds.has(course.registrationId) ||
        startingLock.current || !topic.canStart) return;
    if (!window.confirm('Start or resume this practice exam? You have up to 30 minutes and 20 questions.')) return;
    startingLock.current = true;
    setStarting(true);
    setStartError('');
    const input: PracticeSelection = {
      registrationId: course.registrationId,
      courseId: course.courseId,
      topicId: topic.topicId,
    };
    try {
      const attempt = await studentPracticeExamApi.start(input);
      setExam({ attempt, courseName: course.courseName, topicName: topic.topicName });
    } catch (reason) {
      setStartError(examError(reason, 'Could not start the practice exam. Please try again.'));
    } finally {
      startingLock.current = false;
      setStarting(false);
    }
  }

  const allowed = exam !== null && registrationIds.has(exam.attempt.registrationId);
  return (
    <section className="sp-panel pe-panel" aria-labelledby="practice-exams-title">
      <header className="pe-heading">
        <div>
          <h1 id="practice-exams-title">Practice Exams</h1>
          <p className="sp-muted">{exam && allowed ? exam.courseName + ' · ' + exam.topicName : 'Choose a topic from your registered courses.'}</p>
        </div>
        {!exam && <span className="sp-muted">Up to 20 MCQs · 30 minutes</span>}
      </header>

      {!registrationReady ? (
        <div className="sp-alert" role="status">
          Your registered courses must be verified before practice exams can be opened.
          <button type="button" className="btn btn-link btn-sm" onClick={onRetryRegistration}>Retry</button>
        </div>
      ) : !practiceExamsEnabled ? (
        <>
          <div className="sp-alert" role="status">Practice exams are not available yet. Your institute will enable them when the exam service is ready.</div>
          {courseNames.length > 0 && <div className="sp-stack">{courseNames.map(name => <div className="pe-card" key={name}>{name}</div>)}</div>}
        </>
      ) : !registrationIds.size ? (
        <p className="sp-muted">No verified course registrations are available for practice exams.</p>
      ) : exam && allowed ? (
        exam.attempt.state === 'active' ? (
          <AttemptPanel key={exam.attempt.attemptId} attempt={exam.attempt} onResult={onResult} onBack={backToTopics} />
        ) : (
          <div className="pe-card pe-result" role="status">
            <i className="bi bi-check-circle" aria-hidden="true" />
            <h2>Practice exam completed</h2>
            <strong>{Math.round(exam.attempt.score * 100 / exam.attempt.totalQuestions)}%</strong>
            <p>{exam.attempt.score} of {exam.attempt.totalQuestions} correct</p>
            <p className="sp-muted">{exam.attempt.totalQuestions - exam.attempt.score} incorrect or unanswered</p>
            <button type="button" className="btn btn-primary" onClick={backToTopics}>Back to Practice Exams</button>
          </div>
        )
      ) : (
        <>
          {error && <div className="sp-alert" role="alert">{error} <button type="button" className="btn btn-link btn-sm" onClick={() => setRetry(value => value + 1)}>Retry</button></div>}
          {startError && <div className="sp-alert" role="alert">{startError}</div>}
          {!courses && !error && <p className="sp-muted" role="status">Loading practice exams…</p>}
          {courses?.length === 0 && <p className="sp-muted">No practice exams are available for your registered courses yet.</p>}
          <div className="sp-stack">
            {courses?.map(course => (
              <section className="pe-card" key={course.registrationId}>
                <h2>{course.courseName}</h2>
                {course.topics.length === 0 && <p className="sp-muted">No practice topics available yet.</p>}
                <div className="pe-topics">
                  {course.topics.map(topic => (
                    <div className="pe-topic" key={topic.topicId}>
                      <span>{topic.topicName}</span>
                      <button type="button" className="btn btn-outline-primary btn-sm" disabled={starting || !topic.canStart}
                        onClick={() => void start(course, topic)}>{topic.canStart ? (starting ? 'Opening…' : 'Start / Resume') : 'Unavailable'}</button>
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
