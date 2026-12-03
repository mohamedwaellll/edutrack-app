// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { AuthPage } from '../components/AuthPage';
import { AdminDashboard } from '../components/AdminDashboard';
import { TeacherPortal } from '../components/TeacherPortal';
import { StudentPortal } from '../components/StudentPortal';
import { ParentPortal } from '../components/ParentPortal';
import { ChangePasswordButton } from '../components/ChangePasswordModal';
import { validateEgyptianMobilePhone, validateStrongPassword } from '../utils/phoneValidation';
import { useAuth } from '../contexts/authState';
import { PreferencesProvider } from '../contexts/PreferencesContext';
import { adminService } from '../services/adminService';
import { scheduleService } from '../services/scheduleService';
import { teacherPortalService } from '../services/teacherPortalService';
import { studentPortalService } from '../services/studentPortalService';
import { parentPortalService } from '../services/parentPortalService';
import { groupRequestsService } from '../services/groupRequestsService';

vi.mock('../contexts/authState', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../contexts/authState')>();
  return {
    ...actual,
    getPasswordResetRedirectUrl: () => 'http://localhost:5173/reset-password',
    useAuth: vi.fn(),
  };
});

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
  AdminSchedulesPanel: () => <div data-testid="mock-schedules">Schedules</div>,
}));
vi.mock('../components/AdminParentsPanel', () => ({
  AdminParentsPanel: () => <div data-testid="mock-parents">Parents</div>,
}));
vi.mock('../components/AccountLinkingPanel', () => ({
  AccountLinkingPanel: () => <div data-testid="mock-linking">Linking</div>,
}));
vi.mock('../components/CommunicationCenterPanel', () => ({
  CommunicationCenterPanel: () => <div data-testid="mock-comm">Communication</div>,
}));
vi.mock('../components/WeeklyScheduleView', () => ({
  WeeklyScheduleView: () => <div data-testid="mock-weekly-schedule">Schedule</div>,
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
  AssignmentDeadlineNotice: () => <div data-testid="mock-deadline">Deadline</div>,
}));

vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  LineChart: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Line: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
  CartesianGrid: () => null,
}));

