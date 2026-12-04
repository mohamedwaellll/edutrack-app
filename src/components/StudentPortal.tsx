import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Award,
  CalendarCheck,
  CheckCircle2,
  ClipboardList,
  Clock,
  ExternalLink,
  FileText,
  GraduationCap,
  Link2Off,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Users,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../contexts/authState';
import { usePreferences } from '../contexts/preferencesState';
import {
  translateAttendanceStatus,
  translateGradeType,
  translateRole,
} from '../i18n/translations';
import { formatStatusReasonCategoryLabel, formatSubjectLabel } from '../constants/academicCatalog';
import { formatAttachmentSize, validateAssignmentPdfFile } from '../services/assignmentAttachmentService';
import { studentPortalService, StudentPortalData } from '../services/studentPortalService';
import { formatCairoDateTime, formatTime12Hour, type AssignmentItem } from '../services/portalPayloadValidation';
import { BrandMark } from './BrandMark';
import { DisplayControls } from './DisplayControls';
import { AssignmentDueCalendar } from './AssignmentDueCalendar';
import { AssignmentDeadlineNotice } from './AssignmentDeadlineNotice';
import { GroupDiscussionChat } from './GroupDiscussionChat';
import { WeeklyScheduleView } from './WeeklyScheduleView';
import { NotificationCenter } from './NotificationCenter';
import { ChangePasswordButton } from './ChangePasswordModal';
import { StudentExamsAndMaterialsPanel } from './StudentExamsAndMaterialsPanel';
import { StudentGamificationPanel } from './StudentGamificationPanel';
import { StudentGroupRequestsPanel } from './StudentGroupRequestsPanel';
import { CommunicationCenterPanel } from './CommunicationCenterPanel';
import { scheduleService, type ClassSessionRecord } from '../services/scheduleService';

