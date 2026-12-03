import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpenCheck,
  CheckCircle2,
  Clock,
  CloudOff,
  ExternalLink,
  FileText,
  Loader2,
  RefreshCw,
  Timer,
  X,
  XCircle,
} from 'lucide-react';
import { usePreferences } from '../contexts/preferencesState';
import { formatCairoDateTime } from '../services/portalPayloadValidation';
import {
  examService,
  type StudentExamAttemptPayload,
  type StudentExamSummary,
  type ExamQuestionReviewItem,
} from '../services/examService';
import {
  formatMaterialSize,
  learningMaterialService,
  type LearningMaterialItem,
} from '../services/learningMaterialService';

interface StudentExamsAndMaterialsPanelProps {
  groupId: string;
  disabled?: boolean;
  onExamSubmitted?: () => void;
}

type AutoSaveStatus = 'idle' | 'saving' | 'saved' | 'offline_pending';

interface LocalExamDraftBackup {
  draft_version: number;
  answers: Record<string, number>;
}

const OPEN_EXAM_STORAGE_KEY = 'edutrack_open_exam_id';
const DRAFT_STORAGE_PREFIX = 'edutrack_exam_draft:';
const AUTOSAVE_DEBOUNCE_MS = 600;

function readSessionValue(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSessionValue(key: string, value: string): void {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    // Ignore restricted sessionStorage contexts
  }
}

function removeSessionValue(key: string): void {
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // Ignore restricted sessionStorage contexts
  }
}

