import { translate, type Language } from '../i18n/translations';
import type { StudentAnalyticsReportRow } from './analyticsService';

function csvCell(value: string): string {
  const safeValue = /^\s*[=+@-]/u.test(value) ? "'" + value : value;
  return '"' + safeValue.replace(/"/g, '""') + '"';
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildStudentReportCsv(
  rows: readonly StudentAnalyticsReportRow[],
  reportTitle: string,
  language: Language
): string {
  const headers = [
    translate(language, 'reportCsvColTitle'),
    translate(language, 'colStudentUpper'),
    translate(language, 'colCodeUpper'),
    translate(language, 'colClass'),
    translate(language, 'reportCsvColStatus'),
    translate(language, 'statusPresent'),
    translate(language, 'statusLate'),
    translate(language, 'statusAbsent'),
    translate(language, 'reportCsvColAttendancePct'),
    translate(language, 'reportCsvColGradesCount'),
    translate(language, 'reportCsvColAverageGradePct'),
    translate(language, 'reportCsvColAssignmentsSubmitted'),
    translate(language, 'reportCsvColExamsSubmitted'),
    translate(language, 'reportCsvColBonusPoints'),
    translate(language, 'reportCsvColTotalPoints'),
    translate(language, 'reportCsvColLevel'),
  ];

  const dataRows = rows.map((row) => [
    reportTitle,
    row.student_name,
    row.student_code,
    row.group_name,
    row.status,
    String(row.present_count),
    String(row.late_count),
    String(row.absent_count),
    row.attendance_rate === null ? '' : `${row.attendance_rate}%`,
    String(row.grades_count),
    row.average_grade_pct === null ? '' : `${row.average_grade_pct}%`,
    String(row.assignments_submitted),
    String(row.exams_submitted),
    String(row.bonus_points),
    String(row.total_points),
    String(row.level),
  ]);

  return '\uFEFF' + [headers, ...dataRows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export function downloadStudentReportCsv(
  rows: readonly StudentAnalyticsReportRow[],
  filenameSlug: string,
  reportTitle: string,
  language: Language
): void {
  const csv = buildStudentReportCsv(rows, reportTitle, language);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${filenameSlug}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => {
    if (typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
  }, 1000);
}

export interface PrintableReportSummaryCard {
  label: string;
  value: string;
}

export interface PrintableReportOptions {
  title: string;
  subtitle: string;
  generatedAt: string;
  language: Language;
  summaryCards: PrintableReportSummaryCard[];
  rows: readonly StudentAnalyticsReportRow[];
}

export function buildPrintableReportHtml(options: PrintableReportOptions): string {
  const dir = options.language === 'ar' ? 'rtl' : 'ltr';
  const langAttr = options.language === 'ar' ? 'ar' : 'en';

  const summaryHtml = options.summaryCards
    .map(
      (c) =>
        `<div class="kpi"><div class="kpi-label">${escapeHtml(c.label)}</div><div class="kpi-value">${escapeHtml(c.value)}</div></div>`
    )
    .join('');

  const rowsHtml = options.rows
    .map(
      (r) => `<tr>
        <td>${escapeHtml(r.student_name)}</td>
        <td><code>${escapeHtml(r.student_code)}</code></td>
        <td>${escapeHtml(r.group_name)}</td>
        <td>${r.attendance_rate === null ? '—' : `${r.attendance_rate}%`}</td>
        <td>${r.average_grade_pct === null ? '—' : `${r.average_grade_pct}%`}</td>
        <td>${r.assignments_submitted}</td>
        <td>${r.exams_submitted}</td>
        <td>${r.bonus_points}</td>
        <td><strong>${r.total_points}</strong></td>
        <td>L${r.level}</td>
      </tr>`
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="${langAttr}" dir="${dir}">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(options.title)}</title>
  <style>
    body { font-family: system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif; color: #17213B; margin: 24px; background: #fff; }
    h1 { margin: 0 0 4px 0; font-size: 20px; color: #174E50; }
    .meta { font-size: 12px; color: #64748B; margin-bottom: 18px; }
    .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 20px; }
    .kpi { border: 1px solid #E6E8E2; border-radius: 10px; padding: 10px 12px; background: #F8F7F2; }
    .kpi-label { font-size: 11px; color: #64748B; margin-bottom: 4px; }
    .kpi-value { font-size: 16px; font-weight: 800; color: #17213B; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { border: 1px solid #E6E8E2; padding: 7px 9px; text-align: start; }
    th { background: #174E50; color: #fff; font-weight: 700; }
    tr:nth-child(even) td { background: #F8F7F2; }
    @media print {
      body { margin: 12px; }
      .no-print { display: none; }
    }
  </style>
</head>
<body>
  <h1>${escapeHtml(options.title)}</h1>
  <div class="meta">${escapeHtml(options.subtitle)} &bull; ${escapeHtml(options.generatedAt)}</div>
  <div class="kpis">${summaryHtml}</div>
  <table>
    <thead>
      <tr>
        <th>${escapeHtml(translate(options.language, 'colStudentUpper'))}</th>
        <th>${escapeHtml(translate(options.language, 'colCodeUpper'))}</th>
        <th>${escapeHtml(translate(options.language, 'colClass'))}</th>
        <th>${escapeHtml(translate(options.language, 'reportCsvColAttendancePct'))}</th>
        <th>${escapeHtml(translate(options.language, 'reportCsvColAverageGradePct'))}</th>
        <th>${escapeHtml(translate(options.language, 'reportCsvColAssignmentsSubmitted'))}</th>
        <th>${escapeHtml(translate(options.language, 'reportCsvColExamsSubmitted'))}</th>
        <th>${escapeHtml(translate(options.language, 'reportCsvColBonusPoints'))}</th>
        <th>${escapeHtml(translate(options.language, 'reportCsvColTotalPoints'))}</th>
        <th>${escapeHtml(translate(options.language, 'reportCsvColLevel'))}</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>
</body>
</html>`;
}

export function openPrintablePdfReport(options: PrintableReportOptions): boolean {
  const popup = window.open('', '_blank', 'noopener,noreferrer');
  if (!popup) {
    return false;
  }
  const html = buildPrintableReportHtml(options);
  popup.document.open();
  popup.document.write(html);
  popup.document.close();
  popup.focus();
  popup.print();
  return true;
}