function parseTimeToMinutes(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const match = /(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?/i.exec(raw.trim());
  if (!match) return null;
  let hours = Number(match[1]);
  const minutes = Number(match[2]);
  const meridiem = match[3]?.toUpperCase();
  if (meridiem === 'PM' && hours < 12) hours += 12;
  if (meridiem === 'AM' && hours === 12) hours = 0;
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
  return hours * 60 + minutes;
}

function computeStudentLateMinutes(
  dateStr: string,
  checkInTime: string | null | undefined,
  groupName: string | null | undefined,
  sessions: ClassSessionRecord[]
): number | null {
  const checkInMin = parseTimeToMinutes(checkInTime);
  if (checkInMin === null || !dateStr || sessions.length === 0) return null;
  const parsedDate = new Date(`${dateStr}T12:00:00`);
  if (Number.isNaN(parsedDate.getTime())) return null;
  const dow = parsedDate.getDay();
  const candidates = sessions.filter((s) => s.day_of_week === dow);
  if (candidates.length === 0) return null;
  const matched = groupName
    ? candidates.find((s) => s.group_name === groupName)
    : candidates[0];
  if (!matched) return null;
  const startMin = parseTimeToMinutes(matched.start_time);
  if (startMin === null) return null;
  const diff = checkInMin - startMin;
  return diff > 0 ? diff : null;
}

const ATTENDANCE_BADGE_STYLES: Record<string, string> = {
  Present:
    'bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-500/15 dark:border-emerald-400/35 dark:text-emerald-300',
  Late:
    'bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-500/15 dark:border-amber-400/35 dark:text-amber-300',
  Absent:
    'bg-rose-50 border-rose-200 text-rose-800 dark:bg-rose-500/15 dark:border-rose-400/35 dark:text-rose-300',
  Excused:
    'bg-violet-50 border-violet-200 text-violet-800 dark:bg-violet-500/15 dark:border-violet-400/35 dark:text-violet-300',
};

export const StudentPortal: React.FC = () => {
  const { user, profile, signOut, isRevalidating } = useAuth();
  const { language, t } = usePreferences();
  const currentUserId = user?.id ?? null;

  const [state, setState] = useState<{
    ownerUserId: string | null;
    loading: boolean;
    error: string | null;
    portalData: StudentPortalData | null;
  }>({
    ownerUserId: null,
    loading: true,
    error: null,
    portalData: null,
  });

  const [assignmentsState, setAssignmentsState] = useState<{
    ownerUserId: string | null;
    loading: boolean;
    error: string | null;
    assignments: AssignmentItem[];
  }>({
    ownerUserId: null,
    loading: true,
    error: null,
    assignments: [],
  });

  const [scheduleState, setScheduleState] = useState<{
    ownerUserId: string | null;
    loading: boolean;
    error: string | null;
    sessions: ClassSessionRecord[];
  }>({
    ownerUserId: null,
    loading: true,
    error: null,
    sessions: [],
  });

  const [draftAnswers, setDraftAnswers] = useState<Record<string, string>>({});
  const [mcqSelectionsByAssignment, setMcqSelectionsByAssignment] = useState<
    Record<string, Record<string, number>>
  >({});
  const [draftPdfByAssignment, setDraftPdfByAssignment] = useState<Record<string, File | null>>({});
  const [seenVersionByAssignment, setSeenVersionByAssignment] = useState<Record<string, number>>({});
  const [conflictAssignmentById, setConflictAssignmentById] = useState<
    Record<string, { title: string; instructions: string; due_at: string; assignment_version: number }>
  >({});
  const submissionPdfInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const [submittingAssignmentId, setSubmittingAssignmentId] = useState<string | null>(null);
  const [submissionErrorById, setSubmissionErrorById] = useState<Record<string, string>>({});
  const [openingAttachmentId, setOpeningAttachmentId] = useState<string | null>(null);
  const [attachmentErrorById, setAttachmentErrorById] = useState<Record<string, string>>({});
  const [savedRefreshPendingWarning, setSavedRefreshPendingWarning] = useState(false);
  const [gamificationRefreshKey, setGamificationRefreshKey] = useState(0);
  const [selectedChatGroupId, setSelectedChatGroupId] = useState<string>('');

  const mountedRef = useRef(true);
  const requestIdRef = useRef(0);
  const assignmentsReqIdRef = useRef(0);
  const scheduleReqIdRef = useRef(0);
  const submittingAssignmentRef = useRef(false);

  const isStaleUser = state.ownerUserId !== null && state.ownerUserId !== currentUserId;
  const loading = isStaleUser ? true : state.loading;
  const error = isStaleUser ? null : state.error;
  const portalData = isStaleUser ? null : state.portalData;

  const isStaleAssignmentsUser =
    assignmentsState.ownerUserId !== null && assignmentsState.ownerUserId !== currentUserId;
  const assignmentsLoading = isStaleAssignmentsUser ? true : assignmentsState.loading;
  const assignmentsError = isStaleAssignmentsUser ? null : assignmentsState.error;
  const assignmentsList = isStaleAssignmentsUser ? [] : assignmentsState.assignments;

  const isStaleScheduleUser =
    scheduleState.ownerUserId !== null && scheduleState.ownerUserId !== currentUserId;
  const scheduleLoading = isStaleScheduleUser ? true : scheduleState.loading;
  const scheduleError = isStaleScheduleUser ? null : scheduleState.error;
  const scheduleSessions = isStaleScheduleUser ? [] : scheduleState.sessions;

  const enrolledGroups =
    portalData?.student?.groups && portalData.student.groups.length > 0
      ? portalData.student.groups
      : portalData?.student?.group
        ? [portalData.student.group]
        : [];
  const activeChatGroup =
    enrolledGroups.find((g) => g.id === selectedChatGroupId) ||
    enrolledGroups[0] ||
    portalData?.student?.group ||
    null;

  const displayName =
    portalData?.linked && portalData.student?.full_name
      ? portalData.student.full_name
      : profile?.full_name || user?.email || t('studentUserFallback');

  const applyPortalResult = useCallback(
    (
      ownerUserId: string | null,
      res: Awaited<ReturnType<typeof studentPortalService.getStudentPortalData>>
    ) => {
      if (res.error || !res.data) {
        setState({
          ownerUserId,
          loading: false,
          error: res.error || 'Failed to load your student records.',
          portalData: null,
        });
        return;
      }

      setState({
        ownerUserId,
        loading: false,
        error: null,
        portalData: res.data,
      });
    },
    []
  );

  const loadStudentAssignments = useCallback(async () => {
    const requestId = ++assignmentsReqIdRef.current;
    setAssignmentsState({
      ownerUserId: currentUserId,
      loading: true,
      error: null,
      assignments: [],
    });
    const res = await studentPortalService.getStudentAssignments();
    if (!mountedRef.current || requestId !== assignmentsReqIdRef.current) {
      return;
    }
    if (res.error || !res.data) {
      setAssignmentsState({
        ownerUserId: currentUserId,
        loading: false,
        error: res.error || 'Failed to load assignments.',
        assignments: [],
      });
      return;
    }
    setAssignmentsState({
      ownerUserId: currentUserId,
      loading: false,
      error: null,
      assignments: res.data.assignments,
    });
    setSavedRefreshPendingWarning(false);
  }, [currentUserId]);

  const handleOpenStudentAttachment = async (assignment: AssignmentItem) => {
    const att = assignment.attachment;
    if (!att || openingAttachmentId) return;
    setOpeningAttachmentId(att.id);
    setAttachmentErrorById((prev) => {
      const next = { ...prev };
      delete next[att.id];
      return next;
    });
    const res = await studentPortalService.openAssignmentAttachment(att.id);
    if (!mountedRef.current) return;
    setOpeningAttachmentId(null);
    if (res.error || !res.data) {
      setAttachmentErrorById((prev) => ({
        ...prev,
        [att.id]: res.error || t('attachmentOpenFailedErr'),
      }));
      return;
    }
    window.open(res.data.signedUrl, '_blank', 'noopener,noreferrer');
  };

  const handleOpenSubmissionAttachment = async (attachmentId: string) => {
    if (!attachmentId || openingAttachmentId) return;
    setOpeningAttachmentId(attachmentId);
    setAttachmentErrorById((prev) => {
      const next = { ...prev };
      delete next[attachmentId];
      return next;
    });
    const res = await studentPortalService.openSubmissionAttachment(attachmentId);
    if (!mountedRef.current) return;
    setOpeningAttachmentId(null);
    if (res.error || !res.data) {
      setAttachmentErrorById((prev) => ({
        ...prev,
        [attachmentId]: res.error || t('attachmentOpenFailedErr'),
      }));
      return;
    }
    window.open(res.data.signedUrl, '_blank', 'noopener,noreferrer');
  };

  const captureSeenAssignmentVersion = (assignment: AssignmentItem) => {
    setSeenVersionByAssignment((prev) => {
      if (prev[assignment.id] !== undefined) return prev;
      return { ...prev, [assignment.id]: assignment.assignment_version ?? 1 };
    });
  };

  const handleSelectSubmissionPdf = (
    assignment: AssignmentItem,
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const assignmentId = assignment.id;
    const file = e.target.files?.[0] ?? null;
    if (!file) return;
    captureSeenAssignmentVersion(assignment);
    const validation = validateAssignmentPdfFile(file);
    if (!validation.valid) {
      setSubmissionErrorById((prev) => ({
        ...prev,
        [assignmentId]:
          validation.errorCode === 'TOO_LARGE'
            ? t('assignmentPdfTooLargeErr')
            : validation.errorCode === 'EMPTY_FILE'
              ? t('assignmentPdfEmptyErr')
              : t('assignmentPdfInvalidTypeErr'),
      }));
      e.target.value = '';
      return;
    }
    setSubmissionErrorById((prev) => {
      const next = { ...prev };
      delete next[assignmentId];
      return next;
    });
    setDraftPdfByAssignment((prev) => ({ ...prev, [assignmentId]: file }));
  };

  const handleRemoveDraftSubmissionPdf = (assignmentId: string) => {
    setDraftPdfByAssignment((prev) => {
      const next = { ...prev };
      delete next[assignmentId];
      return next;
    });
    const input = submissionPdfInputRefs.current[assignmentId];
    if (input) input.value = '';
  };

  const handleSubmitAssignment = async (assignment: AssignmentItem) => {
    if (submittingAssignmentRef.current || submittingAssignmentId) return;

    const draft = draftAnswers[assignment.id] ?? assignment.submission?.answer_text ?? '';
    const trimmed = draft.trim();
    const draftPdf = draftPdfByAssignment[assignment.id] ?? null;
    const hasExistingAttachment = Boolean(assignment.submission?.attachment);

    if (!trimmed && !draftPdf && !hasExistingAttachment) {
      setSubmissionErrorById((prev) => ({
        ...prev,
        [assignment.id]: t('submissionTextOrPdfRequiredErr'),
      }));
      return;
    }

    const expectedAssignmentVersion =
      seenVersionByAssignment[assignment.id] ?? assignment.assignment_version ?? 1;

    submittingAssignmentRef.current = true;
    setSubmittingAssignmentId(assignment.id);
    setSubmissionErrorById((prev) => {
      const next = { ...prev };
      delete next[assignment.id];
      return next;
    });

    const saveRes = await studentPortalService.submitStudentAssignment(assignment.id, trimmed, {
      studentId: portalData?.student?.id,
      attachmentFile: draftPdf,
      hasExistingAttachment,
      expectedAssignmentVersion,
    });
    if (!mountedRef.current) {
      submittingAssignmentRef.current = false;
      return;
    }

    if (saveRes.error || !saveRes.data) {
      submittingAssignmentRef.current = false;
      setSubmittingAssignmentId(null);
      const errMsg = saveRes.error || 'Failed to submit answer.';
      setSubmissionErrorById((prev) => ({
        ...prev,
        [assignment.id]: errMsg.startsWith('SUBMISSION_UPLOAD_FAILED:')
          ? t('submissionPdfUploadFailedErr')
          : errMsg,
      }));
      return;
    }

    if (saveRes.data.conflict && saveRes.data.latestAssignment) {
      const latest = saveRes.data.latestAssignment;
      submittingAssignmentRef.current = false;
      setSubmittingAssignmentId(null);
      setConflictAssignmentById((prev) => ({
        ...prev,
        [assignment.id]: latest,
      }));
      setSeenVersionByAssignment((prev) => ({
        ...prev,
        [assignment.id]: latest.assignment_version,
      }));
      setAssignmentsState((prev) => ({
        ...prev,
        assignments: prev.assignments.map((item) =>
          item.id === assignment.id
            ? {
                ...item,
                title: latest.title,
                instructions: latest.instructions,
                due_at: latest.due_at,
                assignment_version: latest.assignment_version,
                is_past_due: latest.is_past_due,
              }
            : item
        ),
      }));
      return;
    }

    setConflictAssignmentById((prev) => {
      const next = { ...prev };
      delete next[assignment.id];
      return next;
    });
    setSeenVersionByAssignment((prev) => {
      const next = { ...prev };
      delete next[assignment.id];
      return next;
    });
    setDraftPdfByAssignment((prev) => {
      const next = { ...prev };
      delete next[assignment.id];
      return next;
    });
    const input = submissionPdfInputRefs.current[assignment.id];
    if (input) input.value = '';

    const reqId = ++assignmentsReqIdRef.current;
    const refreshRes = await studentPortalService.getStudentAssignments();
    if (!mountedRef.current || reqId !== assignmentsReqIdRef.current) {
      submittingAssignmentRef.current = false;
      return;
    }

    submittingAssignmentRef.current = false;
    setSubmittingAssignmentId(null);

    if (refreshRes.error || !refreshRes.data) {
      setSavedRefreshPendingWarning(true);
      setAssignmentsState((prev) => ({
        ...prev,
        ownerUserId: currentUserId,
        loading: false,
        error: refreshRes.error || 'Failed to refresh assignments.',
      }));
      return;
    }

    setSavedRefreshPendingWarning(false);
    setDraftAnswers((prev) => {
      const next = { ...prev };
      delete next[assignment.id];
      return next;
    });
    setAssignmentsState({
      ownerUserId: currentUserId,
      loading: false,
      error: null,
      assignments: refreshRes.data.assignments,
    });
  };

  const handleSubmitMcqAssignment = async (assignment: AssignmentItem) => {
    if (submittingAssignmentRef.current || submittingAssignmentId) return;
    const questions = assignment.mcq_questions ?? [];
    if (questions.length === 0) return;

    const selectedMap = mcqSelectionsByAssignment[assignment.id] ?? {};
    const allAnswered = questions.every(
      (q) =>
        typeof selectedMap[q.id] === 'number' &&
        Number.isInteger(selectedMap[q.id]) &&
        selectedMap[q.id] >= 0 &&
        selectedMap[q.id] < q.options.length
    );
    if (!allAnswered) {
      setSubmissionErrorById((prev) => ({
        ...prev,
        [assignment.id]: t('studentMcqAnswerAllErr'),
      }));
      return;
    }

    const expectedAssignmentVersion =
      seenVersionByAssignment[assignment.id] ?? assignment.assignment_version ?? 1;

    submittingAssignmentRef.current = true;
    setSubmittingAssignmentId(assignment.id);
    setSubmissionErrorById((prev) => {
      const next = { ...prev };
      delete next[assignment.id];
      return next;
    });

    const saveRes = await studentPortalService.submitStudentAssignment(assignment.id, '', {
      studentId: portalData?.student?.id,
      expectedAssignmentVersion,
      mcqAnswers: selectedMap,
    });
    if (!mountedRef.current) {
      submittingAssignmentRef.current = false;
      return;
    }

    if (saveRes.error || !saveRes.data) {
      submittingAssignmentRef.current = false;
      setSubmittingAssignmentId(null);
      setSubmissionErrorById((prev) => ({
        ...prev,
        [assignment.id]: saveRes.error || 'Failed to submit MCQ assignment.',
      }));
      return;
    }

    if (saveRes.data.conflict && saveRes.data.latestAssignment) {
      const latest = saveRes.data.latestAssignment;
      submittingAssignmentRef.current = false;
      setSubmittingAssignmentId(null);
      setConflictAssignmentById((prev) => ({
        ...prev,
        [assignment.id]: latest,
      }));
      setSeenVersionByAssignment((prev) => ({
        ...prev,
        [assignment.id]: latest.assignment_version,
      }));
      void loadStudentAssignments();
      return;
    }

    setConflictAssignmentById((prev) => {
      const next = { ...prev };
      delete next[assignment.id];
      return next;
    });
    setSeenVersionByAssignment((prev) => {
      const next = { ...prev };
      delete next[assignment.id];
      return next;
    });

    const reqId = ++assignmentsReqIdRef.current;
    const refreshRes = await studentPortalService.getStudentAssignments();
    if (!mountedRef.current || reqId !== assignmentsReqIdRef.current) {
      submittingAssignmentRef.current = false;
      return;
    }

    submittingAssignmentRef.current = false;
    setSubmittingAssignmentId(null);

    if (refreshRes.error || !refreshRes.data) {
      setSavedRefreshPendingWarning(true);
      setAssignmentsState((prev) => ({
        ...prev,
        ownerUserId: currentUserId,
        loading: false,
        error: refreshRes.error || 'Failed to refresh assignments.',
      }));
      return;
    }

    setSavedRefreshPendingWarning(false);
    setMcqSelectionsByAssignment((prev) => {
      const next = { ...prev };
      delete next[assignment.id];
      return next;
    });
    setAssignmentsState({
      ownerUserId: currentUserId,
      loading: false,
      error: null,
      assignments: refreshRes.data.assignments,
    });
    setGamificationRefreshKey((k) => k + 1);
    void refreshStudentPortalSilently();
  };

  const loadStudentSchedule = useCallback(async () => {
    const reqId = ++scheduleReqIdRef.current;
    setScheduleState({
      ownerUserId: currentUserId,
      loading: true,
      error: null,
      sessions: [],
    });
    try {
      const res = await scheduleService.getStudentWeeklySchedule();
      if (!mountedRef.current || reqId !== scheduleReqIdRef.current) return;
      if (res.error || !res.data) {
        setScheduleState({
          ownerUserId: currentUserId,
          loading: false,
          error: res.error || 'Failed to load weekly schedule.',
          sessions: [],
        });
        return;
      }
      setScheduleState({
        ownerUserId: currentUserId,
        loading: false,
        error: null,
        sessions: res.data,
      });
    } catch (err: unknown) {
      if (!mountedRef.current || reqId !== scheduleReqIdRef.current) return;
      setScheduleState({
        ownerUserId: currentUserId,
        loading: false,
        error: err instanceof Error ? err.message : 'Failed to load weekly schedule.',
        sessions: [],
      });
    }
  }, [currentUserId]);

  const loadStudentPortal = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    setState({
      ownerUserId: currentUserId,
      loading: true,
      error: null,
      portalData: null,
    });
    void loadStudentAssignments();
    void loadStudentSchedule();
    const res = await studentPortalService.getStudentPortalData();
    if (!mountedRef.current || requestId !== requestIdRef.current) {
      return;
    }
    applyPortalResult(currentUserId, res);
  }, [currentUserId, applyPortalResult, loadStudentAssignments, loadStudentSchedule]);

  const refreshStudentPortalSilently = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    const res = await studentPortalService.getStudentPortalData();
    if (!mountedRef.current || requestId !== requestIdRef.current) {
      return;
    }
    if (!res.error && res.data) {
      applyPortalResult(currentUserId, res);
    }
  }, [currentUserId, applyPortalResult]);

  useEffect(() => {
    mountedRef.current = true;
    const reqRef = requestIdRef;
    const assignReqRef = assignmentsReqIdRef;
    const schedReqRef = scheduleReqIdRef;
    const requestId = ++reqRef.current;
    const assignReqId = ++assignReqRef.current;
    const schedReqId = ++schedReqRef.current;

    studentPortalService.getStudentPortalData().then((res) => {
      if (!mountedRef.current || requestId !== reqRef.current) {
        return;
      }
      applyPortalResult(currentUserId, res);
    });

    studentPortalService.getStudentAssignments().then((res) => {
      if (!mountedRef.current || assignReqId !== assignReqRef.current) {
        return;
      }
      if (res.error || !res.data) {
        setAssignmentsState({
          ownerUserId: currentUserId,
          loading: false,
          error: res.error || 'Failed to load assignments.',
          assignments: [],
        });
        return;
      }
      setAssignmentsState({
        ownerUserId: currentUserId,
        loading: false,
        error: null,
        assignments: res.data.assignments,
      });
    });

    scheduleService
      .getStudentWeeklySchedule()
      .then((res) => {
        if (!mountedRef.current || schedReqId !== schedReqRef.current) return;
        if (res.error || !res.data) {
          setScheduleState({
            ownerUserId: currentUserId,
            loading: false,
            error: res.error || 'Failed to load weekly schedule.',
            sessions: [],
          });
          return;
        }
        setScheduleState({
          ownerUserId: currentUserId,
          loading: false,
          error: null,
          sessions: res.data,
        });
      })
      .catch((err: unknown) => {
        if (!mountedRef.current || schedReqId !== schedReqRef.current) return;
        setScheduleState({
          ownerUserId: currentUserId,
          loading: false,
          error: err instanceof Error ? err.message : 'Failed to load weekly schedule.',
          sessions: [],
        });
      });

    return () => {
      mountedRef.current = false;
      reqRef.current++;
      assignReqRef.current++;
      schedReqRef.current++;
    };
  }, [currentUserId, applyPortalResult]);

  const handleSignOut = async () => {
    requestIdRef.current++;
    assignmentsReqIdRef.current++;
    scheduleReqIdRef.current++;
    setState({
      ownerUserId: currentUserId,
      loading: false,
      error: null,
      portalData: null,
    });
    setAssignmentsState({
      ownerUserId: currentUserId,
      loading: false,
      error: null,
      assignments: [],
    });
    await signOut();
  };

  return (
    <div
      data-testid="role-portal-student"
      className="edu-page-enter min-h-screen bg-[#F8F7F2] dark:bg-[#0B121B] text-[#26334A] dark:text-slate-100 p-4 sm:p-8"
    >
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header & Verified Identity */}
        <header className="rounded-2xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 p-6 shadow-sm flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-12 h-12 rounded-xl border bg-[#D8E8DC] border-[#A8BDA6]/50 text-[#174E50] dark:bg-teal-950/60 dark:border-teal-700/50 dark:text-teal-300 flex items-center justify-center shrink-0">
              <GraduationCap className="w-6 h-6" />
            </div>
            <div>
              <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#64748B] dark:text-slate-400">
                <BrandMark className="w-4 h-4" />
                <span>{t('edutrackPortalBadge')}</span>
              </div>
              <h1 className="text-xl font-extrabold text-[#17213B] dark:text-white mt-0.5">
                {t('roleStudentTitle')}
              </h1>
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-[#64748B] dark:text-slate-300">
                <span className="font-semibold text-[#17213B] dark:text-white" data-testid="portal-user-name">
                  {displayName}
                </span>
                <span
                  className="font-mono text-[11px] uppercase px-2 py-0.5 rounded bg-[#D8E8DC]/70 border border-[#A8BDA6]/50 text-[#174E50] dark:bg-teal-950/60 dark:border-teal-700/50 dark:text-teal-300"
                  data-testid="portal-user-role"
                >
                  {translateRole(language, profile?.role || 'student')}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start sm:self-center">
            <NotificationCenter
              userId={currentUserId}
              disabled={isRevalidating}
              onNotificationClick={(item) => {
                const targetByCategory: Record<string, string> = {
                  exam_scheduled: 'student-exams-section',
                  assignment_new: 'student-assignments-section',
                  assignment_due_soon: 'student-assignments-section',
                  grade_posted: 'student-grades-section',
                  bonus_points: 'student-grades-section',
                  attendance_present: 'student-attendance-section',
                  attendance_late: 'student-attendance-section',
                  attendance_absent: 'student-attendance-section',
                  group_request: 'student-group-requests-section',
                  direct_message: 'student-communication-section',
                  announcement: 'student-communication-section',
                };
                const targetId = targetByCategory[item.category];
                if (targetId) {
                  document.querySelector(`[data-testid="${targetId}"]`)?.scrollIntoView({
                    behavior: 'smooth',
                    block: 'start',
                  });
                }
              }}
            />
            <DisplayControls variant="compact" />
            <ChangePasswordButton disabled={isRevalidating} />
            <button
              type="button"
              onClick={() => void loadStudentPortal()}
              disabled={loading}
              className="px-3.5 py-2 rounded-xl bg-[#F8F7F2] hover:bg-[#E6E8E2]/60 dark:bg-slate-800 dark:hover:bg-slate-700 border border-[#E6E8E2] dark:border-slate-700 text-[#26334A] dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 transition disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{t('refresh')}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="px-4 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 dark:bg-rose-500/15 dark:hover:bg-rose-500/25 dark:border-rose-500/40 dark:text-rose-200 font-semibold text-xs flex items-center gap-1.5 transition cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>{t('signOut')}</span>
            </button>
          </div>
        </header>

        {/* Session revalidation notice */}
        {isRevalidating && (
          <div
            data-testid="student-portal-revalidating-banner"
            role="status"
            className="rounded-xl bg-amber-50 border border-amber-200 text-amber-900 dark:bg-amber-500/15 dark:border-amber-400/35 dark:text-amber-200 px-4 py-3 text-xs flex items-center gap-2"
          >
            <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
            <span>{t('studentRevalidatingBanner')}</span>
          </div>
        )}

        {/* Read-only scope notice */}
        <div className="flex items-start gap-2.5 rounded-xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 p-3.5 text-xs text-[#64748B] dark:text-slate-300">
          <ShieldCheck className="w-4 h-4 text-[#174E50] dark:text-teal-300 shrink-0 mt-0.5" />
          <span>{t('studentScopeNotice')}</span>
        </div>

        {/* State 1: Loading */}
        {loading && (
          <div
            data-testid="student-portal-loading"
            className="rounded-2xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 p-10 text-center text-sm text-[#64748B] dark:text-slate-300 flex flex-col items-center gap-3"
          >
            <RefreshCw className="w-6 h-6 text-[#174E50] dark:text-teal-400 animate-spin" />
            <span>{t('loadingStudentRecords')}</span>
          </div>
        )}

        {/* State 2: Load / Network / Permission Error */}
        {!loading && error && (
          <div
            data-testid="student-portal-error"
            role="alert"
            className="rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-500/40 p-6 space-y-4"
          >
            <div className="flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-base font-bold text-rose-900 dark:text-white">
                  {t('unableLoadStudentPortalTitle')}
                </h2>
                <p className="text-xs text-rose-700 dark:text-rose-200 mt-1">{error}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void loadStudentPortal()}
              className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold inline-flex items-center gap-2 transition cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{t('retry')}</span>
            </button>
          </div>
        )}

        {/* State 3: Unlinked Student Account */}
        {!loading && !error && portalData && !portalData.linked && (
          <div
            data-testid="student-unlinked-state"
            className="rounded-2xl bg-white dark:bg-[#131E2B] border border-amber-200 dark:border-amber-500/35 p-8 text-center space-y-4"
          >
            <div className="w-12 h-12 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-400/35 text-amber-600 dark:text-amber-300 flex items-center justify-center mx-auto">
              <Link2Off className="w-6 h-6" />
            </div>
            <div className="space-y-1.5 max-w-md mx-auto">
              <h2 className="text-lg font-bold text-[#17213B] dark:text-white">
                {t('studentUnlinkedTitle')}
              </h2>
              <p className="text-xs text-[#64748B] dark:text-slate-300 leading-relaxed">
                {t('studentUnlinkedDesc')}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadStudentPortal()}
              className="px-4 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 dark:bg-amber-500/20 dark:hover:bg-amber-500/30 dark:border-amber-400/40 dark:text-amber-200 text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{t('retry')}</span>
            </button>
          </div>
        )}

        {/* State 4: Linked Student Content */}
        {!loading && !error && portalData?.linked && portalData.student && (
          <div className="space-y-6">
            {/* Student Card */}
            <section
              data-testid="student-card"
              aria-label={t('studentProfileCardAria')}
              className="rounded-2xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 p-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs shadow-xs"
            >
              <div className="edu-kpi-card edu-tab-enter edu-stagger-1 rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 p-4 space-y-1">
                <span className="text-[#64748B] dark:text-slate-400">{t('studentNameCardLabel')}</span>
                <p className="text-sm font-bold text-[#17213B] dark:text-white" data-testid="student-card-name">
                  {portalData.student.full_name}
                </p>
              </div>
              <div className="edu-kpi-card edu-tab-enter edu-stagger-2 rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 p-4 space-y-1">
                <span className="text-[#64748B] dark:text-slate-400">{t('studentCodeCardLabel')}</span>
                <p className="text-sm font-mono font-bold text-[#174E50] dark:text-teal-300" data-testid="student-card-code">
                  {portalData.student.student_code}
                </p>
              </div>
              <div className="edu-kpi-card edu-tab-enter edu-stagger-3 rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 p-4 space-y-1">
                <span className="text-[#64748B] dark:text-slate-400">{t('gradeLevelCardLabel')}</span>
                <p className="text-sm font-semibold text-[#17213B] dark:text-white" data-testid="student-card-grade">
                  {portalData.student.grade_level}
                </p>
              </div>
              <div className="edu-kpi-card edu-tab-enter edu-stagger-4 rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 p-4 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#64748B] dark:text-slate-400">{t('currentGroupCardLabel')}</span>
                  {(() => {
                    const groups =
                      portalData.student.groups && portalData.student.groups.length > 0
                        ? portalData.student.groups
                        : portalData.student.group
                          ? [portalData.student.group]
                          : [];
                    if (groups.length <= 1) return null;
                    return (
                      <span
                        data-testid="student-groups-count-badge"
                        className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#D8E8DC] dark:bg-teal-950 text-[#174E50] dark:text-teal-200"
                      >
                        {t('enrolledGroupsCountLabel', { count: groups.length })}
                      </span>
                    );
                  })()}
                </div>
                {(() => {
                  const groups =
                    portalData.student.groups && portalData.student.groups.length > 0
                      ? portalData.student.groups
                      : portalData.student.group
                        ? [portalData.student.group]
                        : [];
                  if (groups.length === 0) {
                    return (
                      <p
                        className="text-xs font-semibold text-amber-700 dark:text-amber-300 flex items-center gap-1.5"
                        data-testid="student-no-group-state"
                      >
                        <Users className="w-3.5 h-3.5" />
                        <span>{t('noGroupAssignedLabel')}</span>
                      </p>
                    );
                  }
                  if (groups.length === 1) {
                    return (
                      <div>
                        <p className="text-sm font-semibold text-[#17213B] dark:text-white" data-testid="student-card-group">
                          {groups[0].name}
                        </p>
                        {groups[0].subject && (
                          <p className="text-[11px] text-[#64748B] dark:text-slate-400">
                            {formatSubjectLabel(groups[0].subject, language)}
                          </p>
                        )}
                      </div>
                    );
                  }
                  return (
                    <div data-testid="student-card-group" className="flex flex-wrap gap-1.5 pt-0.5">
                      {groups.map((grp) => (
                        <span
                          key={grp.id}
                          data-testid={`student-enrolled-group-${grp.id}`}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 text-xs font-semibold text-[#17213B] dark:text-white"
                        >
                          <span>{grp.name}</span>
                          {grp.subject && (
                            <span className="text-[10px] text-[#174E50] dark:text-teal-300">
                              ({formatSubjectLabel(grp.subject, language)})
                            </span>
                          )}
                        </span>
                      ))}
                    </div>
                  );
                })()}
              </div>
            </section>

            {portalData.student.status === 'suspended' &&
              (portalData.student.status_reason_category || portalData.student.status_reason) && (
                <div
                  data-testid="student-suspension-reason-banner"
                  role="status"
                  className="rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-700/60 p-4 flex items-start gap-3 text-xs text-rose-900 dark:text-rose-100"
                >
                  <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-bold">{t('studentSuspendedNoticeTitle')}</p>
                    <p>
                      <span className="font-semibold">{t('suspensionReasonBadgePrefix')} </span>
                      {portalData.student.status_reason_category
                        ? formatStatusReasonCategoryLabel(portalData.student.status_reason_category, language)
                        : ''}
                      {portalData.student.status_reason_category && portalData.student.status_reason ? ' — ' : ''}
                      {portalData.student.status_reason || ''}
                    </p>
                  </div>
                </div>
              )}

            {/* Attendance & Grades Columns */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Recorded Attendance */}
              <section
                data-testid="student-attendance-section"
                aria-label={t('attendanceHistoryHeading')}
                className="rounded-2xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 p-6 space-y-4 shadow-xs"
              >
                <div className="flex items-center justify-between gap-2 border-b border-[#E6E8E2] dark:border-slate-800 pb-3">
                  <div className="flex items-center gap-2">
                    <CalendarCheck className="w-4 h-4 text-[#174E50] dark:text-teal-300" />
                    <h2 className="text-base font-bold text-[#17213B] dark:text-white">
                      {t('attendanceHistoryHeading')}
                    </h2>
                  </div>
                  <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-[#F8F7F2] dark:bg-slate-800 text-[#64748B] dark:text-slate-300 border border-[#E6E8E2] dark:border-slate-700">
                    {portalData.attendance.length}
                  </span>
                </div>

                <p className="text-[11px] text-[#7B8794] dark:text-slate-400">
                  {t('attendanceHistoryNote')}
                </p>

                {portalData.attendance.length === 0 ? (
                  <div
                    data-testid="student-empty-attendance"
                    className="rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 p-6 text-center text-xs text-[#7B8794] dark:text-slate-400"
                  >
                    {t('noAttendanceLoggedStudent')}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-start text-xs border-collapse">
                      <thead>
                        <tr className="border-b border-[#E6E8E2] dark:border-slate-800 text-[#7B8794] dark:text-slate-400 uppercase tracking-wider text-[11px]">
                          <th className="py-2 pe-3">{t('thDate')}</th>
                          <th className="py-2 pe-3">{t('colStatusTitle')}</th>
                          <th className="py-2">{t('thArrivalTime')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E6E8E2] dark:divide-slate-800">
                        {portalData.attendance.map((att) => {
                          const lateMinutes =
                            att.status === 'Late'
                              ? computeStudentLateMinutes(
                                  att.date,
                                  att.check_in_time,
                                  att.group_name,
                                  scheduleSessions
                                )
                              : null;
                          return (
                            <tr key={att.id} data-testid={`student-attendance-row-${att.id}`}>
                              <td className="py-2.5 pe-3 font-mono text-[#17213B] dark:text-white">
                                <div>{att.date}</div>
                                {att.group_name && (
                                  <span
                                    data-testid={`student-attendance-group-${att.id}`}
                                    className="inline-block mt-1 font-sans text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#D8E8DC]/60 dark:bg-teal-950/60 text-[#174E50] dark:text-teal-300 border border-[#174E50]/15 dark:border-teal-800/50"
                                  >
                                    {att.group_name}
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 pe-3">
                                <span
                                  className={`inline-block px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${
                                    ATTENDANCE_BADGE_STYLES[att.status] || ATTENDANCE_BADGE_STYLES.Absent
                                  }`}
                                >
                                  {translateAttendanceStatus(language, att.status)}
                                </span>
                              </td>
                              <td className="py-2.5 font-mono text-[#64748B] dark:text-slate-300">
                                <div>{att.check_in_time ? formatTime12Hour(att.check_in_time, language) : '—'}</div>
                                {lateMinutes !== null && (
                                  <div
                                    data-testid={`student-late-minutes-${att.id}`}
                                    className="font-sans text-[10px] font-semibold text-amber-700 dark:text-amber-300 mt-0.5"
                                  >
                                    {t('lateByMinutesBadge', { minutes: lateMinutes })}
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Saved Grades */}
              <section
                data-testid="student-grades-section"
                aria-label={t('gradesLedgerHeading')}
                className="rounded-2xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 p-6 space-y-4 shadow-xs"
              >
                <div className="flex items-center justify-between gap-2 border-b border-[#E6E8E2] dark:border-slate-800 pb-3">
                  <div className="flex items-center gap-2">
                    <Award className="w-4 h-4 text-[#174E50] dark:text-teal-300" />
                    <h2 className="text-base font-bold text-[#17213B] dark:text-white">
                      {t('gradesLedgerHeading')}
                    </h2>
                  </div>
                  <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-[#F8F7F2] dark:bg-slate-800 text-[#64748B] dark:text-slate-300 border border-[#E6E8E2] dark:border-slate-700">
                    {portalData.grades.length}
                  </span>
                </div>

                <p className="text-[11px] text-[#7B8794] dark:text-slate-400">
                  {t('gradesLedgerNote')}
                </p>

                {portalData.grades.length === 0 ? (
                  <div
                    data-testid="student-empty-grades"
                    className="rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 p-6 text-center text-xs text-[#7B8794] dark:text-slate-400"
                  >
                    {t('noGradesRecordedStudent')}
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {portalData.grades.map((gr) => (
                      <div
                        key={gr.id}
                        data-testid={`student-grade-row-${gr.id}`}
                        className="rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 p-3.5 text-xs flex items-center justify-between gap-3"
                      >
                        <div className="space-y-1">
                          <div className="font-semibold text-[#17213B] dark:text-white">
                            {gr.assessment_title}
                          </div>
                          <div className="text-[11px] text-[#7B8794] dark:text-slate-400 flex items-center gap-2">
                            <span className="uppercase font-medium text-[#26334A] dark:text-slate-300">
                              {translateGradeType(language, gr.grade_type)}
                            </span>
                            <span>•</span>
                            <span className="font-mono">{gr.assessment_date}</span>
                          </div>
                        </div>
                        <div
                          dir="ltr"
                          className="font-mono font-bold text-sm text-[#174E50] dark:text-teal-300 shrink-0 tabular-nums"
                        >
                          {gr.score} / {gr.max_score}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>

            {/* Group Assignments (Read-Only Phase 1) */}
            <section
              data-testid="student-assignments-section"
              aria-label={t('studentAssignmentsHeading')}
              className="rounded-2xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 p-6 space-y-4 shadow-xs"
            >
              <div className="flex items-center justify-between gap-2 border-b border-[#E6E8E2] dark:border-slate-800 pb-3">
                <div className="flex items-center gap-2">
                  <ClipboardList className="w-4 h-4 text-[#174E50] dark:text-teal-300" />
                  <h2 className="text-base font-bold text-[#17213B] dark:text-white">
                    {t('studentAssignmentsHeading')}
                  </h2>
                </div>
                <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-[#F8F7F2] dark:bg-slate-800 text-[#64748B] dark:text-slate-300 border border-[#E6E8E2] dark:border-slate-700">
                  {assignmentsList.length}
                </span>
              </div>

              {assignmentsLoading && (
                <div
                  data-testid="student-assignments-loading"
                  className="rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 p-6 text-center text-xs text-[#64748B] dark:text-slate-400 flex items-center justify-center gap-2"
                >
                  <RefreshCw className="w-4 h-4 animate-spin text-[#174E50] dark:text-teal-300" />
                  <span>{t('loadingAssignmentsNotice')}</span>
                </div>
              )}

              {!assignmentsLoading && assignmentsError && (
                <div
                  role="alert"
                  data-testid="student-assignments-error"
                  className="rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-700/50 p-4 text-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                >
                  <div className="flex items-start gap-2.5 text-rose-800 dark:text-rose-200">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
                    <div>
                      <p className="font-bold">
                        {savedRefreshPendingWarning
                          ? t('assignmentSubmissionSavedRefreshFailed')
                          : t('unableLoadAssignments')}
                      </p>
                      <p className="mt-0.5">{assignmentsError}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid="student-retry-assignments-btn"
                    onClick={() => void loadStudentAssignments()}
                    className="shrink-0 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold cursor-pointer"
                  >
                    {t('retryLoadAssignmentsBtn')}
                  </button>
                </div>
              )}

              {!assignmentsLoading && !assignmentsError && (
                <AssignmentDeadlineNotice assignments={assignmentsList.filter((item) => !item.submission && !item.is_past_due)} />
              )}

              {!assignmentsLoading && !assignmentsError && (
                <AssignmentDueCalendar
                  testIdPrefix="student"
                  assignments={assignmentsList.map((a) => {
                    const isPastDue = Boolean(a.is_past_due);
                    const hasSubmission = Boolean(a.submission);
                    return {
                      id: a.id,
                      title: a.title,
                      due_at: a.due_at,
                      statusLabel: isPastDue
                        ? t('assignmentStatusClosed')
                        : hasSubmission
                          ? t('assignmentStatusSubmitted')
                          : t('assignmentStatusNotSubmitted'),
                      statusStyle: isPastDue
                        ? 'bg-rose-50 border-rose-200 text-rose-800 dark:bg-rose-950/50 dark:border-rose-700/50 dark:text-rose-200'
                        : hasSubmission
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950/50 dark:border-emerald-700/50 dark:text-emerald-200'
                          : 'bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-950/50 dark:border-amber-700/50 dark:text-amber-200',
                    };
                  })}
                />
              )}

              {!assignmentsLoading && !assignmentsError && assignmentsList.length === 0 && (
                <div
                  data-testid="student-empty-assignments"
                  className="rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 p-6 text-center text-xs text-[#7B8794] dark:text-slate-400"
                >
                  {t('noStudentAssignments')}
                </div>
              )}

              {!assignmentsLoading && !assignmentsError && assignmentsList.length > 0 && (
                <div className="space-y-4">
                  {assignmentsList.map((a) => {
                    const isPastDue = Boolean(a.is_past_due);
                    const hasSubmission = Boolean(a.submission);
                    const isMcqAssignment = Boolean(a.mcq_questions && a.mcq_questions.length > 0);
                    const mcqQuestions = a.mcq_questions ?? [];
                    const mcqSelections = mcqSelectionsByAssignment[a.id] ?? {};
                    const mcqAnsweredCount = mcqQuestions.filter(
                      (q) =>
                        typeof mcqSelections[q.id] === 'number' &&
                        mcqSelections[q.id] >= 0 &&
                        mcqSelections[q.id] < q.options.length
                    ).length;
                    const mcqTotalPoints = mcqQuestions.reduce((acc, q) => acc + q.points, 0);
                    const draftValue = draftAnswers[a.id] ?? a.submission?.answer_text ?? '';
                    const isSavingThis = submittingAssignmentId === a.id;
                    const itemError = submissionErrorById[a.id];

                    return (
                      <article
                        key={a.id}
                        data-testid={`student-assignment-card-${a.id}`}
                        className="rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 p-4 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-sm font-bold text-[#17213B] dark:text-white">{a.title}</h3>
                              {isMcqAssignment && (
                                <span
                                  data-testid={`student-assignment-mcq-badge-${a.id}`}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-teal-50 dark:bg-teal-950/60 border border-teal-200 dark:border-teal-700/60 text-[10px] font-bold text-[#174E50] dark:text-teal-300"
                                >
                                  {t('assignmentMcqBadge')} ·{' '}
                                  {t('assignmentMcqQuestionsCount', {
                                    count: mcqQuestions.length,
                                    points: mcqTotalPoints,
                                  })}
                                </span>
                              )}
                            </div>
                            {a.group_name && (
                              <p
                                data-testid={`student-assignment-group-${a.id}`}
                                className="text-[11px] font-semibold text-[#174E50] dark:text-teal-300"
                              >
                                {a.group_name}
                              </p>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              data-testid={`student-assignment-status-${a.id}`}
                              className={`inline-flex items-center px-2.5 py-0.5 rounded-full border text-[11px] font-bold ${
                                isPastDue
                                  ? 'bg-rose-50 border-rose-200 text-rose-800 dark:bg-rose-950/50 dark:border-rose-700/50 dark:text-rose-200'
                                  : hasSubmission
                                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950/50 dark:border-emerald-700/50 dark:text-emerald-200'
                                    : 'bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-950/50 dark:border-amber-700/50 dark:text-amber-200'
                              }`}
                            >
                              {isPastDue
                                ? t('assignmentStatusClosed')
                                : hasSubmission
                                  ? t('assignmentStatusSubmitted')
                                  : t('assignmentStatusNotSubmitted')}
                            </span>
                            <span
                              dir="ltr"
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white dark:bg-slate-800 border border-[#E6E8E2] dark:border-slate-700 text-[11px] font-mono font-semibold text-[#174E50] dark:text-teal-300"
                            >
                              <Clock className="w-3 h-3" />
                              {formatCairoDateTime(a.due_at, language)}
                            </span>
                          </div>
                        </div>

                        <p className="text-xs text-[#26334A] dark:text-slate-300 leading-relaxed whitespace-pre-wrap">
                          {a.instructions}
                        </p>

                        {a.attachment && (
                          <div className="space-y-1.5">
                            <div className="rounded-lg bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <FileText className="w-4 h-4 text-[#174E50] dark:text-teal-300 shrink-0" />
                                <span
                                  data-testid={`student-attachment-name-${a.id}`}
                                  className="text-xs font-semibold text-[#17213B] dark:text-white truncate"
                                >
                                  {a.attachment.file_name}
                                </span>
                                <span
                                  dir="ltr"
                                  className="text-[11px] font-mono text-[#64748B] dark:text-slate-400 shrink-0"
                                >
                                  ({formatAttachmentSize(a.attachment.size_bytes)})
                                </span>
                              </div>
                              <button
                                type="button"
                                data-testid={`student-open-attachment-${a.id}`}
                                disabled={openingAttachmentId === a.attachment.id}
                                onClick={() => void handleOpenStudentAttachment(a)}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#174E50] hover:bg-[#123E40] dark:bg-teal-600 dark:hover:bg-teal-700 text-white text-[11px] font-bold disabled:opacity-50 transition cursor-pointer"
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>
                                  {openingAttachmentId === a.attachment.id
                                    ? t('openingAttachmentBtn')
                                    : t('openAttachmentBtn')}
                                </span>
                              </button>
                            </div>
                            {attachmentErrorById[a.attachment.id] && (
                              <p
                                role="alert"
                                data-testid={`student-attachment-error-${a.id}`}
                                className="text-[11px] font-medium text-rose-700 dark:text-rose-300"
                              >
                                {attachmentErrorById[a.attachment.id]}
                              </p>
                            )}
                          </div>
                        )}

                        {isPastDue && (
                          <div className="text-[11px] font-semibold text-[#64748B] dark:text-slate-300">
                            {hasSubmission ? t('assignmentSavedAnswerExists') : t('assignmentNoSavedAnswer')}
                          </div>
                        )}

                        {a.submission && (
                          <div
                            data-testid={`student-saved-submission-${a.id}`}
                            className="rounded-lg bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 p-3 text-xs space-y-2"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B] dark:text-slate-400">
                              <span className="font-bold text-[#174E50] dark:text-teal-300">
                                {t('assignmentSavedAnswerLabel')}
                              </span>
                              <span dir="ltr" className="font-mono">
                                {t('assignmentLastSubmittedLabel')}: {formatCairoDateTime(a.submission.updated_at, language)}
                              </span>
                            </div>
                            {a.submission.answer_text && (
                              <p className="text-[#17213B] dark:text-slate-100 whitespace-pre-wrap leading-relaxed">
                                {a.submission.answer_text}
                              </p>
                            )}
                            {a.submission.attachment && (
                              <div className="space-y-1">
                                <div className="rounded-lg bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-700 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <FileText className="w-4 h-4 text-[#174E50] dark:text-teal-300 shrink-0" />
                                    <span
                                      data-testid={`student-saved-submission-attachment-name-${a.id}`}
                                      className="text-xs font-semibold text-[#17213B] dark:text-white truncate"
                                    >
                                      {a.submission.attachment.file_name}
                                    </span>
                                    <span
                                      dir="ltr"
                                      className="text-[11px] font-mono text-[#64748B] dark:text-slate-400 shrink-0"
                                    >
                                      ({formatAttachmentSize(a.submission.attachment.size_bytes)})
                                    </span>
                                  </div>
                                  <button
                                    type="button"
                                    data-testid={`student-open-submission-attachment-${a.id}`}
                                    disabled={openingAttachmentId === a.submission.attachment.id}
                                    onClick={() => void handleOpenSubmissionAttachment(a.submission!.attachment!.id)}
                                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#174E50] hover:bg-[#123E40] dark:bg-teal-600 dark:hover:bg-teal-700 text-white text-[11px] font-bold disabled:opacity-50 transition cursor-pointer"
                                  >
                                    <ExternalLink className="w-3 h-3" />
                                    <span>
                                      {openingAttachmentId === a.submission.attachment.id
                                        ? t('openingAttachmentBtn')
                                        : t('openAttachmentBtn')}
                                    </span>
                                  </button>
                                </div>
                                {attachmentErrorById[a.submission.attachment.id] && (
                                  <p
                                    role="alert"
                                    className="text-[11px] font-medium text-rose-700 dark:text-rose-300"
                                  >
                                    {attachmentErrorById[a.submission.attachment.id]}
                                  </p>
                                )}
                              </div>
                            )}
                          </div>
                        )}

                        {a.grade && (
                          <div
                            data-testid={`student-assignment-grade-${a.id}`}
                            className="rounded-lg bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/50 px-3 py-2 text-xs flex items-center justify-between gap-2"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-bold text-emerald-900 dark:text-emerald-200">
                                {t('assignmentGradeResultLabel')}
                              </span>
                              {a.submission?.is_auto_graded && (
                                <span
                                  data-testid={`student-assignment-auto-graded-${a.id}`}
                                  className="px-2 py-0.5 rounded-full bg-teal-100 dark:bg-teal-900/60 border border-teal-300 dark:border-teal-700 text-[10px] font-bold text-[#174E50] dark:text-teal-200"
                                >
                                  {t('studentMcqAutoGradedBadge')}
                                </span>
                              )}
                            </div>
                            <span
                              dir="ltr"
                              className="font-mono font-extrabold text-sm text-[#174E50] dark:text-teal-300 tabular-nums"
                            >
                              {a.grade.score} / {a.grade.max_score}
                            </span>
                          </div>
                        )}

                        {isMcqAssignment ? (
                          hasSubmission ? (
                            <div
                              data-testid={`student-mcq-review-${a.id}`}
                              className="space-y-2.5 pt-2 border-t border-[#E6E8E2] dark:border-slate-800"
                            >
                              {mcqQuestions.map((q, qIdx) => {
                                const selectedIdx = a.submission?.mcq_answers?.[q.id];
                                const hasCorrectKey = typeof q.correct_option === 'number';
                                const isQuestionCorrect =
                                  hasCorrectKey &&
                                  typeof selectedIdx === 'number' &&
                                  selectedIdx === q.correct_option;
                                return (
                                  <div
                                    key={`${a.id}-review-${q.id}`}
                                    data-testid={`student-mcq-review-q-${a.id}-${q.id}`}
                                    className="rounded-xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 p-3 space-y-2"
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <p className="text-xs font-bold text-[#17213B] dark:text-white">
                                        {qIdx + 1}. {q.prompt}
                                      </p>
                                      {hasCorrectKey && (
                                        <span
                                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                            isQuestionCorrect
                                              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-200 dark:border-emerald-700/50'
                                              : 'bg-rose-50 text-rose-800 border border-rose-200 dark:bg-rose-950/50 dark:text-rose-200 dark:border-rose-700/50'
                                          }`}
                                        >
                                          {isQuestionCorrect ? (
                                            <CheckCircle2 className="w-3 h-3" />
                                          ) : (
                                            <XCircle className="w-3 h-3" />
                                          )}
                                          {isQuestionCorrect ? t('studentMcqCorrectTag') : t('studentMcqWrongTag')} · {q.points}
                                        </span>
                                      )}
                                    </div>
                                    <div className="space-y-1.5">
                                      {q.options.map((optText, optIdx) => {
                                        const isChosen = selectedIdx === optIdx;
                                        const isRightOption = q.correct_option === optIdx;
                                        const optionClass = isRightOption
                                          ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-700 text-emerald-900 dark:text-emerald-100'
                                          : isChosen
                                            ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-700 text-rose-900 dark:text-rose-100'
                                            : 'bg-[#F8F7F2] dark:bg-[#0D1520] border-[#E6E8E2] dark:border-slate-800 text-[#64748B] dark:text-slate-400';
                                        return (
                                          <div
                                            key={`${q.id}-rev-opt-${optIdx}`}
                                            className={`px-3 py-1.5 rounded-lg border text-xs flex items-center justify-between gap-2 ${optionClass}`}
                                          >
                                            <span>
                                              <strong dir="ltr" className="font-mono me-1.5">
                                                {String.fromCharCode(65 + optIdx)}.
                                              </strong>
                                              {optText}
                                            </span>
                                            <div className="flex items-center gap-1.5 shrink-0 text-[10px] font-bold">
                                              {isChosen && <span>{t('studentMcqYourAnswerLabel')}</span>}
                                              {isRightOption && (
                                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                              )}
                                              {isChosen && !isRightOption && (
                                                <XCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
                                              )}
                                            </div>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          ) : !isPastDue ? (
                            <form
                              data-testid={`student-mcq-quiz-${a.id}`}
                              onSubmit={(e) => {
                                e.preventDefault();
                                void handleSubmitMcqAssignment(a);
                              }}
                              className="space-y-3 pt-2 border-t border-[#E6E8E2] dark:border-slate-800"
                              noValidate
                            >
                              <div className="flex items-center justify-between text-[11px] font-semibold text-[#64748B] dark:text-slate-400">
                                <span>{t('mcqBuilderHeading')}</span>
                                <span dir="ltr" className="font-mono text-[#174E50] dark:text-teal-300">
                                  {t('studentMcqAnsweredProgress', {
                                    answered: mcqAnsweredCount,
                                    total: mcqQuestions.length,
                                  })}
                                </span>
                              </div>
                              <div className="space-y-3">
                                {mcqQuestions.map((q, qIdx) => {
                                  const chosenIdx = mcqSelections[q.id];
                                  return (
                                    <fieldset
                                      key={`${a.id}-q-${q.id}`}
                                      className="rounded-xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 p-3 space-y-2"
                                    >
                                      <legend className="text-xs font-bold text-[#17213B] dark:text-white px-1">
                                        {qIdx + 1}. {q.prompt}{' '}
                                        <span dir="ltr" className="font-mono text-[10px] text-[#174E50] dark:text-teal-300">
                                          ({q.points} pts)
                                        </span>
                                      </legend>
                                      <div className="space-y-1.5">
                                        {q.options.map((optText, optIdx) => {
                                          const checked = chosenIdx === optIdx;
                                          return (
                                            <label
                                              key={`${q.id}-opt-${optIdx}`}
                                              data-testid={`student-mcq-option-label-${a.id}-${q.id}-${optIdx}`}
                                              className={`flex items-center gap-2.5 px-3 py-2 rounded-lg border text-xs cursor-pointer transition ${
                                                checked
                                                  ? 'bg-teal-50/80 dark:bg-teal-950/40 border-[#174E50] dark:border-teal-400 text-[#17213B] dark:text-white font-semibold'
                                                  : 'bg-[#F8F7F2] dark:bg-[#0D1520] border-[#E6E8E2] dark:border-slate-700 text-[#26334A] dark:text-slate-200 hover:border-[#174E50]/40'
                                              }`}
                                            >
                                              <input
                                                type="radio"
                                                name={`student-mcq-${a.id}-${q.id}`}
                                                data-testid={`student-mcq-option-${a.id}-${q.id}-${optIdx}`}
                                                checked={checked}
                                                disabled={isSavingThis}
                                                onChange={() => {
                                                  captureSeenAssignmentVersion(a);
                                                  setMcqSelectionsByAssignment((prev) => ({
                                                    ...prev,
                                                    [a.id]: {
                                                      ...(prev[a.id] ?? {}),
                                                      [q.id]: optIdx,
                                                    },
                                                  }));
                                                }}
                                                className="text-[#174E50] focus:ring-[#174E50] cursor-pointer"
                                              />
                                              <span dir="ltr" className="font-mono font-bold text-[#174E50] dark:text-teal-300">
                                                {String.fromCharCode(65 + optIdx)}.
                                              </span>
                                              <span>{optText}</span>
                                            </label>
                                          );
                                        })}
                                      </div>
                                    </fieldset>
                                  );
                                })}
                              </div>
                              {conflictAssignmentById[a.id] && (
                                <div
                                  role="alert"
                                  data-testid={`student-assignment-conflict-${a.id}`}
                                  className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-700/50 text-amber-900 dark:text-amber-200 text-[11px] space-y-1.5"
                                >
                                  <div className="font-bold flex items-start gap-2">
                                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                    <span>{t('studentAssignmentVersionConflictErr')}</span>
                                  </div>
                                </div>
                              )}
                              {itemError && (
                                <div
                                  role="alert"
                                  data-testid={`student-submission-error-${a.id}`}
                                  className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-700/50 text-rose-700 dark:text-rose-200 text-[11px] flex items-center gap-2"
                                >
                                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                                  <span>{itemError}</span>
                                </div>
                              )}
                              <div className="flex justify-end">
                                <button
                                  type="submit"
                                  data-testid={`submit-student-mcq-btn-${a.id}`}
                                  disabled={isSavingThis}
                                  className="px-4 py-2 rounded-xl bg-[#174E50] hover:bg-[#123E40] dark:bg-teal-600 dark:hover:bg-teal-700 text-white text-xs font-bold disabled:opacity-50 cursor-pointer transition"
                                >
                                  {isSavingThis ? t('submittingAnswerBtn') : t('studentMcqSubmitBtn')}
                                </button>
                              </div>
                            </form>
                          ) : null
                        ) : !isPastDue && (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              void handleSubmitAssignment(a);
                            }}
                            className="space-y-2 pt-1 border-t border-[#E6E8E2] dark:border-slate-800"
                            noValidate
                          >
                            <label
                              htmlFor={`student-answer-input-${a.id}`}
                              className="block text-[11px] font-bold text-[#17213B] dark:text-slate-200"
                            >
                              {t('assignmentAnswerLabel')}
                            </label>
                            <textarea
                              id={`student-answer-input-${a.id}`}
                              data-testid={`student-answer-input-${a.id}`}
                              rows={3}
                              value={draftValue}
                              onChange={(e) => {
                                captureSeenAssignmentVersion(a);
                                setDraftAnswers((prev) => ({ ...prev, [a.id]: e.target.value }));
                              }}
                              disabled={isSavingThis}
                              placeholder={t('assignmentAnswerPlaceholder')}
                              className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 text-xs text-[#17213B] dark:text-white focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400"
                            />
                            <div className="space-y-1.5">
                              <label
                                htmlFor={`student-submission-pdf-input-${a.id}`}
                                className="block text-[11px] font-bold text-[#17213B] dark:text-slate-200"
                              >
                                {t('submissionPdfLabel')}
                              </label>
                              <input
                                ref={(el) => {
                                  submissionPdfInputRefs.current[a.id] = el;
                                }}
                                id={`student-submission-pdf-input-${a.id}`}
                                data-testid={`student-submission-pdf-input-${a.id}`}
                                type="file"
                                accept="application/pdf,.pdf"
                                disabled={isSavingThis}
                                onChange={(e) => handleSelectSubmissionPdf(a, e)}
                                className="sr-only"
                              />
                              {!draftPdfByAssignment[a.id] ? (
                                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white dark:bg-[#131E2B] border border-dashed border-[#CBD5E1] dark:border-slate-700 px-3 py-2">
                                  <span className="text-[11px] text-[#64748B] dark:text-slate-400">
                                    {t('submissionPdfHint')}
                                  </span>
                                  <label
                                    htmlFor={`student-submission-pdf-input-${a.id}`}
                                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-[#F8F7F2] dark:bg-slate-800 hover:bg-[#D8E8DC]/40 dark:hover:bg-slate-700 text-[11px] font-bold text-[#174E50] dark:text-teal-300 cursor-pointer"
                                  >
                                    <FileText className="w-3.5 h-3.5" />
                                    <span>
                                      {a.submission?.attachment
                                        ? t('submissionPdfReplaceBtn')
                                        : t('submissionPdfChooseBtn')}
                                    </span>
                                  </label>
                                </div>
                              ) : (
                                <div
                                  data-testid={`student-selected-submission-pdf-${a.id}`}
                                  className="flex items-center justify-between gap-2 rounded-xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 px-3 py-2"
                                >
                                  <div className="flex items-center gap-2 min-w-0">
                                    <FileText className="w-4 h-4 text-[#174E50] dark:text-teal-300 shrink-0" />
                                    <span className="text-xs font-semibold text-[#17213B] dark:text-white truncate">
                                      {draftPdfByAssignment[a.id]!.name}
                                    </span>
                                    <span
                                      dir="ltr"
                                      className="text-[11px] font-mono text-[#64748B] dark:text-slate-400 shrink-0"
                                    >
                                      ({formatAttachmentSize(draftPdfByAssignment[a.id]!.size)})
                                    </span>
                                  </div>
                                  <button
                                    type="button"
                                    data-testid={`remove-student-submission-pdf-${a.id}`}
                                    disabled={isSavingThis}
                                    onClick={() => handleRemoveDraftSubmissionPdf(a.id)}
                                    className="text-[11px] font-bold text-rose-700 dark:text-rose-300 hover:underline cursor-pointer shrink-0"
                                  >
                                    {t('assignmentPdfRemoveBtn')}
                                  </button>
                                </div>
                              )}
                            </div>
                            {conflictAssignmentById[a.id] && (
                              <div
                                role="alert"
                                data-testid={`student-assignment-conflict-${a.id}`}
                                className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-700/50 text-amber-900 dark:text-amber-200 text-[11px] space-y-1.5"
                              >
                                <div className="font-bold flex items-start gap-2">
                                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                  <span>{t('studentAssignmentVersionConflictErr')}</span>
                                </div>
                                <div className="font-semibold">{t('studentAssignmentLatestBannerLabel')}</div>
                                <div className="whitespace-pre-wrap text-amber-800 dark:text-amber-300">
                                  {conflictAssignmentById[a.id].instructions}
                                </div>
                                <div dir="ltr" className="font-mono">
                                  {formatCairoDateTime(conflictAssignmentById[a.id].due_at, language)}
                                </div>
                              </div>
                            )}
                            {itemError && (
                              <div
                                role="alert"
                                data-testid={`student-submission-error-${a.id}`}
                                className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-700/50 text-rose-700 dark:text-rose-200 text-[11px] flex items-center gap-2"
                              >
                                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                                <span>{itemError}</span>
                              </div>
                            )}
                            <div className="flex justify-end">
                              <button
                                type="submit"
                                data-testid={`student-submit-assignment-btn-${a.id}`}
                                disabled={isSavingThis}
                                className="px-4 py-2 rounded-xl bg-[#174E50] hover:bg-[#123E40] dark:bg-teal-600 dark:hover:bg-teal-700 text-white text-xs font-bold disabled:opacity-50 cursor-pointer transition"
                              >
                                {isSavingThis
                                  ? t('submittingAnswerBtn')
                                  : hasSubmission
                                    ? t('updateAnswerBtn')
                                    : t('submitAnswerBtn')}
                              </button>
                            </div>
                          </form>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            {enrolledGroups.length > 0 && portalData.student.status === 'active' && (
              <WeeklyScheduleView
                sessions={scheduleSessions}
                loading={scheduleLoading}
                error={scheduleError}
                onRetry={() => void loadStudentSchedule()}
                testIdPrefix="student-schedule"
              />
            )}

            {enrolledGroups.length > 0 && portalData.student.status === 'active' && (
              <div data-testid="student-exams-section">
                <StudentExamsAndMaterialsPanel
                  groupId={activeChatGroup?.id || enrolledGroups[0].id}
                  disabled={isRevalidating}
                  onExamSubmitted={() => {
                    void refreshStudentPortalSilently();
                    setGamificationRefreshKey((prev) => prev + 1);
                  }}
                />
              </div>
            )}

            <StudentGamificationPanel
              mode="student"
              refreshKey={gamificationRefreshKey}
            />

            {activeChatGroup && portalData.student.status === 'active' && (
              <div className="space-y-2">
                {enrolledGroups.length > 1 && (
                  <div
                    data-testid="student-chat-group-switcher"
                    className="flex flex-wrap items-center gap-2"
                    role="tablist"
                    aria-label={t('groupChatHeading')}
                  >
                    {enrolledGroups.map((g) => {
                      const isSelected = activeChatGroup.id === g.id;
                      return (
                        <button
                          key={g.id}
                          type="button"
                          role="tab"
                          aria-selected={isSelected}
                          data-testid={`student-chat-group-tab-${g.id}`}
                          onClick={() => setSelectedChatGroupId(g.id)}
                          className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer ${
                            isSelected
                              ? 'bg-[#174E50] text-white border-[#174E50] dark:bg-teal-600 dark:border-teal-600'
                              : 'bg-white dark:bg-[#131E2B] text-[#17213B] dark:text-slate-200 border-[#E6E8E2] dark:border-slate-700 hover:border-[#174E50]/40'
                          }`}
                        >
                          {g.name}
                        </button>
                      );
                    })}
                  </div>
                )}
                <div key={activeChatGroup.id} className="edu-view-enter">
                  <GroupDiscussionChat
                    groupId={activeChatGroup.id}
                    groupName={activeChatGroup.name}
                    userId={currentUserId}
                    disabled={isRevalidating}
                    testIdPrefix="student-group-chat"
                  />
                </div>
              </div>
            )}

            {portalData.student.status === 'active' && enrolledGroups.length > 0 && (
              <StudentGroupRequestsPanel
                enrolledGroups={enrolledGroups}
                onSubmitted={() => void refreshStudentPortalSilently()}
              />
            )}

            {portalData.student.status === 'active' && (
              <div data-testid="student-communication-section">
                <CommunicationCenterPanel
                  role="student"
                  userId={currentUserId}
                  disabled={isRevalidating}
                />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default StudentPortal;
