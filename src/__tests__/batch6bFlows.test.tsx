// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { AdminDashboard } from '../components/AdminDashboard';
import { StudentPortal } from '../components/StudentPortal';
import { ParentPortal } from '../components/ParentPortal';
import { adminService } from '../services/adminService';
import { scheduleService } from '../services/scheduleService';
import { groupRequestsService } from '../services/groupRequestsService';
import { studentPortalService } from '../services/studentPortalService';
import { parentPortalService } from '../services/parentPortalService';
import { useAuth } from '../contexts/authState';
import { PreferencesProvider } from '../contexts/PreferencesContext';

vi.mock('../contexts/authState', () => ({
  getPasswordResetRedirectUrl: () => 'http://localhost:5173/reset',
  useAuth: vi.fn(),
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

vi.mock('../components/AdminSchedulesPanel', () => ({
  AdminSchedulesPanel: () => <div data-testid="mock-schedules-panel">Schedules</div>,
}));

vi.mock('../components/AdminParentsPanel', () => ({
  AdminParentsPanel: () => <div data-testid="mock-parents-panel">Parents</div>,
}));

vi.mock('../components/AccountLinkingPanel', () => ({
  AccountLinkingPanel: () => <div data-testid="mock-linking-panel">Linking</div>,
}));

vi.mock('../components/CommunicationCenterPanel', () => ({
  CommunicationCenterPanel: () => <div data-testid="mock-comm">Communication</div>,
}));

vi.mock('../components/WeeklyScheduleView', () => ({
  WeeklyScheduleView: () => <div data-testid="mock-weekly-schedule">Weekly Schedule</div>,
}));

vi.mock('../components/StudentExamsAndMaterialsPanel', () => ({
  StudentExamsAndMaterialsPanel: () => <div data-testid="mock-exams">Exams</div>,
}));

vi.mock('../components/StudentGamificationPanel', () => ({
  StudentGamificationPanel: () => <div data-testid="mock-gamification">Gamification</div>,
}));

vi.mock('../components/GroupDiscussionChat', () => ({
  GroupDiscussionChat: () => <div data-testid="mock-chat">Chat</div>,
}));

vi.mock('../components/AssignmentDueCalendar', () => ({
  AssignmentDueCalendar: () => <div data-testid="mock-calendar">Calendar</div>,
}));

vi.mock('../components/AssignmentDeadlineNotice', () => ({
  AssignmentDeadlineNotice: () => <div data-testid="mock-deadline-notice">Deadline</div>,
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

describe('Batch 6B UI Workflows (Multi-Group Enrollments, Same-Grade Guard & Group Transfer/Makeup Requests)', () => {
  const GRP_PHYS = '11111111-1111-4111-8111-111111111101';
  const GRP_MATH = '11111111-1111-4111-8111-111111111102';
  const GRP_CHEM = '11111111-1111-4111-8111-111111111103';
  const GRP_BIO_S2 = '11111111-1111-4111-8111-111111111104';
  const STU_1 = '22222222-2222-4222-8222-222222222201';
  const REQ_1 = '33333333-3333-4333-8333-333333333301';

  const mockOverview = {
    stats: {
      totalStudents: { value: '1', change: 'Active' },
      teachers: { value: '1', change: 'Active' },
      activeClasses: { value: '4', change: 'Active' },
      attendanceToday: { value: '1', change: '1 of 1' },
    },
    weeklyAttendance: [],
    recentActivities: [],
    studentAttendance: [],
  };

  const mockClasses = [
    {
      id: GRP_PHYS,
      name: 'Physics F1',
      grade_level: 'Secondary 3',
      subject: 'Physics',
      room: 'Hall A',
      capacity: 30,
      enrolled_count: 1,
      teacher_id: null,
      teacher_name: 'Mr. Rami',
      created_at: new Date().toISOString(),
    },
    {
      id: GRP_MATH,
      name: 'Math M1',
      grade_level: 'Secondary 3',
      subject: 'Mathematics',
      room: 'Lab B',
      capacity: 25,
      enrolled_count: 1,
      teacher_id: null,
      teacher_name: 'Ms. Salma',
      created_at: new Date().toISOString(),
    },
    {
      id: GRP_CHEM,
      name: 'Chemistry C1',
      grade_level: 'Secondary 3',
      subject: 'Chemistry',
      room: 'Hall A',
      capacity: 25,
      enrolled_count: 0,
      teacher_id: null,
      teacher_name: 'Mr. Rami',
      created_at: new Date().toISOString(),
    },
    {
      id: GRP_BIO_S2,
      name: 'Biology S2',
      grade_level: 'Secondary 2',
      subject: 'Biology',
      room: 'Lab B',
      capacity: 25,
      enrolled_count: 0,
      teacher_id: null,
      teacher_name: 'Ms. Salma',
      created_at: new Date().toISOString(),
    },
  ];

  const mockStudent = {
    id: STU_1,
    full_name: 'Youssef Tariq',
    student_code: 'ET-101',
    group_id: GRP_PHYS,
    class_name: 'Physics F1',
    grade_level: 'Secondary 3',
    qr_code_hash: 'QR-101',
    parent_name: 'Tariq Guardian',
    parent_phone: '01012345678',
    status: 'active' as const,
    created_at: new Date().toISOString(),
  };

  const mockPendingRequest = {
    id: REQ_1,
    student_id: STU_1,
    student_name: 'Youssef Tariq',
    student_code: 'ET-101',
    grade_level: 'Secondary 3',
    request_type: 'permanent_transfer' as const,
    from_group_id: GRP_PHYS,
    from_group_name: 'Physics F1',
    to_group_id: GRP_CHEM,
    to_group_name: 'Chemistry C1',
    to_group_enrolled_count: 0,
    to_group_capacity: 25,
    session_date: null,
    reason: 'Prefer Chemistry morning timing',
    status: 'pending' as const,
    admin_response_note: null,
    reviewed_at: null,
    created_at: '2026-11-28T10:00:00Z',
  };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('1. AdminDashboard shows multi-group enrollments, disables cross-grade checkboxes in Edit modal, saves extra groups, and approves group requests', async () => {
    vi.mocked(useAuth).mockReturnValue({
      user: { id: 'admin-u-1', email: 'admin@edutrack.local' } as never,
      profile: { id: 'admin-u-1', email: 'admin@edutrack.local', full_name: 'Admin', role: 'admin' },
      signOut: vi.fn(),
      isRevalidating: false,
    } as never);

    vi.spyOn(adminService, 'getDashboardOverview').mockResolvedValue({ data: mockOverview, error: null });
    vi.spyOn(adminService, 'getClasses').mockResolvedValue({ data: mockClasses, error: null });
    vi.spyOn(adminService, 'getTeachers').mockResolvedValue({ data: [], error: null });
    vi.spyOn(adminService, 'getStudents').mockResolvedValue({ data: [mockStudent], error: null });
    vi.spyOn(scheduleService, 'listRooms').mockResolvedValue({ data: [], error: null });
    vi.spyOn(scheduleService, 'listClassSessions').mockResolvedValue({ data: [], error: null });
    vi.spyOn(groupRequestsService, 'adminListStudentEnrollments').mockResolvedValue({
      data: [
        {
          student_id: STU_1,
          groups: [
            { id: GRP_PHYS, name: 'Physics F1', grade_level: 'Secondary 3', subject: 'Physics' },
            { id: GRP_MATH, name: 'Math M1', grade_level: 'Secondary 3', subject: 'Mathematics' },
          ],
        },
      ],
      error: null,
    });
    vi.spyOn(groupRequestsService, 'adminListGroupRequests').mockResolvedValue({
      data: [mockPendingRequest],
      error: null,
    });
    vi.spyOn(adminService, 'updateStudent').mockResolvedValue({ data: mockStudent, error: null });
    const setGroupsSpy = vi.spyOn(groupRequestsService, 'adminSetStudentGroups').mockResolvedValue({
      data: {
        student_id: STU_1,
        group_id: GRP_PHYS,
        groups: [
          { id: GRP_PHYS, name: 'Physics F1', grade_level: 'Secondary 3', subject: 'Physics' },
          { id: GRP_MATH, name: 'Math M1', grade_level: 'Secondary 3', subject: 'Mathematics' },
          { id: GRP_CHEM, name: 'Chemistry C1', grade_level: 'Secondary 3', subject: 'Chemistry' },
        ],
      },
      error: null,
    });
    const reviewReqSpy = vi.spyOn(groupRequestsService, 'adminReviewGroupRequest').mockResolvedValue({
      data: { ...mockPendingRequest, status: 'approved', admin_response_note: 'Approved for C1' },
      error: null,
    });

    render(
      <PreferencesProvider>
        <AdminDashboard />
      </PreferencesProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('admin-requests-pending-badge').textContent).toBe('1');
    });

    fireEvent.click(screen.getByTestId('admin-nav-students'));
    await waitFor(() => {
      expect(screen.getByTestId(`student-groups-cell-${STU_1}`)).toBeDefined();
    });
    const groupsCellText = screen.getByTestId(`student-groups-cell-${STU_1}`).textContent || '';
    expect(groupsCellText).toContain('2 groups');
    expect(groupsCellText).toContain('Physics F1');
    expect(groupsCellText).toContain('Math M1');

    // Open Edit modal -> Biology S2 must be disabled due to grade mismatch; Chemistry C1 can be checked
    fireEvent.click(screen.getByTestId(`edit-student-btn-${STU_1}`));
    await waitFor(() => {
      expect(screen.getByTestId('edit-student-groups-checkboxes')).toBeDefined();
    });
    const bioCheckbox = screen.getByTestId(`edit-student-group-checkbox-${GRP_BIO_S2}`) as HTMLInputElement;
    expect(bioCheckbox.disabled).toBe(true);
    expect(screen.getByTestId(`edit-student-group-grade-badge-${GRP_BIO_S2}`).textContent).toContain(
      'Different grade'
    );

    fireEvent.click(screen.getByTestId(`edit-student-group-checkbox-${GRP_CHEM}`));
    fireEvent.click(screen.getByTestId('edit-student-submit-btn'));

    await waitFor(() => {
      expect(setGroupsSpy).toHaveBeenCalledWith(STU_1, [GRP_PHYS, GRP_MATH, GRP_CHEM]);
    });

    // Switch to Group Requests tab and approve pending request
    fireEvent.click(screen.getByTestId('admin-nav-requests'));
    await waitFor(() => {
      expect(screen.getByTestId(`admin-group-request-card-${REQ_1}`)).toBeDefined();
    });
    fireEvent.change(screen.getByTestId(`group-request-note-${REQ_1}`), {
      target: { value: 'Approved for C1' },
    });
    fireEvent.click(screen.getByTestId(`approve-group-request-${REQ_1}`));

    await waitFor(() => {
      expect(reviewReqSpy).toHaveBeenCalledWith(REQ_1, 'approved', 'Approved for C1');
    });
  });

  it('2. StudentPortal displays all enrolled groups and submits a temporary makeup request', async () => {
    vi.mocked(useAuth).mockReturnValue({
      user: { id: 'stu-u-1', email: 'student@edutrack.local' } as never,
      profile: { id: 'stu-u-1', email: 'student@edutrack.local', full_name: 'Youssef Tariq', role: 'student' },
      signOut: vi.fn(),
      isRevalidating: false,
    } as never);

    vi.spyOn(studentPortalService, 'getStudentPortalData').mockResolvedValue({
      data: {
        linked: true,
        student: {
          id: STU_1,
          full_name: 'Youssef Tariq',
          student_code: 'ET-101',
          grade_level: 'Secondary 3',
          status: 'active',
          group: { id: GRP_PHYS, name: 'Physics F1', grade_level: 'Secondary 3', subject: 'Physics' },
          groups: [
            { id: GRP_PHYS, name: 'Physics F1', grade_level: 'Secondary 3', subject: 'Physics' },
            { id: GRP_MATH, name: 'Math M1', grade_level: 'Secondary 3', subject: 'Mathematics' },
          ],
        },
        attendance: [],
        grades: [],
      },
      error: null,
    });
    vi.spyOn(studentPortalService, 'getStudentAssignments').mockResolvedValue({
      data: { linked: true, assignments: [] },
      error: null,
    });
    vi.spyOn(scheduleService, 'getStudentWeeklySchedule').mockResolvedValue({ data: [], error: null });
    const GRP_PHYS_2 = 'grp-2b';
    vi.spyOn(groupRequestsService, 'getStudentAvailableTransferGroups').mockResolvedValue({
      data: [
        {
          id: GRP_PHYS,
          name: 'Physics F1',
          grade_level: 'Secondary 3',
          subject: 'Physics',
          room: 'Hall A',
          capacity: 30,
          enrolled_count: 1,
          schedule: 'Sun 16:00',
          is_enrolled: true,
        },
        {
          id: GRP_PHYS_2,
          name: 'Physics F2',
          grade_level: 'Secondary 3',
          subject: 'Physics',
          room: 'Hall B',
          capacity: 25,
          enrolled_count: 4,
          schedule: 'Wed 16:00',
          is_enrolled: false,
        },
        {
          id: GRP_CHEM,
          name: 'Chemistry C1',
          grade_level: 'Secondary 3',
          subject: 'Chemistry',
          room: 'Hall A',
          capacity: 25,
          enrolled_count: 0,
          schedule: 'Thu 16:00',
          is_enrolled: false,
        },
      ],
      error: null,
    });
    vi.spyOn(groupRequestsService, 'getMyStudentGroupRequests').mockResolvedValue({ data: [], error: null });
    const submitSpy = vi.spyOn(groupRequestsService, 'submitStudentGroupRequest').mockResolvedValue({
      data: {
        ...mockPendingRequest,
        to_group_id: GRP_PHYS_2,
        to_group_name: 'Physics F2',
        request_type: 'temporary_makeup',
        session_date: '2026-12-06',
        reason: 'Attending morning makeup',
      },
      error: null,
    });

    render(
      <PreferencesProvider>
        <StudentPortal />
      </PreferencesProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('student-groups-count-badge').textContent).toBe('2 groups');
    });
    expect(screen.getByTestId(`student-enrolled-group-${GRP_PHYS}`).textContent).toContain('Physics F1');
    expect(screen.getByTestId(`student-enrolled-group-${GRP_MATH}`).textContent).toContain('Math M1');

    await waitFor(() => {
      expect(screen.getByTestId('group-request-to-select')).toBeDefined();
    });
    const toSelect = screen.getByTestId('group-request-to-select') as HTMLSelectElement;
    const optionValues = Array.from(toSelect.options).map((o) => o.value);
    expect(optionValues).toEqual([GRP_PHYS_2]);
    expect(optionValues).not.toContain(GRP_CHEM);
    expect(screen.getByTestId('selected-target-group-preview').textContent).toContain('Wed 4:00 PM');
    expect(screen.queryByTestId('group-request-subject-mismatch-warn')).toBeNull();

    fireEvent.change(screen.getByTestId('group-request-type-select'), {
      target: { value: 'temporary_makeup' },
    });
    fireEvent.change(screen.getByTestId('group-request-date-input'), {
      target: { value: '2026-12-06' },
    });
    fireEvent.change(screen.getByTestId('group-request-reason-input'), {
      target: { value: 'Attending morning makeup' },
    });
    fireEvent.click(screen.getByTestId('submit-group-request-btn'));

    await waitFor(() => {
      expect(submitSpy).toHaveBeenCalledWith({
        requestType: 'temporary_makeup',
        fromGroupId: GRP_PHYS,
        toGroupId: GRP_PHYS_2,
        reason: 'Attending morning makeup',
        sessionDate: '2026-12-06',
      });
    });
    expect(screen.getByTestId('student-group-request-success')).toBeDefined();
  });

  it('2b. StudentGroupRequestsPanel dynamically filters targets by selected source subject (EN/AR alias) and shows contextual empty copy', async () => {
    vi.mocked(useAuth).mockReturnValue({
      user: { id: 'stu-u-1', email: 'student@edutrack.local' } as never,
      profile: { id: 'stu-u-1', email: 'student@edutrack.local', full_name: 'Youssef Tariq', role: 'student' },
      signOut: vi.fn(),
      isRevalidating: false,
    } as never);

    vi.spyOn(studentPortalService, 'getStudentPortalData').mockResolvedValue({
      data: {
        linked: true,
        student: {
          id: STU_1,
          full_name: 'Youssef Tariq',
          student_code: 'ET-101',
          grade_level: 'Secondary 3',
          status: 'active',
          group: { id: GRP_PHYS, name: 'Physics F1', grade_level: 'Secondary 3', subject: 'Physics' },
          groups: [
            { id: GRP_PHYS, name: 'Physics F1', grade_level: 'Secondary 3', subject: 'Physics' },
            { id: GRP_CHEM, name: 'Chemistry C1', grade_level: 'Secondary 3', subject: 'Chemistry' },
          ],
        },
        attendance: [],
        grades: [],
      },
      error: null,
    });
    vi.spyOn(studentPortalService, 'getStudentAssignments').mockResolvedValue({
      data: { linked: true, assignments: [] },
      error: null,
    });
    vi.spyOn(scheduleService, 'getStudentWeeklySchedule').mockResolvedValue({ data: [], error: null });
    vi.spyOn(groupRequestsService, 'getStudentAvailableTransferGroups').mockResolvedValue({
      data: [
        {
          id: GRP_PHYS,
          name: 'Physics F1',
          grade_level: 'Secondary 3',
          subject: 'Physics',
          room: 'Hall A',
          capacity: 30,
          enrolled_count: 1,
          schedule: 'Sun 16:00',
          is_enrolled: true,
        },
        {
          id: 'grp-phys-ar',
          name: 'فيزياء المساء',
          grade_level: 'Secondary 3',
          subject: 'الفيزياء',
          room: 'Hall C',
          capacity: 25,
          enrolled_count: 2,
          schedule: 'Thu 19:00',
          is_enrolled: false,
        },
        {
          id: GRP_CHEM,
          name: 'Chemistry C1',
          grade_level: 'Secondary 3',
          subject: 'Chemistry',
          room: 'Lab 2',
          capacity: 25,
          enrolled_count: 5,
          schedule: 'Tue 14:00',
          is_enrolled: true,
        },
      ],
      error: null,
    });
    vi.spyOn(groupRequestsService, 'getMyStudentGroupRequests').mockResolvedValue({ data: [], error: null });

    render(
      <PreferencesProvider>
        <StudentPortal />
      </PreferencesProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('group-request-to-select')).toBeDefined();
    });

    // Under Physics F1, the Arabic-labeled 'الفيزياء' same-grade group IS matched and selectable
    const toSelect = screen.getByTestId('group-request-to-select') as HTMLSelectElement;
    expect(Array.from(toSelect.options).map((o) => o.value)).toEqual(['grp-phys-ar']);

    // Switch source group to Chemistry C1 -> zero other Chemistry groups exist -> contextual empty state
    fireEvent.change(screen.getByTestId('group-request-from-select'), {
      target: { value: GRP_CHEM },
    });

    await waitFor(() => {
      const emptyBox = screen.getByTestId('student-no-eligible-groups');
      expect(emptyBox.textContent).toContain('Chemistry');
    });
    expect((screen.getByTestId('submit-group-request-btn') as HTMLButtonElement).disabled).toBe(true);
  });

  it('3. ParentPortal displays multi-group summary in Linked Children selector, Selected Child card, and child group requests', async () => {
    vi.mocked(useAuth).mockReturnValue({
      user: { id: 'par-u-1', email: 'parent@edutrack.local' } as never,
      profile: { id: 'par-u-1', email: 'parent@edutrack.local', full_name: 'Tariq Guardian', role: 'parent' },
      signOut: vi.fn(),
      isRevalidating: false,
    } as never);

    vi.spyOn(parentPortalService, 'getParentPortalChildren').mockResolvedValue({
      data: [
        {
          id: STU_1,
          full_name: 'Youssef Tariq',
          student_code: 'ET-101',
          grade_level: 'Secondary 3',
          status: 'active',
          group: { id: GRP_PHYS, name: 'Physics F1', grade_level: 'Secondary 3', subject: 'Physics' },
          groups: [
            { id: GRP_PHYS, name: 'Physics F1', grade_level: 'Secondary 3', subject: 'Physics' },
            { id: GRP_MATH, name: 'Math M1', grade_level: 'Secondary 3', subject: 'Mathematics' },
          ],
        },
      ],
      error: null,
    });

    vi.spyOn(parentPortalService, 'getParentChildDetails').mockResolvedValue({
      data: {
        child: {
          id: STU_1,
          full_name: 'Youssef Tariq',
          student_code: 'ET-101',
          grade_level: 'Secondary 3',
          status: 'active',
          group: { id: GRP_PHYS, name: 'Physics F1', grade_level: 'Secondary 3', subject: 'Physics' },
          groups: [
            { id: GRP_PHYS, name: 'Physics F1', grade_level: 'Secondary 3', subject: 'Physics' },
            { id: GRP_MATH, name: 'Math M1', grade_level: 'Secondary 3', subject: 'Mathematics' },
          ],
        },
        attendance: [],
        grades: [],
        notes: [],
      },
      error: null,
    });
    vi.spyOn(parentPortalService, 'getParentChildAssignments').mockResolvedValue({ data: [], error: null });
    vi.spyOn(scheduleService, 'getParentChildWeeklySchedule').mockResolvedValue({ data: [], error: null });
    vi.spyOn(groupRequestsService, 'getParentChildGroupRequests').mockResolvedValue({
      data: [mockPendingRequest],
      error: null,
    });

    render(
      <PreferencesProvider>
        <ParentPortal />
      </PreferencesProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId(`parent-selector-groups-${STU_1}`)).toBeDefined();
    });
    expect(screen.getByTestId(`parent-selector-groups-${STU_1}`).textContent).toContain('Physics F1, Math M1');
    expect(screen.getByTestId('parent-child-groups-count').textContent).toBe('2 groups');
    expect(screen.getByTestId(`parent-child-group-item-${GRP_PHYS}`).textContent).toContain('Physics F1');
    expect(screen.getByTestId(`parent-child-group-item-${GRP_MATH}`).textContent).toContain('Math M1');

    await waitFor(() => {
      expect(screen.getByTestId('parent-child-group-requests')).toBeDefined();
    });
    expect(screen.getByTestId(`parent-group-request-item-${REQ_1}`).textContent).toContain('Chemistry C1');
  });

  it('4. StudentGroupRequestsPanel enforces pending request quota badge (2/2) and disables submitting when capped', async () => {
    const GRP_PHYS_2 = 'grp-phys-2';
    vi.mocked(useAuth).mockReturnValue({
      user: { id: 'stu-u-1', email: 'student@edutrack.local' } as never,
      profile: { id: 'stu-u-1', email: 'student@edutrack.local', full_name: 'Youssef Tariq', role: 'student' },
      signOut: vi.fn(),
      isRevalidating: false,
    } as never);

    vi.spyOn(studentPortalService, 'getStudentPortalData').mockResolvedValue({
      data: {
        linked: true,
        student: {
          id: STU_1,
          full_name: 'Youssef Tariq',
          student_code: 'ET-101',
          grade_level: 'Secondary 3',
          status: 'active',
          group: { id: GRP_PHYS, name: 'Physics F1', grade_level: 'Secondary 3', subject: 'Physics' },
          groups: [
            { id: GRP_PHYS, name: 'Physics F1', grade_level: 'Secondary 3', subject: 'Physics' },
          ],
        },
        attendance: [],
        grades: [],
      },
      error: null,
    });
    vi.spyOn(studentPortalService, 'getStudentAssignments').mockResolvedValue({
      data: { linked: true, assignments: [] },
      error: null,
    });
    vi.spyOn(scheduleService, 'getStudentWeeklySchedule').mockResolvedValue({ data: [], error: null });
    vi.spyOn(groupRequestsService, 'getStudentAvailableTransferGroups').mockResolvedValue({
      data: [
        {
          id: GRP_PHYS,
          name: 'Physics F1',
          grade_level: 'Secondary 3',
          subject: 'Physics',
          room: 'Hall A',
          capacity: 30,
          enrolled_count: 1,
          schedule: 'Sun 16:00',
          is_enrolled: true,
        },
        {
          id: GRP_PHYS_2,
          name: 'Physics F2',
          grade_level: 'Secondary 3',
          subject: 'Physics',
          room: 'Hall B',
          capacity: 25,
          enrolled_count: 2,
          schedule: 'Wed 16:00',
          is_enrolled: false,
        },
      ],
      error: null,
    });
    vi.spyOn(groupRequestsService, 'getMyStudentGroupRequests').mockResolvedValue({
      data: [
        {
          ...mockPendingRequest,
          id: 'req-cap-1',
          to_group_id: GRP_PHYS_2,
          to_group_name: 'Physics F2',
          request_type: 'permanent_transfer',
          status: 'pending',
        },
        {
          ...mockPendingRequest,
          id: 'req-cap-2',
          to_group_id: 'grp-phys-3',
          to_group_name: 'Physics F3',
          request_type: 'temporary_makeup',
          session_date: '2026-12-08',
          status: 'pending',
        },
      ],
      error: null,
    });

    render(
      <PreferencesProvider>
        <StudentPortal />
      </PreferencesProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('student-pending-quota-badge').textContent).toContain('2 / 2');
    });
    expect(screen.getByTestId('student-request-cap-banner')).toBeDefined();
    fireEvent.change(screen.getByTestId('group-request-reason-input'), {
      target: { value: 'Trying a 3rd simultaneous request' },
    });
    expect((screen.getByTestId('submit-group-request-btn') as HTMLButtonElement).disabled).toBe(true);
  });
});
