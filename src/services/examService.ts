import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import type { ServiceResult } from './adminService';
import { parseRpcPayload } from './portalPayloadValidation';

export type ExamQuestionType = 'mcq' | 'true_false';

export interface CreateExamQuestionInput {
  question_type: ExamQuestionType;
  prompt: string;
  options: string[];
  correct_option_index: number;
  points: number;
}

export interface TeacherExamSummary {
  id: string;
  group_id: string;
  title: string;
  description: string | null;
  duration_minutes: number;
  starts_at: string;
  ends_at: string;
  total_points: number;
  question_count: number;
  submitted_count: number;
  average_score: number | null;
  created_at: string;
}

export interface TeacherExamStudentResult {
  student_id: string;
  student_name: string;
  student_code: string;
  attempt_status: 'not_started' | 'in_progress' | 'submitted';
  score: number | null;
  max_score: number;
  percentage: number | null;
  submitted_at: string | null;
}

export interface TeacherExamResultsData {
  exam_id: string;
  title: string;
  total_points: number;
  average_score: number | null;
  results: TeacherExamStudentResult[];
}

export interface StudentExamSummary {
  id: string;
  group_id: string;
  group_name?: string | null;
  title: string;
  description: string | null;
  duration_minutes: number;
  starts_at: string;
  ends_at: string;
  total_points: number;
  question_count: number;
  attempt_id: string | null;
  attempt_status: 'not_started' | 'in_progress' | 'submitted';
  score: number | null;
  max_score: number;
  submitted_at: string | null;
  expires_at: string | null;
  last_saved_at?: string | null;
  answered_count?: number;
  is_open: boolean;
  is_ended: boolean;
  server_now: string;
}

export interface ExamQuestionPrompt {
  id: string;
  sort_order: number;
  question_type: ExamQuestionType;
  prompt: string;
  options: string[];
  points: number;
}

export interface ExamQuestionReviewItem {
  question_id: string;
  sort_order: number;
  question_type: ExamQuestionType;
  prompt: string;
  options: string[];
  points: number;
  correct_option_index: number;
  selected_option_index: number | null;
  is_correct: boolean;
  earned_points: number;
}

export interface StudentExamAttemptPayload {
  attempt_id: string;
  exam_id: string;
  title: string;
  description: string | null;
  duration_minutes: number;
  status: 'in_progress' | 'submitted';
  started_at: string;
  expires_at: string;
  submitted_at?: string | null;
  last_saved_at?: string | null;
  draft_version?: number;
  resumed?: boolean;
  auto_submitted_on_expiry?: boolean;
  server_now: string;
  score?: number | null;
  max_score: number;
  percentage?: number | null;
  answers?: Record<string, number>;
  questions: ExamQuestionPrompt[];
  review: ExamQuestionReviewItem[] | null;
}

export interface StudentExamSubmitResult {
  attempt_id: string;
  exam_id: string;
  status: 'submitted';
  submitted_at: string;
  score: number;
  max_score: number;
  percentage: number;
  review: ExamQuestionReviewItem[];
  auto_submitted_on_expiry?: boolean;
}

export interface StudentExamDraftSaveResult {
  saved: boolean;
  conflict?: boolean;
  reason?: 'ALREADY_SUBMITTED' | 'EXPIRED' | 'STALE_DRAFT_VERSION';
  status: 'in_progress' | 'submitted';
  attempt_id: string;
  last_saved_at?: string | null;
  submitted_at?: string | null;
  draft_version?: number;
  answered_count?: number;
  answers?: Record<string, number>;
  server_now: string;
  expires_at: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getErrMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string') {
    return err.message;
  }
  return fallback;
}

