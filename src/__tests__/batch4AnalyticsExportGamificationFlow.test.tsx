// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Session, Subscription, User } from '@supabase/supabase-js';
import App from '../App';
import { supabase } from '../lib/supabaseClient';
import * as supabaseClientModule from '../lib/supabaseClient';
import { adminService } from '../services/adminService';
import { attendanceService } from '../services/attendanceService';
import { accountLinkingService } from '../services/accountLinkingService';
import { analyticsService, type StudentAnalyticsReportRow } from '../services/analyticsService';
import { buildPrintableReportHtml, buildStudentReportCsv } from '../services/reportExport';
import { notificationService } from '../services/notificationService';
import { scheduleService } from '../services/scheduleService';
import { teacherPortalService } from '../services/teacherPortalService';
import { studentPortalService } from '../services/studentPortalService';
import { parentPortalService } from '../services/parentPortalService';
import { examService } from '../services/examService';
import { learningMaterialService } from '../services/learningMaterialService';

global.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
};

function makeSession(id: string, email: string): Session {
  return {
    user: { id, email } as User,
    access_token: `tok-${id}`,
  } as Session;
}

function makeSub(): Subscription {
  return { unsubscribe: vi.fn() } as unknown as Subscription;
}

function mockPortalAuthSession(
  id: string,
  email: string,
  role: 'admin' | 'teacher' | 'student' | 'parent',
  fullName: string
) {
  const session = makeSession(id, email);
  vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
  vi.spyOn(supabase.auth, 'onAuthStateChange').mockImplementation(() => ({
    data: { subscription: makeSub() },
  }));
  vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
    data: { session },
    error: null,
  });
  vi.spyOn(supabase, 'from').mockImplementation((() => ({
    select: () => ({
      eq: () => ({
        maybeSingle: async () => ({
          data: { id, email, role, full_name: fullName },
          error: null,
        }),
        single: async () => ({
          data: { id, email, role, full_name: fullName },
          error: null,
        }),
      }),
    }),
  })) as unknown as typeof supabase.from);
}

