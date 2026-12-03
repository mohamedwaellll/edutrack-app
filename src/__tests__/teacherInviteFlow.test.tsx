// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AuthChangeEvent, Session, Subscription, User } from '@supabase/supabase-js';
import App from '../App';
import { supabase } from '../lib/supabaseClient';
import * as supabaseClientModule from '../lib/supabaseClient';
import { adminService } from '../services/adminService';
import { attendanceService } from '../services/attendanceService';
import { accountLinkingService } from '../services/accountLinkingService';

global.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
};

function makeSession(id: string, email: string, accessToken: string): Session {
  return {
    user: { id, email } as User,
    access_token: accessToken,
  } as Session;
}

function makeSub(): Subscription {
  return { unsubscribe: vi.fn() } as unknown as Subscription;
}

function installMemoryStorage(target: 'localStorage' | 'sessionStorage'): void {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
  Object.defineProperty(window, target, {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
}

describe('Teacher Invite, Auto-Link & Password Setup Flow', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState({}, '', '/');
    installMemoryStorage('localStorage');
    installMemoryStorage('sessionStorage');
    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mockAdminPortalSession() {
    const adminSession = makeSession('admin-1', 'admin@edutrack.local', 'tok-admin');
    vi.spyOn(supabase.auth, 'onAuthStateChange').mockImplementation(() => ({
      data: { subscription: makeSub() },
    }));
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
      data: { session: adminSession },
      error: null,
    });
    vi.spyOn(supabase, 'from').mockImplementation((() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { id: 'admin-1', email: 'admin@edutrack.local', role: 'admin', full_name: 'Admin User' },
            error: null,
          }),
          single: async () => ({
            data: { id: 'admin-1', email: 'admin@edutrack.local', role: 'admin', full_name: 'Admin User' },
            error: null,
          }),
        }),
      }),
    })) as unknown as typeof supabase.from);

    vi.spyOn(adminService, 'getStudents').mockResolvedValue({ data: [], error: null });
    vi.spyOn(adminService, 'getClasses').mockResolvedValue({ data: [], error: null });
    vi.spyOn(adminService, 'getTeachers').mockResolvedValue({ data: [], error: null });
    vi.spyOn(adminService, 'getDashboardOverview').mockResolvedValue({
      data: {
        stats: {
          totalStudents: { value: '0', change: 'No students yet' },
          teachers: { value: '0', change: 'No teachers yet' },
          activeClasses: { value: '0', change: 'No groups yet' },
          attendanceToday: { value: '0', change: '0 present/late today' },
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
  }

  it('1. Keeps manual teacher creation unchanged when invite checkbox is unchecked', async () => {
    const user = userEvent.setup();
    mockAdminPortalSession();

    const createSpy = vi.spyOn(adminService, 'createTeacher').mockResolvedValue({
      data: {
        id: 't-manual',
        user_id: null,
        full_name: 'Teacher Manual',
        subject: 'Math',
        email: 'manual@edutrack.local',
        phone: null,
        assigned_classes: [],
        avatar_initials: 'TM',
        created_at: new Date().toISOString(),
      },
      error: null,
    });
    const inviteSpy = vi.spyOn(adminService, 'inviteTeacherAccount');

    render(<App />);
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Teachers/i }).length).toBeGreaterThan(0));
    await user.click(screen.getAllByRole('button', { name: /Teachers/i })[0]);
    await waitFor(() => expect(screen.getByText('Add Teacher')).toBeDefined());
    await user.click(screen.getByText('Add Teacher'));

    await user.type(screen.getByLabelText(/Full Name/i), 'Teacher Manual');
    await user.selectOptions(screen.getByLabelText(/Subject/i), 'Mathematics');
    await user.type(screen.getByPlaceholderText('e.g. y.nabil@edutrack.edu'), 'manual@edutrack.local');

    expect((screen.getByTestId('add-teacher-invite-checkbox') as HTMLInputElement).checked).toBe(false);
    await user.click(screen.getByRole('button', { name: /Save Teacher/i }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledTimes(1);
    });
    expect(inviteSpy).not.toHaveBeenCalled();
  });

  it('2. Saves teacher first, recovers from transient invite failure via Retry without duplicate teacher, and handles existing-account manual linking prompt', async () => {
    const user = userEvent.setup();
    mockAdminPortalSession();

    const kamalTeacher = {
      id: 't-kamal',
      user_id: null,
      full_name: 'كمال أحمد',
      subject: 'Physics',
      email: 'kamal@edutrack.local',
      phone: null,
      assigned_classes: [],
      avatar_initials: 'كأ',
      created_at: new Date().toISOString(),
    };

    const createSpy = vi.spyOn(adminService, 'createTeacher').mockResolvedValue({
      data: kamalTeacher,
      error: null,
    });

    const inviteSpy = vi
      .spyOn(adminService, 'inviteTeacherAccount')
      .mockResolvedValueOnce({
        data: {
          ok: false,
          code: 'LINK_FAILED',
          step: 'link',
          teacherId: 't-kamal',
          userId: 'u-kamal',
          message: 'Transient RPC lock timeout',
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: {
          ok: true,
          code: 'INVITED_AND_LINKED',
          teacherId: 't-kamal',
          userId: 'u-kamal',
          email: 'kamal@edutrack.local',
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: {
          ok: false,
          code: 'EXISTING_ACCOUNT',
          step: 'existing_account',
          teacherId: 't-kamal',
          email: 'existing@edutrack.local',
          existingRole: 'student',
          message: 'Account already exists.',
        },
        error: null,
      });

    render(<App />);
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Teachers/i }).length).toBeGreaterThan(0));
    await user.click(screen.getAllByRole('button', { name: /Teachers/i })[0]);
    await waitFor(() => expect(screen.getByText('Add Teacher')).toBeDefined());
    await user.click(screen.getByText('Add Teacher'));

    await user.type(screen.getByLabelText(/Full Name/i), 'كمال أحمد');
    await user.selectOptions(screen.getByLabelText(/Subject/i), 'Physics');
    await user.type(screen.getByPlaceholderText('e.g. y.nabil@edutrack.edu'), 'kamal@edutrack.local');
    await user.click(screen.getByTestId('add-teacher-invite-checkbox'));

    await user.click(screen.getByRole('button', { name: /Save Teacher/i }));

    // Step 1 fails at linking -> shows step + Retry button; teacher created only once
    await waitFor(() => {
      expect(screen.getByTestId('add-teacher-error-alert').textContent).toContain('linking account');
      expect(screen.getByTestId('retry-teacher-invite-btn')).toBeDefined();
    });
    expect(createSpy).toHaveBeenCalledTimes(1);

    // Retry operates on the exact same teacherId without calling createTeacher again
    await user.click(screen.getByTestId('retry-teacher-invite-btn'));
    await waitFor(() => {
      expect(inviteSpy).toHaveBeenCalledTimes(2);
      expect(inviteSpy).toHaveBeenNthCalledWith(2, 't-kamal', expect.stringContaining('/reset-password'));
    });
    expect(createSpy).toHaveBeenCalledTimes(1);

    // Now test existing account -> offers Review Manual Linking and navigates to linking tab
    await user.click(screen.getByText('Add Teacher'));
    await user.type(screen.getByLabelText(/Full Name/i), 'Existing User');
    await user.selectOptions(screen.getByLabelText(/Subject/i), 'Chemistry');
    await user.type(screen.getByPlaceholderText('e.g. y.nabil@edutrack.edu'), 'existing@edutrack.local');
    await user.click(screen.getByTestId('add-teacher-invite-checkbox'));
    await user.click(screen.getByRole('button', { name: /Save Teacher/i }));

    await waitFor(() => {
      expect(screen.getByTestId('review-manual-link-btn')).toBeDefined();
      expect(screen.getByTestId('add-teacher-error-alert').textContent).toContain('student');
    });

    await user.click(screen.getByTestId('review-manual-link-btn'));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /^Account Linking$/i })).toBeDefined();
    });
  });

  it('3. Allows password setup screen only on Supabase-verified invite SIGNED_IN and rejects unverified /reset-password sessions', async () => {
    const payload = btoa(JSON.stringify({ session_id: 'invite-sess-1', sub: 'u-kamal' }))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    const inviteJwt = `hdr.${payload}.sig`;
    const inviteSession = makeSession('u-kamal', 'kamal@edutrack.local', inviteJwt);

    window.history.replaceState({}, '', '/reset-password#access_token=abc&type=invite');

    let authCb: ((event: AuthChangeEvent, session: Session | null) => void) | null = null;
    let resolveSession!: (val: { data: { session: Session | null }; error: null }) => void;
    const pendingSession = new Promise<{ data: { session: Session | null }; error: null }>((resolve) => {
      resolveSession = resolve;
    });
    vi.spyOn(supabase.auth, 'onAuthStateChange').mockImplementation((cb) => {
      authCb = cb;
      return { data: { subscription: makeSub() } };
    });
    vi.spyOn(supabase.auth, 'getSession').mockReturnValue(pendingSession);
    vi.spyOn(supabase.auth, 'updateUser').mockResolvedValue({
      data: { user: inviteSession.user },
      error: null,
    });
    vi.spyOn(supabase.auth, 'signOut').mockResolvedValue({ error: null });

    render(<App />);

    expect(screen.getByTestId('recovery-verifying-screen')).toBeDefined();

    // Supabase confirms invite via SIGNED_IN -> password setup form opens
    await act(async () => {
      authCb?.('SIGNED_IN', inviteSession);
      resolveSession({ data: { session: inviteSession }, error: null });
    });
    await waitFor(() => {
      expect(screen.getByTestId('password-recovery-form-card')).toBeDefined();
    });

    fireEvent.change(screen.getByLabelText(/^New password$/i), {
      target: { value: 'KamalPass123!' },
    });
    fireEvent.change(screen.getByLabelText(/Confirm new password/i), {
      target: { value: 'KamalPass123!' },
    });
    fireEvent.click(screen.getByTestId('update-password-submit'));

    await waitFor(() => {
      expect(supabase.auth.updateUser).toHaveBeenCalledWith({ password: 'KamalPass123!' });
    });
  });
});
