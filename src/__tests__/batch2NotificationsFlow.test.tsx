// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Session, Subscription, User } from '@supabase/supabase-js';
import App from '../App';
import { supabase } from '../lib/supabaseClient';
import * as supabaseClientModule from '../lib/supabaseClient';
import { notificationService } from '../services/notificationService';
import { parentPortalService } from '../services/parentPortalService';
import { teacherPortalService } from '../services/teacherPortalService';
import { scheduleService } from '../services/scheduleService';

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
  role: 'parent' | 'teacher',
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

describe('Batch 2 UI & Integration Flows: Notifications Center & Exam Alerts', () => {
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

  it('1. NotificationCenter displays unread badge, switches EN/AR text, filters unread, marks individual and all read in ParentPortal', async () => {
    const user = userEvent.setup();
    mockPortalAuthSession('u-p1', 'parent@edutrack.local', 'parent', 'Tariq Guardian');

    vi.spyOn(parentPortalService, 'getParentPortalChildren').mockResolvedValue({ data: [], error: null });
    vi.spyOn(notificationService, 'getMyNotifications').mockResolvedValue({
      data: {
        unread_count: 2,
        notifications: [
          {
            id: '00000000-0000-4000-8000-000000000101',
            category: 'attendance_present',
            title_en: 'Youssef checked in',
            title_ar: 'وصول يوسف إلى السنتر',
            body_en: 'Youssef checked in at 16:02.',
            body_ar: 'تم تسجيل حضور يوسف الساعة 16:02.',
            related_student_id: null,
            related_entity_id: null,
            is_read: false,
            read_at: null,
            created_at: '2026-11-27T14:02:00Z',
          },
          {
            id: '00000000-0000-4000-8000-000000000102',
            category: 'grade_posted',
            title_en: 'New grade: Midterm',
            title_ar: 'درجة جديدة: نصف العام',
            body_en: 'Scored 18 / 20.',
            body_ar: 'حصل على 18 / 20.',
            related_student_id: null,
            related_entity_id: null,
            is_read: false,
            read_at: null,
            created_at: '2026-11-27T13:00:00Z',
          },
        ],
      },
      error: null,
    });
    const markOneSpy = vi.spyOn(notificationService, 'markNotificationRead').mockResolvedValue({
      data: { id: '00000000-0000-4000-8000-000000000101', is_read: true, unread_count: 1 },
      error: null,
    });
    const markAllSpy = vi.spyOn(notificationService, 'markAllNotificationsRead').mockResolvedValue({
      data: { updated_count: 1, unread_count: 0 },
      error: null,
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('notification-unread-badge').textContent).toBe('2');
    });

    await user.click(screen.getByTestId('notification-bell-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('notification-center-panel')).toBeDefined();
      expect(screen.getByText('Youssef checked in')).toBeDefined();
    });

    // Switch to Arabic, reopen bell panel (since outside click closes popover), and confirm bilingual title renders
    await user.click(screen.getByTestId('language-toggle'));
    await user.click(screen.getByTestId('notification-bell-btn'));
    await waitFor(() => {
      expect(screen.getByText('وصول يوسف إلى السنتر')).toBeDefined();
    });

    // Mark first notification read -> badge updates to 1
    await user.click(screen.getByTestId('mark-notification-read-00000000-0000-4000-8000-000000000101'));
    await waitFor(() => {
      expect(markOneSpy).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000101');
      expect(screen.getByTestId('notification-unread-badge').textContent).toBe('1');
    });

    // Filter Unread -> only second item visible
    await user.click(screen.getByTestId('notif-filter-unread-btn'));
    expect(screen.queryByText('وصول يوسف إلى السنتر')).toBeNull();
    expect(screen.getByText('درجة جديدة: نصف العام')).toBeDefined();

    // Mark all read -> badge disappears
    await user.click(screen.getByTestId('mark-all-notifications-read-btn'));
    await waitFor(() => {
      expect(markAllSpy).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('notification-unread-badge')).toBeNull();
    });
  });

  it('2. Teacher portal publishes Exam Date Alert for selected group via notificationService', async () => {
    const user = userEvent.setup();
    mockPortalAuthSession('u-t1', 't1@edutrack.local', 'teacher', 'Mr. Rami');

    vi.spyOn(notificationService, 'getMyNotifications').mockResolvedValue({
      data: { unread_count: 0, notifications: [] },
      error: null,
    });
    const publishExamSpy = vi
      .spyOn(notificationService, 'publishExamScheduleNotification')
      .mockResolvedValue({
        data: { group_id: 'g-1', notified_count: 4 },
        error: null,
      });

    vi.spyOn(teacherPortalService, 'getTeacherPortalContext').mockResolvedValue({
      data: {
        linked: true,
        teacher: { id: 't-1', full_name: 'Mr. Rami', subject: 'Physics' },
        groups: [{ id: 'g-1', name: 'Physics A', grade_level: 'Grade 10', student_count: 2 }],
      },
      error: null,
    });
    vi.spyOn(teacherPortalService, 'getTeacherGroupStudents').mockResolvedValue({
      data: { group: { id: 'g-1', name: 'Physics A', grade_level: 'Grade 10' }, students: [] },
      error: null,
    });
    vi.spyOn(teacherPortalService, 'getTeacherAssignments').mockResolvedValue({ data: [], error: null });
    vi.spyOn(teacherPortalService, 'getTeacherGroupAttendance').mockResolvedValue({ data: [], error: null });
    vi.spyOn(scheduleService, 'getTeacherWeeklySchedule').mockResolvedValue({ data: [], error: null });

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('open-exam-alert-modal-btn')).toBeDefined());

    await user.click(screen.getByTestId('open-exam-alert-modal-btn'));
    await waitFor(() => expect(screen.getByTestId('exam-alert-modal')).toBeDefined());

    await user.type(screen.getByLabelText(/Exam Title/i), 'Monthly Physics Exam');
    await user.type(screen.getByLabelText(/Topics/i), 'Optics & Waves');
    await user.click(screen.getByTestId('submit-exam-alert-btn'));

    await waitFor(() => {
      expect(publishExamSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          groupId: 'g-1',
          examTitle: 'Monthly Physics Exam',
          details: 'Optics & Waves',
        })
      );
    });
  });
});
