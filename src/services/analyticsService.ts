import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import type { ServiceResult } from './adminService';
import { parseRpcPayload } from './portalPayloadValidation';

export type BadgeKey =
  | 'first_step'
  | 'punctual_streak'
  | 'homework_hero'
  | 'exam_challenger'
  | 'honor_roll'
  | 'star_bonus'
  | 'centurion';

export interface BonusAwardHistoryItem {
  id: string;
  points: number;
  reason: string;
  awarded_by_name: string;
  created_at: string;
}

export interface StudentGamificationBreakdown {
  total_points: number;
  level: number;
  next_level_points: number;
  attendance_streak: number;
  attendance_points: number;
  assignment_points: number;
  exam_points: number;
  excellence_points: number;
  bonus_points: number;
  present_count: number;
  late_count: number;
  absent_count: number;
  attendance_rate: number | null;
  assignments_submitted: number;
  exams_completed: number;
  grades_count: number;
  high_score_count: number;
  average_grade_pct: number | null;
  badges: BadgeKey[];
  recent_bonuses: BonusAwardHistoryItem[];
}

export interface AttendanceTrendPoint {
  date: string;
  present_count: number;
  late_count: number;
  absent_count: number;
  total_count: number;
  attendance_rate: number;
}

export interface GroupPerformancePoint {
  group_id: string;
  group_name: string;
  student_count: number;
  attendance_rate: number | null;
  average_grade_pct: number | null;
}

export interface GradeDistributionSummary {
  excellent_85_plus: number;
  good_70_84: number;
  fair_50_69: number;
  needs_support_below_50: number;
}

export interface AtRiskStudentItem {
  student_id: string;
  student_name: string;
  student_code: string;
  group_name: string;
  attendance_rate: number | null;
  average_grade_pct: number | null;
  absent_count: number;
}

export interface StudentAnalyticsReportRow {
  student_id: string;
  student_name: string;
  student_code: string;
  group_name: string;
  status: 'active' | 'suspended' | 'graduated' | string;
  present_count: number;
  late_count: number;
  absent_count: number;
  attendance_rate: number | null;
  grades_count: number;
  average_grade_pct: number | null;
  assignments_submitted: number;
  exams_submitted: number;
  bonus_points: number;
  total_points: number;
  level: number;
  attendance_streak: number;
  badges: BadgeKey[];
}

export interface AdminTopStudentItem {
  student_id: string;
  student_name: string;
  student_code: string;
  group_name: string;
  total_points: number;
  level: number;
  attendance_streak: number;
  attendance_rate: number | null;
  average_grade_pct: number | null;
  bonus_points: number;
  badges: BadgeKey[];
}

export interface AdminAnalyticsReport {
  window_days: number;
  filter_group_id: string | null;
  generated_at: string;
  summary: {
    total_students: number;
    active_students: number;
    suspended_students: number;
    total_teachers: number;
    total_groups: number;
    total_rooms: number;
    attendance_rate: number | null;
    average_grade_pct: number | null;
    assignments_published: number;
    assignment_submissions: number;
    online_exams_count: number;
    exam_attempts_submitted: number;
    total_bonus_points: number;
  };
  attendance_trend: AttendanceTrendPoint[];
  group_performance: GroupPerformancePoint[];
  grade_distribution: GradeDistributionSummary;
  top_students: AdminTopStudentItem[];
  at_risk_students: AtRiskStudentItem[];
  student_report_rows: StudentAnalyticsReportRow[];
}

export interface TeacherLeaderboardItem {
  rank: number;
  student_id: string;
  student_name: string;
  student_code: string;
  total_points: number;
  level: number;
  attendance_streak: number;
  badges: BadgeKey[];
  attendance_rate: number | null;
  average_grade_pct: number | null;
  bonus_points: number;
}

export interface TeacherGroupAnalytics {
  group_id: string;
  group_name: string;
  window_days: number;
  generated_at: string;
  summary: {
    active_students: number;
    attendance_rate: number | null;
    average_grade_pct: number | null;
    assignments_count: number;
    online_exams_count: number;
    total_bonus_points: number;
  };
  attendance_trend: AttendanceTrendPoint[];
  leaderboard: TeacherLeaderboardItem[];
  at_risk_students: AtRiskStudentItem[];
  student_report_rows: StudentAnalyticsReportRow[];
}

export interface MaskedStudentLeaderboardEntry {
  rank: number;
  display_label: string;
  total_points: number;
  level: number;
  badges_count: number;
  is_current_student: boolean;
}

export interface StudentGamificationProfile {
  student_id: string;
  student_name: string;
  student_code: string;
  group_id: string | null;
  group_name: string | null;
  gamification: StudentGamificationBreakdown;
  my_rank: number | null;
  group_leaderboard: MaskedStudentLeaderboardEntry[];
}

export interface ParentChildGamification {
  student_id: string;
  student_name: string;
  student_code: string;
  group_name: string | null;
  gamification: StudentGamificationBreakdown;
}

