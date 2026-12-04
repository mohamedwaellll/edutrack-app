import React, { useEffect, useState } from 'react';
import { AlertCircle, ArrowRight, CalendarClock, GitCompare, Send } from 'lucide-react';
import { usePreferences } from '../contexts/preferencesState';
import { formatSubjectLabel, getNumericGradeLevel, normalizeAcademicSubject } from '../constants/academicCatalog';
import { formatScheduleText12Hour } from '../services/portalPayloadValidation';
import {
  groupRequestsService,
  type GroupRequestStatus,
  type GroupRequestType,
  type StudentGroupRequestRecord,
  type TransferGroupOption,
} from '../services/groupRequestsService';
import type { StudentGroupSummary } from '../services/studentPortalService';

interface StudentGroupRequestsPanelProps {
  enrolledGroups: StudentGroupSummary[];
  onSubmitted?: () => void | Promise<void>;
}

const STATUS_BADGE_CLASSES: Record<GroupRequestStatus, string> = {
  pending: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-900',
  approved: 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-900',
  rejected: 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-900',
};

function getDefaultTomorrowIso(): string {
  const date = new Date(Date.now() + 86_400_000);
  return date.toISOString().slice(0, 10);
}

export const StudentGroupRequestsPanel: React.FC<StudentGroupRequestsPanelProps> = ({
  enrolledGroups,
  onSubmitted,
}) => {
  const { language, t } = usePreferences();

  const [availableGroups, setAvailableGroups] = useState<TransferGroupOption[]>([]);
  const [requests, setRequests] = useState<StudentGroupRequestRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [requestType, setRequestType] = useState<GroupRequestType>('permanent_transfer');
  const [fromGroupId, setFromGroupId] = useState<string>(() => enrolledGroups[0]?.id ?? '');
  const [toGroupId, setToGroupId] = useState<string>('');
  const [sessionDate, setSessionDate] = useState<string>(() => getDefaultTomorrowIso());
  const [reason, setReason] = useState<string>('');

  const enrolledSignature = enrolledGroups.map((g) => g.id).join(',');

  useEffect(() => {
    let active = true;
    const enrolledIds = enrolledSignature ? enrolledSignature.split(',') : [];

    Promise.all([
      groupRequestsService.getStudentAvailableTransferGroups(),
      groupRequestsService.getMyStudentGroupRequests(),
    ])
      .then(([availRes, reqRes]) => {
        if (!active) return;
        setLoading(false);
        const groupsList = !availRes.error && availRes.data ? availRes.data : [];
        setAvailableGroups(groupsList);

        if (!reqRes.error && reqRes.data) {
          setRequests(reqRes.data);
        }

        const firstEligible = groupsList.find((g) => !g.is_enrolled) ?? null;
        setToGroupId((prev) => {
          if (prev && groupsList.some((g) => g.id === prev && !g.is_enrolled)) {
            return prev;
          }
          return firstEligible?.id ?? '';
        });

        setFromGroupId((prev) => {
          if (prev && enrolledIds.includes(prev)) {
            return prev;
          }
          return enrolledIds[0] ?? '';
        });
      })
      .catch(() => {
        if (!active) return;
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [enrolledSignature]);

  const selectedFromGroup =
    enrolledGroups.find((g) => g.id === fromGroupId) ?? enrolledGroups[0] ?? null;
  const availableFromMeta = availableGroups.find((g) => g.id === selectedFromGroup?.id) ?? null;
  const fromSubjectRaw = selectedFromGroup?.subject ?? availableFromMeta?.subject ?? null;
  const fromSubjectKey = normalizeAcademicSubject(fromSubjectRaw);
  const fromGradeKnown = Boolean(availableFromMeta?.grade_level);
  const fromGradeNum = getNumericGradeLevel(availableFromMeta?.grade_level ?? null);

  const targetOptions = availableGroups.filter((g) => {
    if (g.is_enrolled) return false;
    if (!fromSubjectKey) return false;
    if (normalizeAcademicSubject(g.subject) !== fromSubjectKey) return false;
    const candidateGrade = getNumericGradeLevel(g.grade_level);
    if (fromGradeKnown && (fromGradeNum === null || candidateGrade === null || candidateGrade !== fromGradeNum)) {
      return false;
    }
    if (fromGradeNum !== null && (candidateGrade === null || candidateGrade !== fromGradeNum)) {
      return false;
    }
    return true;
  });

  const effectiveToGroupId = targetOptions.some((g) => g.id === toGroupId)
    ? toGroupId
    : (targetOptions[0]?.id ?? '');
  const selectedTargetGroup = targetOptions.find((g) => g.id === effectiveToGroupId) ?? null;

  const pendingRequests = requests.filter((r) => r.status === 'pending');
  const pendingCount = pendingRequests.length;
  const activeFromId = selectedFromGroup?.id || fromGroupId || '';
  const hasReachedPendingCap = pendingCount >= 2;
  const hasPendingTransferForSource =
    requestType === 'permanent_transfer' &&
    Boolean(activeFromId) &&
    pendingRequests.some(
      (r) => r.request_type === 'permanent_transfer' && r.from_group_id === activeFromId
    );
  const activeCapReason = hasReachedPendingCap
    ? t('groupRequestErrMaxPendingReached')
    : hasPendingTransferForSource
      ? t('groupRequestErrPendingTransferSource')
      : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    if (activeCapReason) {
      setError(activeCapReason);
      return;
    }

    if (!effectiveToGroupId) {
      setError(
        fromSubjectRaw
          ? t('studentGroupRequestNoSameSubjectGroups', {
              subject: formatSubjectLabel(fromSubjectRaw, language),
            })
          : t('studentGroupRequestNoEligibleGroups')
      );
      return;
    }

    setSubmitting(true);
    const res = await groupRequestsService.submitStudentGroupRequest({
      requestType,
      fromGroupId: selectedFromGroup?.id || fromGroupId || null,
      toGroupId: effectiveToGroupId,
      reason,
      sessionDate: requestType === 'temporary_makeup' ? sessionDate : null,
    });
    setSubmitting(false);

    if (res.error || !res.data) {
      const rawMsg = res.error || 'Failed to submit request.';
      const mappedError = rawMsg.includes('MAX_PENDING_REQUESTS_REACHED')
        ? t('groupRequestErrMaxPendingReached')
        : rawMsg.includes('PENDING_TRANSFER_ALREADY_EXISTS')
          ? t('groupRequestErrPendingTransferSource')
          : rawMsg.includes('SUBJECT_MISMATCH')
            ? t('groupRequestErrSubjectMismatch')
            : rawMsg.includes('GRADE_LEVEL_MISMATCH')
              ? t('groupRequestErrGradeMismatch')
              : rawMsg;
      setError(mappedError);
      return;
    }

    setReason('');
    setSuccessMsg(t('studentGroupRequestSubmittedToast'));

    const updatedList = await groupRequestsService.getMyStudentGroupRequests();
    if (!updatedList.error && updatedList.data) {
      setRequests(updatedList.data);
    }
    await onSubmitted?.();
  };

  const getStatusLabel = (status: GroupRequestStatus) => {
    if (status === 'pending') return t('groupRequestFilterPending');
    if (status === 'approved') return t('groupRequestFilterApproved');
    return t('groupRequestFilterRejected');
  };

  return (
    <section
      data-testid="student-group-requests-section"
      className="bg-white dark:bg-[#131E2B] rounded-2xl border border-[#E6E8E2] dark:border-slate-800 p-6 shadow-sm space-y-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-[#17213B] dark:text-white flex items-center gap-2">
            <GitCompare className="w-5 h-5 text-[#174E50] dark:text-teal-400" />
            <span>{t('studentGroupRequestPanelTitle')}</span>
          </h3>
          <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1">
            {t('studentGroupRequestPanelSubtitle')}
          </p>
        </div>
        <span
          data-testid="student-pending-quota-badge"
          className={`inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-bold border ${
            hasReachedPendingCap
              ? 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800'
              : 'bg-[#F8F7F2] text-[#174E50] border-[#D8E8DC] dark:bg-slate-800 dark:text-teal-300 dark:border-slate-700'
          }`}
        >
          {t('studentPendingRequestsQuotaBadge', { count: pendingCount })}
        </span>
      </div>

      {loading ? (
        <p className="text-xs text-[#64748B] dark:text-slate-400">{t('loadingPlaceholder')}</p>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <form
            onSubmit={handleSubmit}
            data-testid="student-group-request-form"
            className="space-y-4 rounded-xl border border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/60 dark:bg-[#0D1520] p-4"
          >
            {activeCapReason && (
              <div
                data-testid="student-request-cap-banner"
                role="status"
                className="rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                <span>{activeCapReason}</span>
              </div>
            )}
            {error && (
              <div className="rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                {error}
              </div>
            )}
            {successMsg && (
              <div
                data-testid="student-group-request-success"
                className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300"
              >
                {successMsg}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-[#475569] dark:text-slate-300 mb-1">
                  {t('studentGroupRequestTypeLabel')}
                </label>
                <select
                  data-testid="group-request-type-select"
                  value={requestType}
                  onChange={(e) => setRequestType(e.target.value as GroupRequestType)}
                  className="w-full rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B] px-3 py-2 text-xs text-[#17213B] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#174E50]"
                >
                  <option value="permanent_transfer">{t('groupRequestTypeTransfer')}</option>
                  <option value="temporary_makeup">{t('groupRequestTypeMakeup')}</option>
                </select>
              </div>

              {enrolledGroups.length > 0 && (
                <div>
                  <label className="block text-[11px] font-bold text-[#475569] dark:text-slate-300 mb-1">
                    {t('studentGroupRequestFromLabel')}
                  </label>
                  <select
                    data-testid="group-request-from-select"
                    value={fromGroupId}
                    onChange={(e) => {
                      setFromGroupId(e.target.value);
                      setError(null);
                    }}
                    className="w-full rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B] px-3 py-2 text-xs text-[#17213B] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#174E50]"
                  >
                    {enrolledGroups.map((g) => {
                      const subj = g.subject ? ` — ${formatSubjectLabel(g.subject, language)}` : '';
                      return (
                        <option key={g.id} value={g.id}>
                          {g.name}
                          {subj}
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}
            </div>

            <div>
              <label className="block text-[11px] font-bold text-[#475569] dark:text-slate-300 mb-1">
                {t('studentGroupRequestToSameSubjectLabel')}
              </label>
              {targetOptions.length === 0 ? (
                <div
                  data-testid="student-no-eligible-groups"
                  className="rounded-lg border border-dashed border-[#CBD5E1] dark:border-slate-700 px-3 py-2.5 text-xs text-[#64748B] dark:text-slate-400 space-y-1"
                >
                  <p className="font-medium text-[#334155] dark:text-slate-300">
                    {fromSubjectRaw
                      ? t('studentGroupRequestNoSameSubjectGroups', {
                          subject: formatSubjectLabel(fromSubjectRaw, language),
                        })
                      : t('studentGroupRequestNoEligibleGroups')}
                  </p>
                  <p className="text-[11px] text-[#64748B] dark:text-slate-400">
                    {t('studentGroupRequestNewSubjectHint')}
                  </p>
                </div>
              ) : (
                <select
                  data-testid="group-request-to-select"
                  value={effectiveToGroupId}
                  onChange={(e) => setToGroupId(e.target.value)}
                  className="w-full rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B] px-3 py-2 text-xs text-[#17213B] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#174E50]"
                >
                  {targetOptions.map((g) => {
                    const subj = g.subject ? ` — ${formatSubjectLabel(g.subject, language)}` : '';
                    return (
                      <option key={g.id} value={g.id}>
                        {g.name}
                        {subj} [{g.enrolled_count}/{g.capacity}]
                      </option>
                    );
                  })}
                </select>
              )}

              {selectedTargetGroup && (
                <div
                  data-testid="selected-target-group-preview"
                  className="mt-2 rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B] px-3 py-2 text-[11px] text-[#475569] dark:text-slate-300 space-y-1"
                >
                  {selectedTargetGroup.schedule && (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-[#17213B] dark:text-slate-200">
                        {t('groupRequestSelectedScheduleLabel')}:
                      </span>
                      <span dir="ltr" className="font-mono text-[#174E50] dark:text-teal-300">
                        {formatScheduleText12Hour(selectedTargetGroup.schedule, language)}
                      </span>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[#17213B] dark:text-slate-200">
                      {t('groupRequestSelectedSeatsLabel')}:
                    </span>
                    <span dir="ltr" className="font-mono">
                      {selectedTargetGroup.enrolled_count}/{selectedTargetGroup.capacity}
                      {selectedTargetGroup.room ? ` · ${selectedTargetGroup.room}` : ''}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {requestType === 'temporary_makeup' && (
              <div>
                <label className="block text-[11px] font-bold text-[#475569] dark:text-slate-300 mb-1">
                  {t('groupRequestSessionDateLabel')}
                </label>
                <input
                  type="date"
                  required
                  data-testid="group-request-date-input"
                  value={sessionDate}
                  onChange={(e) => setSessionDate(e.target.value)}
                  className="w-full rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B] px-3 py-2 text-xs text-[#17213B] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#174E50]"
                />
              </div>
            )}

            <div>
              <label className="block text-[11px] font-bold text-[#475569] dark:text-slate-300 mb-1">
                {t('groupRequestReasonLabel')}
              </label>
              <textarea
                rows={2}
                required
                data-testid="group-request-reason-input"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={t('studentGroupRequestReasonPlaceholder')}
                className="w-full rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B] px-3 py-2 text-xs text-[#17213B] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#174E50]"
              />
            </div>

            <button
              type="submit"
              disabled={
                submitting ||
                !effectiveToGroupId ||
                targetOptions.length === 0 ||
                reason.trim().length < 3 ||
                hasReachedPendingCap ||
                hasPendingTransferForSource
              }
              data-testid="submit-group-request-btn"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#174E50] hover:bg-[#133F41] text-white text-xs font-bold transition cursor-pointer disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{t('studentGroupRequestSubmitBtn')}</span>
            </button>
          </form>

          <div
            data-testid="student-group-requests-list"
            className="space-y-3 rounded-xl border border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/40 dark:bg-[#0D1520] p-4"
          >
            <h4 className="text-xs font-bold uppercase tracking-wider text-[#64748B] dark:text-slate-400">
              {t('studentGroupRequestsHistoryTitle')}
            </h4>

            {requests.length === 0 ? (
              <p className="text-xs text-[#64748B] dark:text-slate-400 py-4">
                {t('studentGroupRequestsEmpty')}
              </p>
            ) : (
              <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                {requests.map((req) => (
                  <div
                    key={req.id}
                    data-testid={`student-group-request-item-${req.id}`}
                    className="edu-card-hover rounded-xl border border-[#E6E8E2] dark:border-slate-800 bg-white dark:bg-[#131E2B] p-3 space-y-1.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-[#17213B] dark:text-white">
                        {req.request_type === 'permanent_transfer'
                          ? t('groupRequestTypeTransfer')
                          : t('groupRequestTypeMakeup')}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${STATUS_BADGE_CLASSES[req.status]}`}
                      >
                        {getStatusLabel(req.status)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[#475569] dark:text-slate-300">
                      <span>{req.from_group_name || t('unassigned')}</span>
                      <ArrowRight className="w-3 h-3 text-[#64748B]" />
                      <span className="font-semibold text-[#174E50] dark:text-teal-300">
                        {req.to_group_name}
                      </span>
                    </div>

                    {req.session_date && (
                      <div className="text-[11px] text-[#64748B] dark:text-slate-400 flex items-center gap-1">
                        <CalendarClock className="w-3 h-3" />
                        <span>{req.session_date}</span>
                      </div>
                    )}

                    <p className="text-[11px] text-[#64748B] dark:text-slate-400">{req.reason}</p>

                    {req.admin_response_note && (
                      <div className="text-[11px] font-medium text-[#174E50] dark:text-teal-300 bg-teal-50/60 dark:bg-teal-950/30 rounded px-2 py-1">
                        {t('groupRequestAdminNoteLabel')}: {req.admin_response_note}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