function readLocalExamDraft(attemptId: string): LocalExamDraftBackup | null {
  const raw = readSessionValue(`${DRAFT_STORAGE_PREFIX}${attemptId}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if (
      typeof obj.draft_version !== 'number' ||
      !Number.isInteger(obj.draft_version) ||
      obj.draft_version < 0 ||
      !obj.answers ||
      typeof obj.answers !== 'object' ||
      Array.isArray(obj.answers)
    ) {
      return null;
    }
    const clean: Record<string, number> = {};
    for (const [key, val] of Object.entries(obj.answers as Record<string, unknown>)) {
      if (typeof val === 'number' && Number.isInteger(val) && val >= 0) {
        clean[key] = val;
      }
    }
    return Object.keys(clean).length > 0
      ? { draft_version: obj.draft_version, answers: clean }
      : null;
  } catch {
    return null;
  }
}

function writeLocalExamDraft(
  attemptId: string,
  answers: Record<string, number>,
  draftVersion: number
): void {
  writeSessionValue(
    `${DRAFT_STORAGE_PREFIX}${attemptId}`,
    JSON.stringify({ draft_version: draftVersion, answers })
  );
}

function clearLocalExamDraft(attemptId: string): void {
  removeSessionValue(`${DRAFT_STORAGE_PREFIX}${attemptId}`);
}

function formatSecondsMMSS(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function computeRemainingSeconds(
  expiresAtIso: string,
  serverNowIso: string,
  fallbackMinutes: number
): number {
  const serverNowMs = new Date(serverNowIso).getTime();
  const expiresMs = new Date(expiresAtIso).getTime();
  if (Number.isFinite(serverNowMs) && Number.isFinite(expiresMs)) {
    return Math.max(0, Math.floor((expiresMs - serverNowMs) / 1000));
  }
  return Math.max(0, fallbackMinutes * 60);
}

function formatCairoClockHHMM(isoString: string | null): string | null {
  if (!isoString) return null;
  const formatted = formatCairoDateTime(isoString);
  const match = /\s(\d{2}:\d{2})$/.exec(formatted);
  return match ? match[1] : null;
}

export const StudentExamsAndMaterialsPanel: React.FC<StudentExamsAndMaterialsPanelProps> = ({
  disabled = false,
  onExamSubmitted,
}) => {
  const { t } = usePreferences();

  const [exams, setExams] = useState<StudentExamSummary[]>([]);
  const [examsLoading, setExamsLoading] = useState(true);
  const [examsError, setExamsError] = useState<string | null>(null);

  const [materials, setMaterials] = useState<LearningMaterialItem[]>([]);
  const [materialsLoading, setMaterialsLoading] = useState(true);
  const [materialsError, setMaterialsError] = useState<string | null>(null);
  const [materialOpenError, setMaterialOpenError] = useState<string | null>(null);

  // Exam runner state
  const [activeAttempt, setActiveAttempt] = useState<StudentExamAttemptPayload | null>(null);
  const [answersDraft, setAnswersDraft] = useState<Record<string, number>>({});
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);
  const [runnerError, setRunnerError] = useState<string | null>(null);
  const [submittingExam, setSubmittingExam] = useState(false);
  const [saveStatus, setSaveStatus] = useState<AutoSaveStatus>('idle');
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [resumedBanner, setResumedBanner] = useState(false);
  const [draftConflictNotice, setDraftConflictNotice] = useState(false);
  const [autoSubmittedExpiredNotice, setAutoSubmittedExpiredNotice] = useState(false);
  const [submittedResult, setSubmittedResult] = useState<{
    score: number;
    max_score: number;
    percentage: number;
    review: ExamQuestionReviewItem[];
  } | null>(null);

  const mountedRef = useRef(true);
  const activeAttemptRef = useRef<StudentExamAttemptPayload | null>(null);
  const submittedResultRef = useRef<{
    score: number;
    max_score: number;
    percentage: number;
    review: ExamQuestionReviewItem[];
  } | null>(null);
  const latestAnswersRef = useRef<Record<string, number>>({});
  const draftVersionRef = useRef<number>(0);
  const draftMutationSeqRef = useRef<number>(0);
  const saveInFlightRef = useRef<boolean>(false);
  const pendingCloseFlushRef = useRef<{
    attemptId: string;
    answers: Record<string, number>;
    mutationSeq: number;
  } | null>(null);
  const dirtyRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const saveSeqRef = useRef(0);
  const autoResumeTriggeredRef = useRef(false);

  const clearPendingSaveTimer = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearPendingSaveTimer();
    };
  }, [clearPendingSaveTimer]);

  const reloadAll = useCallback(async () => {
    setExamsLoading(true);
    setMaterialsLoading(true);
    setExamsError(null);
    setMaterialsError(null);

    const [examsRes, matsRes] = await Promise.all([
      examService.getStudentOnlineExams(),
      learningMaterialService.getStudentMaterials(),
    ]);

    if (!mountedRef.current) return;

    if (examsRes.error || !examsRes.data) {
      setExamsError(examsRes.error || 'Failed to load exams.');
    } else {
      setExams(examsRes.data);
    }
    setExamsLoading(false);

    if (matsRes.error || !matsRes.data) {
      setMaterialsError(matsRes.error || 'Failed to load materials.');
    } else {
      setMaterials(matsRes.data);
    }
    setMaterialsLoading(false);
  }, []);

  const handleSubmitAttempt = useCallback(
    async (attemptId: string, answers: Record<string, number>) => {
      if (submittingExam || disabled) return;
      clearPendingSaveTimer();
      saveSeqRef.current += 1;
      setSubmittingExam(true);
      setRunnerError(null);

      const res = await examService.submitStudentExamAttempt(attemptId, answers);
      if (!mountedRef.current) return;
      setSubmittingExam(false);

      if (res.error || !res.data) {
        setRunnerError(res.error || 'Failed to submit exam.');
        return;
      }

      clearLocalExamDraft(attemptId);
      removeSessionValue(OPEN_EXAM_STORAGE_KEY);
      pendingCloseFlushRef.current = null;
      saveInFlightRef.current = false;
      draftMutationSeqRef.current += 1;
      dirtyRef.current = false;
      setSaveStatus('idle');
      setResumedBanner(false);
      setAutoSubmittedExpiredNotice(Boolean(res.data.auto_submitted_on_expiry));

      const resultObj = {
        score: res.data.score,
        max_score: res.data.max_score,
        percentage: res.data.percentage,
        review: res.data.review,
      };
      submittedResultRef.current = resultObj;
      setSubmittedResult(resultObj);
      await reloadAll();
      onExamSubmitted?.();
    },
    [clearPendingSaveTimer, disabled, onExamSubmitted, reloadAll, submittingExam]
  );

  const flushCloseDraft = useCallback(
    async (
      attemptId: string,
      answersSnapshot: Record<string, number>,
      closeMutationSeq: number
    ) => {
      if (saveInFlightRef.current) {
        pendingCloseFlushRef.current = {
          attemptId,
          answers: { ...answersSnapshot },
          mutationSeq: closeMutationSeq,
        };
        return;
      }

      saveInFlightRef.current = true;
      let res: Awaited<ReturnType<typeof examService.saveStudentExamDraft>>;
      try {
        res = await examService.saveStudentExamDraft(
          attemptId,
          answersSnapshot,
          draftVersionRef.current
        );
      } catch {
        return;
      } finally {
        saveInFlightRef.current = false;
      }

      if (res.error || !res.data) {
        return;
      }

      if (typeof res.data.draft_version === 'number') {
        draftVersionRef.current = res.data.draft_version;
      }

      if (res.data.saved) {
        if (
          draftMutationSeqRef.current === closeMutationSeq &&
          !pendingCloseFlushRef.current
        ) {
          clearLocalExamDraft(attemptId);
        }
        return;
      }

      if (res.data.reason === 'ALREADY_SUBMITTED') {
        clearLocalExamDraft(attemptId);
        return;
      }

      if (res.data.conflict || res.data.reason === 'STALE_DRAFT_VERSION') {
        clearLocalExamDraft(attemptId);
        return;
      }
    },
    []
  );

  const flushDraftSave = useCallback(
    async (attemptId: string, answersSnapshot: Record<string, number>) => {
      if (saveInFlightRef.current) {
        dirtyRef.current = true;
        return;
      }

      saveInFlightRef.current = true;
      let currentSnapshot = { ...answersSnapshot };
      let currentMutationSeq = draftMutationSeqRef.current;

      try {
        for (;;) {
          const seq = ++saveSeqRef.current;
          const expectedVersion = draftVersionRef.current;

          let res: Awaited<ReturnType<typeof examService.saveStudentExamDraft>>;
          try {
            res = await examService.saveStudentExamDraft(
              attemptId,
              currentSnapshot,
              expectedVersion
            );
          } catch {
            const pendingCloseOnErr = pendingCloseFlushRef.current;
            if (pendingCloseOnErr && pendingCloseOnErr.attemptId === attemptId) {
              pendingCloseFlushRef.current = null;
              if (pendingCloseOnErr.mutationSeq !== currentMutationSeq) {
                currentSnapshot = { ...pendingCloseOnErr.answers };
                currentMutationSeq = pendingCloseOnErr.mutationSeq;
                continue;
              }
              return;
            }
            if (mountedRef.current && seq === saveSeqRef.current) {
              setSaveStatus('offline_pending');
            }
            return;
          }

          const pendingClose = pendingCloseFlushRef.current;
          if (pendingClose && pendingClose.attemptId === attemptId) {
            pendingCloseFlushRef.current = null;
            if (!res.error && res.data && typeof res.data.draft_version === 'number') {
              draftVersionRef.current = res.data.draft_version;
            }
            if (
              !res.error &&
              res.data &&
              (res.data.conflict ||
                res.data.reason === 'STALE_DRAFT_VERSION' ||
                res.data.reason === 'ALREADY_SUBMITTED')
            ) {
              clearLocalExamDraft(attemptId);
              return;
            }
            if (!res.error && res.data?.saved) {
              if (pendingClose.mutationSeq === currentMutationSeq) {
                clearLocalExamDraft(attemptId);
                return;
              }
              currentSnapshot = { ...pendingClose.answers };
              currentMutationSeq = pendingClose.mutationSeq;
              writeLocalExamDraft(attemptId, currentSnapshot, draftVersionRef.current);
              continue;
            }
            return;
          }

          if (!mountedRef.current) return;
          if (activeAttemptRef.current?.attempt_id !== attemptId || submittedResultRef.current) {
            return;
          }

          if (res.error || !res.data) {
            if (seq === saveSeqRef.current) {
              setSaveStatus('offline_pending');
            }
            return;
          }

          if (!res.data.saved) {
            if (res.data.reason === 'EXPIRED') {
              saveInFlightRef.current = false;
              await handleSubmitAttempt(attemptId, latestAnswersRef.current);
              return;
            }
            if (res.data.conflict || res.data.reason === 'STALE_DRAFT_VERSION') {
              clearPendingSaveTimer();
              if (typeof res.data.draft_version === 'number') {
                draftVersionRef.current = res.data.draft_version;
              }
              if (res.data.answers && typeof res.data.answers === 'object') {
                const serverMap = { ...res.data.answers };
                latestAnswersRef.current = serverMap;
                setAnswersDraft(serverMap);
              }
              clearLocalExamDraft(attemptId);
              dirtyRef.current = false;
              setSaveStatus('saved');
              setLastSavedAt(res.data.last_saved_at ?? res.data.server_now ?? null);
              setDraftConflictNotice(true);
              return;
            }
            if (res.data.reason === 'ALREADY_SUBMITTED' && activeAttemptRef.current) {
              const refreshed = await examService.startStudentExamAttempt(
                activeAttemptRef.current.exam_id
              );
              if (mountedRef.current && refreshed.data?.review) {
                clearLocalExamDraft(attemptId);
                removeSessionValue(OPEN_EXAM_STORAGE_KEY);
                dirtyRef.current = false;
                setSaveStatus('idle');
                const submitted = {
                  score: refreshed.data.score ?? 0,
                  max_score: refreshed.data.max_score,
                  percentage: refreshed.data.percentage ?? 0,
                  review: refreshed.data.review,
                };
                submittedResultRef.current = submitted;
                setSubmittedResult(submitted);
                await reloadAll();
              }
            }
            return;
          }

          if (typeof res.data.draft_version === 'number') {
            draftVersionRef.current = res.data.draft_version;
          }

          if (draftMutationSeqRef.current !== currentMutationSeq) {
            clearPendingSaveTimer();
            dirtyRef.current = true;
            setSaveStatus('saving');
            currentSnapshot = { ...latestAnswersRef.current };
            currentMutationSeq = draftMutationSeqRef.current;
            writeLocalExamDraft(attemptId, currentSnapshot, draftVersionRef.current);
            continue;
          }

          if (seq === saveSeqRef.current) {
            dirtyRef.current = false;
            clearLocalExamDraft(attemptId);
            setDraftConflictNotice(false);
            setSaveStatus('saved');
            setLastSavedAt(res.data.last_saved_at ?? res.data.server_now ?? null);
            setRemainingSeconds(
              computeRemainingSeconds(
                res.data.expires_at,
                res.data.server_now,
                activeAttemptRef.current?.duration_minutes ?? 1
              )
            );
          }
          return;
        }
      } finally {
        saveInFlightRef.current = false;
      }
    },
    [clearPendingSaveTimer, handleSubmitAttempt, reloadAll]
  );

  const handleStartOrViewExam = useCallback(
    async (examId: string) => {
      clearPendingSaveTimer();
      saveSeqRef.current += 1;
      setRunnerError(null);
      setSubmittedResult(null);
      submittedResultRef.current = null;
      setResumedBanner(false);
      setDraftConflictNotice(false);
      setAutoSubmittedExpiredNotice(false);

      const res = await examService.startStudentExamAttempt(examId);
      if (!mountedRef.current) return;

      if (res.error || !res.data) {
        setExamsError(res.error || 'Unable to open exam.');
        return;
      }

      const payload = res.data;
      pendingCloseFlushRef.current = null;
      activeAttemptRef.current = payload;
      draftVersionRef.current = typeof payload.draft_version === 'number' ? payload.draft_version : 0;
      draftMutationSeqRef.current += 1;
      setActiveAttempt(payload);

      if (payload.status === 'submitted' && payload.review) {
        clearLocalExamDraft(payload.attempt_id);
        removeSessionValue(OPEN_EXAM_STORAGE_KEY);
        dirtyRef.current = false;
        setSaveStatus('idle');
        setLastSavedAt(payload.last_saved_at ?? null);
        setAutoSubmittedExpiredNotice(Boolean(payload.auto_submitted_on_expiry));
        const reviewResult = {
          score: payload.score ?? 0,
          max_score: payload.max_score,
          percentage: payload.percentage ?? 0,
          review: payload.review,
        };
        submittedResultRef.current = reviewResult;
        setSubmittedResult(reviewResult);
        setRemainingSeconds(0);
        setAnswersDraft(payload.answers ?? {});
        latestAnswersRef.current = payload.answers ?? {};
        if (payload.auto_submitted_on_expiry) {
          void reloadAll();
        }
        return;
      }

      writeSessionValue(OPEN_EXAM_STORAGE_KEY, payload.exam_id);
      const serverAnswers = payload.answers ?? {};
      const rawLocalDraft = readSessionValue(`${DRAFT_STORAGE_PREFIX}${payload.attempt_id}`);
      const localDraft = readLocalExamDraft(payload.attempt_id);
      const localMatchesServerVersion =
        Boolean(localDraft) && localDraft?.draft_version === draftVersionRef.current;
      const localDiffersFromServer = Boolean(
        localDraft &&
          Object.entries(localDraft.answers).some(([qId, optIdx]) => serverAnswers[qId] !== optIdx)
      );

      const hasUnsyncedLocal = Boolean(
        localDraft && localMatchesServerVersion && localDiffersFromServer
      );
      const mergedAnswers: Record<string, number> =
        localDraft && localMatchesServerVersion
          ? { ...serverAnswers, ...localDraft.answers }
          : { ...serverAnswers };
      const restoredStaleConflict = Boolean(
        !localMatchesServerVersion && rawLocalDraft !== null && localDraft && localDiffersFromServer
      );

      if (localDraft && localMatchesServerVersion) {
        if (!hasUnsyncedLocal) {
          clearLocalExamDraft(payload.attempt_id);
        }
      } else if (rawLocalDraft !== null) {
        clearLocalExamDraft(payload.attempt_id);
      }

      latestAnswersRef.current = mergedAnswers;
      setAnswersDraft(mergedAnswers);
      setRemainingSeconds(
        computeRemainingSeconds(payload.expires_at, payload.server_now, payload.duration_minutes)
      );
      setLastSavedAt(payload.last_saved_at ?? null);
      setDraftConflictNotice(restoredStaleConflict);
      setResumedBanner(Boolean(payload.resumed) || Object.keys(mergedAnswers).length > 0);

      if (hasUnsyncedLocal) {
        dirtyRef.current = true;
        setSaveStatus('saving');
        void flushDraftSave(payload.attempt_id, mergedAnswers);
      } else if (Object.keys(mergedAnswers).length > 0 || payload.last_saved_at) {
        dirtyRef.current = false;
        setSaveStatus('saved');
      } else {
        dirtyRef.current = false;
        setSaveStatus('idle');
      }
    },
    [clearPendingSaveTimer, flushDraftSave, reloadAll]
  );

  const handleStartOrViewExamRef = useRef(handleStartOrViewExam);
  const handleSubmitAttemptRef = useRef(handleSubmitAttempt);
  const flushDraftSaveRef = useRef(flushDraftSave);

  useEffect(() => {
    handleStartOrViewExamRef.current = handleStartOrViewExam;
    handleSubmitAttemptRef.current = handleSubmitAttempt;
    flushDraftSaveRef.current = flushDraftSave;
  }, [flushDraftSave, handleStartOrViewExam, handleSubmitAttempt]);

  useEffect(() => {
    let active = true;
    examService
      .getStudentOnlineExams()
      .then((res) => {
        if (!active) return;
        if (res.error || !res.data) {
          setExamsError(res.error || null);
        } else {
          setExamsError(null);
          setExams(res.data);

          const pendingExamId = readSessionValue(OPEN_EXAM_STORAGE_KEY);
          if (
            pendingExamId &&
            !autoResumeTriggeredRef.current &&
            !activeAttemptRef.current
          ) {
            const matchInProgress = res.data.find(
              (ex) => ex.id === pendingExamId && ex.attempt_status === 'in_progress'
            );
            if (matchInProgress) {
              autoResumeTriggeredRef.current = true;
              void handleStartOrViewExamRef.current(matchInProgress.id);
            } else if (
              res.data.some((ex) => ex.id === pendingExamId && ex.attempt_status === 'submitted')
            ) {
              removeSessionValue(OPEN_EXAM_STORAGE_KEY);
            }
          }
        }
        setExamsLoading(false);
      })
      .catch(() => {
        if (active) setExamsLoading(false);
      });

    learningMaterialService
      .getStudentMaterials()
      .then((res) => {
        if (!active) return;
        if (res.error || !res.data) {
          setMaterialsError(res.error || null);
        } else {
          setMaterialsError(null);
          setMaterials(res.data);
        }
        setMaterialsLoading(false);
      })
      .catch(() => {
        if (active) setMaterialsLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!activeAttempt || activeAttempt.status !== 'in_progress' || submittedResult) {
      return;
    }

    const interval = window.setInterval(() => {
      setRemainingSeconds((prev) => {
        if (prev <= 1) {
          window.clearInterval(interval);
          void handleSubmitAttemptRef.current(activeAttempt.attempt_id, latestAnswersRef.current);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => window.clearInterval(interval);
  }, [activeAttempt, submittedResult]);

  useEffect(() => {
    if (!activeAttempt || activeAttempt.status !== 'in_progress' || submittedResult) {
      return;
    }

    const handleOnline = () => {
      if (dirtyRef.current && activeAttemptRef.current && !submittedResultRef.current) {
        setSaveStatus('saving');
        void flushDraftSaveRef.current(
          activeAttemptRef.current.attempt_id,
          latestAnswersRef.current
        );
      }
    };

    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [activeAttempt, submittedResult]);

  const handleSelectOption = (questionId: string, optionIdx: number) => {
    if (!activeAttempt || activeAttempt.status !== 'in_progress' || submittedResult) return;

    const nextAnswers = {
      ...latestAnswersRef.current,
      [questionId]: optionIdx,
    };
    latestAnswersRef.current = nextAnswers;
    draftMutationSeqRef.current += 1;
    dirtyRef.current = true;
    setDraftConflictNotice(false);
    setAnswersDraft(nextAnswers);

    const attemptId = activeAttempt.attempt_id;
    writeLocalExamDraft(attemptId, nextAnswers, draftVersionRef.current);
    setSaveStatus('saving');

    clearPendingSaveTimer();
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void flushDraftSave(attemptId, latestAnswersRef.current);
    }, AUTOSAVE_DEBOUNCE_MS);
  };

  const handleManualSyncNow = () => {
    if (!activeAttempt || activeAttempt.status !== 'in_progress' || submittedResult) return;
    clearPendingSaveTimer();
    setSaveStatus('saving');
    void flushDraftSave(activeAttempt.attempt_id, latestAnswersRef.current);
  };

  const handleCloseRunnerModal = useCallback(() => {
    clearPendingSaveTimer();
    removeSessionValue(OPEN_EXAM_STORAGE_KEY);
    const closingAttempt = activeAttemptRef.current;
    const shouldFlushOnClose =
      Boolean(closingAttempt) &&
      closingAttempt?.status === 'in_progress' &&
      !submittedResultRef.current &&
      dirtyRef.current;
    const closeSnapshot = { ...latestAnswersRef.current };
    const closeMutationSeq = draftMutationSeqRef.current;

    activeAttemptRef.current = null;
    submittedResultRef.current = null;
    dirtyRef.current = false;
    setActiveAttempt(null);
    setSubmittedResult(null);
    setResumedBanner(false);
    setDraftConflictNotice(false);
    setAutoSubmittedExpiredNotice(false);
    setSaveStatus('idle');

    if (shouldFlushOnClose && closingAttempt) {
      void flushCloseDraft(closingAttempt.attempt_id, closeSnapshot, closeMutationSeq);
    }
  }, [clearPendingSaveTimer, flushCloseDraft]);

  useEffect(() => {
    const isViewingResult = Boolean(
      activeAttempt && (submittedResult || activeAttempt.status === 'submitted')
    );
    if (!isViewingResult) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleCloseRunnerModal();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeAttempt, submittedResult, handleCloseRunnerModal]);

  const handleOpenMaterial = async (id: string) => {
    setMaterialOpenError(null);
    const res = await learningMaterialService.openLearningMaterial(id);
    if (res.error || !res.data) {
      setMaterialOpenError(res.error || 'Unable to open learning material.');
      return;
    }
    window.open(res.data.signedUrl, '_blank', 'noopener,noreferrer');
  };

  const savedClock = formatCairoClockHHMM(lastSavedAt);

  return (
    <div className="space-y-6">
      {/* Online Timed Exams Section */}
      <section
        data-testid="student-online-exams-section"
        className="rounded-2xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 p-6 shadow-xs space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <BookOpenCheck className="w-5 h-5 text-[#174E50] dark:text-teal-300" />
            <h2 className="text-base font-bold text-[#17213B] dark:text-white">
              {t('onlineExamsHeading')}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => void reloadAll()}
            disabled={examsLoading}
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 text-[#26334A] dark:text-slate-200 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${examsLoading ? 'animate-spin' : ''}`} />
            <span>{t('reloadExamsBtn')}</span>
          </button>
        </div>

        {examsError && (
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs">
            {examsError}
          </div>
        )}

        {examsLoading ? (
          <p className="text-xs text-[#64748B] dark:text-slate-400 py-4 text-center">
            {t('loadingPlaceholder')}
          </p>
        ) : exams.length === 0 ? (
          <p className="text-xs text-[#64748B] dark:text-slate-400 py-4 text-center">
            {t('noExamsPublishedYet')}
          </p>
        ) : (
          <div className="space-y-3">
            {exams.map((exam) => {
              const isSubmitted = exam.attempt_status === 'submitted';
              const isInProgress = exam.attempt_status === 'in_progress';
              const canOpenAction = isSubmitted || isInProgress || exam.is_open;
              const answeredCount = exam.answered_count ?? 0;
              return (
                <div
                  key={exam.id}
                  data-testid={`student-exam-card-${exam.id}`}
                  className="rounded-xl border border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/60 dark:bg-[#0D1520] p-4 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-[#17213B] dark:text-white">
                        {exam.title}
                      </span>
                      {exam.group_name && (
                        <span
                          data-testid={`student-exam-group-${exam.id}`}
                          className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-white dark:bg-slate-800 text-[#174E50] dark:text-teal-300 border border-[#174E50]/20 dark:border-teal-700/60"
                        >
                          {exam.group_name}
                        </span>
                      )}
                      <span
                        className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full ${
                          isSubmitted
                            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                            : exam.is_open
                              ? 'bg-[#D8E8DC] text-[#174E50] dark:bg-teal-950 dark:text-teal-300'
                              : exam.is_ended
                                ? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                                : 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300'
                        }`}
                      >
                        {isSubmitted
                          ? `${t('examSubmittedBadge')}: ${exam.score}/${exam.max_score}`
                          : exam.is_open
                            ? t('examWindowOpen')
                            : exam.is_ended
                              ? t('examWindowClosed')
                              : t('examWindowUpcoming')}
                      </span>
                      {isInProgress && answeredCount > 0 && (
                        <span
                          data-testid={`student-exam-progress-${exam.id}`}
                          className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300 border border-sky-200 dark:border-sky-800/60"
                        >
                          {t('examSavedProgressBadge', {
                            answered: answeredCount,
                            total: exam.question_count,
                          })}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#64748B] dark:text-slate-400">
                      <Clock className="w-3 h-3 inline me-1" />
                      {exam.duration_minutes}m · {exam.question_count} · {exam.total_points} pts ·{' '}
                      {formatCairoDateTime(exam.starts_at)} → {formatCairoDateTime(exam.ends_at)}
                    </p>
                  </div>

                  <button
                    type="button"
                    data-testid={`start-exam-btn-${exam.id}`}
                    disabled={disabled || !canOpenAction}
                    onClick={() => void handleStartOrViewExam(exam.id)}
                    className="px-4 py-2 rounded-xl bg-[#174E50] hover:bg-[#123d3f] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {isSubmitted
                      ? t('viewExamReviewBtn')
                      : isInProgress
                        ? t('continueExamBtn')
                        : t('startExamBtn')}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Learning Materials Library Section */}
      <section
        data-testid="student-learning-materials-section"
        className="rounded-2xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 p-6 shadow-xs space-y-4"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <FileText className="w-5 h-5 text-[#174E50] dark:text-teal-300" />
            <h2 className="text-base font-bold text-[#17213B] dark:text-white">
              {t('learningMaterialsHeading')}
            </h2>
          </div>
        </div>

        {materialOpenError && (
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{materialOpenError}</span>
          </div>
        )}

        {materialsError && (
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs">
            {materialsError}
          </div>
        )}

        {materialsLoading ? (
          <p className="text-xs text-[#64748B] dark:text-slate-400 py-4 text-center">
            {t('loadingPlaceholder')}
          </p>
        ) : materials.length === 0 ? (
          <p className="text-xs text-[#64748B] dark:text-slate-400 py-4 text-center">
            {t('noMaterialsUploadedYet')}
          </p>
        ) : (
          <div className="space-y-2.5">
            {materials.map((m) => (
              <div
                key={m.id}
                data-testid={`student-material-row-${m.id}`}
                className="rounded-xl border border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/60 dark:bg-[#0D1520] p-3.5 flex flex-wrap items-center justify-between gap-3"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-xs font-bold text-[#17213B] dark:text-white">{m.title}</p>
                    {m.group_name && (
                      <span
                        data-testid={`student-material-group-${m.id}`}
                        className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-white dark:bg-slate-800 text-[#174E50] dark:text-teal-300 border border-[#174E50]/20 dark:border-teal-700/60"
                      >
                        {m.group_name}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-[#64748B] dark:text-slate-400">
                    {m.file_name} ({formatMaterialSize(m.file_size_bytes)})
                    {m.description ? ` · ${m.description}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  data-testid={`open-material-btn-${m.id}`}
                  onClick={() => void handleOpenMaterial(m.id)}
                  className="inline-flex items-center gap-1.5 text-xs font-bold px-3.5 py-2 rounded-xl border border-[#174E50]/30 dark:border-teal-700 text-[#174E50] dark:text-teal-300 bg-white dark:bg-[#131E2B] hover:bg-[#D8E8DC]/40 cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>{t('openMaterialBtn')}</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Timed Exam Runner & Review Modal */}
      {activeAttempt && (
        <div
          data-testid="exam-runner-modal"
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
        >
          <div className="bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-6 shadow-xl space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E6E8E2] dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-[#17213B] dark:text-white">
                  {activeAttempt.title}
                </h3>
                {activeAttempt.description && (
                  <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">
                    {activeAttempt.description}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {!submittedResult && saveStatus !== 'idle' && (
                  <span
                    data-testid="exam-autosave-status"
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-semibold ${
                      saveStatus === 'offline_pending'
                        ? 'bg-rose-50 dark:bg-rose-950/60 border-rose-200 dark:border-rose-700 text-rose-700 dark:text-rose-300'
                        : saveStatus === 'saving'
                          ? 'bg-sky-50 dark:bg-sky-950/60 border-sky-200 dark:border-sky-700 text-sky-700 dark:text-sky-300'
                          : 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300'
                    }`}
                  >
                    {saveStatus === 'saving' ? (
                      <>
                        <Loader2 className="w-3 h-3 animate-spin" />
                        <span>{t('examAutoSaveSaving')}</span>
                      </>
                    ) : saveStatus === 'offline_pending' ? (
                      <>
                        <CloudOff className="w-3 h-3" />
                        <span>{t('examSaveNowBtn')}</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-3 h-3" />
                        <span>
                          {savedClock
                            ? t('examAutoSaveSaved', { time: savedClock })
                            : t('examAutoSaveSavedNoTime')}
                        </span>
                      </>
                    )}
                  </span>
                )}
                {!submittedResult && (
                  <span
                    data-testid="exam-timer"
                    dir="ltr"
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-700 text-amber-800 dark:text-amber-300 text-xs font-mono font-bold"
                  >
                    <Timer className="w-3.5 h-3.5" />
                    {t('examTimeRemainingLabel')}: {formatSecondsMMSS(remainingSeconds)}
                  </span>
                )}
                <button
                  type="button"
                  aria-label={t('cancel')}
                  data-testid="close-exam-runner-btn"
                  onClick={handleCloseRunnerModal}
                  className="p-1.5 rounded-lg text-[#64748B] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {!submittedResult && resumedBanner && (
              <div
                data-testid="exam-resumed-banner"
                className="p-3 rounded-xl bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800 text-[#174E50] dark:text-teal-200 text-xs font-semibold flex items-center gap-2"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{t('examResumedNotice')}</span>
              </div>
            )}

            {!submittedResult && draftConflictNotice && (
              <div
                role="status"
                data-testid="exam-autosave-conflict-notice"
                className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 text-xs font-semibold flex items-center gap-2"
              >
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{t('examAutoSaveConflictSynced')}</span>
              </div>
            )}

            {!submittedResult && saveStatus === 'offline_pending' && (
              <div
                role="alert"
                data-testid="exam-autosave-offline"
                className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-xs flex flex-wrap items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2">
                  <CloudOff className="w-4 h-4 shrink-0" />
                  <span>{t('examAutoSaveOffline')}</span>
                </div>
                <button
                  type="button"
                  data-testid="exam-save-now-btn"
                  onClick={handleManualSyncNow}
                  className="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold cursor-pointer"
                >
                  {t('examSaveNowBtn')}
                </button>
              </div>
            )}

            {runnerError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold">
                {runnerError}
              </div>
            )}

            {submittedResult ? (
              <div data-testid="exam-result-summary" className="space-y-4">
                {autoSubmittedExpiredNotice && (
                  <div
                    data-testid="exam-auto-submitted-notice"
                    className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 text-xs font-semibold flex items-center gap-2"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{t('examAutoSubmittedExpiredNotice')}</span>
                  </div>
                )}

                <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200 flex items-center justify-between">
                  <span className="text-sm font-bold">{t('examScoreSummaryLabel')}</span>
                  <span className="text-lg font-extrabold">
                    {submittedResult.score} / {submittedResult.max_score} ({submittedResult.percentage}%)
                  </span>
                </div>

                <div className="space-y-3">
                  {submittedResult.review.map((item, idx) => (
                    <div
                      key={item.question_id}
                      className="rounded-xl border border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/60 dark:bg-[#0D1520] p-4 space-y-2 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="font-bold text-[#17213B] dark:text-white">
                          {idx + 1}. {item.prompt}
                        </p>
                        {item.is_correct ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300 font-bold shrink-0">
                            <CheckCircle2 className="w-4 h-4" />
                            {item.earned_points}/{item.points}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400 font-bold shrink-0">
                            <XCircle className="w-4 h-4" />
                            0/{item.points}
                          </span>
                        )}
                      </div>
                      <div className="space-y-1">
                        {item.options.map((opt, optIdx) => {
                          const isCorrect = optIdx === item.correct_option_index;
                          const isSelected = optIdx === item.selected_option_index;
                          return (
                            <div
                              key={optIdx}
                              className={`px-3 py-1.5 rounded-lg border ${
                                isCorrect
                                  ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-700 text-emerald-900 dark:text-emerald-200 font-bold'
                                  : isSelected
                                    ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-700 text-rose-900 dark:text-rose-200'
                                    : 'bg-white dark:bg-[#131E2B] border-[#E6E8E2] dark:border-slate-800 text-[#64748B] dark:text-slate-300'
                              }`}
                            >
                              {opt}
                              {isCorrect ? ` — ${t('examCorrectAnswerLabel')}` : ''}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {activeAttempt.questions.map((q, qIdx) => (
                  <div
                    key={q.id}
                    data-testid={`exam-question-${q.id}`}
                    className="rounded-xl border border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/60 dark:bg-[#0D1520] p-4 space-y-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-bold text-[#17213B] dark:text-white">
                        {qIdx + 1}. {q.prompt}
                      </p>
                      <span className="font-semibold text-[#174E50] dark:text-teal-300 shrink-0">
                        {q.points} pts
                      </span>
                    </div>
                    <div className="space-y-1.5">
                      {q.options.map((opt, optIdx) => (
                        <label
                          key={optIdx}
                          className="flex items-center gap-2.5 p-2 rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B] cursor-pointer hover:border-[#174E50]"
                        >
                          <input
                            type="radio"
                            name={`q-${q.id}`}
                            data-testid={`exam-option-${q.id}-${optIdx}`}
                            checked={answersDraft[q.id] === optIdx}
                            onChange={() => handleSelectOption(q.id, optIdx)}
                          />
                          <span className="text-[#26334A] dark:text-slate-200">{opt}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                ))}

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    data-testid="submit-exam-btn"
                    disabled={disabled || submittingExam}
                    onClick={() => void handleSubmitAttempt(activeAttempt.attempt_id, answersDraft)}
                    className="px-5 py-2.5 rounded-xl bg-[#174E50] hover:bg-[#123d3f] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {submittingExam ? t('submittingExamBtn') : t('submitExamBtn')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
