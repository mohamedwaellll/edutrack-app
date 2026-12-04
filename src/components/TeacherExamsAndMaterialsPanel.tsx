import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  BookOpenCheck,
  Clock,
  ExternalLink,
  FileText,
  FolderOpen,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { usePreferences } from '../contexts/preferencesState';
import { getCairoDateString } from '../services/attendanceService';
import { cairoDateTimeLocalToIso, formatCairoDateTime } from '../services/portalPayloadValidation';
import {
  examService,
  type CreateExamQuestionInput,
  type ExamQuestionType,
  type TeacherExamResultsData,
  type TeacherExamSummary,
} from '../services/examService';
import {
  formatMaterialSize,
  learningMaterialService,
  validateLearningMaterialFile,
  type LearningMaterialItem,
} from '../services/learningMaterialService';

interface TeacherExamsAndMaterialsPanelProps {
  groupId: string;
  groupName: string;
  disabled?: boolean;
}

export const TeacherExamsAndMaterialsPanel: React.FC<TeacherExamsAndMaterialsPanelProps> = ({
  groupId,
  groupName,
  disabled = false,
}) => {
  const { language, t } = usePreferences();

  const [subTab, setSubTab] = useState<'exams' | 'materials'>('exams');

  // Exams state
  const [exams, setExams] = useState<TeacherExamSummary[]>([]);
  const [examsLoading, setExamsLoading] = useState(true);
  const [examsError, setExamsError] = useState<string | null>(null);

  // Create Exam modal
  const [createOpen, setCreateOpen] = useState(false);
  const [examTitle, setExamTitle] = useState('');
  const [examDesc, setExamDesc] = useState('');
  const [examDuration, setExamDuration] = useState('30');
  const [examStartsLocal, setExamStartsLocal] = useState('');
  const [examEndsLocal, setExamEndsLocal] = useState('');
  const [questions, setQuestions] = useState<CreateExamQuestionInput[]>([]);
  const [examSubmitting, setExamSubmitting] = useState(false);
  const [examModalError, setExamModalError] = useState<string | null>(null);

  // Exam results modal
  const [resultsOpen, setResultsOpen] = useState(false);
  const [resultsLoading, setResultsLoading] = useState(false);
  const [resultsError, setResultsError] = useState<string | null>(null);
  const [resultsData, setResultsData] = useState<TeacherExamResultsData | null>(null);

  // Materials state
  const [materials, setMaterials] = useState<LearningMaterialItem[]>([]);
  const [materialsLoading, setMaterialsLoading] = useState(true);
  const [materialsError, setMaterialsError] = useState<string | null>(null);
  const [matTitle, setMatTitle] = useState('');
  const [matDesc, setMatDesc] = useState('');
  const [matFile, setMatFile] = useState<File | null>(null);
  const [matUploading, setMatUploading] = useState(false);
  const [matActionError, setMatActionError] = useState<string | null>(null);

  const reloadExams = useCallback(async () => {
    setExamsLoading(true);
    setExamsError(null);
    const res = await examService.getTeacherOnlineExams(groupId);
    if (res.error || !res.data) {
      setExamsError(res.error || 'Failed to load exams.');
    } else {
      setExams(res.data);
    }
    setExamsLoading(false);
  }, [groupId]);

  const reloadMaterials = useCallback(async () => {
    setMaterialsLoading(true);
    setMaterialsError(null);
    const res = await learningMaterialService.getTeacherMaterials(groupId);
    if (res.error || !res.data) {
      setMaterialsError(res.error || 'Failed to load materials.');
    } else {
      setMaterials(res.data);
    }
    setMaterialsLoading(false);
  }, [groupId]);

  useEffect(() => {
    let active = true;
    examService
      .getTeacherOnlineExams(groupId)
      .then((res) => {
        if (!active) return;
        if (res.error || !res.data) {
          setExamsError(res.error || null);
        } else {
          setExamsError(null);
          setExams(res.data);
        }
        setExamsLoading(false);
      })
      .catch(() => {
        if (active) setExamsLoading(false);
      });

    learningMaterialService
      .getTeacherMaterials(groupId)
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
  }, [groupId]);

  const openCreateModal = () => {
    const today = getCairoDateString();
    setExamTitle('');
    setExamDesc('');
    setExamDuration('30');
    setExamStartsLocal(`${today}T08:00`);
    setExamEndsLocal(`${today}T23:59`);
    setQuestions([
      {
        question_type: 'mcq',
        prompt: '',
        options: ['', ''],
        correct_option_index: 0,
        points: 5,
      },
    ]);
    setExamModalError(null);
    setCreateOpen(true);
  };

  const handleQuestionTypeChange = (index: number, nextType: ExamQuestionType) => {
    setQuestions((prev) =>
      prev.map((q, idx) => {
        if (idx !== index) return q;
        if (nextType === 'true_false') {
          return {
            ...q,
            question_type: 'true_false',
            options: [t('trueOptionDefault'), t('falseOptionDefault')],
            correct_option_index: 0,
          };
        }
        return {
          ...q,
          question_type: 'mcq',
          options: q.options.length >= 2 ? q.options : ['', ''],
          correct_option_index: 0,
        };
      })
    );
  };

  const handleCreateExamSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (disabled || examSubmitting) return;

    const startsIso = cairoDateTimeLocalToIso(examStartsLocal);
    const endsIso = cairoDateTimeLocalToIso(examEndsLocal);
    if (!startsIso || !endsIso || new Date(endsIso) <= new Date(startsIso)) {
      setExamModalError(t('errExamFieldsRequired'));
      return;
    }

    const durationMins = Number.parseInt(examDuration, 10);
    if (!Number.isInteger(durationMins) || durationMins < 1 || durationMins > 300) {
      setExamModalError(t('errExamDurationExceedsWindow'));
      return;
    }

    setExamSubmitting(true);
    setExamModalError(null);

    const res = await examService.createOnlineExam({
      groupId,
      title: examTitle,
      description: examDesc || null,
      durationMinutes: durationMins,
      startsAtIso: startsIso,
      endsAtIso: endsIso,
      questions,
    });

    setExamSubmitting(false);
    if (res.error) {
      const rawErr = res.error;
      setExamModalError(
        rawErr.includes('EXAM_END_IN_PAST')
          ? t('errExamEndInPast')
          : rawErr.includes('EXAM_DURATION_EXCEEDS_WINDOW')
            ? t('errExamDurationExceedsWindow')
            : rawErr.includes('QUESTIONS')
              ? t('errExamQuestionsInvalid')
              : rawErr
      );
      return;
    }

    setCreateOpen(false);
    await reloadExams();
  };

  const handleOpenResults = async (examId: string) => {
    setResultsOpen(true);
    setResultsLoading(true);
    setResultsError(null);
    setResultsData(null);

    const res = await examService.getTeacherExamResults(examId);
    setResultsLoading(false);
    if (res.error || !res.data) {
      setResultsError(res.error || 'Failed to load exam results.');
      return;
    }
    setResultsData(res.data);
  };

  const handleSelectMaterialFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    if (!file) return;
    const validation = validateLearningMaterialFile(file);
    if (!validation.valid) {
      setMatActionError(
        validation.errorCode === 'TOO_LARGE'
          ? 'File exceeds the 10 MB size limit.'
          : 'Only PDF, PNG, JPEG, or WEBP files are allowed.'
      );
      e.target.value = '';
      return;
    }
    setMatActionError(null);
    setMatFile(file);
  };

  const handleUploadMaterial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (disabled || matUploading || !matFile) return;

    setMatUploading(true);
    setMatActionError(null);

    const res = await learningMaterialService.uploadAndCreateMaterial({
      groupId,
      title: matTitle,
      description: matDesc || null,
      file: matFile,
    });

    setMatUploading(false);
    if (res.error) {
      setMatActionError(res.error);
      return;
    }

    setMatTitle('');
    setMatDesc('');
    setMatFile(null);
    await reloadMaterials();
  };

  const handleOpenMaterial = async (id: string) => {
    setMatActionError(null);
    const res = await learningMaterialService.openLearningMaterial(id);
    if (res.error || !res.data) {
      setMatActionError(res.error || 'Unable to open learning material.');
      return;
    }
    window.open(res.data.signedUrl, '_blank', 'noopener,noreferrer');
  };

  const handleDeleteMaterial = async (id: string) => {
    if (disabled) return;
    setMatActionError(null);
    const res = await learningMaterialService.deleteTeacherMaterial(id);
    if (res.error) {
      setMatActionError(res.error);
      return;
    }
    await reloadMaterials();
  };

  return (
    <section
      data-testid="teacher-exams-materials-section"
      className="rounded-2xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 p-6 space-y-5 shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E6E8E2] dark:border-slate-800 pb-4">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[#D8E8DC]/70 dark:bg-teal-950/70 text-[#174E50] dark:text-teal-300 flex items-center justify-center shrink-0">
            <BookOpenCheck className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-extrabold text-[#17213B] dark:text-white">
              {subTab === 'exams' ? t('onlineExamsHeading') : t('learningMaterialsHeading')}
            </h3>
            <p className="text-xs text-[#64748B] dark:text-slate-400">{groupName}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="teacher-exams-subtab"
            onClick={() => setSubTab('exams')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
              subTab === 'exams'
                ? 'bg-[#174E50] text-white'
                : 'bg-[#F8F7F2] dark:bg-slate-800 text-[#64748B] dark:text-slate-300'
            }`}
          >
            {t('onlineExamsHeading')}
          </button>
          <button
            type="button"
            data-testid="teacher-materials-subtab"
            onClick={() => setSubTab('materials')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
              subTab === 'materials'
                ? 'bg-[#174E50] text-white'
                : 'bg-[#F8F7F2] dark:bg-slate-800 text-[#64748B] dark:text-slate-300'
            }`}
          >
            {t('learningMaterialsHeading')}
          </button>
        </div>
      </div>

      {subTab === 'exams' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => void reloadExams()}
              disabled={examsLoading}
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 text-[#26334A] dark:text-slate-200 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${examsLoading ? 'animate-spin' : ''}`} />
              <span>{t('reloadExamsBtn')}</span>
            </button>
            <button
              type="button"
              data-testid="open-create-exam-btn"
              onClick={openCreateModal}
              disabled={disabled}
              className="inline-flex items-center gap-1.5 text-xs font-bold px-4 py-2 rounded-xl bg-[#174E50] hover:bg-[#123d3f] text-white cursor-pointer disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{t('createExamBtn')}</span>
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
            <div className="space-y-2.5">
              {exams.map((exam) => (
                <div
                  key={exam.id}
                  data-testid={`teacher-exam-card-${exam.id}`}
                  className="rounded-xl border border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/60 dark:bg-[#0D1520] p-4 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-[#17213B] dark:text-white">
                        {exam.title}
                      </span>
                      <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#D8E8DC] dark:bg-teal-950 text-[#174E50] dark:text-teal-300">
                        {exam.question_count} · {exam.total_points} pts
                      </span>
                    </div>
                    <p className="text-xs text-[#64748B] dark:text-slate-400">
                      <Clock className="w-3 h-3 inline me-1" />
                      {exam.duration_minutes}m · {formatCairoDateTime(exam.starts_at, language)} →{' '}
                      {formatCairoDateTime(exam.ends_at, language)}
                    </p>
                    <p className="text-[11px] text-[#64748B] dark:text-slate-400">
                      {t('examSubmittedBadge')}: {exam.submitted_count}
                      {exam.average_score !== null
                        ? ` · ${t('groupAverageLabel')}: ${exam.average_score}/${exam.total_points}`
                        : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    data-testid={`view-exam-results-btn-${exam.id}`}
                    onClick={() => void handleOpenResults(exam.id)}
                    className="inline-flex items-center gap-1.5 text-xs font-bold px-3.5 py-2 rounded-xl border border-[#174E50]/30 dark:border-teal-700 text-[#174E50] dark:text-teal-300 bg-white dark:bg-[#131E2B] hover:bg-[#D8E8DC]/40 cursor-pointer"
                  >
                    <BarChart3 className="w-3.5 h-3.5" />
                    <span>{t('viewExamResultsBtn')}</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => void reloadMaterials()}
              disabled={materialsLoading}
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 text-[#26334A] dark:text-slate-200 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${materialsLoading ? 'animate-spin' : ''}`} />
              <span>{t('reloadMaterialsBtn')}</span>
            </button>
          </div>

          {matActionError && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{matActionError}</span>
            </div>
          )}

          {materialsError && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs">
              {materialsError}
            </div>
          )}

          <form
            onSubmit={(e) => void handleUploadMaterial(e)}
            className="rounded-xl border border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/60 dark:bg-[#0D1520] p-4 space-y-3 text-xs"
          >
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-[#64748B] dark:text-slate-300 mb-1" htmlFor="materialTitleInput">
                  {t('materialTitleLabel')}
                </label>
                <input
                  id="materialTitleInput"
                  type="text"
                  required
                  minLength={2}
                  maxLength={160}
                  value={matTitle}
                  onChange={(e) => setMatTitle(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B] text-[#17213B] dark:text-white"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#64748B] dark:text-slate-300 mb-1" htmlFor="materialDescInput">
                  {t('materialDescLabel')}
                </label>
                <input
                  id="materialDescInput"
                  type="text"
                  value={matDesc}
                  onChange={(e) => setMatDesc(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B] text-[#17213B] dark:text-white"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 px-3 py-2 rounded-xl border border-dashed border-[#174E50]/40 dark:border-teal-700 bg-white dark:bg-[#131E2B] text-[#174E50] dark:text-teal-300 font-semibold cursor-pointer">
                <FolderOpen className="w-4 h-4" />
                <span>{matFile ? `${matFile.name} (${formatMaterialSize(matFile.size)})` : t('materialChooseFileBtn')}</span>
                <input
                  data-testid="material-file-input"
                  type="file"
                  accept=".pdf,application/pdf,image/png,image/jpeg,image/webp"
                  onChange={handleSelectMaterialFile}
                  className="hidden"
                />
              </label>
              <button
                type="submit"
                data-testid="upload-material-submit-btn"
                disabled={disabled || matUploading || !matFile}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#174E50] hover:bg-[#123d3f] text-white font-bold cursor-pointer disabled:opacity-50"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{matUploading ? t('uploadingMaterialBtn') : t('uploadMaterialBtn')}</span>
              </button>
            </div>
          </form>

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
                  data-testid={`teacher-material-row-${m.id}`}
                  className="rounded-xl border border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/60 dark:bg-[#0D1520] p-3.5 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <FileText className="w-4 h-4 text-[#174E50] dark:text-teal-300" />
                      <span className="text-xs font-bold text-[#17213B] dark:text-white">{m.title}</span>
                    </div>
                    <p className="text-[11px] text-[#64748B] dark:text-slate-400">
                      {m.file_name} ({formatMaterialSize(m.file_size_bytes)})
                      {m.description ? ` · ${m.description}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      data-testid={`open-teacher-material-btn-${m.id}`}
                      onClick={() => void handleOpenMaterial(m.id)}
                      className="inline-flex items-center gap-1 text-xs font-semibold px-3 py-1.5 rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-slate-800 text-[#174E50] dark:text-teal-300 cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>{t('openMaterialBtn')}</span>
                    </button>
                    <button
                      type="button"
                      data-testid={`delete-teacher-material-btn-${m.id}`}
                      onClick={() => void handleDeleteMaterial(m.id)}
                      disabled={disabled}
                      aria-label={t('deleteMaterialBtn')}
                      className="p-1.5 rounded-lg border border-[#E6E8E2] dark:border-slate-700 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Create Online Exam Modal */}
      {createOpen && (
        <div
          data-testid="create-exam-modal"
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
        >
          <div className="bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#17213B] dark:text-white">
                {t('createExamModalTitle')}
              </h3>
              <button
                type="button"
                onClick={() => !examSubmitting && setCreateOpen(false)}
                className="p-1.5 rounded-lg text-[#64748B] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {examModalError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold">
                {examModalError}
              </div>
            )}

            <form onSubmit={(e) => void handleCreateExamSubmit(e)} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[#64748B] dark:text-slate-300 mb-1" htmlFor="onlineExamTitleInput">
                    {t('examTitleLabel')}
                  </label>
                  <input
                    id="onlineExamTitleInput"
                    type="text"
                    required
                    minLength={2}
                    maxLength={160}
                    value={examTitle}
                    onChange={(e) => setExamTitle(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#64748B] dark:text-slate-300 mb-1" htmlFor="onlineExamDurationInput">
                    {t('examDurationLabel')}
                  </label>
                  <input
                    id="onlineExamDurationInput"
                    type="number"
                    min={1}
                    max={300}
                    required
                    value={examDuration}
                    onChange={(e) => setExamDuration(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#64748B] dark:text-slate-300 mb-1" htmlFor="onlineExamStartsInput">
                    {t('examStartsAtLabel')}
                  </label>
                  <input
                    id="onlineExamStartsInput"
                    type="datetime-local"
                    required
                    value={examStartsLocal}
                    onChange={(e) => setExamStartsLocal(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#64748B] dark:text-slate-300 mb-1" htmlFor="onlineExamEndsInput">
                    {t('examEndsAtLabel')}
                  </label>
                  <input
                    id="onlineExamEndsInput"
                    type="datetime-local"
                    required
                    value={examEndsLocal}
                    onChange={(e) => setExamEndsLocal(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-[#64748B] dark:text-slate-300 mb-1" htmlFor="onlineExamDescInput">
                  {t('examDescriptionLabel')}
                </label>
                <input
                  id="onlineExamDescInput"
                  type="text"
                  value={examDesc}
                  onChange={(e) => setExamDesc(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white"
                />
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-[#17213B] dark:text-white">
                    {t('examQuestionsHeading')} ({questions.length})
                  </span>
                  <button
                    type="button"
                    data-testid="add-exam-question-btn"
                    onClick={() =>
                      setQuestions((prev) => [
                        ...prev,
                        {
                          question_type: 'mcq',
                          prompt: '',
                          options: ['', ''],
                          correct_option_index: 0,
                          points: 5,
                        },
                      ])
                    }
                    className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-[#D8E8DC] dark:bg-teal-950 text-[#174E50] dark:text-teal-300 font-bold cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{t('addQuestionBtn')}</span>
                  </button>
                </div>

                {questions.map((q, qIdx) => (
                  <div
                    key={qIdx}
                    className="rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-[#F8F7F2]/60 dark:bg-[#0D1520] p-3.5 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-[#174E50] dark:text-teal-300">#{qIdx + 1}</span>
                        <select
                          aria-label={`${t('questionTypeLabel')} ${qIdx + 1}`}
                          value={q.question_type}
                          onChange={(e) => handleQuestionTypeChange(qIdx, e.target.value as ExamQuestionType)}
                          className="px-2.5 py-1 rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B]"
                        >
                          <option value="mcq">{t('questionTypeMcq')}</option>
                          <option value="true_false">{t('questionTypeTrueFalse')}</option>
                        </select>
                        <input
                          type="number"
                          aria-label={`${t('questionPointsLabel')} ${qIdx + 1}`}
                          min={1}
                          max={100}
                          required
                          value={q.points}
                          onChange={(e) => {
                            const val = Number.parseFloat(e.target.value) || 1;
                            setQuestions((prev) =>
                              prev.map((item, i) => (i === qIdx ? { ...item, points: val } : item))
                            );
                          }}
                          className="w-20 px-2 py-1 rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B]"
                        />
                      </div>
                      {questions.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setQuestions((prev) => prev.filter((_, i) => i !== qIdx))}
                          className="text-rose-600 font-semibold hover:underline cursor-pointer"
                        >
                          {t('removeQuestionBtn')}
                        </button>
                      )}
                    </div>

                    <input
                      type="text"
                      required
                      placeholder={`${t('questionPromptLabel')} ${qIdx + 1}`}
                      value={q.prompt}
                      onChange={(e) =>
                        setQuestions((prev) =>
                          prev.map((item, i) => (i === qIdx ? { ...item, prompt: e.target.value } : item))
                        )
                      }
                      className="w-full px-3 py-2 rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B]"
                    />

                    <div className="space-y-1.5">
                      <p className="text-[11px] font-semibold text-[#64748B] dark:text-slate-400">
                        {t('questionOptionsLabel')}
                      </p>
                      {q.options.map((opt, optIdx) => (
                        <div key={optIdx} className="flex items-center gap-2">
                          <input
                            type="radio"
                            name={`correct-${qIdx}`}
                            checked={q.correct_option_index === optIdx}
                            onChange={() =>
                              setQuestions((prev) =>
                                prev.map((item, i) =>
                                  i === qIdx ? { ...item, correct_option_index: optIdx } : item
                                )
                              )
                            }
                          />
                          <input
                            type="text"
                            required
                            value={opt}
                            readOnly={q.question_type === 'true_false'}
                            placeholder={`Option ${optIdx + 1}`}
                            onChange={(e) =>
                              setQuestions((prev) =>
                                prev.map((item, i) =>
                                  i === qIdx
                                    ? {
                                        ...item,
                                        options: item.options.map((o, oi) =>
                                          oi === optIdx ? e.target.value : o
                                        ),
                                      }
                                    : item
                                )
                              )
                            }
                            className="flex-1 px-3 py-1.5 rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B]"
                          />
                        </div>
                      ))}
                      {q.question_type === 'mcq' && q.options.length < 6 && (
                        <button
                          type="button"
                          onClick={() =>
                            setQuestions((prev) =>
                              prev.map((item, i) =>
                                i === qIdx ? { ...item, options: [...item.options, ''] } : item
                              )
                            )
                          }
                          className="text-[11px] font-bold text-[#174E50] dark:text-teal-300 hover:underline cursor-pointer"
                        >
                          + {t('addOptionBtn')}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  disabled={examSubmitting}
                  className="px-4 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 font-semibold text-[#64748B] dark:text-slate-300 cursor-pointer"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  data-testid="publish-exam-submit-btn"
                  disabled={examSubmitting}
                  className="px-4 py-2 rounded-xl bg-[#174E50] hover:bg-[#123d3f] text-white font-bold cursor-pointer disabled:opacity-50"
                >
                  {examSubmitting ? t('publishingExamBtn') : t('publishExamBtn')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Teacher Exam Results Modal */}
      {resultsOpen && (
        <div
          data-testid="exam-results-modal"
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 rounded-2xl w-full max-w-xl max-h-[85vh] overflow-y-auto p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#17213B] dark:text-white">
                {resultsData?.title || t('examResultsModalTitle')}
              </h3>
              <button
                type="button"
                onClick={() => setResultsOpen(false)}
                className="p-1.5 rounded-lg text-[#64748B] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {resultsLoading ? (
              <p className="text-xs text-[#64748B] dark:text-slate-400 py-6 text-center">
                {t('loadingPlaceholder')}
              </p>
            ) : resultsError ? (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 text-xs">
                {resultsError}
              </div>
            ) : resultsData ? (
              <div className="space-y-3 text-xs">
                <div className="p-3 rounded-xl bg-[#D8E8DC]/50 dark:bg-teal-950/40 font-bold text-[#174E50] dark:text-teal-300">
                  {t('groupAverageLabel')}:{' '}
                  {resultsData.average_score !== null
                    ? `${resultsData.average_score} / ${resultsData.total_points}`
                    : '—'}
                </div>
                <div className="space-y-2">
                  {resultsData.results.map((r) => (
                    <div
                      key={r.student_id}
                      className="rounded-xl border border-[#E6E8E2] dark:border-slate-800 p-3 flex items-center justify-between gap-2"
                    >
                      <div>
                        <p className="font-bold text-[#17213B] dark:text-white">{r.student_name}</p>
                        <p className="text-[11px] font-mono text-[#64748B] dark:text-slate-400">
                          {r.student_code}
                        </p>
                      </div>
                      <div className="text-end">
                        {r.attempt_status === 'submitted' && r.score !== null ? (
                          <span className="font-bold text-emerald-700 dark:text-emerald-300">
                            {r.score} / {r.max_score} ({r.percentage}%)
                          </span>
                        ) : (
                          <span className="text-[#64748B] dark:text-slate-400">{r.attempt_status}</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
};