describe('Batch 4 UI & Export Flows: Analytics Dashboard, Excel/PDF Export & Gamification', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage?.clear();
    window.history.replaceState({}, '', '/');
    vi.spyOn(notificationService, 'getMyNotifications').mockResolvedValue({
      data: { unread_count: 0, notifications: [] },
      error: null,
    });
    vi.spyOn(notificationService, 'subscribeToNotificationMarkers').mockReturnValue(() => {});
  });

  afterEach(() => {
    window.sessionStorage?.clear();
    window.history.replaceState({}, '', '/');
    vi.restoreAllMocks();
  });

  it('1. Builds UTF-8 BOM CSV with formula neutralization and XSS-safe RTL/LTR printable HTML', () => {
    const sampleRow: StudentAnalyticsReportRow = {
      student_id: 's-1',
      student_name: ' =2+2 <script>alert(1)</script>',
      student_code: 'ET-101',
      group_name: 'Physics A',
      status: 'active',
      present_count: 5,
      late_count: 0,
      absent_count: 1,
      attendance_rate: 83.3,
      grades_count: 2,
      average_grade_pct: 90,
      assignments_submitted: 2,
      exams_submitted: 1,
      bonus_points: 15,
      total_points: 135,
      level: 2,
      attendance_streak: 3,
      badges: ['first_step', 'punctual_streak', 'centurion'],
    };

    const csv = buildStudentReportCsv([sampleRow], 'Monthly Report', 'ar');
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain('"\' =2+2 <script>alert(1)</script>"');
    expect(csv).toContain('"135"');

    const html = buildPrintableReportHtml({
      title: 'تقرير <مركز> السنتر',
      subtitle: 'آخر 30 يومًا',
      generatedAt: '2026-11-27 18:00',
      language: 'ar',
      summaryCards: [{ label: 'نسبة الحضور', value: '83.3%' }],
      rows: [sampleRow],
    });
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('تقرير &lt;مركز&gt; السنتر');
  });

  it('2. Admin Analytics tab loads KPIs, exports CSV & printable PDF, and awards bonus points', async () => {
    const user = userEvent.setup();
    mockPortalAuthSession('adm-1', 'admin@edutrack.local', 'admin', 'Demo Admin');

    vi.spyOn(adminService, 'getDashboardOverview').mockResolvedValue({
      data: {
        stats: {
          totalStudents: { value: '12', change: 'Active' },
          teachers: { value: '2', change: 'Active' },
          activeClasses: { value: '2', change: 'Active' },
          attendanceToday: { value: '10', change: '10 today' },
        },
        weeklyAttendance: [],
        recentActivities: [],
        studentAttendance: [],
      },
      error: null,
    });
    vi.spyOn(adminService, 'getClasses').mockResolvedValue({
      data: [
        {
          id: 'g-1',
          name: 'Physics Group A',
          grade_level: 'Grade 10',
          teacher_id: 't-1',
          teacher_name: 'Mr. Rami',
          subject: 'Physics',
          room: 'Hall A',
          capacity: 30,
          enrolled_count: 1,
          schedule: 'Sun 16:00',
          created_at: '2026-11-27T10:00:00Z',
        },
      ],
      error: null,
    });
    vi.spyOn(adminService, 'getStudents').mockResolvedValue({ data: [], error: null });
    vi.spyOn(adminService, 'getTeachers').mockResolvedValue({ data: [], error: null });
    vi.spyOn(attendanceService, 'getGroupRosterAttendance').mockResolvedValue({ data: [], error: null });
    vi.spyOn(accountLinkingService, 'getProfilesByRole').mockResolvedValue({ data: [], error: null });
    vi.spyOn(accountLinkingService, 'getParentStudentLinks').mockResolvedValue({ data: [], error: null });

    const analyticsSpy = vi.spyOn(analyticsService, 'getAdminAnalyticsReport').mockResolvedValue({
      data: {
        window_days: 30,
        filter_group_id: null,
        generated_at: '2026-11-27T16:00:00Z',
        summary: {
          total_students: 12,
          active_students: 11,
          suspended_students: 1,
          total_teachers: 2,
          total_groups: 2,
          total_rooms: 2,
          attendance_rate: 88.5,
          average_grade_pct: 84.0,
          assignments_published: 4,
          assignment_submissions: 10,
          online_exams_count: 2,
          exam_attempts_submitted: 9,
          total_bonus_points: 45,
        },
        attendance_trend: [
          { date: '2026-11-26', present_count: 10, late_count: 1, absent_count: 1, total_count: 12, attendance_rate: 91.7 },
        ],
        group_performance: [
          { group_id: 'g-1', group_name: 'Physics Group A', student_count: 11, attendance_rate: 88.5, average_grade_pct: 84 },
        ],
        grade_distribution: {
          excellent_85_plus: 5,
          good_70_84: 3,
          fair_50_69: 1,
          needs_support_below_50: 1,
        },
        top_students: [
          {
            student_id: 'st-1',
            student_name: 'Youssef Tariq',
            student_code: 'ET-101',
            group_name: 'Physics Group A',
            total_points: 120,
            level: 2,
            attendance_streak: 4,
            attendance_rate: 95,
            average_grade_pct: 92,
            bonus_points: 20,
            badges: ['first_step', 'punctual_streak', 'centurion'],
          },
        ],
        at_risk_students: [
          {
            student_id: 'st-risk',
            student_name: 'Karim Adel',
            student_code: 'ET-202',
            group_name: 'Physics Group A',
            attendance_rate: 55,
            average_grade_pct: 48,
            absent_count: 5,
          },
        ],
        student_report_rows: [
          {
            student_id: 'st-1',
            student_name: 'Youssef Tariq',
            student_code: 'ET-101',
            group_name: 'Physics Group A',
            status: 'active',
            present_count: 9,
            late_count: 1,
            absent_count: 0,
            attendance_rate: 100,
            grades_count: 3,
            average_grade_pct: 92,
            assignments_submitted: 2,
            exams_submitted: 1,
            bonus_points: 20,
            total_points: 120,
            level: 2,
            attendance_streak: 4,
            badges: ['first_step', 'punctual_streak', 'centurion'],
          },
        ],
      },
      error: null,
    });

    const bonusSpy = vi.spyOn(analyticsService, 'awardStudentBonusPoints').mockResolvedValue({
      data: {
        id: 'bp-1',
        student_id: 'st-1',
        group_id: 'g-1',
        points: 25,
        reason: 'Top quiz performance',
        created_at: '2026-11-27T16:10:00Z',
        student_total_points: 145,
        student_level: 2,
      },
      error: null,
    });

    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    const createObjectUrlMock = vi.fn(() => 'blob:mock-csv');
    const revokeObjectUrlMock = vi.fn();
    URL.createObjectURL = createObjectUrlMock;
    URL.revokeObjectURL = revokeObjectUrlMock;

    try {
      const fakePopup = {
        document: { open: vi.fn(), write: vi.fn(), close: vi.fn() },
        focus: vi.fn(),
        print: vi.fn(),
      } as unknown as Window;
      const openSpy = vi.spyOn(window, 'open').mockReturnValue(fakePopup);

      render(<App />);
      await waitFor(() => expect(screen.getByTestId('admin-nav-analytics')).toBeDefined());
      await user.click(screen.getByTestId('admin-nav-analytics'));

      await waitFor(() => {
        expect(analyticsSpy).toHaveBeenCalled();
        expect(screen.getByTestId('admin-analytics-kpis').textContent).toContain('88.5%');
        expect(screen.getByTestId('admin-at-risk-section').textContent).toContain('Karim Adel');
      });

      // Export CSV & Printable PDF
      await user.click(screen.getByTestId('export-admin-csv-btn'));
      expect(createObjectUrlMock).toHaveBeenCalledTimes(1);

      await user.click(screen.getByTestId('export-admin-pdf-btn'));
      expect(openSpy).toHaveBeenCalled();
      expect(fakePopup.print).toHaveBeenCalledTimes(1);

      // Award Bonus Points
      await user.click(screen.getByTestId('award-bonus-btn-st-1'));
      await user.clear(screen.getByTestId('bonus-points-input'));
      await user.type(screen.getByTestId('bonus-points-input'), '25');
      await user.type(screen.getByTestId('bonus-reason-input'), 'Top quiz performance');
      await user.click(screen.getByTestId('bonus-submit-btn'));

      await waitFor(() => {
        expect(bonusSpy).toHaveBeenCalledWith({
          studentId: 'st-1',
          points: 25,
          reason: 'Top quiz performance',
        });
      });
    } finally {
      URL.createObjectURL = originalCreateObjectUrl;
      URL.revokeObjectURL = originalRevokeObjectUrl;
    }
  });

  it('3. Renders Teacher group leaderboard & bonus award, Student gamification & masked Top 5, and Parent child progress without peers', async () => {
    const user = userEvent.setup();

    // 3a. Teacher Portal
    mockPortalAuthSession('tch-u-1', 't1@edutrack.local', 'teacher', 'Mr. Rami Physics');
    vi.spyOn(teacherPortalService, 'getTeacherPortalContext').mockResolvedValue({
      data: {
        linked: true,
        teacher: { id: 't-1', full_name: 'Mr. Rami Physics', subject: 'Physics' },
        groups: [{ id: 'g-1', name: 'Physics Group A', grade_level: 'Grade 10', student_count: 2 }],
      },
      error: null,
    });
    vi.spyOn(teacherPortalService, 'getTeacherGroupStudents').mockResolvedValue({
      data: { group: { id: 'g-1', name: 'Physics Group A', grade_level: 'Grade 10' }, students: [] },
      error: null,
    });
    vi.spyOn(teacherPortalService, 'getTeacherAssignments').mockResolvedValue({
      data: { group: { id: 'g-1', name: 'Physics Group A', grade_level: 'Grade 10' }, assignments: [] },
      error: null,
    });
    vi.spyOn(teacherPortalService, 'getTeacherGroupAttendance').mockResolvedValue({ data: [], error: null });
    vi.spyOn(scheduleService, 'getTeacherWeeklySchedule').mockResolvedValue({ data: [], error: null });
    vi.spyOn(examService, 'getTeacherOnlineExams').mockResolvedValue({ data: [], error: null });
    vi.spyOn(learningMaterialService, 'getTeacherMaterials').mockResolvedValue({ data: [], error: null });
    vi.spyOn(analyticsService, 'getTeacherGroupAnalytics').mockResolvedValue({
      data: {
        group_id: 'g-1',
        group_name: 'Physics Group A',
        window_days: 30,
        generated_at: '2026-11-27T16:00:00Z',
        summary: { active_students: 2, attendance_rate: 90, average_grade_pct: 88, assignments_count: 1, online_exams_count: 1, total_bonus_points: 15 },
        attendance_trend: [],
        leaderboard: [
          {
            rank: 1,
            student_id: 'st-1',
            student_name: 'Youssef Tariq',
            student_code: 'ET-101',
            total_points: 115,
            level: 2,
            attendance_streak: 4,
            badges: ['first_step', 'punctual_streak', 'centurion'],
            attendance_rate: 95,
            average_grade_pct: 90,
            bonus_points: 15,
          },
        ],
        at_risk_students: [],
        student_report_rows: [],
      },
      error: null,
    });
    const tBonusSpy = vi.spyOn(analyticsService, 'awardStudentBonusPoints').mockResolvedValue({
      data: {
        id: 'bp-2',
        student_id: 'st-1',
        group_id: 'g-1',
        points: 10,
        reason: 'Great question',
        created_at: '2026-11-27T16:15:00Z',
        student_total_points: 125,
        student_level: 2,
      },
      error: null,
    });

    const teacherMount = render(<App />);
    await waitFor(() => expect(screen.getByTestId('teacher-leaderboard-row-st-1')).toBeDefined());
    await user.click(screen.getByTestId('award-bonus-btn-st-1'));
    await user.clear(screen.getByTestId('teacher-bonus-points-input'));
    await user.type(screen.getByTestId('teacher-bonus-points-input'), '10');
    await user.type(screen.getByTestId('teacher-bonus-reason-input'), 'Great question');
    await user.click(screen.getByTestId('teacher-bonus-submit-btn'));
    await waitFor(() => expect(tBonusSpy).toHaveBeenCalledWith({ studentId: 'st-1', points: 10, reason: 'Great question' }));
    teacherMount.unmount();

    // 3b. Student Portal
    vi.restoreAllMocks();
    vi.spyOn(notificationService, 'getMyNotifications').mockResolvedValue({ data: { unread_count: 0, notifications: [] }, error: null });
    vi.spyOn(notificationService, 'subscribeToNotificationMarkers').mockReturnValue(() => {});
    mockPortalAuthSession('stu-u-1', 's1@edutrack.local', 'student', 'Youssef Tariq');
    vi.spyOn(studentPortalService, 'getStudentPortalData').mockResolvedValue({
      data: {
        linked: true,
        student: { id: 'st-1', full_name: 'Youssef Tariq', student_code: 'ET-101', grade_level: 'Grade 10', status: 'active', group: { id: 'g-1', name: 'Physics Group A', grade_level: 'Grade 10' } },
        attendance: [],
        grades: [],
        notes: [],
      },
      error: null,
    });
    vi.spyOn(studentPortalService, 'getStudentAssignments').mockResolvedValue({ data: { linked: true, assignments: [] }, error: null });
    vi.spyOn(scheduleService, 'getStudentWeeklySchedule').mockResolvedValue({ data: [], error: null });
    vi.spyOn(examService, 'getStudentOnlineExams').mockResolvedValue({ data: [], error: null });
    vi.spyOn(learningMaterialService, 'getStudentMaterials').mockResolvedValue({ data: [], error: null });
    vi.spyOn(analyticsService, 'getStudentGamificationProfile').mockResolvedValue({
      data: {
        student_id: 'st-1',
        student_name: 'Youssef Tariq',
        student_code: 'ET-101',
        group_id: 'g-1',
        group_name: 'Physics Group A',
        my_rank: 1,
        gamification: {
          total_points: 115,
          level: 2,
          next_level_points: 200,
          attendance_streak: 4,
          attendance_points: 40,
          assignment_points: 15,
          exam_points: 20,
          excellence_points: 25,
          bonus_points: 15,
          present_count: 4,
          late_count: 0,
          absent_count: 0,
          attendance_rate: 100,
          assignments_submitted: 1,
          exams_completed: 1,
          grades_count: 1,
          high_score_count: 1,
          average_grade_pct: 95,
          badges: ['first_step', 'punctual_streak', 'homework_hero', 'exam_challenger', 'honor_roll', 'star_bonus', 'centurion'],
          recent_bonuses: [{ id: 'bp-1', points: 15, reason: 'Active participation', awarded_by_name: 'Mr. Rami', created_at: '2026-11-27T15:00:00Z' }],
        },
        group_leaderboard: [
          { rank: 1, display_label: 'Youssef Tariq', total_points: 115, level: 2, badges_count: 7, is_current_student: true },
          { rank: 2, display_label: 'Omar H.', total_points: 60, level: 1, badges_count: 2, is_current_student: false },
        ],
      },
      error: null,
    });

    const studentMount = render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId('student-gamification-section')).toBeDefined();
      expect(screen.getByTestId('gamification-total-points').textContent).toContain('115');
      expect(screen.getByTestId('student-group-leaderboard').textContent).toContain('Omar H.');
    });
    studentMount.unmount();

    // 3c. Parent Portal (shows child progress, never shows peer leaderboard)
    vi.restoreAllMocks();
    vi.spyOn(notificationService, 'getMyNotifications').mockResolvedValue({ data: { unread_count: 0, notifications: [] }, error: null });
    vi.spyOn(notificationService, 'subscribeToNotificationMarkers').mockReturnValue(() => {});
    mockPortalAuthSession('par-u-1', 'p1@edutrack.local', 'parent', 'Tariq Guardian');
    vi.spyOn(parentPortalService, 'getParentPortalChildren').mockResolvedValue({
      data: [{ id: 'st-1', full_name: 'Youssef Tariq', student_code: 'ET-101', grade_level: 'Grade 10', status: 'active', group: { id: 'g-1', name: 'Physics Group A', grade_level: 'Grade 10' } }],
      error: null,
    });
    vi.spyOn(parentPortalService, 'getParentChildDetails').mockResolvedValue({
      data: {
        child: { id: 'st-1', full_name: 'Youssef Tariq', student_code: 'ET-101', grade_level: 'Grade 10', status: 'active', group: { id: 'g-1', name: 'Physics Group A', grade_level: 'Grade 10' } },
        attendance: [],
        grades: [],
        notes: [],
      },
      error: null,
    });
    vi.spyOn(parentPortalService, 'getParentChildAssignments').mockResolvedValue({ data: [], error: null });
    vi.spyOn(scheduleService, 'getParentChildWeeklySchedule').mockResolvedValue({ data: [], error: null });
    vi.spyOn(analyticsService, 'getParentChildGamification').mockResolvedValue({
      data: {
        student_id: 'st-1',
        student_name: 'Youssef Tariq',
        student_code: 'ET-101',
        group_name: 'Physics Group A',
        gamification: {
          total_points: 115,
          level: 2,
          next_level_points: 200,
          attendance_streak: 4,
          attendance_points: 40,
          assignment_points: 15,
          exam_points: 20,
          excellence_points: 25,
          bonus_points: 15,
          present_count: 4,
          late_count: 0,
          absent_count: 0,
          attendance_rate: 100,
          assignments_submitted: 1,
          exams_completed: 1,
          grades_count: 1,
          high_score_count: 1,
          average_grade_pct: 95,
          badges: ['first_step', 'punctual_streak', 'centurion'],
          recent_bonuses: [],
        },
      },
      error: null,
    });

    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId('parent-gamification-section')).toBeDefined();
      expect(screen.getByTestId('gamification-total-points').textContent).toContain('115');
    });
    expect(screen.queryByTestId('student-group-leaderboard')).toBeNull();
  });
});
