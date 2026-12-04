// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { AdminDashboard } from '../components/AdminDashboard';
import { AdminSchedulesPanel } from '../components/AdminSchedulesPanel';
import { TeacherPortal } from '../components/TeacherPortal';
import { adminService } from '../services/adminService';
import { attendanceService } from '../services/attendanceService';
import { scheduleService } from '../services/scheduleService';
import { teacherPortalService } from '../services/teacherPortalService';
import { PreferencesProvider } from '../contexts/PreferencesContext';

vi.mock('../contexts/authState', () => ({
  getPasswordResetRedirectUrl: () => 'http://localhost:5173/reset',
  useAuth: vi.fn(() => ({
    user: { id: 'admin-u-1', email: 'admin@edutrack.local' },
    profile: { id: 'admin-u-1', email: 'admin@edutrack.local', full_name: 'Admin User', role: 'admin' },
    signOut: vi.fn(),
    isRevalidating: false,
  })),
}));

vi.mock('../components/AttendanceQRScanner', () => ({
  AttendanceQRScanner: () => <div data-testid="mock-scanner">Scanner</div>,
}));

vi.mock('../components/NotificationCenter', () => ({
  NotificationCenter: () => <div data-testid="mock-notifications">Notifications</div>,
}));

vi.mock('../components/AdminAnalyticsPanel', () => ({
  AdminAnalyticsPanel: () => <div data-testid="mock-analytics">Analytics</div>,
}));

vi.mock('../components/CommunicationCenterPanel', () => ({
  CommunicationCenterPanel: () => <div data-testid="mock-comm">Communication</div>,
}));

vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children?: React.ReactNode }) => (
    <div style={{ width: 400, height: 200 }}>{children}</div>
  ),
  LineChart: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Line: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
  CartesianGrid: () => null,
}));

