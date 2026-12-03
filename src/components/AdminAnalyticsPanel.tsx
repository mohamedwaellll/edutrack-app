import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Award,
  BarChart3,
  Download,
  FileSpreadsheet,
  RefreshCw,
  Sparkles,
  Trophy,
  X,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { usePreferences } from '../contexts/preferencesState';
import {
  analyticsService,
  type AdminAnalyticsReport,
} from '../services/analyticsService';
import { formatCairoDateTime } from '../services/portalPayloadValidation';
import { downloadStudentReportCsv, openPrintablePdfReport } from '../services/reportExport';

interface AdminAnalyticsPanelProps {
  classesList: Array<{ id: string; name: string }>;
  mutationsDisabled?: boolean;
}

export const AdminAnalyticsPanel: React.FC<AdminAnalyticsPanelProps> = ({
  classesList,
  mutationsDisabled = false,
}) => {
  const { language, isDark, t } = usePreferences();
  const [days, setDays] = useState<7 | 30 | 90>(30);
  const [selectedGroupId, setSelectedGroupId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [report, setReport] = useState<AdminAnalyticsReport | null>(null);

  const [bonusTarget, setBonusTarget] = useState<{ id: string; name: string } | null>(null);
  const [bonusPoints, setBonusPoints] = useState('15');
  const [bonusReason, setBonusReason] = useState('');
  const [bonusSubmitting, setBonusSubmitting] = useState(false);
  const [bonusMessage, setBonusMessage] = useState<string | null>(null);

  const fetchReport = useCallback(
    async (targetDays: number, targetGroupId: string) => {
      setLoading(true);
      setError(null);
      const res = await analyticsService.getAdminAnalyticsReport(
        targetDays,
        targetGroupId || null
      );
      setLoading(false);
      if (res.error || !res.data) {
        setError(res.error || 'Unable to load center analytics.');
        return;
      }
      setReport(res.data);
    },
    []
  );

  useEffect(() => {
    let active = true;
    analyticsService
      .getAdminAnalyticsReport(days, selectedGroupId || null)
      .then((res) => {
        if (!active) return;
        setLoading(false);
        if (res.error || !res.data) {
          setError(res.error || 'Unable to load center analytics.');
          return;
        }
        setError(null);
        setReport(res.data);
      })
      .catch(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [days, selectedGroupId]);

  const handleExportCsv = () => {
    if (!report) return;
    setExportError(null);
    const groupLabel = selectedGroupId
      ? classesList.find((c) => c.id === selectedGroupId)?.name || 'group'
      : 'all-groups';
    downloadStudentReportCsv(
      report.student_report_rows,
      `edutrack-analytics-${groupLabel}-${days}d`,
      t('adminAnalyticsTitle'),
      language
    );
  };

  const handleExportPdf = () => {
    if (!report) return;
    setExportError(null);
    const s = report.summary;
    const opened = openPrintablePdfReport({
      title: t('adminAnalyticsTitle'),
      subtitle: `${t('analyticsWindowLabel')}: ${days}d`,
      generatedAt: formatCairoDateTime(report.generated_at),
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
          label: t('kpiEngagementLabel'),
          value: `${s.assignment_submissions} / ${s.exam_attempts_submitted}`,
        },
        {
          label: t('kpiBonusPointsLabel'),
          value: String(s.total_bonus_points),
        },
      ],
      rows: report.student_report_rows,
    });
    if (!opened) {
      setExportError(t('exportPopupBlockedErr'));
    }
  };

  const handleAwardBonusSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bonusTarget || bonusSubmitting || mutationsDisabled) return;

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
    await fetchReport(days, selectedGroupId);
  };

  const totalDistCount = report
    ? report.grade_distribution.excellent_85_plus +
      report.grade_distribution.good_70_84 +
      report.grade_distribution.fair_50_69 +
      report.grade_distribution.needs_support_below_50
    : 0;

  return (
    <div data-testid="admin-analytics-panel" className="space-y-6">
      {/* Header Controls & Export Toolbar */}
      <div className="bg-white dark:bg-[#131E2B] rounded-3xl p-6 border border-[#E6E8E2] dark:border-slate-800 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#D8E8DC] dark:bg-teal-950/70 text-[#174E50] dark:text-teal-300 flex items-center justify-center shrink-0">
              <BarChart3 className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-[#17213B] dark:text-white">
                {t('adminAnalyticsTitle')}
              </h2>
              <p className="text-xs text-[#7B8794] dark:text-slate-400">
                {t('adminAnalyticsSubtitle')}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              data-testid="admin-analytics-days-select"
              aria-label={t('analyticsWindowLabel')}
              value={days}
              onChange={(e) => {
                const nextDays = Number(e.target.value) as 7 | 30 | 90;
                setLoading(true);
                setDays(nextDays);
              }}
              className="px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-xs font-semibold text-[#17213B] dark:text-white"
            >
              <option value={7}>{t('analyticsWindow7Days')}</option>
              <option value={30}>{t('analyticsWindow30Days')}</option>
              <option value={90}>{t('analyticsWindow90Days')}</option>
            </select>

            <select
              data-testid="admin-analytics-group-select"
              aria-label={t('colClass')}
              value={selectedGroupId}
              onChange={(e) => {
                setLoading(true);
                setSelectedGroupId(e.target.value);
              }}
              className="px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-xs font-semibold text-[#17213B] dark:text-white"
            >
              <option value="">{t('analyticsAllGroupsOption')}</option>
              {classesList.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>

            <button
              type="button"
              data-testid="reload-admin-analytics-btn"
              onClick={() => void fetchReport(days, selectedGroupId)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 text-xs font-semibold text-[#26334A] dark:text-slate-200 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{t('reloadAnalyticsBtn')}</span>
            </button>

            <button
              type="button"
              data-testid="export-admin-csv-btn"
              onClick={handleExportCsv}
              disabled={!report || loading}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#D8E8DC] hover:bg-[#c8decb] dark:bg-teal-950/70 dark:hover:bg-teal-900/80 text-[#174E50] dark:text-teal-200 text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>{t('exportExcelCsvBtn')}</span>
            </button>

            <button
              type="button"
              data-testid="export-admin-pdf-btn"
              onClick={handleExportPdf}
              disabled={!report || loading}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#174E50] hover:bg-[#123d3f] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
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
      </div>

      {report && (
        <>
          {/* 4 KPI Summary Cards */}
          <div
            data-testid="admin-analytics-kpis"
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4"
          >
            <div className="bg-white dark:bg-[#131E2B] rounded-2xl p-5 border border-[#E6E8E2] dark:border-slate-800 shadow-xs space-y-1">
              <p className="text-xs text-[#64748B] dark:text-slate-400 font-semibold">
                {t('kpiAttendanceRateLabel')}
              </p>
              <p className="text-2xl font-extrabold text-[#17213B] dark:text-white" dir="ltr">
                {report.summary.attendance_rate === null ? '—' : `${report.summary.attendance_rate}%`}
              </p>
              <p className="text-[11px] text-[#7B8794] dark:text-slate-400">
                {report.summary.active_students} / {report.summary.total_students}
              </p>
            </div>

            <div className="bg-white dark:bg-[#131E2B] rounded-2xl p-5 border border-[#E6E8E2] dark:border-slate-800 shadow-xs space-y-1">
              <p className="text-xs text-[#64748B] dark:text-slate-400 font-semibold">
                {t('kpiAverageGradeLabel')}
              </p>
              <p className="text-2xl font-extrabold text-[#174E50] dark:text-teal-300" dir="ltr">
                {report.summary.average_grade_pct === null ? '—' : `${report.summary.average_grade_pct}%`}
              </p>
              <p className="text-[11px] text-[#7B8794] dark:text-slate-400">
                {report.summary.total_groups} • {report.summary.total_rooms}
              </p>
            </div>

            <div className="bg-white dark:bg-[#131E2B] rounded-2xl p-5 border border-[#E6E8E2] dark:border-slate-800 shadow-xs space-y-1">
              <p className="text-xs text-[#64748B] dark:text-slate-400 font-semibold">
                {t('kpiEngagementLabel')}
              </p>
              <p className="text-2xl font-extrabold text-[#17213B] dark:text-white" dir="ltr">
                {report.summary.assignment_submissions} / {report.summary.exam_attempts_submitted}
              </p>
              <p className="text-[11px] text-[#7B8794] dark:text-slate-400">
                {report.summary.assignments_published} / {report.summary.online_exams_count}
              </p>
            </div>

            <div className="bg-white dark:bg-[#131E2B] rounded-2xl p-5 border border-[#E6E8E2] dark:border-slate-800 shadow-xs space-y-1">
              <p className="text-xs text-[#64748B] dark:text-slate-400 font-semibold">
                {t('kpiBonusPointsLabel')}
              </p>
              <p className="text-2xl font-extrabold text-amber-600 dark:text-amber-300" dir="ltr">
                {report.summary.total_bonus_points}
              </p>
              <p className="text-[11px] text-[#7B8794] dark:text-slate-400">
                {t('gamificationPointsUnit')}
              </p>
            </div>
          </div>

          {/* Charts Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Daily Attendance Trend */}
            <div className="bg-white dark:bg-[#131E2B] rounded-3xl p-6 border border-[#E6E8E2] dark:border-slate-800 shadow-xs space-y-3">
              <h3 className="text-sm font-bold text-[#17213B] dark:text-white">
                {t('chartAttendanceTrendTitle')}
              </h3>
              {report.attendance_trend.length === 0 ? (
                <p className="text-xs text-[#7B8794] dark:text-slate-400 py-10 text-center">
                  {t('chartNoTrendDataEmpty')}
                </p>
              ) : (
                <div className="h-60 w-full" dir="ltr">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={report.attendance_trend}>
                      <CartesianGrid
                        strokeDasharray="3 3"
                        vertical={false}
                        stroke={isDark ? '#1E293B' : '#E6E8E2'}
                      />
                      <XAxis dataKey="date" tick={{ fontSize: 11, fill: isDark ? '#94A3B8' : '#64748B' }} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: isDark ? '#94A3B8' : '#64748B' }} />
                      <Tooltip />
                      <Area
                        type="monotone"
                        dataKey="attendance_rate"
                        stroke="#174E50"
                        fill="#D8E8DC"
                        strokeWidth={2}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            {/* Group Performance Comparison */}
            <div className="bg-white dark:bg-[#131E2B] rounded-3xl p-6 border border-[#E6E8E2] dark:border-slate-800 shadow-xs space-y-3">
              <h3 className="text-sm font-bold text-[#17213B] dark:text-white">
                {t('chartGroupPerformanceTitle')}
              </h3>
              {report.group_performance.length === 0 ? (
                <p className="text-xs text-[#7B8794] dark:text-slate-400 py-10 text-center">
                  {t('chartNoTrendDataEmpty')}
                </p>
              ) : (
                <div className="h-60 w-full" dir="ltr">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={report.group_performance.map((g) => ({
                        ...g,
                        attendance_rate: g.attendance_rate ?? 0,
                        average_grade_pct: g.average_grade_pct ?? 0,
                      }))}
                    >
                      <CartesianGrid
                        strokeDasharray="3 3"
                        vertical={false}
                        stroke={isDark ? '#1E293B' : '#E6E8E2'}
                      />
                      <XAxis dataKey="group_name" tick={{ fontSize: 11, fill: isDark ? '#94A3B8' : '#64748B' }} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: isDark ? '#94A3B8' : '#64748B' }} />
                      <Tooltip />
                      <Bar dataKey="attendance_rate" fill="#174E50" radius={[6, 6, 0, 0]} />
                      <Bar dataKey="average_grade_pct" fill="#A8BDA6" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </div>

          {/* Grade Distribution + At-Risk Students */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white dark:bg-[#131E2B] rounded-3xl p-6 border border-[#E6E8E2] dark:border-slate-800 shadow-xs space-y-4">
              <h3 className="text-sm font-bold text-[#17213B] dark:text-white">
                {t('gradeDistributionTitle')}
              </h3>
              <div className="space-y-3 text-xs">
                {[
                  {
                    label: t('gradeDistExcellent'),
                    count: report.grade_distribution.excellent_85_plus,
                    barClass: 'bg-emerald-500',
                  },
                  {
                    label: t('gradeDistGood'),
                    count: report.grade_distribution.good_70_84,
                    barClass: 'bg-teal-500',
                  },
                  {
                    label: t('gradeDistFair'),
                    count: report.grade_distribution.fair_50_69,
                    barClass: 'bg-amber-500',
                  },
                  {
                    label: t('gradeDistNeedsSupport'),
                    count: report.grade_distribution.needs_support_below_50,
                    barClass: 'bg-rose-500',
                  },
                ].map((tier) => {
                  const pct = totalDistCount > 0 ? Math.round((tier.count / totalDistCount) * 100) : 0;
                  return (
                    <div key={tier.label} className="space-y-1">
                      <div className="flex justify-between font-semibold">
                        <span className="text-[#26334A] dark:text-slate-200">{tier.label}</span>
                        <span className="text-[#64748B] dark:text-slate-400" dir="ltr">
                          {tier.count} ({pct}%)
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-[#F1F5F9] dark:bg-slate-800 overflow-hidden">
                        <div className={`h-full ${tier.barClass}`} style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div
              data-testid="admin-at-risk-section"
              className="bg-white dark:bg-[#131E2B] rounded-3xl p-6 border border-[#E6E8E2] dark:border-slate-800 shadow-xs space-y-4"
            >
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400" />
                <h3 className="text-sm font-bold text-[#17213B] dark:text-white">
                  {t('atRiskStudentsTitle')} ({report.at_risk_students.length})
                </h3>
              </div>

              {report.at_risk_students.length === 0 ? (
                <p className="text-xs text-[#64748B] dark:text-slate-400 py-6 text-center">
                  {t('noAtRiskStudentsMsg')}
                </p>
              ) : (
                <div className="space-y-2.5 max-h-60 overflow-y-auto">
                  {report.at_risk_students.map((st) => (
                    <div
                      key={st.student_id}
                      className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/50 dark:bg-rose-950/20 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div>
                        <p className="font-bold text-[#17213B] dark:text-white">
                          {st.student_name}{' '}
                          <span className="font-mono text-[11px] text-[#64748B]">({st.student_code})</span>
                        </p>
                        <p className="text-[#64748B] dark:text-slate-400">{st.group_name}</p>
                      </div>
                      <div className="flex items-center gap-3 font-mono font-bold text-rose-700 dark:text-rose-300" dir="ltr">
                        <span>{st.attendance_rate === null ? '—' : `${st.attendance_rate}% att`}</span>
                        <span>{st.average_grade_pct === null ? '—' : `${st.average_grade_pct}% avg`}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Top Performers & Bonus Award Table */}
          <div className="bg-white dark:bg-[#131E2B] rounded-3xl p-6 border border-[#E6E8E2] dark:border-slate-800 shadow-xs space-y-4">
            <div className="flex items-center gap-2">
              <Trophy className="w-4 h-4 text-amber-500" />
              <h3 className="text-sm font-bold text-[#17213B] dark:text-white">
                {t('topStudentsTitle')}
              </h3>
            </div>

            {bonusTarget && (
              <form
                data-testid="bonus-award-form"
                onSubmit={(e) => void handleAwardBonusSubmit(e)}
                className="rounded-2xl border border-[#A8BDA6] dark:border-teal-700 bg-[#F8F7F2] dark:bg-[#0D1520] p-4 space-y-3 text-xs"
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
                      data-testid="bonus-points-input"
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
                      data-testid="bonus-reason-input"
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
                    data-testid="bonus-submit-btn"
                    disabled={bonusSubmitting || mutationsDisabled}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#174E50] hover:bg-[#123d3f] text-white font-bold cursor-pointer disabled:opacity-50"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>{bonusSubmitting ? t('submittingBonusAwardBtn') : t('submitBonusAwardBtn')}</span>
                  </button>
                </div>
              </form>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-[#E6E8E2] dark:border-slate-800 text-[#64748B] dark:text-slate-400 text-start">
                    <th className="py-2.5 px-3 text-start">{t('colStudentUpper')}</th>
                    <th className="py-2.5 px-3 text-start">{t('colClass')}</th>
                    <th className="py-2.5 px-3 text-start">{t('reportCsvColTotalPoints')}</th>
                    <th className="py-2.5 px-3 text-start">{t('reportCsvColLevel')}</th>
                    <th className="py-2.5 px-3 text-start">{t('reportCsvColAttendancePct')}</th>
                    <th className="py-2.5 px-3 text-start">{t('reportCsvColAverageGradePct')}</th>
                    <th className="py-2.5 px-3 text-end">{t('colActionTitle')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E8E2] dark:divide-slate-800">
                  {report.top_students.map((st) => (
                    <tr key={st.student_id}>
                      <td className="py-2.5 px-3 font-bold text-[#17213B] dark:text-white">
                        {st.student_name}{' '}
                        <span className="font-mono text-[11px] font-normal text-[#64748B]">
                          ({st.student_code})
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-[#64748B] dark:text-slate-300">{st.group_name}</td>
                      <td className="py-2.5 px-3 font-mono font-bold text-[#174E50] dark:text-teal-300" dir="ltr">
                        {st.total_points} {t('gamificationPointsUnit')}
                      </td>
                      <td className="py-2.5 px-3 font-mono">L{st.level}</td>
                      <td className="py-2.5 px-3 font-mono" dir="ltr">
                        {st.attendance_rate === null ? '—' : `${st.attendance_rate}%`}
                      </td>
                      <td className="py-2.5 px-3 font-mono" dir="ltr">
                        {st.average_grade_pct === null ? '—' : `${st.average_grade_pct}%`}
                      </td>
                      <td className="py-2.5 px-3 text-end">
                        <button
                          type="button"
                          data-testid={`award-bonus-btn-${st.student_id}`}
                          disabled={mutationsDisabled}
                          onClick={() => {
                            setBonusTarget({ id: st.student_id, name: st.student_name });
                            setBonusMessage(null);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-bold cursor-pointer disabled:opacity-50"
                        >
                          <Award className="w-3.5 h-3.5" />
                          <span>{t('awardBonusBtn')}</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