describe('Batch 6C Flows: Sign-Up, Google OAuth, Verify Email, Egyptian Mobile Validation & Change Password', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('1. Validates Egyptian mobile numbers (Vodafone, Etisalat, Orange, WE, +20, Arabic numerals) and strong passwords', () => {
    expect(validateEgyptianMobilePhone('01012345678')).toMatchObject({ valid: true, carrier: 'Vodafone' });
    expect(validateEgyptianMobilePhone('01112345678')).toMatchObject({ valid: true, carrier: 'Etisalat (e&)' });
    expect(validateEgyptianMobilePhone('01212345678')).toMatchObject({ valid: true, carrier: 'Orange' });
    expect(validateEgyptianMobilePhone('01512345678')).toMatchObject({ valid: true, carrier: 'WE' });
    expect(validateEgyptianMobilePhone('+20 100 123 4567')).toMatchObject({ valid: true, carrier: 'Vodafone' });
    expect(validateEgyptianMobilePhone('٠١٠١٢٣٤٥٦٧٨')).toMatchObject({ valid: true, carrier: 'Vodafone' });
    expect(validateEgyptianMobilePhone('01912345678').valid).toBe(false);
    expect(validateEgyptianMobilePhone('', { required: true }).valid).toBe(false);

    expect(validateStrongPassword('Abc123').valid).toBe(false);
    expect(validateStrongPassword('abcdefgh').valid).toBe(false);
    expect(validateStrongPassword('12345678').valid).toBe(false);
    expect(validateStrongPassword('StrongPass1').valid).toBe(true);
  });

  it('2. AuthPage switches to Create Account, enforces Egyptian phone validation, transitions to Verify Email, and supports Google OAuth + inline resend', async () => {
    const signInMock = vi.fn().mockResolvedValue({ success: false, error: 'Email not confirmed' });
    const signUpMock = vi.fn().mockResolvedValue({
      success: true,
      needsEmailVerification: true,
      error: null,
    });
    const resendMock = vi.fn().mockResolvedValue({ success: true, error: null });
    const googleMock = vi.fn().mockResolvedValue({ success: true, error: null });

    vi.mocked(useAuth).mockReturnValue({
      user: null,
      session: null,
      profile: null,
      role: null,
      status: 'unauthenticated',
      loading: false,
      isRevalidating: false,
      error: null,
      isConfigured: true,
      signIn: signInMock,
      signUpWithPassword: signUpMock,
      resendVerificationEmail: resendMock,
      signInWithGoogle: googleMock,
      signOut: vi.fn(),
      refreshProfile: vi.fn(),
    } as never);

    render(
      <PreferencesProvider>
        <AuthPage />
      </PreferencesProvider>
    );

    // Google button visible on Sign In view
    fireEvent.click(screen.getByTestId('google-oauth-btn'));
    await waitFor(() => expect(googleMock).toHaveBeenCalledTimes(1));

    // Unconfirmed sign-in triggers inline resend action
    fireEvent.change(screen.getByLabelText(/Email address/i), {
      target: { value: 'nour.khaled@gmail.com' },
    });
    fireEvent.change(screen.getByLabelText(/^Password$/i), {
      target: { value: 'StrongPass1' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Sign In to EduTrack/i }));

    await waitFor(() => {
      expect(screen.getByTestId('inline-resend-verification-btn')).toBeDefined();
    });
    fireEvent.click(screen.getByTestId('inline-resend-verification-btn'));
    await waitFor(() => {
      expect(resendMock).toHaveBeenCalledWith('nour.khaled@gmail.com');
      expect(screen.getByTestId('verify-email-screen')).toBeDefined();
    });

    // Return to Sign In, open Create Account tab
    fireEvent.click(screen.getByTestId('verify-back-to-signin-btn'));
    fireEvent.click(screen.getByTestId('auth-tab-signup'));
    await waitFor(() => expect(screen.getByTestId('signup-form')).toBeDefined());

    fireEvent.click(screen.getByTestId('signup-role-parent'));
    fireEvent.change(screen.getByTestId('signup-fullname-input'), { target: { value: 'Nour Khaled' } });
    fireEvent.change(screen.getByTestId('signup-email-input'), { target: { value: 'parent.nour@gmail.com' } });
    fireEvent.change(screen.getByTestId('signup-phone-input'), { target: { value: '01912345678' } });
    expect(screen.getByTestId('signup-phone-carrier').textContent).toContain('010, 011, 012, or 015');

    fireEvent.change(screen.getByTestId('signup-phone-input'), { target: { value: '01012345678' } });
    expect(screen.getByTestId('signup-phone-carrier').textContent).toContain('Vodafone');

    fireEvent.change(screen.getByTestId('signup-password-input'), { target: { value: 'StrongPass1' } });
    fireEvent.change(screen.getByTestId('signup-confirm-password-input'), { target: { value: 'StrongPass1' } });
    fireEvent.click(screen.getByTestId('signup-submit-btn'));

    await waitFor(() => {
      expect(signUpMock).toHaveBeenCalledWith({
        fullName: 'Nour Khaled',
        email: 'parent.nour@gmail.com',
        password: 'StrongPass1',
        phone: '01012345678',
        role: 'parent',
      });
      expect(screen.getByTestId('verify-email-screen')).toBeDefined();
    });
  });

  it('3. ChangePasswordModal validates current/new password and updates password; open-change-password-btn appears across all 4 portals', async () => {
    const changePwMock = vi.fn().mockResolvedValue({ success: true, error: null });

    vi.mocked(useAuth).mockReturnValue({
      user: { id: 'u-admin', email: 'admin@edutrack.local' } as never,
      profile: { id: 'u-admin', email: 'admin@edutrack.local', full_name: 'Admin User', role: 'admin' },
      signOut: vi.fn(),
      changeOwnPassword: changePwMock,
      isRevalidating: false,
    } as never);

    const { unmount } = render(
      <PreferencesProvider>
        <ChangePasswordButton />
      </PreferencesProvider>
    );

    fireEvent.click(screen.getByTestId('open-change-password-btn'));
    await waitFor(() => expect(screen.getByTestId('change-password-modal')).toBeDefined());

    fireEvent.change(screen.getByTestId('current-password-input'), { target: { value: 'OldPass123' } });
    fireEvent.change(screen.getByTestId('new-password-input'), { target: { value: 'weak' } });
    fireEvent.change(screen.getByTestId('confirm-new-password-input'), { target: { value: 'weak' } });
    fireEvent.click(screen.getByTestId('submit-change-password-btn'));
    expect(screen.getByTestId('change-password-error')).toBeDefined();
    expect(changePwMock).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('new-password-input'), { target: { value: 'NewStrong99' } });
    fireEvent.change(screen.getByTestId('confirm-new-password-input'), { target: { value: 'NewStrong99' } });
    fireEvent.click(screen.getByTestId('submit-change-password-btn'));

    await waitFor(() => {
      expect(changePwMock).toHaveBeenCalledWith('OldPass123', 'NewStrong99');
      expect(screen.getByTestId('change-password-success')).toBeDefined();
    });
    unmount();

    // Verify button presence across all 4 portals
    vi.spyOn(adminService, 'getDashboardOverview').mockResolvedValue({
      data: {
        stats: {
          totalStudents: { value: '0', change: '' },
          teachers: { value: '0', change: '' },
          activeClasses: { value: '0', change: '' },
          attendanceToday: { value: '0', change: '' },
        },
        weeklyAttendance: [],
        recentActivities: [],
        studentAttendance: [],
      },
      error: null,
    });
    vi.spyOn(adminService, 'getClasses').mockResolvedValue({ data: [], error: null });
    vi.spyOn(adminService, 'getTeachers').mockResolvedValue({ data: [], error: null });
    vi.spyOn(adminService, 'getStudents').mockResolvedValue({ data: [], error: null });
    vi.spyOn(scheduleService, 'listRooms').mockResolvedValue({ data: [], error: null });
    vi.spyOn(scheduleService, 'listClassSessions').mockResolvedValue({ data: [], error: null });
    vi.spyOn(groupRequestsService, 'adminListStudentEnrollments').mockResolvedValue({ data: [], error: null });
    vi.spyOn(groupRequestsService, 'adminListGroupRequests').mockResolvedValue({ data: [], error: null });

    const r1 = render(
      <PreferencesProvider>
        <AdminDashboard />
      </PreferencesProvider>
    );
    await waitFor(() => expect(screen.getByTestId('open-change-password-btn')).toBeDefined());
    r1.unmount();

    vi.spyOn(teacherPortalService, 'getTeacherPortalContext').mockResolvedValue({
      data: { linked: false, teacher: null, groups: [] },
      error: null,
    });
    vi.spyOn(scheduleService, 'getTeacherWeeklySchedule').mockResolvedValue({ data: [], error: null });
    vi.mocked(useAuth).mockReturnValue({
      user: { id: 'u-tch', email: 't@edutrack.local' } as never,
      profile: { id: 'u-tch', email: 't@edutrack.local', full_name: 'Teacher', role: 'teacher' },
      signOut: vi.fn(),
      changeOwnPassword: changePwMock,
      isRevalidating: false,
    } as never);
    const r2 = render(
      <PreferencesProvider>
        <TeacherPortal />
      </PreferencesProvider>
    );
    await waitFor(() => expect(screen.getByTestId('open-change-password-btn')).toBeDefined());
    r2.unmount();

    vi.spyOn(studentPortalService, 'getStudentPortalData').mockResolvedValue({
      data: { linked: false, student: null, attendance: [], grades: [] },
      error: null,
    });
    vi.spyOn(studentPortalService, 'getStudentAssignments').mockResolvedValue({
      data: { linked: false, assignments: [] },
      error: null,
    });
    vi.spyOn(scheduleService, 'getStudentWeeklySchedule').mockResolvedValue({ data: [], error: null });
    vi.mocked(useAuth).mockReturnValue({
      user: { id: 'u-stu', email: 's@edutrack.local' } as never,
      profile: { id: 'u-stu', email: 's@edutrack.local', full_name: 'Student', role: 'student' },
      signOut: vi.fn(),
      changeOwnPassword: changePwMock,
      isRevalidating: false,
    } as never);
    const r3 = render(
      <PreferencesProvider>
        <StudentPortal />
      </PreferencesProvider>
    );
    await waitFor(() => expect(screen.getByTestId('open-change-password-btn')).toBeDefined());
    r3.unmount();

    vi.spyOn(parentPortalService, 'getParentPortalChildren').mockResolvedValue({ data: [], error: null });
    vi.mocked(useAuth).mockReturnValue({
      user: { id: 'u-par', email: 'p@edutrack.local' } as never,
      profile: { id: 'u-par', email: 'p@edutrack.local', full_name: 'Parent', role: 'parent' },
      signOut: vi.fn(),
      changeOwnPassword: changePwMock,
      isRevalidating: false,
    } as never);
    const r4 = render(
      <PreferencesProvider>
        <ParentPortal />
      </PreferencesProvider>
    );
    await waitFor(() => expect(screen.getByTestId('open-change-password-btn')).toBeDefined());
    r4.unmount();
  });
});
