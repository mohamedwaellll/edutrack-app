import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
  Upload,
  X,
} from 'lucide-react';
import { usePreferences } from '../contexts/preferencesState';
import {
  buildCsvTemplateBlob,
  buildGroupsImportPreview,
  buildStudentsImportPreview,
  buildXlsxTemplateBlob,
  parseSpreadsheetFile,
  type BulkImportEntityKind,
  type BulkImportPreviewResult,
  type BulkImportRowStatus,
  type GroupPreviewRow,
  type ParsedGroupImportInput,
  type StudentPreviewRow,
} from '../services/bulkImportParser';
import { bulkImportService, type BulkImportCommitSummary } from '../services/bulkImportService';
import type { RoomRecord } from '../services/scheduleService';
import type { GroupClass, Student, Teacher } from '../types/database';

interface AdminBulkImportModalProps {
  initialKind: BulkImportEntityKind;
  existingStudents: Student[];
  existingGroups: GroupClass[];
  teachers: Teacher[];
  rooms: RoomRecord[];
  onClose: () => void;
  onImported: () => Promise<void> | void;
}

type PreviewFilter = 'all' | BulkImportRowStatus;

function triggerBlobDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

const STATUS_BADGE_CLASS: Record<BulkImportRowStatus, string> = {
  ready:
    'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/60',
  review:
    'bg-indigo-50 text-indigo-800 border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800/60',
  duplicate:
    'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/60',
  error:
    'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800/60',
};

function createBatchIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `imp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export const AdminBulkImportModal: React.FC<AdminBulkImportModalProps> = ({
  initialKind,
  existingStudents,
  existingGroups,
  teachers,
  rooms,
  onClose,
  onImported,
}) => {
  const { t } = usePreferences();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [kind, setKind] = useState<BulkImportEntityKind>(initialKind);
  const [filter, setFilter] = useState<PreviewFilter>('all');
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [studentPreview, setStudentPreview] =
    useState<BulkImportPreviewResult<StudentPreviewRow> | null>(null);
  const [groupPreview, setGroupPreview] =
    useState<BulkImportPreviewResult<GroupPreviewRow> | null>(null);
  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [commitSummary, setCommitSummary] = useState<BulkImportCommitSummary | null>(null);
  const [confirmedReviewRows, setConfirmedReviewRows] = useState<Set<number>>(() => new Set());
  const [idempotencyKey, setIdempotencyKey] = useState<string>('');

  const resetPreview = () => {
    setFilter('all');
    setParseError(null);
    setStudentPreview(null);
    setGroupPreview(null);
    setCommitError(null);
    setCommitSummary(null);
    setConfirmedReviewRows(new Set());
    setIdempotencyKey('');
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleModeChange = (nextKind: BulkImportEntityKind) => {
    if (committing) return;
    setKind(nextKind);
    resetPreview();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setParsing(true);
    setParseError(null);
    setCommitError(null);
    setCommitSummary(null);

    try {
      const { rows, fileType } = await parseSpreadsheetFile(file);
      if (rows.length <= 1) {
        setStudentPreview(null);
        setGroupPreview(null);
        setParseError(t('bulkImportNoDataRows'));
        return;
      }

      if (kind === 'groups') {
        const preview = buildGroupsImportPreview({
          rawRows: rows,
          fileName: file.name,
          fileType,
          existingGroups,
          teachers,
          rooms,
        });
        setGroupPreview(preview);
        setStudentPreview(null);
      } else {
        const preview = buildStudentsImportPreview({
          rawRows: rows,
          fileName: file.name,
          fileType,
          existingStudents,
          existingGroups,
          rooms,
        });
        setStudentPreview(preview);
        setGroupPreview(null);
      }
      setFilter('all');
      setConfirmedReviewRows(new Set());
      setIdempotencyKey(createBatchIdempotencyKey());
    } catch (err: unknown) {
      setStudentPreview(null);
      setGroupPreview(null);
      setParseError(err instanceof Error && err.message ? err.message : 'Unable to parse spreadsheet.');
    } finally {
      setParsing(false);
    }
  };

  const activePreview = kind === 'groups' ? groupPreview : studentPreview;

  const filteredStudentRows = useMemo(() => {
    if (!studentPreview) return [];
    if (filter === 'all') return studentPreview.rows;
    return studentPreview.rows.filter((r) => r.status === filter);
  }, [filter, studentPreview]);

  const filteredGroupRows = useMemo(() => {
    if (!groupPreview) return [];
    if (filter === 'all') return groupPreview.rows;
    return groupPreview.rows.filter((r) => r.status === filter);
  }, [filter, groupPreview]);

  const confirmedReviewCount = useMemo(() => {
    if (kind !== 'students' || !studentPreview) return 0;
    return studentPreview.rows.filter(
      (r) => r.status === 'review' && confirmedReviewRows.has(r.rowNumber)
    ).length;
  }, [confirmedReviewRows, kind, studentPreview]);

  const totalCommitCount = (activePreview?.readyRows ?? 0) + confirmedReviewCount;

  const toggleReviewRowConfirmation = (rowNumber: number) => {
    setConfirmedReviewRows((prev) => {
      const next = new Set(prev);
      if (next.has(rowNumber)) {
        next.delete(rowNumber);
      } else {
        next.add(rowNumber);
      }
      return next;
    });
    setIdempotencyKey(createBatchIdempotencyKey());
    setCommitSummary(null);
    setCommitError(null);
  };

  const handleCommit = async () => {
    if (!activePreview || totalCommitCount === 0 || committing) return;
    setCommitting(true);
    setCommitError(null);
    setCommitSummary(null);

    const activeKey = idempotencyKey || createBatchIdempotencyKey();
    if (!idempotencyKey) {
      setIdempotencyKey(activeKey);
    }

    try {
      if (kind === 'groups' && groupPreview) {
        const validRows = groupPreview.rows
          .map((r) => r.payload)
          .filter((p): p is ParsedGroupImportInput => p !== null);
        const res = await bulkImportService.importGroups(validRows, activeKey);
        if (res.error || !res.data) {
          setCommitError(res.error || 'Failed to save imported groups.');
          return;
        }
        setCommitSummary(res.data);
        await onImported();
      } else if (kind === 'students' && studentPreview) {
        const validRows = studentPreview.rows
          .filter(
            (r) =>
              r.payload !== null &&
              (r.status === 'ready' ||
                (r.status === 'review' && confirmedReviewRows.has(r.rowNumber)))
          )
          .map((r) =>
            r.status === 'review'
              ? { ...r.payload!, allow_possible_duplicate: true }
              : r.payload!
          );
        const res = await bulkImportService.importStudents(validRows, activeKey);
        if (res.error || !res.data) {
          setCommitError(res.error || 'Failed to save imported students.');
          return;
        }
        setCommitSummary(res.data);
        await onImported();
      }
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div
      data-testid="bulk-import-modal"
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
    >
      <div className="bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 rounded-3xl w-full max-w-4xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="p-5 sm:p-6 border-b border-[#E6E8E2] dark:border-slate-800 flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#D8E8DC] dark:bg-teal-950/60 text-[#174E50] dark:text-teal-300 flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-[#17213B] dark:text-white">
                {t('bulkImportModalTitle')}
              </h3>
              <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">
                {t('bulkImportModalSubtitle')}
              </p>
            </div>
          </div>
          <button
            type="button"
            data-testid="bulk-import-close-btn"
            disabled={committing}
            onClick={onClose}
            className="p-1.5 rounded-full text-[#7B8794] hover:text-[#17213B] dark:text-slate-400 dark:hover:text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 sm:p-6 overflow-y-auto space-y-5 flex-1">
          {/* Mode Tabs & Templates */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex rounded-full bg-[#F8F7F2] dark:bg-[#0D1520] p-1 border border-[#E6E8E2] dark:border-slate-800">
              <button
                type="button"
                data-testid="bulk-import-mode-students"
                onClick={() => handleModeChange('students')}
                className={`px-4 py-1.5 rounded-full text-xs font-bold transition cursor-pointer ${
                  kind === 'students'
                    ? 'bg-[#174E50] text-white dark:bg-teal-600'
                    : 'text-[#64748B] dark:text-slate-300'
                }`}
              >
                {t('bulkImportModeStudents')}
              </button>
              <button
                type="button"
                data-testid="bulk-import-mode-groups"
                onClick={() => handleModeChange('groups')}
                className={`px-4 py-1.5 rounded-full text-xs font-bold transition cursor-pointer ${
                  kind === 'groups'
                    ? 'bg-[#174E50] text-white dark:bg-teal-600'
                    : 'text-[#64748B] dark:text-slate-300'
                }`}
              >
                {t('bulkImportModeGroups')}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="bulk-import-template-csv"
                onClick={() =>
                  triggerBlobDownload(
                    buildCsvTemplateBlob(kind),
                    `edutrack_${kind}_template.csv`
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 text-[11px] font-semibold text-[#17213B] dark:text-slate-200 hover:bg-[#F8F7F2] dark:hover:bg-slate-800 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{t('bulkImportDownloadCsvTemplate')}</span>
              </button>
              <button
                type="button"
                data-testid="bulk-import-template-xlsx"
                onClick={() =>
                  triggerBlobDownload(
                    buildXlsxTemplateBlob(kind),
                    `edutrack_${kind}_template.xlsx`
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#174E50]/30 dark:border-teal-700 text-[11px] font-semibold text-[#174E50] dark:text-teal-300 hover:bg-[#D8E8DC]/40 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{t('bulkImportDownloadXlsxTemplate')}</span>
              </button>
            </div>
          </div>

          {/* File Input */}
          <label className="block rounded-2xl border-2 border-dashed border-[#A8BDA6]/70 dark:border-slate-700 bg-[#F8F7F2]/60 dark:bg-[#0D1520] p-5 text-center cursor-pointer hover:border-[#174E50] transition">
            <input
              ref={fileInputRef}
              type="file"
              data-testid="bulk-import-file-input"
              accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              disabled={parsing || committing}
              onChange={(e) => void handleFileChange(e)}
              className="hidden"
            />
            <div className="flex flex-col items-center gap-2 text-xs text-[#26334A] dark:text-slate-200">
              {parsing ? (
                <Loader2 className="w-6 h-6 animate-spin text-[#174E50] dark:text-teal-300" />
              ) : (
                <Upload className="w-6 h-6 text-[#174E50] dark:text-teal-300" />
              )}
              <span className="font-bold">
                {activePreview ? activePreview.fileName : t('bulkImportChooseFile')}
              </span>
            </div>
          </label>

          {parseError && (
            <div
              role="alert"
              data-testid="bulk-import-parse-error"
              className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-200 text-xs font-semibold flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{parseError}</span>
            </div>
          )}

          {commitError && (
            <div
              role="alert"
              data-testid="bulk-import-commit-error"
              className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-200 text-xs font-semibold flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{commitError}</span>
            </div>
          )}

          {commitSummary && (
            <div
              data-testid="bulk-import-result-banner"
              className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200 text-xs font-bold space-y-1"
            >
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>
                  {t('bulkImportCommitResult', {
                    imported: commitSummary.imported_count,
                    duplicates: commitSummary.duplicate_count,
                    errors: commitSummary.error_count,
                  })}
                </span>
              </div>
              {commitSummary.idempotent_replay && (
                <p data-testid="bulk-import-idempotent-replay" className="text-[11px] font-medium">
                  {t('bulkImportIdempotentReplayNotice')}
                </p>
              )}
            </div>
          )}

          {!activePreview && !parseError && (
            <div className="p-6 rounded-2xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 text-center text-xs text-[#64748B] dark:text-slate-400">
              {t('bulkImportEmptyPreview')}
            </div>
          )}

          {activePreview && (
            <>
              {/* KPI Summary */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <div className="p-3 rounded-2xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800">
                  <p className="text-[11px] text-[#64748B] dark:text-slate-400">{t('bulkImportKpiTotal')}</p>
                  <p data-testid="bulk-import-kpi-total" className="text-lg font-extrabold text-[#17213B] dark:text-white">
                    {activePreview.totalRows}
                  </p>
                </div>
                <div className="p-3 rounded-2xl bg-emerald-50/60 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/50">
                  <p className="text-[11px] text-emerald-800 dark:text-emerald-300">{t('bulkImportKpiReady')}</p>
                  <p data-testid="bulk-import-kpi-ready" className="text-lg font-extrabold text-emerald-700 dark:text-emerald-300">
                    {activePreview.readyRows}
                  </p>
                </div>
                <div className="p-3 rounded-2xl bg-indigo-50/60 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800/50">
                  <p className="text-[11px] text-indigo-800 dark:text-indigo-300">{t('bulkImportKpiReview')}</p>
                  <p data-testid="bulk-import-kpi-review" className="text-lg font-extrabold text-indigo-700 dark:text-indigo-300">
                    {activePreview.reviewRows ?? 0}
                  </p>
                </div>
                <div className="p-3 rounded-2xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50">
                  <p className="text-[11px] text-amber-800 dark:text-amber-300">{t('bulkImportKpiDuplicates')}</p>
                  <p data-testid="bulk-import-kpi-duplicate" className="text-lg font-extrabold text-amber-700 dark:text-amber-300">
                    {activePreview.duplicateRows}
                  </p>
                </div>
                <div className="p-3 rounded-2xl bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/50">
                  <p className="text-[11px] text-rose-800 dark:text-rose-300">{t('bulkImportKpiErrors')}</p>
                  <p data-testid="bulk-import-kpi-error" className="text-lg font-extrabold text-rose-700 dark:text-rose-300">
                    {activePreview.errorRows}
                  </p>
                </div>
              </div>

              {/* Filter Pills */}
              <div className="flex flex-wrap items-center gap-2">
                {(
                  [
                    { id: 'all', label: t('bulkImportFilterAll', { count: activePreview.totalRows }) },
                    { id: 'ready', label: t('bulkImportFilterReady', { count: activePreview.readyRows }) },
                    { id: 'review', label: t('bulkImportFilterReview', { count: activePreview.reviewRows ?? 0 }) },
                    { id: 'duplicate', label: t('bulkImportFilterDuplicates', { count: activePreview.duplicateRows }) },
                    { id: 'error', label: t('bulkImportFilterErrors', { count: activePreview.errorRows }) },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`bulk-import-filter-${item.id}`}
                    onClick={() => setFilter(item.id)}
                    className={`px-3 py-1 rounded-full text-[11px] font-bold border transition cursor-pointer ${
                      filter === item.id
                        ? 'bg-[#174E50] text-white border-[#174E50] dark:bg-teal-600 dark:border-teal-600'
                        : 'bg-white dark:bg-[#0D1520] text-[#64748B] dark:text-slate-300 border-[#E6E8E2] dark:border-slate-700'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              {/* Preview Table */}
              <div className="overflow-x-auto border border-[#E6E8E2] dark:border-slate-800 rounded-2xl">
                <table data-testid="bulk-import-preview-table" className="w-full text-start text-xs border-collapse">
                  <thead>
                    <tr className="bg-[#F8F7F2] dark:bg-[#0D1520] border-b border-[#E6E8E2] dark:border-slate-800 text-[11px] text-[#64748B] dark:text-slate-400">
                      <th className="py-2.5 px-3">{t('bulkImportColRow')}</th>
                      <th className="py-2.5 px-3">{t('bulkImportColStatus')}</th>
                      <th className="py-2.5 px-3">{t('bulkImportColPrimary')}</th>
                      <th className="py-2.5 px-3">{t('bulkImportColSecondary')}</th>
                      <th className="py-2.5 px-3">{t('bulkImportColGrade')}</th>
                      <th className="py-2.5 px-3">{t('bulkImportColTarget')}</th>
                      <th className="py-2.5 px-3">{t('bulkImportColNotes')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E6E8E2] dark:divide-slate-800">
                    {kind === 'students'
                      ? filteredStudentRows.map((row) => (
                          <tr key={row.rowNumber} data-testid={`bulk-import-row-${row.rowNumber}`}>
                            <td className="py-2.5 px-3 font-mono text-[#64748B]">{row.rowNumber}</td>
                            <td className="py-2.5 px-3">
                              <span className={`inline-block px-2 py-0.5 rounded-full border text-[10px] font-bold ${STATUS_BADGE_CLASS[row.status]}`}>
                                {row.status === 'ready'
                                  ? t('bulkImportStatusReady')
                                  : row.status === 'review'
                                    ? t('bulkImportStatusReview')
                                    : row.status === 'duplicate'
                                      ? t('bulkImportStatusDuplicate')
                                      : t('bulkImportStatusError')}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 font-semibold text-[#17213B] dark:text-white">
                              {row.rawFullName || '—'}
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[#64748B] dark:text-slate-300">
                              {row.rawStudentCode || 'AUTO'}
                            </td>
                            <td className="py-2.5 px-3 text-[#26334A] dark:text-slate-300">
                              {row.rawGradeLevel || '—'}
                            </td>
                            <td className="py-2.5 px-3 text-[#174E50] dark:text-teal-300">
                              {row.rawGroups || '—'}
                            </td>
                            <td className="py-2.5 px-3 text-[11px] text-[#64748B] dark:text-slate-300 space-y-1">
                              <div>
                                {row.reasons.length === 0
                                  ? '—'
                                  : row.reasons.map((r) => t(r.key, r.vars)).join(' · ')}
                              </div>
                              {row.status === 'review' && (
                                <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    data-testid={`bulk-import-confirm-review-${row.rowNumber}`}
                                    checked={confirmedReviewRows.has(row.rowNumber)}
                                    disabled={committing}
                                    onChange={() => toggleReviewRowConfirmation(row.rowNumber)}
                                    className="rounded border-indigo-400 text-indigo-600 focus:ring-indigo-500"
                                  />
                                  <span>{t('bulkImportConfirmDuplicateRow')}</span>
                                </label>
                              )}
                            </td>
                          </tr>
                        ))
                      : filteredGroupRows.map((row) => (
                          <tr key={row.rowNumber} data-testid={`bulk-import-row-${row.rowNumber}`}>
                            <td className="py-2.5 px-3 font-mono text-[#64748B]">{row.rowNumber}</td>
                            <td className="py-2.5 px-3">
                              <span className={`inline-block px-2 py-0.5 rounded-full border text-[10px] font-bold ${STATUS_BADGE_CLASS[row.status]}`}>
                                {row.status === 'ready'
                                  ? t('bulkImportStatusReady')
                                  : row.status === 'duplicate'
                                    ? t('bulkImportStatusDuplicate')
                                    : t('bulkImportStatusError')}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 font-semibold text-[#17213B] dark:text-white">
                              {row.rawName || '—'}
                            </td>
                            <td className="py-2.5 px-3 text-[#64748B] dark:text-slate-300">
                              {row.rawSubject}
                            </td>
                            <td className="py-2.5 px-3 text-[#26334A] dark:text-slate-300">
                              {row.rawGradeLevel || '—'}
                            </td>
                            <td className="py-2.5 px-3 text-[#174E50] dark:text-teal-300">
                              {`${row.rawRoomName || '—'} (${row.rawCapacity})`}
                            </td>
                            <td className="py-2.5 px-3 text-[11px] text-[#64748B] dark:text-slate-300">
                              {row.reasons.length === 0
                                ? '—'
                                : row.reasons.map((r) => t(r.key, r.vars)).join(' · ')}
                            </td>
                          </tr>
                        ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="p-4 sm:p-5 border-t border-[#E6E8E2] dark:border-slate-800 flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={committing}
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 text-xs font-semibold text-[#7B8794] dark:text-slate-300 cursor-pointer"
          >
            {t('cancel')}
          </button>
          <button
            type="button"
            data-testid="bulk-import-commit-btn"
            disabled={!activePreview || totalCommitCount === 0 || committing}
            onClick={() => void handleCommit()}
            className="px-5 py-2.5 rounded-xl bg-[#174E50] hover:bg-[#123d3f] text-white text-xs font-bold cursor-pointer disabled:opacity-50 inline-flex items-center gap-2"
          >
            {committing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>
              {committing
                ? t('bulkImportCommittingBtn')
                : t('bulkImportCommitBtn', { count: totalCommitCount })}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
