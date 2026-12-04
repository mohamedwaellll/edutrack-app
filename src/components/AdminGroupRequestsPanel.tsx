import React, { useEffect, useState } from 'react';
import { ArrowRight, CalendarClock, CheckCircle2, Clock, GitCompare, XCircle } from 'lucide-react';
import { usePreferences } from '../contexts/preferencesState';
import { formatGradeLabel } from '../constants/academicCatalog';
import { formatCairoDateTime } from '../services/portalPayloadValidation';
import {
  groupRequestsService,
  type GroupRequestStatus,
  type StudentGroupRequestRecord,
} from '../services/groupRequestsService';

interface AdminGroupRequestsPanelProps {
  onReviewed?: () => void | Promise<void>;
  onToast?: (msg: string, isError?: boolean) => void;
}

const STATUS_BADGE_CLASSES: Record<GroupRequestStatus, string> = {
  pending: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-900',
  approved: 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-900',
  rejected: 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-900',
};

export const AdminGroupRequestsPanel: React.FC<AdminGroupRequestsPanelProps> = ({
  onReviewed,
  onToast,
}) => {
  const { language, t } = usePreferences();

  const [filterStatus, setFilterStatus] = useState<'all' | GroupRequestStatus>('pending');
  const [requests, setRequests] = useState<StudentGroupRequestRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [adminNotesById, setAdminNotesById] = useState<Record<string, string>>({});
  const [reviewingId, setReviewingId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const statusParam = filterStatus === 'all' ? null : filterStatus;

    groupRequestsService
      .adminListGroupRequests(statusParam)
      .then((res) => {
        if (!active) return;
        setLoading(false);
        if (res.error) {
          setError(res.error);
          return;
        }
        setError(null);
        setRequests(res.data || []);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setLoading(false);
        setError(err instanceof Error ? err.message : 'Failed to load group requests.');
      });

    return () => {
      active = false;
    };
  }, [filterStatus]);

  const handleSelectFilter = (next: 'all' | GroupRequestStatus) => {
    setFilterStatus(next);
    setLoading(true);
    setError(null);
  };

  const reloadCurrentFilter = async () => {
    const statusParam = filterStatus === 'all' ? null : filterStatus;
    const res = await groupRequestsService.adminListGroupRequests(statusParam);
    if (!res.error) {
      setRequests(res.data || []);
    }
  };

  const handleReview = async (requestId: string, decision: 'approved' | 'rejected') => {
    setReviewingId(requestId);
    setError(null);

    const note = adminNotesById[requestId] ?? '';
    const res = await groupRequestsService.adminReviewGroupRequest(requestId, decision, note);
    setReviewingId(null);

    if (res.error || !res.data) {
      const rawMsg = res.error || 'Failed to review request.';
      const msg = rawMsg.includes('GROUP_ARCHIVED')
        ? t('groupRequestErrTargetArchived')
        : rawMsg.includes('SUBJECT_MISMATCH')
          ? t('groupRequestErrSubjectMismatch')
          : rawMsg.includes('GRADE_LEVEL_MISMATCH')
            ? t('groupRequestErrGradeMismatch')
            : rawMsg.includes('STALE_ENROLLMENT')
              ? t('groupRequestErrStaleEnrollment')
              : rawMsg.includes('GROUP_CAPACITY_FULL')
                ? t('groupRequestErrCapacityFull')
                : rawMsg.includes('STUDENT_NOT_ACTIVE')
                  ? t('groupRequestErrStudentInactive')
                  : rawMsg.toLowerCase().includes('already been reviewed')
                    ? t('groupRequestErrAlreadyReviewed')
                    : rawMsg;
      setError(msg);
      onToast?.(msg, true);
      return;
    }

    setAdminNotesById((prev) => {
      const next = { ...prev };
      delete next[requestId];
      return next;
    });
    onToast?.(t('groupRequestReviewedToast'));
    await reloadCurrentFilter();
    await onReviewed?.();
  };

  const getStatusLabel = (status: GroupRequestStatus) => {
    if (status === 'pending') return t('groupRequestFilterPending');
    if (status === 'approved') return t('groupRequestFilterApproved');
    return t('groupRequestFilterRejected');
  };

  return (
    <section
      data-testid="admin-group-requests-panel"
      className="space-y-5 bg-white dark:bg-[#131E2B] rounded-2xl border border-[#E6E8E2] dark:border-slate-800 p-6 shadow-sm"
    >
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-[#17213B] dark:text-white flex items-center gap-2">
            <GitCompare className="w-5 h-5 text-[#174E50] dark:text-teal-400" />
            <span>{t('groupRequestsPanelTitle')}</span>
          </h2>
          <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1">
            {t('groupRequestsPanelSubtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(['pending', 'approved', 'rejected', 'all'] as const).map((statusKey) => {
            const label =
              statusKey === 'all'
                ? t('groupRequestFilterAll')
                : statusKey === 'pending'
                  ? t('groupRequestFilterPending')
                  : statusKey === 'approved'
                    ? t('groupRequestFilterApproved')
                    : t('groupRequestFilterRejected');
            const active = filterStatus === statusKey;
            return (
              <button
                key={statusKey}
                type="button"
                data-testid={`group-requests-filter-${statusKey}`}
                onClick={() => handleSelectFilter(statusKey)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer ${
                  active
                    ? 'bg-[#174E50] text-white border-[#174E50]'
                    : 'bg-[#F8F7F2] dark:bg-[#0D1520] text-[#64748B] dark:text-slate-300 border-[#E6E8E2] dark:border-slate-700 hover:border-[#174E50]/40'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          data-testid="group-request-review-error"
          className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs font-semibold text-rose-700 dark:text-rose-300"
        >
          {error}
        </div>
      )}

      {loading ? (
        <p className="py-10 text-center text-sm text-[#64748B] dark:text-slate-400">
          {t('loadingPlaceholder')}
        </p>
      ) : requests.length === 0 ? (
        <p
          data-testid="group-requests-empty"
          className="py-10 text-center text-sm text-[#64748B] dark:text-slate-400"
        >
          {t('groupRequestNoItems')}
        </p>
      ) : (
        <div className="space-y-4">
          {requests.map((req) => {
            const isPending = req.status === 'pending';
            const isBusy = reviewingId === req.id;
            const seatInfo =
              typeof req.to_group_enrolled_count === 'number' && typeof req.to_group_capacity === 'number'
                ? `(${req.to_group_enrolled_count}/${req.to_group_capacity})`
                : '';

            return (
              <article
                key={req.id}
                data-testid={`admin-group-request-card-${req.id}`}
                className="rounded-xl border border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/60 dark:bg-[#0D1520] p-4 space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-[#17213B] dark:text-white">
                        {req.student_name || 'Student'}
                      </span>
                      {req.student_code && (
                        <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-200/70 dark:bg-slate-800 text-[#475569] dark:text-slate-300">
                          {req.student_code}
                        </span>
                      )}
                      {req.grade_level && (
                        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-teal-50 dark:bg-teal-950/60 text-[#174E50] dark:text-teal-300">
                          {formatGradeLabel(req.grade_level, language)}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[#64748B] dark:text-slate-400 mt-1 flex items-center gap-1.5">
                      <Clock className="w-3 h-3" />
                      <span>{formatCairoDateTime(req.created_at, language)}</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-[#174E50]/10 dark:bg-teal-950 text-[#174E50] dark:text-teal-300">
                      {req.request_type === 'permanent_transfer'
                        ? t('groupRequestTypeTransfer')
                        : t('groupRequestTypeMakeup')}
                    </span>
                    <span
                      className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${STATUS_BADGE_CLASSES[req.status]}`}
                    >
                      {getStatusLabel(req.status)}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                  <div className="rounded-lg bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 px-3 py-2">
                    <div className="text-[10px] uppercase tracking-wider text-[#64748B] dark:text-slate-400">
                      {t('groupRequestFromLabel')}
                    </div>
                    <div className="font-semibold text-[#17213B] dark:text-white mt-0.5">
                      {req.from_group_name || t('unassigned')}
                    </div>
                  </div>

                  <div className="rounded-lg bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 px-3 py-2">
                    <div className="text-[10px] uppercase tracking-wider text-[#64748B] dark:text-slate-400 flex items-center gap-1">
                      <ArrowRight className="w-3 h-3" />
                      <span>{t('groupRequestToLabel')}</span>
                    </div>
                    <div className="font-semibold text-[#174E50] dark:text-teal-300 mt-0.5">
                      {req.to_group_name} {seatInfo && <span className="text-[11px] opacity-80">{seatInfo}</span>}
                    </div>
                  </div>

                  {req.session_date && (
                    <div className="rounded-lg bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 px-3 py-2">
                      <div className="text-[10px] uppercase tracking-wider text-[#64748B] dark:text-slate-400 flex items-center gap-1">
                        <CalendarClock className="w-3 h-3" />
                        <span>{t('groupRequestSessionDateLabel')}</span>
                      </div>
                      <div className="font-semibold text-[#17213B] dark:text-white mt-0.5">
                        {req.session_date}
                      </div>
                    </div>
                  )}
                </div>

                <div className="text-xs text-[#334155] dark:text-slate-200 bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 rounded-lg px-3 py-2">
                  <span className="font-semibold text-[#64748B] dark:text-slate-400">
                    {t('groupRequestReasonLabel')}:{' '}
                  </span>
                  <span>{req.reason}</span>
                </div>

                {req.admin_response_note && !isPending && (
                  <div className="text-xs text-[#334155] dark:text-slate-300 px-1">
                    <span className="font-semibold text-[#64748B] dark:text-slate-400">
                      {t('groupRequestAdminNoteLabel')}:{' '}
                    </span>
                    <span>{req.admin_response_note}</span>
                  </div>
                )}

                {isPending && (
                  <div className="pt-1 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                    <input
                      type="text"
                      data-testid={`group-request-note-${req.id}`}
                      value={adminNotesById[req.id] ?? ''}
                      onChange={(e) =>
                        setAdminNotesById((prev) => ({
                          ...prev,
                          [req.id]: e.target.value,
                        }))
                      }
                      placeholder={t('groupRequestAdminNotePlaceholder')}
                      className="flex-1 rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B] px-3 py-1.5 text-xs text-[#17213B] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#174E50]"
                    />
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        data-testid={`approve-group-request-${req.id}`}
                        onClick={() => void handleReview(req.id, 'approved')}
                        className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#174E50] hover:bg-[#133F41] text-white text-xs font-bold transition cursor-pointer disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{t('groupRequestApproveBtn')}</span>
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        data-testid={`reject-group-request-${req.id}`}
                        onClick={() => void handleReview(req.id, 'rejected')}
                        className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition cursor-pointer disabled:opacity-50"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>{t('groupRequestRejectBtn')}</span>
                      </button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};
