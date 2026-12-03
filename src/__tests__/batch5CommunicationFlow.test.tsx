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
import { communicationService } from '../services/communicationService';
import { notificationService } from '../services/notificationService';
import { parentPortalService } from '../services/parentPortalService';
import { scheduleService } from '../services/scheduleService';
import { studentPortalService } from '../services/studentPortalService';
import { examService } from '../services/examService';
import { learningMaterialService } from '../services/learningMaterialService';
import { analyticsService } from '../services/analyticsService';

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
  role: 'admin' | 'parent' | 'student',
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

describe('Batch 5 UI & Integration Flows: Direct Messaging, Announcements & Attachments', () => {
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

  it('1. Admin publishes pinned center announcement with PDF attachment and sends 1-on-1 message to Parent', async () => {
    const user = userEvent.setup();
    const adminUid = '11111111-1111-4111-8111-111111111111';
    const parentUid = '22222222-2222-4222-8222-222222222222';
    mockPortalAuthSession(adminUid, 'admin@edutrack.local', 'admin', 'Demo Admin');

    vi.spyOn(adminService, 'getDashboardOverview').mockResolvedValue({
      data: {
        stats: {
          totalStudents: { value: '1', change: 'Active' },
          teachers: { value: '1', change: 'Active' },
          activeClasses: { value: '1', change: 'Active' },
          attendanceToday: { value: '1', change: '1 today' },
        },
        weeklyAttendance: [],
        recentActivities: [],
        studentAttendance: [],
      },
      error: null,
    });
    vi.spyOn(adminService, 'getClasses').mockResolvedValue({ data: [], error: null });
    vi.spyOn(adminService, 'getStudents').mockResolvedValue({ data: [], error: null });
    vi.spyOn(adminService, 'getTeachers').mockResolvedValue({ data: [], error: null });
    vi.spyOn(attendanceService, 'getGroupRosterAttendance').mockResolvedValue({ data: [], error: null });
    vi.spyOn(accountLinkingService, 'getProfilesByRole').mockResolvedValue({ data: [], error: null });
    vi.spyOn(accountLinkingService, 'getParentStudentLinks').mockResolvedValue({ data: [], error: null });

    vi.spyOn(communicationService, 'getAnnouncements').mockResolvedValue({ data: [], error: null });
    const createAnnSpy = vi.spyOn(communicationService, 'createAnnouncement').mockResolvedValue({
      data: {
        id: 'ann-1',
        scope: 'all',
        group_id: null,
        group_name: null,
        author_role: 'admin',
        author_name: 'Demo Admin',
        title: 'Ramadan Schedule',
        body: 'Classes start at 3 PM.',
        is_pinned: true,
        has_attachment: true,
        attachment_file_name: 'schedule.pdf',
        attachment_file_size_bytes: 1024,
        attachment_mime_type: 'application/pdf',
        can_delete: true,
        created_at: '2026-11-27T17:00:00Z',
      },
      error: null,
    });

    vi.spyOn(communicationService, 'getDirectContacts').mockResolvedValue({
      data: [
        { user_id: parentUid, full_name: 'Tariq Guardian', role: 'parent', subtitle: 'Parent of Youssef Tariq' },
      ],
      error: null,
    });
    vi.spyOn(communicationService, 'getDirectThreads').mockResolvedValue({ data: [], error: null });
    vi.spyOn(communicationService, 'getDirectThreadMessages').mockResolvedValue({
      data: {
        thread_id: null,
        partner: { user_id: parentUid, full_name: 'Tariq Guardian', role: 'parent' },
        can_reply: true,
        messages: [],
      },
      error: null,
    });
    const sendDmSpy = vi.spyOn(communicationService, 'sendDirectMessage').mockResolvedValue({
      data: {
        id: 'dm-1',
        thread_id: 'th-1',
        sender_role: 'admin',
        sender_name: 'Demo Admin',
        body: 'Hello Tariq, tuition receipt attached.',
        has_attachment: false,
        attachment_file_name: null,
        attachment_file_size_bytes: null,
        attachment_mime_type: null,
        is_read: false,
        is_mine: true,
        created_at: '2026-11-27T17:05:00Z',
      },
      error: null,
    });

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('admin-nav-communication')).toBeDefined());
    await user.click(screen.getByTestId('admin-nav-communication'));

    await waitFor(() => expect(screen.getByTestId('announcement-publish-form')).toBeDefined());
    await user.type(screen.getByTestId('announcement-title-input'), 'Ramadan Schedule');
    await user.type(screen.getByTestId('announcement-body-input'), 'Classes start at 3 PM.');
    await user.click(screen.getByTestId('announcement-pin-checkbox'));
    const pdfFile = new File(['%PDF-1.4\n'], 'schedule.pdf', { type: 'application/pdf' });
    await user.upload(screen.getByTestId('announcement-attachment-input'), pdfFile);
    await user.click(screen.getByTestId('publish-announcement-btn'));

    await waitFor(() => {
      expect(createAnnSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: adminUid,
          scope: 'all',
          title: 'Ramadan Schedule',
          isPinned: true,
          file: pdfFile,
        })
      );
    });

    await user.click(screen.getByTestId('comm-tab-messages'));
    await waitFor(() => expect(screen.getByTestId('dm-contact-select')).toBeDefined());
    await user.selectOptions(screen.getByTestId('dm-contact-select'), parentUid);
    await waitFor(() => expect(screen.getByTestId('dm-message-input')).toBeDefined());
    await user.type(screen.getByTestId('dm-message-input'), 'Hello Tariq, tuition receipt attached.');
    await user.click(screen.getByTestId('dm-send-btn'));

    await waitFor(() => {
      expect(sendDmSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: adminUid,
          recipientUserId: parentUid,
          body: 'Hello Tariq, tuition receipt attached.',
        })
      );
    });
  });

  it('2. Parent reads announcement + opens PDF + replies to Admin, and Student checks announcements & Teacher DM', async () => {
    const user = userEvent.setup();
    const adminUid = '11111111-1111-4111-8111-111111111111';
    const parentUid = '22222222-2222-4222-8222-222222222222';
    const studentUid = '33333333-3333-4333-8333-333333333333';
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

    // 2a. Parent Portal
    mockPortalAuthSession(parentUid, 'p1@edutrack.local', 'parent', 'Tariq Guardian');
    vi.spyOn(parentPortalService, 'getParentPortalChildren').mockResolvedValue({ data: [], error: null });
    vi.spyOn(communicationService, 'getAnnouncements').mockResolvedValue({
      data: [
        {
          id: 'ann-1',
          scope: 'all',
          group_id: null,
          group_name: null,
          author_role: 'admin',
          author_name: 'Demo Admin',
          title: 'Welcome Announcement',
          body: 'Term opens next Sunday.',
          is_pinned: true,
          has_attachment: true,
          attachment_file_name: 'guide.pdf',
          attachment_file_size_bytes: 2048,
          attachment_mime_type: 'application/pdf',
          can_delete: false,
          created_at: '2026-11-27T17:00:00Z',
        },
      ],
      error: null,
    });
    const openAttSpy = vi.spyOn(communicationService, 'openAnnouncementAttachment').mockResolvedValue({
      data: { signedUrl: 'https://storage.local/guide.pdf', fileName: 'guide.pdf' },
      error: null,
    });
    vi.spyOn(communicationService, 'getDirectContacts').mockResolvedValue({
      data: [{ user_id: adminUid, full_name: 'Demo Admin', role: 'admin', subtitle: 'Learning Center Administration' }],
      error: null,
    });
    vi.spyOn(communicationService, 'getDirectThreads').mockResolvedValue({ data: [], error: null });
    vi.spyOn(communicationService, 'getDirectThreadMessages').mockResolvedValue({
      data: {
        thread_id: 'th-1',
        partner: { user_id: adminUid, full_name: 'Demo Admin', role: 'admin' },
        can_reply: true,
        messages: [],
      },
      error: null,
    });
    const parentSendSpy = vi.spyOn(communicationService, 'sendDirectMessage').mockResolvedValue({
      data: {
        id: 'dm-2',
        thread_id: 'th-1',
        sender_role: 'parent',
        sender_name: 'Tariq Guardian',
        body: 'Thanks, received!',
        has_attachment: false,
        attachment_file_name: null,
        attachment_file_size_bytes: null,
        attachment_mime_type: null,
        is_read: false,
        is_mine: true,
        created_at: '2026-11-27T17:10:00Z',
      },
      error: null,
    });

    const parentMount = render(<App />);
    await waitFor(() => expect(screen.getByTestId('open-announcement-att-ann-1')).toBeDefined());
    await user.click(screen.getByTestId('open-announcement-att-ann-1'));
    await waitFor(() => {
      expect(openAttSpy).toHaveBeenCalledWith('ann-1');
      expect(openSpy).toHaveBeenCalled();
    });

    await user.click(screen.getByTestId('comm-tab-messages'));
    await user.selectOptions(screen.getByTestId('dm-contact-select'), adminUid);
    await waitFor(() => expect(screen.getByTestId('dm-message-input')).toBeDefined());
    await user.type(screen.getByTestId('dm-message-input'), 'Thanks, received!');
    await user.click(screen.getByTestId('dm-send-btn'));
    await waitFor(() => {
      expect(parentSendSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: parentUid,
          recipientUserId: adminUid,
          body: 'Thanks, received!',
        })
      );
    });
    parentMount.unmount();

    // 2b. Student Portal sees communication center cleanly
    vi.restoreAllMocks();
    vi.spyOn(notificationService, 'getMyNotifications').mockResolvedValue({ data: { unread_count: 0, notifications: [] }, error: null });
    vi.spyOn(notificationService, 'subscribeToNotificationMarkers').mockReturnValue(() => {});
    mockPortalAuthSession(studentUid, 's1@edutrack.local', 'student', 'Youssef Tariq');
    vi.spyOn(studentPortalService, 'getStudentPortalData').mockResolvedValue({
      data: {
        linked: true,
        student: { id: 'st-1', full_name: 'Youssef Tariq', student_code: 'ET-101', grade_level: 'Grade 10', status: 'active', group: { id: 'g-1', name: 'Physics A', grade_level: 'Grade 10' } },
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
    vi.spyOn(analyticsService, 'getStudentGamificationProfile').mockResolvedValue({ data: null, error: null });
    vi.spyOn(communicationService, 'getAnnouncements').mockResolvedValue({
      data: [
        {
          id: 'ann-2',
          scope: 'group',
          group_id: 'g-1',
          group_name: 'Physics A',
          author_role: 'teacher',
          author_name: 'Mr. Rami',
          title: 'Lab tomorrow',
          body: 'Bring calculators.',
          is_pinned: false,
          has_attachment: false,
          attachment_file_name: null,
          attachment_file_size_bytes: null,
          attachment_mime_type: null,
          can_delete: false,
          created_at: '2026-11-27T17:15:00Z',
        },
      ],
      error: null,
    });
    vi.spyOn(communicationService, 'getDirectContacts').mockResolvedValue({ data: [], error: null });
    vi.spyOn(communicationService, 'getDirectThreads').mockResolvedValue({ data: [], error: null });

    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId('announcement-card-ann-2').textContent).toContain('Lab tomorrow');
    });
  });
});
