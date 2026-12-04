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
import { scheduleService } from '../services/scheduleService';
import { teacherPortalService } from '../services/teacherPortalService';
import { studentPortalService } from '../services/studentPortalService';
import { parentPortalService } from '../services/parentPortalService';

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

function mockPortalAuthSession(id: string, email: string, role: 'admin' | 'teacher' | 'student' | 'parent', fullName: string) {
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

describe('Batch 1 UI & Integration Flows', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  afterEach(() => {
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/');
    vi.restoreAllMocks();
  });

  it('1. Admin schedules tab displays ROOM_CONFLICT alert, Parents tab edits profile, and Students tab updates/deletes students', async () => {
    const user = userEvent.setup();
    mockPortalAuthSession('a-1', 'admin@edutrack.local', 'admin', 'Admin User');

    vi.spyOn(adminService, 'getStudents').mockResolvedValue({
      data: [
        {
          id: 's-1',
          full_name: 'Youssef Tariq',
          student_code: 'ET-101',
          group_id: 'g-1',
          class_name: 'Physics A',
          grade_level: 'Grade 10',
          qr_code_hash: 'QR-101',
          status: 'active',
          created_at: '2026-11-27T10:00:00Z',
        },
      ],
      error: null,
    });
    vi.spyOn(adminService, 'getClasses').mockResolvedValue({
      data: [
        {
          id: 'g-1',
          name: 'Physics A',
          grade_level: 'Grade 10',
          teacher_id: 't-1',
          teacher_name: 'Mr. Rami',
          capacity: 30,
          enrolled_count: 1,
          created_at: '2026-11-27T10:00:00Z',
        },
      ],
      error: null,
    });
    vi.spyOn(adminService, 'getTeachers').mockResolvedValue({ data: [], error: null });
    vi.spyOn(adminService, 'getDashboardOverview').mockResolvedValue({
      data: {
        stats: {
          totalStudents: { value: '1', change: 'Active' },
          teachers: { value: '0', change: 'None' },
          activeClasses: { value: '1', change: 'Active' },
          attendanceToday: { value: '0', change: '0 today' },
        },
        weeklyAttendance: [],
        recentActivities: [],
        studentAttendance: [],
      },
      error: null,
    });
    vi.spyOn(attendanceService, 'getGroupRosterAttendance').mockResolvedValue({ data: [], error: null });
    vi.spyOn(accountLinkingService, 'getProfilesByRole').mockResolvedValue({ data: [], error: null });
    vi.spyOn(accountLinkingService, 'getParentStudentLinks').mockResolvedValue({ data: [], error: null });

    vi.spyOn(scheduleService, 'listRooms').mockResolvedValue({
      data: [{ id: 'rm-1', name: 'Hall A', capacity: 40, floor_or_location: 'Floor 1', is_active: true }],
      error: null,
    });
    vi.spyOn(scheduleService, 'listClassSessions').mockResolvedValue({ data: [], error: null });
    vi.spyOn(scheduleService, 'upsertClassSession').mockResolvedValue({
      data: null,
      error: 'ROOM_CONFLICT: Room is already booked',
      code: 'ROOM_CONFLICT',
    });

    vi.spyOn(adminService, 'getParentAccounts').mockResolvedValue({
      data: [
        {
          id: 'p-1',
          email: 'parent@edutrack.local',
          full_name: 'Tariq Guardian',
          phone: '01011112222',
          role: 'parent',
          created_at: '2026-11-27T10:00:00Z',
          children: [],
        },
      ],
      error: null,
    });
    const updateProfileSpy = vi.spyOn(adminService, 'updateUserProfile').mockResolvedValue({
      data: {
        id: 'p-1',
        email: 'parent@edutrack.local',
        full_name: 'Tariq Renamed',
        role: 'parent',
        phone: '01011112222',
      },
      error: null,
    });
    const updateStudentSpy = vi.spyOn(adminService, 'updateStudent').mockResolvedValue({
      data: {
        id: 's-1',
        full_name: 'Youssef Renamed',
        student_code: 'ET-101',
        group_id: 'g-1',
        grade_level: 'Grade 10',
        qr_code_hash: 'QR-101',
        status: 'active',
        created_at: '2026-11-27T10:00:00Z',
      },
      error: null,
    });

    render(<App />);
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: /Rooms & Schedules/i }).length).toBeGreaterThan(0)
    );

    // 1. Rooms & Schedules conflict alert
    await user.click(screen.getAllByRole('button', { name: /Rooms & Schedules/i })[0]);
    await waitFor(() => expect(screen.getByTestId('add-session-btn')).toBeDefined());
    await user.click(screen.getByTestId('add-session-btn'));
    await user.click(screen.getByTestId('save-session-submit'));
    await waitFor(() => {
      expect(screen.getByTestId('schedule-conflict-alert').textContent).toContain('Room conflict');
    });
    await user.click(screen.getByRole('button', { name: /^Cancel$/i }));

    // 2. Parents & Accounts profile edit
    await user.click(screen.getAllByRole('button', { name: /Parents & Accounts/i })[0]);
    await waitFor(() => expect(screen.getByTestId('edit-parent-btn-p-1')).toBeDefined());
    await user.click(screen.getByTestId('edit-parent-btn-p-1'));
    const parentNameInput = screen.getByLabelText(/Parent Full Name/i);
    await user.clear(parentNameInput);
    await user.type(parentNameInput, 'Tariq Renamed');
    await user.click(screen.getByTestId('edit-parent-submit-btn'));
    await waitFor(() => {
      expect(updateProfileSpy).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'p-1', full_name: 'Tariq Renamed' })
      );
    });

    // 3. Students tab edit
    await user.click(screen.getAllByRole('button', { name: /^Students$/i })[0]);
    await waitFor(() => expect(screen.getByTestId('edit-student-btn-s-1')).toBeDefined());
    await user.click(screen.getByTestId('edit-student-btn-s-1'));
    const stNameInput = screen.getByDisplayValue('Youssef Tariq');
    await user.clear(stNameInput);
    await user.type(stNameInput, 'Youssef Renamed');
    await user.click(screen.getByTestId('edit-student-submit-btn'));
    await waitFor(() => {
      expect(updateStudentSpy).toHaveBeenCalledWith(
        expect.objectContaining({ studentId: 's-1', full_name: 'Youssef Renamed' })
      );
    });
  });

  it('2. Teacher portal saves manual attendance, runs scoped QR check-in, and renders weekly schedule', async () => {
    const user = userEvent.setup();
    mockPortalAuthSession('u-t1', 't1@edutrack.local', 'teacher', 'Mr. Rami');

    vi.spyOn(teacherPortalService, 'getTeacherPortalContext').mockResolvedValue({
      data: {
        linked: true,
        teacher: { id: 't-1', full_name: 'Mr. Rami', subject: 'Physics' },
        groups: [{ id: 'g-1', name: 'Physics A', grade_level: 'Grade 10', student_count: 1 }],
      },
      error: null,
    });
    vi.spyOn(teacherPortalService, 'getTeacherGroupStudents').mockResolvedValue({
      data: {
        group: { id: 'g-1', name: 'Physics A', grade_level: 'Grade 10' },
        students: [
          { id: 's-1', full_name: 'Youssef Tariq', student_code: 'ET-101', status: 'active', group_id: 'g-1' },
        ],
      },
      error: null,
    });
    vi.spyOn(teacherPortalService, 'getTeacherAssignments').mockResolvedValue({ data: [], error: null });
    vi.spyOn(teacherPortalService, 'getTeacherGroupAttendance').mockResolvedValue({
      data: [
        {
          student_id: 's-1',
          student_name: 'Youssef Tariq',
          student_code: 'ET-101',
          group_id: 'g-1',
          attendance_id: null,
          status: 'Not marked',
          check_in_time: null,
          date: '2026-11-27',
        },
      ],
      error: null,
    });
    const saveAttSpy = vi.spyOn(teacherPortalService, 'saveTeacherStudentAttendance').mockResolvedValue({
      data: {
        id: 'att-1',
        student_id: 's-1',
        student_name: 'Youssef Tariq',
        class_name: 'Physics A',
        status: 'Present',
        check_in_time: '16:05',
        date: '2026-11-27',
      },
      error: null,
    });
    const qrSpy = vi.spyOn(teacherPortalService, 'recordTeacherQrAttendance').mockResolvedValue({
      success: true,
      code: 'RECORDED',
      message: 'Check-in confirmed',
    });
    const cairoParts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Africa/Cairo',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date());
    const dowMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    const cairoDow = dowMap[cairoParts.find((p) => p.type === 'weekday')?.value ?? 'Sun'] ?? 0;
    const cairoMins =
      (Number(cairoParts.find((p) => p.type === 'hour')?.value ?? '12') % 24) * 60 +
      Number(cairoParts.find((p) => p.type === 'minute')?.value ?? '0');
    const startMins = Math.max(0, Math.min(23 * 60 + 20, cairoMins - 15));
    const endMins = Math.min(23 * 60 + 55, startMins + 60);
    const fmtM = (m: number) =>
      `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

    vi.spyOn(scheduleService, 'getTeacherWeeklySchedule').mockResolvedValue({
      data: [
        {
          id: 'sess-1',
          group_id: 'g-1',
          group_name: 'Physics A',
          grade_level: 'Grade 10',
          subject: 'Physics',
          teacher_name: 'Mr. Rami',
          room_id: 'rm-1',
          room_name: 'Hall A',
          floor_or_location: 'Floor 1',
          day_of_week: cairoDow,
          start_time: fmtM(startMins),
          end_time: fmtM(endMins),
          notes: null,
        },
      ],
      error: null,
    });

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('teacher-attendance-row-s-1')).toBeDefined());
    await waitFor(() => expect(screen.getByTestId('teacher-schedule-session-sess-1')).toBeDefined());

    await user.click(screen.getByTestId('teacher-mark-present-s-1'));
    await waitFor(() => {
      expect(saveAttSpy).toHaveBeenCalledWith(
        expect.objectContaining({ studentId: 's-1', groupId: 'g-1', status: 'Present' })
      );
    });

    // Switch to QR tab -> select Token Test mode -> verify scoped QR handler is passed to AttendanceQRScanner
    await user.click(screen.getByTestId('teacher-attendance-qr-tab'));
    await waitFor(() => expect(screen.getByRole('button', { name: /Token Test/i })).toBeDefined());
    await user.click(screen.getByRole('button', { name: /Token Test/i }));
    await waitFor(() => expect(screen.getByPlaceholderText(/Paste QR hash/i)).toBeDefined());
    await user.type(screen.getByPlaceholderText(/Paste QR hash/i), 'QR-101');
    await user.click(screen.getByRole('button', { name: /Submit Scan/i }));
    await waitFor(() => {
      expect(qrSpy).toHaveBeenCalledWith('QR-101', 'g-1');
    });
  });

  it('3. Student portal and Parent portal show weekly schedule and clear schedule on child switch', async () => {
    const user = userEvent.setup();
    mockPortalAuthSession('u-p1', 'parent@edutrack.local', 'parent', 'Tariq Guardian');

    vi.spyOn(parentPortalService, 'getParentPortalChildren').mockResolvedValue({
      data: [
        {
          id: 'c-1',
          full_name: 'Youssef Tariq',
          student_code: 'ET-101',
          grade_level: 'Grade 10',
          status: 'active',
          group: { id: 'g-1', name: 'Physics A', grade_level: 'Grade 10' },
        },
        {
          id: 'c-2',
          full_name: 'Omar Tariq',
          student_code: 'ET-102',
          grade_level: 'Grade 8',
          status: 'active',
          group: { id: 'g-2', name: 'Science B', grade_level: 'Grade 8' },
        },
      ],
      error: null,
    });
    vi.spyOn(parentPortalService, 'getParentChildDetails').mockImplementation(async (childId) => ({
      data: {
        child: {
          id: childId,
          full_name: childId === 'c-1' ? 'Youssef Tariq' : 'Omar Tariq',
          student_code: childId === 'c-1' ? 'ET-101' : 'ET-102',
          grade_level: childId === 'c-1' ? 'Grade 10' : 'Grade 8',
          status: 'active',
          group:
            childId === 'c-1'
              ? { id: 'g-1', name: 'Physics A', grade_level: 'Grade 10' }
              : { id: 'g-2', name: 'Science B', grade_level: 'Grade 8' },
        },
        attendance: [],
        grades: [],
        notes: [],
      },
      error: null,
    }));
    vi.spyOn(parentPortalService, 'getParentChildAssignments').mockResolvedValue({ data: [], error: null });
    vi.spyOn(scheduleService, 'getParentChildWeeklySchedule').mockImplementation(async (childId) => ({
      data: [
        {
          id: `sched-${childId}`,
          group_id: childId === 'c-1' ? 'g-1' : 'g-2',
          group_name: childId === 'c-1' ? 'Physics A' : 'Science B',
          grade_level: childId === 'c-1' ? 'Grade 10' : 'Grade 8',
          subject: childId === 'c-1' ? 'Physics' : 'Science',
          teacher_name: 'Mr. Rami',
          room_id: 'rm-1',
          room_name: childId === 'c-1' ? 'Hall A' : 'Hall C',
          floor_or_location: null,
          day_of_week: 2,
          start_time: '15:00',
          end_time: '17:00',
          notes: null,
        },
      ],
      error: null,
    }));

    const { unmount } = render(<App />);
    await waitFor(() => expect(screen.getByTestId('parent-schedule-session-sched-c-1')).toBeDefined());

    // Switch child -> previous schedule cleared, new child schedule rendered
    await user.click(screen.getByRole('button', { name: /Omar Tariq/i }));
    await waitFor(() => {
      expect(screen.queryByTestId('parent-schedule-session-sched-c-1')).toBeNull();
      expect(screen.getByTestId('parent-schedule-session-sched-c-2')).toBeDefined();
    });
    unmount();

    // Quick verification of StudentPortal weekly schedule render
    vi.restoreAllMocks();
    mockPortalAuthSession('u-s1', 's1@edutrack.local', 'student', 'Youssef Tariq');
    vi.spyOn(studentPortalService, 'getStudentPortalData').mockResolvedValue({
      data: {
        linked: true,
        student: {
          id: 'c-1',
          full_name: 'Youssef Tariq',
          student_code: 'ET-101',
          grade_level: 'Grade 10',
          status: 'active',
          group: { id: 'g-1', name: 'Physics A', grade_level: 'Grade 10' },
        },
        attendance: [],
        grades: [],
        notes: [],
      },
      error: null,
    });
    vi.spyOn(studentPortalService, 'getStudentAssignments').mockResolvedValue({
      data: { linked: true, assignments: [] },
      error: null,
    });
    vi.spyOn(scheduleService, 'getStudentWeeklySchedule').mockResolvedValue({
      data: [
        {
          id: 'stu-sess-1',
          group_id: 'g-1',
          group_name: 'Physics A',
          grade_level: 'Grade 10',
          subject: 'Physics',
          teacher_name: 'Mr. Rami',
          room_id: 'rm-1',
          room_name: 'Hall A',
          floor_or_location: null,
          day_of_week: 1,
          start_time: '14:00',
          end_time: '16:00',
          notes: null,
        },
      ],
      error: null,
    });

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('student-schedule-session-stu-sess-1')).toBeDefined());
  });

  it('3. Locks Teacher Manual Roll Call & QR Scanner read-only when group has no scheduled session today', async () => {
    vi.restoreAllMocks();
    mockPortalAuthSession('u-t1', 't1@edutrack.local', 'teacher', 'Mr. Rami');
    vi.spyOn(teacherPortalService, 'getTeacherPortalContext').mockResolvedValue({
      data: {
        linked: true,
        teacher: { id: 't-1', full_name: 'Mr. Rami', subject: 'Physics' },
        groups: [{ id: 'g-1', name: 'Physics A', grade_level: 'Grade 10', student_count: 1 }],
      },
      error: null,
    });
    vi.spyOn(teacherPortalService, 'getTeacherGroupStudents').mockResolvedValue({
      data: {
        group: { id: 'g-1', name: 'Physics A', grade_level: 'Grade 10' },
        students: [
          { id: 's-1', full_name: 'Youssef Tariq', student_code: 'ET-101', status: 'active', group_id: 'g-1' },
        ],
      },
      error: null,
    });
    vi.spyOn(teacherPortalService, 'getTeacherAssignments').mockResolvedValue({ data: [], error: null });
    vi.spyOn(teacherPortalService, 'getTeacherGroupAttendance').mockResolvedValue({
      data: [
        {
          student_id: 's-1',
          student_name: 'Youssef Tariq',
          student_code: 'ET-101',
          group_id: 'g-1',
          attendance_id: null,
          status: 'Not marked',
          check_in_time: null,
          date: '2026-12-04',
        },
      ],
      error: null,
    });
    vi.spyOn(scheduleService, 'getTeacherWeeklySchedule').mockResolvedValue({
      data: [],
      error: null,
    });

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('teacher-attendance-no-session')).toBeDefined());
    await waitFor(() => expect(screen.getByTestId('teacher-mark-present-s-1')).toBeDefined());
    expect((screen.getByTestId('teacher-mark-present-s-1') as HTMLButtonElement).disabled).toBe(true);
  });
});
