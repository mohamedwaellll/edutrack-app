import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Award,
  BarChart3,
  Download,
  FileSpreadsheet,
  Flame,
  RefreshCw,
  Sparkles,
  Trophy,
  X,
} from 'lucide-react';
import { usePreferences } from '../contexts/preferencesState';
import {
  analyticsService,
  type TeacherGroupAnalytics,
} from '../services/analyticsService';
import { formatCairoDateTime } from '../services/portalPayloadValidation';
import { downloadStudentReportCsv, openPrintablePdfReport } from '../services/reportExport';
import { BADGE_LABEL_KEY } from './gamificationBadgeMeta';

interface TeacherAnalyticsAndGamificationPanelProps {
  groupId: string;
  groupName: string;
  disabled?: boolean;
}

export const TeacherAnalyticsAndGamificationPanel: React.FC<
  TeacherAnalyticsAndGamificationPanelProps
> = ({ groupId, groupName, disabled = false }) => {
  const { language, t } = usePreferences();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [analytics, setAnalytics] = useState<TeacherGroupAnalytics | null>(null);

  const [bonusTarget, setBonusTarget] = useState<{ id: string; name: string } | null>(null);
  const [bonusPoints, setBonusPoints] = useState('15');
  const [bonusReason, setBonusReason] = useState('');
  const [bonusSubmitting, setBonusSubmitting] = useState(false);
  const [bonusMessage, setBonusMessage] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await analyticsService.getTeacherGroupAnalytics(groupId, 30);
    setLoading(false);
    if (res.error || !res.data) {
      setError(res.error || 'Unable to load group analytics.');
      return;
    }
    setAnalytics(res.data);
  }, [groupId]);

  useEffect(() => {
    let active = true;
    analyticsService
      .getTeacherGroupAnalytics(groupId, 30)
      .then((res) => {
        if (!active) return;
        setLoading(false);
        if (res.error || !res.data) {
          setError(res.error || null);
          return;
        }
        setError(null);
        setAnalytics(res.data);
      })
      .catch(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [groupId]);

  const handleExportCsv = () => {
    if (!analytics) return;
    setExportError(null);
    downloadStudentReportCsv(
      analytics.student_report_rows,
      `group-report-${groupName.toLowerCase().replace(/[^a-z0-9]+/gi, '-')}`,
      `${t('teacherAnalyticsTitle')} - ${groupName}`,
      language
    );
  };

  const handleExportPdf = () => {
    if (!analytics) return;
    setExportError(null);
    const s = analytics.summary;
    const opened = openPrintablePdfReport({
      title: `${t('teacherAnalyticsTitle')} — ${groupName}`,
      subtitle: `${t('analyticsWindowLabel')}: ${analytics.window_days}d`,
      generatedAt: formatCairoDateTime(analytics.generated_at),
      language,
      summaryCards: [
        {
          label: t('kpiAttendanceRateLabel'),
          value: s.attendance_rate === null ? '—' : `${s.attendance_rate}%`,
        },
        {
          label: t('kpiAverageGradeLabel'),
          value: s.average_grade_pct === null ? '—' : `${s.average_grade_pct}%`,
        },
        {
          label: t('onlineExamsHeading'),
          value: `${s.assignments_count} / ${s.online_exams_count}`,
        },
        {
          label: t('kpiBonusPointsLabel'),
          value: String(s.total_bonus_points),
        },
      ],
      rows: analytics.student_report_rows,
    });
    if (!opened) {
      setExportError(t('exportPopupBlockedErr'));
    }
  };

  const handleAwardBonusSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bonusTarget || bonusSubmitting || disabled) return;

    setBonusSubmitting(true);
    setError(null);
    const res = await analyticsService.awardStudentBonusPoints({
      studentId: bonusTarget.id,
      points: Number(bonusPoints),
      reason: bonusReason,
    });
    setBonusSubmitting(false);

    if (res.error || !res.data) {
      setError(res.error || 'Unable to award bonus points.');
      return;
    }

    setBonusMessage(`${t('bonusAwardedSuccessMsg')} (${bonusTarget.name}: +${res.data.points})`);
    setBonusTarget(null);
    setBonusReason('');
    setBonusPoints('15');
    await reload();
  };

  if (!analytics && !loading && !error) {
    return null;
  }

  return (
    <section
      data-testid="teacher-analytics-gamification-section"
      className="rounded-2xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 p-6 shadow-xs space-y-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <BarChart3 className="w-5 h-5 text-[#174E50] dark:text-teal-300 mt-0.5 shrink-0" />
          <div>
            <h2 className="text-base font-bold text-[#17213B] dark:text-white">
              {t('teacherAnalyticsTitle')} — {groupName}
            </h2>
            <p className="text-xs text-[#64748B] dark:text-slate-400">
              {t('teacherAnalyticsSubtitle')}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="reload-teacher-analytics-btn"
            onClick={() => void reload()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 text-[#26334A] dark:text-slate-200 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{t('reloadAnalyticsBtn')}</span>
          </button>

          <button
            type="button"
            data-testid="export-teacher-csv-btn"
            onClick={handleExportCsv}
            disabled={!analytics || loading}
            className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-xl bg-[#D8E8DC] hover:bg-[#c8decb] dark:bg-teal-950/70 text-[#174E50] dark:text-teal-200 cursor-pointer disabled:opacity-50"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>{t('exportExcelCsvBtn')}</span>
          </button>

          <button
            type="button"
            data-testid="export-teacher-pdf-btn"
            onClick={handleExportPdf}
            disabled={!analytics || loading}
            className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-xl bg-[#174E50] hover:bg-[#123d3f] text-white cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{t('exportPdfReportBtn')}</span>
          </button>
        </div>
      </div>

      {(error || exportError) && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold">
          {error || exportError}
        </div>
      )}

      {bonusMessage && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 text-xs font-semibold">
          {bonusMessage}
        </div>
      )}

      {analytics && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 p-3.5">
              <p className="text-[#64748B] dark:text-slate-400">{t('kpiAttendanceRateLabel')}</p>
              <p className="text-lg font-extrabold text-[#17213B] dark:text-white mt-0.5" dir="ltr">
                {analytics.summary.attendance_rate === null ? '—' : `${analytics.summary.attendance_rate}%`}
              </p>
            </div>
            <div className="rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 p-3.5">
              <p className="text-[#64748B] dark:text-slate-400">{t('kpiAverageGradeLabel')}</p>
              <p className="text-lg font-extrabold text-[#174E50] dark:text-teal-300 mt-0.5" dir="ltr">
                {analytics.summary.average_grade_pct === null ? '—' : `${analytics.summary.average_grade_pct}%`}
              </p>
            </div>
            <div className="rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 p-3.5">
              <p className="text-[#64748B] dark:text-slate-400">{t('kpiBonusPointsLabel')}</p>
              <p className="text-lg font-extrabold text-amber-600 dark:text-amber-300 mt-0.5" dir="ltr">
                {analytics.summary.total_bonus_points}
              </p>
            </div>
            <div className="rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 p-3.5">
              <p className="text-[#64748B] dark:text-slate-400">{t('atRiskStudentsTitle')}</p>
              <p className="text-lg font-extrabold text-rose-600 dark:text-rose-400 mt-0.5" dir="ltr">
                {analytics.at_risk_students.length}
              </p>
            </div>
          </div>

          {analytics.at_risk_students.length > 0 && (
            <div className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/40 dark:bg-rose-950/20 p-3.5 space-y-2 text-xs">
              <div className="flex items-center gap-1.5 font-bold text-rose-700 dark:text-rose-300">
                <AlertTriangle className="w-4 h-4" />
                <span>{t('atRiskStudentsTitle')}</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {analytics.at_risk_students.map((st) => (
                  <span
                    key={st.student_id}
                    className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#131E2B] border border-rose-200 dark:border-rose-800 text-[#17213B] dark:text-white font-semibold"
                  >
                    {st.student_name} ({st.student_code})
                  </span>
                ))}
              </div>
            </div>
          )}

          {bonusTarget && (
            <form
              data-testid="teacher-bonus-award-form"
              onSubmit={(e) => void handleAwardBonusSubmit(e)}
              className="rounded-xl border border-[#A8BDA6] dark:border-teal-700 bg-[#F8F7F2] dark:bg-[#0D1520] p-4 space-y-3 text-xs"
            >
              <div className="flex items-center justify-between">
                <span className="font-bold text-[#17213B] dark:text-white">
                  {t('awardBonusModalTitle')}: {bonusTarget.name}
                </span>
                <button
                  type="button"
                  onClick={() => setBonusTarget(null)}
                  className="p-1 text-[#64748B] hover:text-[#17213B] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="space-y-1 block">
                  <span className="font-semibold text-[#64748B] dark:text-slate-300">
                    {t('bonusPointsAmountLabel')}
                  </span>
                  <input
                    data-testid="teacher-bonus-points-input"
                    type="number"
                    min={1}
                    max={500}
                    required
                    value={bonusPoints}
                    onChange={(e) => setBonusPoints(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B]"
                  />
                </label>
                <label className="space-y-1 block sm:col-span-2">
                  <span className="font-semibold text-[#64748B] dark:text-slate-300">
                    {t('bonusPointsReasonLabel')}
                  </span>
                  <input
                    data-testid="teacher-bonus-reason-input"
                    type="text"
                    required
                    minLength={2}
                    maxLength={200}
                    value={bonusReason}
                    onChange={(e) => setBonusReason(e.target.value)}
                    placeholder={t('bonusPointsReasonPlaceholder')}
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B]"
                  />
                </label>
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  data-testid="teacher-bonus-submit-btn"
                  disabled={bonusSubmitting || disabled}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#174E50] hover:bg-[#123d3f] text-white font-bold cursor-pointer disabled:opacity-50"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{bonusSubmitting ? t('submittingBonusAwardBtn') : t('submitBonusAwardBtn')}</span>
                </button>
              </div>
            </form>
          )}

          {/* Group Leaderboard + Bonus Trigger */}
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-xs font-bold text-[#17213B] dark:text-white">
              <Trophy className="w-4 h-4 text-amber-500" />
              <span>{t('topStudentsTitle')}</span>
            </div>
            <div className="space-y-2">
              {analytics.leaderboard.map((row) => (
                <div
                  key={row.student_id}
                  data-testid={`teacher-leaderboard-row-${row.student_id}`}
                  className="rounded-xl border border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/60 dark:bg-[#0D1520] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-extrabold text-[#174E50] dark:text-teal-300">
                        #{row.rank}
                      </span>
                      <span className="font-bold text-[#17213B] dark:text-white">
                        {row.student_name}
                      </span>
                      <span className="font-mono text-[11px] text-[#64748B]">({row.student_code})</span>
                      <span className="px-2 py-0.5 rounded-full bg-[#D8E8DC]/80 dark:bg-teal-950/60 text-[#174E50] dark:text-teal-200 font-bold" dir="ltr">
                        {row.total_points} {t('gamificationPointsUnit')} &bull; L{row.level}
                      </span>
                      {row.attendance_streak > 0 && (
                        <span className="inline-flex items-center gap-0.5 text-amber-600 dark:text-amber-300 font-semibold">
                          <Flame className="w-3.5 h-3.5" />
                          {row.attendance_streak}d
                        </span>
                      )}
                    </div>
                    {row.badges.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {row.badges.map((badgeKey) => (
                          <span
                            key={badgeKey}
                            className="px-2 py-0.5 rounded-md bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 text-[10px] font-semibold text-[#26334A] dark:text-slate-300"
                          >
                            {t(BADGE_LABEL_KEY[badgeKey])}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    data-testid={`award-bonus-btn-${row.student_id}`}
                    disabled={disabled}
                    onClick={() => {
                      setBonusTarget({ id: row.student_id, name: row.student_name });
                      setBonusMessage(null);
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-bold cursor-pointer disabled:opacity-50"
                  >
                    <Award className="w-3.5 h-3.5" />
                    <span>{t('awardBonusBtn')}</span>
                  </button>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </section>
  );
};