describe('Batch 6A UI Workflows (Rooms Specs, Select Catalog, Hover/Modal Roster, Delete Group, Suspension Reason, Teacher Assignment Group Select)', () => {
  const ROOM_1 = '11111111-1111-4111-8111-111111111111';
  const GRP_1 = '22222222-2222-4222-8222-222222222221';
  const GRP_2 = '22222222-2222-4222-8222-222222222222';
  const STU_1 = '33333333-3333-4333-8333-333333333331';

  const mockOverview = {
    stats: {
      totalStudents: { value: '1', change: 'Active' },
      teachers: { value: '1', change: 'Active' },
      activeClasses: { value: '1', change: 'Active' },
      attendanceToday: { value: '1', change: '1 of 1' },
    },
    weeklyAttendance: [],
    recentActivities: [],
    studentAttendance: [],
  };

  const mockRoom = {
    id: ROOM_1,
    name: 'Hall Alpha',
    capacity: 25,
    floor_or_location: 'Floor 1',
    is_active: true,
    has_ac: true,
    board_type: 'smartboard' as const,
  };

  const mockGroup = {
    id: GRP_1,
    name: 'Physics F1',
    grade_level: 'Secondary 3',
    subject: 'Physics',
    room_id: ROOM_1,
    room: 'Hall Alpha',
    capacity: 25,
    enrolled_count: 1,
    teacher_id: null,
    teacher_name: 'Unassigned',
    created_at: new Date().toISOString(),
  };

  const mockStudent = {
    id: STU_1,
    full_name: 'Youssef Tariq',
    student_code: 'ET-101',
    group_id: GRP_1,
    class_name: 'Physics F1',
    grade_level: 'Secondary 3',
    qr_code_hash: 'QR-101',
    parent_name: 'Tariq Guardian',
    parent_phone: '01012345678',
    status: 'active' as const,
    created_at: new Date().toISOString(),
  };

  const mockSessions = [
    {
      id: '44444444-4444-4444-8444-444444444441',
      group_id: GRP_1,
      group_name: 'Physics F1',
      grade_level: 'Secondary 3',
      subject: 'Physics',
      teacher_name: null,
      room_id: ROOM_1,
      room_name: 'Hall Alpha',
      floor_or_location: 'Floor 1',
      day_of_week: 0,
      start_time: '16:00',
      end_time: '18:00',
      notes: null,
    },
    {
      id: '44444444-4444-4444-8444-444444444442',
      group_id: GRP_1,
      group_name: 'Physics F1',
      grade_level: 'Secondary 3',
      subject: 'Physics',
      teacher_name: null,
      room_id: ROOM_1,
      room_name: 'Hall Alpha',
      floor_or_location: 'Floor 1',
      day_of_week: 3,
      start_time: '16:00',
      end_time: '17:00',
      notes: null,
    },
  ];

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(adminService, 'getDashboardOverview').mockResolvedValue({ data: mockOverview, error: null });
    vi.spyOn(adminService, 'getClasses').mockResolvedValue({ data: [mockGroup], error: null });
    vi.spyOn(adminService, 'getTeachers').mockResolvedValue({ data: [], error: null });
    vi.spyOn(adminService, 'getStudents').mockResolvedValue({ data: [mockStudent], error: null });
    vi.spyOn(scheduleService, 'listRooms').mockResolvedValue({ data: [mockRoom], error: null });
    vi.spyOn(scheduleService, 'listClassSessions').mockResolvedValue({ data: mockSessions, error: null });
  });

  afterEach(() => {
    cleanup();
  });

  it('1. AdminSchedulesPanel saves AC & Board Type specs and renders room specs badges on cards', async () => {
    const upsertRoomSpy = vi.spyOn(scheduleService, 'upsertRoom').mockResolvedValue({
      data: mockRoom,
      error: null,
    });

    render(
      <PreferencesProvider>
        <AdminSchedulesPanel classesList={[mockGroup]} />
      </PreferencesProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId(`room-card-${ROOM_1}`)).toBeDefined();
    });
    expect(screen.getByText('Air Conditioned')).toBeDefined();
    expect(screen.getByText('Smart Board')).toBeDefined();

    fireEvent.click(screen.getByTestId('add-room-btn'));
    expect(screen.getByTestId('room-capacity-max-hint').textContent).toContain('500');

    // Exceeding max allowed 500 blocks before calling upsertRoom
    fireEvent.change(screen.getByLabelText(/Room Name/i), { target: { value: 'Hall Beta' } });
    fireEvent.change(screen.getByLabelText(/Capacity/i), { target: { value: '1000000' } });
    fireEvent.click(screen.getByTestId('save-room-submit'));
    await waitFor(() => {
      expect(screen.getByText(/cannot exceed the maximum allowed limit \(500 students\)/i)).toBeDefined();
    });
    expect(upsertRoomSpy).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Capacity/i), { target: { value: '20' } });
    fireEvent.change(screen.getByTestId('room-board-type-select'), { target: { value: 'smartboard' } });
    fireEvent.click(screen.getByTestId('room-has-ac-checkbox'));
    fireEvent.click(screen.getByTestId('save-room-submit'));

    await waitFor(() => {
      expect(upsertRoomSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Hall Beta',
          capacity: 20,
          has_ac: true,
          board_type: 'smartboard',
        })
      );
    });
  });

  it('2. AdminDashboard shows outside schedule/hours, hover roster preview, student details modal, room capacity cap & delete group', async () => {
    const addClassSpy = vi.spyOn(adminService, 'addClass').mockResolvedValue({
      data: { ...mockGroup, id: GRP_2, name: 'Chemistry Sec 3' },
      error: null,
    });
    const deleteGroupSpy = vi.spyOn(adminService, 'deleteGroup').mockResolvedValue({
      data: { deleted: true, id: GRP_1, detached_students: 1 },
      error: null,
    });

    render(
      <PreferencesProvider>
        <AdminDashboard />
      </PreferencesProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /Classes & Groups/i }));

    await waitFor(() => {
      expect(screen.getByTestId(`group-card-${GRP_1}`)).toBeDefined();
    });

    // Outside schedule, weekly hours & room specs visible without opening any modal
    expect(screen.getByTestId(`group-weekly-hours-${GRP_1}`).textContent).toContain('3 hrs/week');
    expect(screen.getByTestId(`group-card-${GRP_1}`).textContent).toContain('Air Conditioned');
    expect(screen.getByTestId(`group-card-${GRP_1}`).textContent).toContain('Smart Board');

    // Hover over student count triggers popover with enrolled student names
    fireEvent.mouseEnter(screen.getByTestId(`group-students-trigger-${GRP_1}`));
    expect(screen.getByTestId(`group-students-hover-${GRP_1}`).textContent).toContain('Youssef Tariq');

    // Click to open full Group Students Details modal
    fireEvent.click(screen.getByTestId(`group-students-trigger-${GRP_1}`));
    await waitFor(() => {
      expect(screen.getByTestId('group-students-modal')).toBeDefined();
    });
    expect(screen.getByTestId(`group-modal-student-${STU_1}`).textContent).toContain('ET-101');
    expect(screen.getByTestId(`group-modal-student-${STU_1}`).textContent).toContain('01012345678');

    // Close modal & test Add Class Stage/Grade/Subject/Room <select> + capacity cap
    fireEvent.click(screen.getByTestId('group-students-modal').querySelector('button')!);
    fireEvent.click(screen.getByRole('button', { name: /Create Class Group/i }));

    fireEvent.change(screen.getByLabelText(/Class Group Name/i), { target: { value: 'Chem Sec 3' } });
    fireEvent.change(screen.getByTestId('add-class-room-select'), { target: { value: ROOM_1 } });
    expect(screen.getByTestId('add-class-capacity-max-hint').textContent).toContain('Hall Alpha');
    expect(screen.getByTestId('add-class-capacity-max-hint').textContent).toContain('25');
    expect(screen.getByTestId('add-class-room-specs').textContent).toContain('Max room capacity: 25 students');

    // Exceeding room capacity must block before API call
    fireEvent.change(screen.getByLabelText(/^Capacity$/i), { target: { value: '40' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Group/i }));
    await waitFor(() => {
      expect(screen.getByText(/cannot exceed selected room capacity/i)).toBeDefined();
    });
    expect(addClassSpy).not.toHaveBeenCalled();

    // Valid capacity succeeds with room_id attached
    fireEvent.change(screen.getByLabelText(/^Capacity$/i), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Group/i }));
    await waitFor(() => {
      expect(addClassSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Chem Sec 3',
          room_id: ROOM_1,
          capacity: 20,
        })
      );
    });

    // Delete Group flow
    fireEvent.click(screen.getByTestId(`delete-group-btn-${GRP_1}`));
    await waitFor(() => {
      expect(screen.getByTestId('delete-group-modal')).toBeDefined();
    });
    fireEvent.click(screen.getByTestId('confirm-delete-group-btn'));
    await waitFor(() => {
      expect(deleteGroupSpy).toHaveBeenCalledWith(GRP_1);
    });
  });

  it('3. AdminDashboard saves and renders student suspension reason category & details', async () => {
    const updateStatusSpy = vi.spyOn(adminService, 'updateStudentStatus').mockResolvedValue({
      data: {
        id: STU_1,
        status: 'suspended',
        status_reason_category: 'behavioral_fight',
        status_reason: 'Repeated fight on campus',
      },
      error: null,
    });

    render(
      <PreferencesProvider>
        <AdminDashboard />
      </PreferencesProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /^Students$/i }));
    await waitFor(() => {
      expect(screen.getByLabelText(/Change enrollment status for Youssef Tariq/i)).toBeDefined();
    });

    fireEvent.change(screen.getByLabelText(/Change enrollment status for Youssef Tariq/i), {
      target: { value: 'suspended' },
    });

    fireEvent.change(screen.getByTestId('student-status-reason-category'), {
      target: { value: 'behavioral_fight' },
    });
    fireEvent.change(screen.getByTestId('student-status-reason-input'), {
      target: { value: 'Repeated fight on campus' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Confirm$/i }));

    await waitFor(() => {
      expect(updateStatusSpy).toHaveBeenCalledWith(STU_1, 'suspended', 'active', {
        reasonCategory: 'behavioral_fight',
        reason: 'Repeated fight on campus',
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId(`student-status-reason-${STU_1}`).textContent).toContain(
        'Repeated fight on campus'
      );
    });
  });

  it('4. TeacherPortal lets teacher pick target group when publishing a new assignment', async () => {
    vi.spyOn(teacherPortalService, 'getTeacherPortalContext').mockResolvedValue({
      data: {
        linked: true,
        teacher: { id: 'tch-1', full_name: 'Mr. Rami', subject: 'Physics' },
        groups: [
          { id: GRP_1, name: 'Physics Sec 3A', grade_level: 'Secondary 3', student_count: 1 },
          { id: GRP_2, name: 'Physics Sec 3B', grade_level: 'Secondary 3', student_count: 1 },
        ],
      },
      error: null,
    });
    vi.spyOn(teacherPortalService, 'getTeacherGroupStudents').mockResolvedValue({
      data: {
        group: { id: GRP_1, name: 'Physics Sec 3A', grade_level: 'Secondary 3' },
        students: [],
      },
      error: null,
    });
    vi.spyOn(teacherPortalService, 'getTeacherAssignments').mockResolvedValue({
      data: [],
      error: null,
    });
    vi.spyOn(scheduleService, 'getTeacherWeeklySchedule').mockResolvedValue({
      data: [],
      error: null,
    });
    const createAssignmentSpy = vi.spyOn(teacherPortalService, 'createTeacherAssignment').mockResolvedValue({
      data: {
        id: 'assign-1',
        group_id: GRP_2,
        teacher_id: 'tch-1',
        title: 'Quantum HW',
        instructions: 'Solve Q1-5',
        due_at: '2026-12-28T18:00:00Z',
        created_at: new Date().toISOString(),
        assignment_version: 1,
        is_past_due: false,
      },
      error: null,
    });

    render(
      <PreferencesProvider>
        <TeacherPortal />
      </PreferencesProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('open-publish-assignment-btn')).toBeDefined();
    });

    fireEvent.click(screen.getByTestId('open-publish-assignment-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('assignment-group-select')).toBeDefined();
    });
    const assignmentDialog = screen.getByRole('dialog');
    expect(assignmentDialog.className).toContain('overflow-y-auto');
    expect(assignmentDialog.className).toContain('max-h-[90dvh]');

    fireEvent.change(screen.getByTestId('assignment-group-select'), {
      target: { value: GRP_2 },
    });
    fireEvent.change(screen.getByLabelText(/Assignment Title/i), {
      target: { value: 'Quantum HW' },
    });
    fireEvent.change(screen.getByLabelText(/Instructions/i), {
      target: { value: 'Solve Q1-5' },
    });
    fireEvent.change(screen.getByLabelText(/Due Date & Time/i), {
      target: { value: '2026-12-28T20:00' },
    });

    fireEvent.click(screen.getByTestId('confirm-publish-assignment-btn'));

    await waitFor(() => {
      expect(createAssignmentSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          groupId: GRP_2,
          title: 'Quantum HW',
        })
      );
    });
  });

  it('5. AdminDashboard enforces and displays Max 500 limit on Create and Edit Group even when no rooms exist', async () => {
    vi.spyOn(scheduleService, 'listRooms').mockResolvedValue({ data: [], error: null });
    const addClassSpy = vi.spyOn(adminService, 'addClass');
    const updateClassSpy = vi.spyOn(adminService, 'updateClass');

    render(
      <PreferencesProvider>
        <AdminDashboard />
      </PreferencesProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /Classes & Groups/i }));
    await waitFor(() => {
      expect(screen.getByTestId(`group-card-${GRP_1}`)).toBeDefined();
    });

    // Create Group modal without any configured rooms shows Max 500 safety cap, Add Room shortcut, and blocks 1000000
    fireEvent.click(screen.getByRole('button', { name: /Create Class Group/i }));
    expect(screen.getByTestId('add-class-capacity-max-hint').textContent).toContain('500');
    expect(screen.getByTestId('go-to-rooms-btn')).toBeDefined();
    fireEvent.change(screen.getByLabelText(/Class Group Name/i), { target: { value: 'Overflow Group' } });
    fireEvent.change(screen.getByLabelText(/^Capacity$/i), { target: { value: '1000000' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Group/i }));
    await waitFor(() => {
      expect(screen.getByText(/cannot exceed the maximum allowed limit \(500 students\)/i)).toBeDefined();
    });
    expect(addClassSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Cancel/i }));

    // Edit Group modal without rooms also shows Max allowed: 500 and blocks 1000000
    fireEvent.click(screen.getByRole('button', { name: /Edit Physics F1/i }));
    expect(screen.getByTestId('edit-class-capacity-max-hint').textContent).toContain('500');
    fireEvent.change(screen.getByLabelText(/^Capacity/i), { target: { value: '1000000' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));
    await waitFor(() => {
      expect(screen.getByText(/cannot exceed the maximum allowed limit \(500 students\)/i)).toBeDefined();
    });
    expect(updateClassSpy).not.toHaveBeenCalled();

    // Clicking Add Room shortcut from Create Group navigates straight to Rooms & Schedules
    fireEvent.click(screen.getByRole('button', { name: /Cancel/i }));
    fireEvent.click(screen.getByRole('button', { name: /Create Class Group/i }));
    fireEvent.click(screen.getByTestId('go-to-rooms-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('add-room-btn')).toBeDefined();
    });
  });

  it('6. AdminDashboard allows creating a group with 2 weekly sessions (e.g. Mon + Thu) and blocks Attendance tab when a group has no scheduled sessions', async () => {
    const addClassSpy = vi.spyOn(adminService, 'addClass').mockResolvedValue({
      data: { ...mockGroup, id: GRP_2, name: 'Twice Weekly Chem' },
      error: null,
    });
    vi.spyOn(scheduleService, 'listClassSessions').mockResolvedValue({ data: [], error: null });
    vi.spyOn(attendanceService, 'getGroupRosterAttendance').mockResolvedValue({
      data: [
        {
          student_id: STU_1,
          student_name: 'Youssef Tariq',
          student_code: 'ET-101',
          group_id: GRP_1,
          group_name: 'Physics F1',
          attendance_id: null,
          status: 'Not marked',
          check_in_time: null,
          date: '2026-12-04',
        },
      ],
      error: null,
    });

    render(
      <PreferencesProvider>
        <AdminDashboard />
      </PreferencesProvider>
    );

    // 1. Multi-session Create Group flow (Mon + Thu)
    fireEvent.click(screen.getByRole('button', { name: /Classes & Groups/i }));
    await waitFor(() => {
      expect(screen.getByTestId(`group-card-${GRP_1}`)).toBeDefined();
    });
    fireEvent.click(screen.getByRole('button', { name: /Create Class Group/i }));
    fireEvent.change(screen.getByLabelText(/Class Group Name/i), { target: { value: 'Twice Weekly Chem' } });

    expect(screen.getByTestId('create-group-schedule-builder')).toBeDefined();
    fireEvent.click(screen.getByTestId('create-group-add-session-btn'));
    expect(screen.getByTestId('create-group-session-row-1')).toBeDefined();

    fireEvent.change(screen.getByTestId('create-group-session-day-0'), { target: { value: '1' } });
    fireEvent.change(screen.getByTestId('create-group-session-day-1'), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Group/i }));

    await waitFor(() => {
      expect(addClassSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Twice Weekly Chem',
          sessions: [
            expect.objectContaining({ day_of_week: 1, start_time: '16:00', end_time: '18:00', room_id: ROOM_1 }),
            expect.objectContaining({ day_of_week: 4, start_time: '16:00', end_time: '18:00', room_id: ROOM_1 }),
          ],
        })
      );
    });

    // 2. Attendance tab warns and disables marking when selected group has 0 scheduled sessions
    fireEvent.click(screen.getByTestId('admin-nav-attendance'));
    await waitFor(() => {
      expect(screen.getByTestId('admin-attendance-no-schedule-banner')).toBeDefined();
    });
    const presentButtons = screen.getAllByRole('button', { name: /^Present$/i });
    expect((presentButtons[0] as HTMLButtonElement).disabled).toBe(true);

    // Shortcut goes directly to Rooms & Schedules
    fireEvent.click(screen.getByTestId('admin-attendance-go-to-schedules-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('add-room-btn')).toBeDefined();
    });
  });
});