export const examService = {
  async createOnlineExam(input: {
    groupId: string;
    title: string;
    description?: string | null;
    durationMinutes: number;
    startsAtIso: string;
    endsAtIso: string;
    questions: CreateExamQuestionInput[];
  }): Promise<ServiceResult<{ id: string; title: string }>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    if (!UUID_REGEX.test(input.groupId.trim())) {
      return { data: null, error: 'Valid group ID is required.' };
    }
    if (input.questions.length < 1 || input.questions.length > 50) {
      return { data: null, error: 'An exam must include between 1 and 50 questions.' };
    }

    try {
      const { data, error } = await supabase.rpc('create_teacher_online_exam', {
        p_group_id: input.groupId.trim(),
        p_title: input.title.trim(),
        p_description: input.description?.trim() || null,
        p_duration_minutes: input.durationMinutes,
        p_starts_at: input.startsAtIso,
        p_ends_at: input.endsAtIso,
        p_questions: input.questions,
      });
      if (error) {
        return { data: null, error: error.message || 'Failed to create online exam.', code: error.code };
      }
      const payload = parseRpcPayload(data);
      if (!payload || typeof payload.id !== 'string') {
        return { data: null, error: 'Unexpected response creating exam.' };
      }
      return { data: { id: payload.id, title: String(payload.title ?? input.title) }, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to create online exam.') };
    }
  },

  async getTeacherOnlineExams(groupId: string): Promise<ServiceResult<TeacherExamSummary[]>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    if (!UUID_REGEX.test(groupId.trim())) {
      return { data: null, error: 'Valid group ID is required.' };
    }
    try {
      const { data, error } = await supabase.rpc('get_teacher_online_exams', {
        p_group_id: groupId.trim(),
      });
      if (error) {
        return { data: null, error: error.message || 'Failed to load exams.', code: error.code };
      }
      const rows = Array.isArray(data) ? (data as TeacherExamSummary[]) : [];
      return { data: rows, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to load exams.') };
    }
  },

  async getTeacherExamResults(examId: string): Promise<ServiceResult<TeacherExamResultsData>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    if (!UUID_REGEX.test(examId.trim())) {
      return { data: null, error: 'Valid exam ID is required.' };
    }
    try {
      const { data, error } = await supabase.rpc('get_teacher_exam_results', {
        p_exam_id: examId.trim(),
      });
      if (error) {
        return { data: null, error: error.message || 'Failed to load exam results.', code: error.code };
      }
      return { data: data as TeacherExamResultsData, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to load exam results.') };
    }
  },

  async getStudentOnlineExams(): Promise<ServiceResult<StudentExamSummary[]>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    try {
      const { data, error } = await supabase.rpc('get_student_online_exams');
      if (error) {
        return { data: null, error: error.message || 'Failed to load online exams.', code: error.code };
      }
      const rows = Array.isArray(data) ? (data as StudentExamSummary[]) : [];
      return { data: rows, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to load online exams.') };
    }
  },

  async startStudentExamAttempt(examId: string): Promise<ServiceResult<StudentExamAttemptPayload>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    if (!UUID_REGEX.test(examId.trim())) {
      return { data: null, error: 'Valid exam ID is required.' };
    }
    try {
      const { data, error } = await supabase.rpc('start_student_exam_attempt', {
        p_exam_id: examId.trim(),
      });
      if (error) {
        return { data: null, error: error.message || 'Failed to start online exam.', code: error.code };
      }
      return { data: data as StudentExamAttemptPayload, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to start online exam.') };
    }
  },

  async saveStudentExamDraft(
    attemptId: string,
    answers: Record<string, number>,
    expectedDraftVersion?: number
  ): Promise<ServiceResult<StudentExamDraftSaveResult>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    if (!UUID_REGEX.test(attemptId.trim())) {
      return { data: null, error: 'Valid attempt ID is required.' };
    }
    try {
      const rpcParams: {
        p_attempt_id: string;
        p_answers: Record<string, number>;
        p_expected_draft_version?: number;
      } = {
        p_attempt_id: attemptId.trim(),
        p_answers: answers,
      };
      if (typeof expectedDraftVersion === 'number' && Number.isFinite(expectedDraftVersion)) {
        rpcParams.p_expected_draft_version = Math.trunc(expectedDraftVersion);
      }

      const { data, error } = await supabase.rpc('save_student_exam_draft', rpcParams);
      if (error) {
        return { data: null, error: error.message || 'Failed to save exam draft.', code: error.code };
      }
      return { data: data as StudentExamDraftSaveResult, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to save exam draft.') };
    }
  },

  async submitStudentExamAttempt(
    attemptId: string,
    answers: Record<string, number>
  ): Promise<ServiceResult<StudentExamSubmitResult>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    if (!UUID_REGEX.test(attemptId.trim())) {
      return { data: null, error: 'Valid attempt ID is required.' };
    }
    try {
      const { data, error } = await supabase.rpc('submit_student_exam_attempt', {
        p_attempt_id: attemptId.trim(),
        p_answers: answers,
      });
      if (error) {
        return { data: null, error: error.message || 'Failed to submit exam attempt.', code: error.code };
      }
      return { data: data as StudentExamSubmitResult, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to submit exam attempt.') };
    }
  },
};