export interface AwardBonusPointsResult {
  id: string;
  student_id: string;
  group_id: string | null;
  points: number;
  reason: string;
  created_at: string;
  student_total_points: number;
  student_level: number;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getErrMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string') {
    return err.message;
  }
  return fallback;
}

export const analyticsService = {
  async getAdminAnalyticsReport(
    days = 30,
    groupId: string | null = null
  ): Promise<ServiceResult<AdminAnalyticsReport>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    const cleanGroupId = groupId && groupId.trim() ? groupId.trim() : null;
    if (cleanGroupId && !UUID_REGEX.test(cleanGroupId)) {
      return { data: null, error: 'Valid group ID is required.' };
    }

    try {
      const { data, error } = await supabase.rpc('get_admin_analytics_report', {
        p_days: days,
        p_group_id: cleanGroupId,
      });
      if (error) {
        return { data: null, error: error.message || 'Unable to load center analytics.', code: error.code };
      }
      const payload = parseRpcPayload(data);
      if (!payload || typeof payload.summary !== 'object') {
        return { data: null, error: 'Unexpected analytics report payload.' };
      }
      return { data: payload as unknown as AdminAnalyticsReport, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Unable to load center analytics.') };
    }
  },

  async getTeacherGroupAnalytics(
    groupId: string,
    days = 30
  ): Promise<ServiceResult<TeacherGroupAnalytics>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    const cleanGroupId = (groupId || '').trim();
    if (!UUID_REGEX.test(cleanGroupId)) {
      return { data: null, error: 'Valid class group ID is required.' };
    }

    try {
      const { data, error } = await supabase.rpc('get_teacher_group_analytics', {
        p_group_id: cleanGroupId,
        p_days: days,
      });
      if (error) {
        return { data: null, error: error.message || 'Unable to load group analytics.', code: error.code };
      }
      const payload = parseRpcPayload(data);
      if (!payload || typeof payload.summary !== 'object') {
        return { data: null, error: 'Unexpected group analytics payload.' };
      }
      return { data: payload as unknown as TeacherGroupAnalytics, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Unable to load group analytics.') };
    }
  },

  async awardStudentBonusPoints(input: {
    studentId: string;
    points: number;
    reason: string;
  }): Promise<ServiceResult<AwardBonusPointsResult>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    const cleanStudentId = (input.studentId || '').trim();
    if (!UUID_REGEX.test(cleanStudentId)) {
      return { data: null, error: 'Valid student ID is required.' };
    }
    const numericPoints = Math.trunc(Number(input.points));
    if (!Number.isFinite(numericPoints) || numericPoints < 1 || numericPoints > 500) {
      return { data: null, error: 'Bonus points must be an integer between 1 and 500.' };
    }
    const cleanReason = (input.reason || '').trim();
    if (cleanReason.length < 2 || cleanReason.length > 200) {
      return { data: null, error: 'Bonus reason must be between 2 and 200 characters.' };
    }

    try {
      const { data, error } = await supabase.rpc('award_student_bonus_points', {
        p_student_id: cleanStudentId,
        p_points: numericPoints,
        p_reason: cleanReason,
      });
      if (error) {
        return { data: null, error: error.message || 'Unable to award bonus points.', code: error.code };
      }
      const payload = parseRpcPayload(data);
      if (!payload || typeof payload.id !== 'string') {
        return { data: null, error: 'Unexpected bonus award response.' };
      }
      return { data: payload as unknown as AwardBonusPointsResult, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Unable to award bonus points.') };
    }
  },

  async getStudentGamificationProfile(): Promise<ServiceResult<StudentGamificationProfile>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }

    try {
      const { data, error } = await supabase.rpc('get_student_gamification_profile');
      if (error) {
        return { data: null, error: error.message || 'Unable to load student achievements.', code: error.code };
      }
      const payload = parseRpcPayload(data);
      if (!payload || typeof payload.gamification !== 'object') {
        return { data: null, error: 'Unexpected student gamification payload.' };
      }
      return { data: payload as unknown as StudentGamificationProfile, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Unable to load student achievements.') };
    }
  },

  async getParentChildGamification(studentId: string): Promise<ServiceResult<ParentChildGamification>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    const cleanStudentId = (studentId || '').trim();
    if (!UUID_REGEX.test(cleanStudentId)) {
      return { data: null, error: 'Valid student ID is required.' };
    }

    try {
      const { data, error } = await supabase.rpc('get_parent_child_gamification', {
        p_student_id: cleanStudentId,
      });
      if (error) {
        return { data: null, error: error.message || 'Unable to load child achievements.', code: error.code };
      }
      const payload = parseRpcPayload(data);
      if (!payload || typeof payload.gamification !== 'object') {
        return { data: null, error: 'Unexpected child gamification payload.' };
      }
      return { data: payload as unknown as ParentChildGamification, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Unable to load child achievements.') };
    }
  },
};
