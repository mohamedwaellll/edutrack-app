// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { Session, Subscription } from '@supabase/supabase-js';
import App from '../App';
import { supabase } from '../lib/supabaseClient';
import * as supabaseClientModule from '../lib/supabaseClient';

global.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
};

type RpcReturn = ReturnType<typeof supabase.rpc>;
const rpcResolve = (data: unknown, error: { message: string } | null = null): RpcReturn =>
  Promise.resolve({ data, error }) as unknown as RpcReturn;

const PHYS_GROUP_ID = '11111111-1111-4111-8111-100000000701';
const MATH_GROUP_ID = '11111111-1111-4111-8111-100000000702';
const STUDENT_REC_ID = '22222222-2222-4222-8222-100000000701';
const STUDENT_UID = '33333333-3333-4333-8333-100000000701';
const PARENT_UID = '44444444-4444-4444-8444-100000000701';

function setupPortalSession(role: 'student' | 'parent', uid: string, fullName: string) {
  vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
    data: {
      session: {
        user: { id: uid, email: `${role}@edutrack.local` },
        access_token: `tok-${uid}`,
      } as unknown as Session,
    },
    error: null,
  });

  vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
    if (table === 'profiles') {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { id: uid, email: `${role}@edutrack.local`, role, full_name: fullName },
              error: null,
            }),
          }),
        }),
      };
    }
    return {
      select: () => ({
        order: () => Promise.resolve({ data: [], error: null }),
        eq: () => ({
          order: () => Promise.resolve({ data: [], error: null }),
          maybeSingle: () => Promise.resolve({ data: null, error: null }),
        }),
      }),
    };
  }) as unknown as typeof supabase.from);
}

describe('Batch 7A Multi-Group Portal UI (StudentPortal & ParentPortal)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/');
    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
    vi.spyOn(supabase.auth, 'signOut').mockResolvedValue({ error: null });
    vi.spyOn(supabase.auth, 'onAuthStateChange').mockImplementation(() => ({
      data: { subscription: { unsubscribe: vi.fn() } as unknown as Subscription },
    }));
  });

  afterEach(() => {
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/');
    vi.restoreAllMocks();
  });

  it('StudentPortal displays multi-group attendances, assignments, exams/materials badges, and switches group chats cleanly', async () => {
    setupPortalSession('student', STUDENT_UID, 'Youssef Tariq');

    const chatCalls: string[] = [];

    vi.spyOn(supabase, 'rpc').mockImplementation((fnName: string, args?: unknown) => {
      const params = args as { p_group_id?: string } | undefined;
      switch (fnName) {
        case 'get_student_portal_data':
          return rpcResolve({
            linked: true,
            student: {
              id: STUDENT_REC_ID,
              full_name: 'Youssef Tariq',
              student_code: 'ET-7A-101',
              grade_level: 'Grade 10',
              status: 'active',
              group: { id: PHYS_GROUP_ID, name: 'Physics Group F1', grade_level: 'Grade 10' },
              groups: [
                { id: PHYS_GROUP_ID, name: 'Physics Group F1', grade_level: 'Grade 10' },
                { id: MATH_GROUP_ID, name: 'Math Group M1', grade_level: 'Grade 10' },
              ],
            },
            attendance: [
              {
                id: 'att-phys-today',
                group_id: PHYS_GROUP_ID,
                group_name: 'Physics Group F1',
                date: '2026-11-28',
                status: 'Present',
                check_in_time: '09:00',
              },
              {
                id: 'att-math-today',
                group_id: MATH_GROUP_ID,
                group_name: 'Math Group M1',
                date: '2026-11-28',
                status: 'Present',
                check_in_time: '14:00',
              },
            ],
            grades: [],
          });
        case 'get_student_assignments':
          return rpcResolve({
            linked: true,
            assignments: [
              {
                id: 'assign-phys',
                group_id: PHYS_GROUP_ID,
                group_name: 'Physics Group F1',
                title: 'Force Vectors Sheet',
                instructions: 'Solve all problems.',
                due_at: '2026-12-05T18:00:00Z',
                created_at: '2026-11-28T08:00:00Z',
                is_past_due: false,
                assignment_version: 1,
                submission: null,
                grade: null,
              },
              {
                id: 'assign-math',
                group_id: MATH_GROUP_ID,
                group_name: 'Math Group M1',
                title: 'Linear Algebra Sheet',
                instructions: 'Solve equations 1-5.',
                due_at: '2026-12-06T18:00:00Z',
                created_at: '2026-11-28T08:00:00Z',
                is_past_due: false,
                assignment_version: 1,
                submission: null,
                grade: null,
              },
            ],
          });
        case 'get_student_online_exams':
          return rpcResolve([
            {
              id: 'exam-phys',
              group_id: PHYS_GROUP_ID,
              group_name: 'Physics Group F1',
              title: 'Physics Quiz 1',
              description: null,
              duration_minutes: 20,
              starts_at: '2026-11-28T08:00:00Z',
              ends_at: '2026-12-01T20:00:00Z',
              total_points: 10,
              question_count: 2,
              attempt_id: null,
              attempt_status: 'not_started',
              score: null,
              max_score: 10,
              submitted_at: null,
              expires_at: null,
              is_open: true,
              is_ended: false,
            },
            {
              id: 'exam-math',
              group_id: MATH_GROUP_ID,
              group_name: 'Math Group M1',
              title: 'Math Quiz 1',
              description: null,
              duration_minutes: 15,
              starts_at: '2026-11-28T08:00:00Z',
              ends_at: '2026-12-01T20:00:00Z',
              total_points: 10,
              question_count: 2,
              attempt_id: null,
              attempt_status: 'not_started',
              score: null,
              max_score: 10,
              submitted_at: null,
              expires_at: null,
              is_open: true,
              is_ended: false,
            },
          ]);
        case 'get_student_learning_materials':
          return rpcResolve([
            {
              id: 'mat-math',
              group_id: MATH_GROUP_ID,
              group_name: 'Math Group M1',
              title: 'Algebra Notes PDF',
              description: 'Chapter 1 summary',
              file_name: 'algebra.pdf',
              file_size_bytes: 2048,
              mime_type: 'application/pdf',
              created_at: '2026-11-28T08:00:00Z',
            },
          ]);
        case 'get_group_chat_messages': {
          const gid = params?.p_group_id || '';
          chatCalls.push(gid);
          return rpcResolve({
            group_id: gid,
            messages: [
              {
                id: `msg-${gid}`,
                group_id: gid,
                sender_role: 'teacher',
                sender_display_name: gid === MATH_GROUP_ID ? 'Ms. Salma' : 'Mr. Rami',
                body: gid === MATH_GROUP_ID ? 'Welcome to Math Chat' : 'Welcome to Physics Chat',
                created_at: '2026-11-28T10:00:00Z',
              },
            ],
          });
        }
        case 'get_my_notifications':
          return rpcResolve({ unread_count: 0, notifications: [] });
        case 'get_student_gamification_summary':
          return rpcResolve({ total_points: 15, streak_days: 1, badges: [], recent_events: [] });
        default:
          return rpcResolve([]);
      }
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('student-attendance-group-att-phys-today').textContent).toBe('Physics Group F1');
      expect(screen.getByTestId('student-attendance-group-att-math-today').textContent).toBe('Math Group M1');
      expect(screen.getByTestId('student-assignment-group-assign-phys').textContent).toBe('Physics Group F1');
      expect(screen.getByTestId('student-assignment-group-assign-math').textContent).toBe('Math Group M1');
      expect(screen.getByTestId('student-exam-group-exam-phys').textContent).toBe('Physics Group F1');
      expect(screen.getByTestId('student-exam-group-exam-math').textContent).toBe('Math Group M1');
      expect(screen.getByTestId('student-material-group-mat-math').textContent).toBe('Math Group M1');
    });

    // Switch group discussion chat from Physics F1 to Math M1
    await waitFor(() => {
      expect(screen.getByText('Welcome to Physics Chat')).toBeDefined();
    });
    expect(screen.getByTestId('student-chat-group-switcher')).toBeDefined();
    fireEvent.click(screen.getByTestId(`student-chat-group-tab-${MATH_GROUP_ID}`));

    await waitFor(() => {
      expect(screen.getByText('Welcome to Math Chat')).toBeDefined();
    });
    expect(chatCalls).toContain(PHYS_GROUP_ID);
    expect(chatCalls).toContain(MATH_GROUP_ID);
  });

  it('ParentPortal shows both same-day attendances and both groups assignments with group badges', async () => {
    setupPortalSession('parent', PARENT_UID, 'Tariq Guardian');

    vi.spyOn(supabase, 'rpc').mockImplementation((fnName: string) => {
      switch (fnName) {
        case 'get_parent_portal_children':
          return rpcResolve({
            children: [
              {
                id: STUDENT_REC_ID,
                full_name: 'Youssef Tariq',
                student_code: 'ET-7A-101',
                grade_level: 'Grade 10',
                status: 'active',
                group: { id: PHYS_GROUP_ID, name: 'Physics Group F1', grade_level: 'Grade 10' },
                groups: [
                  { id: PHYS_GROUP_ID, name: 'Physics Group F1', grade_level: 'Grade 10' },
                  { id: MATH_GROUP_ID, name: 'Math Group M1', grade_level: 'Grade 10' },
                ],
              },
            ],
          });
        case 'get_parent_child_details':
          return rpcResolve({
            child: {
              id: STUDENT_REC_ID,
              full_name: 'Youssef Tariq',
              student_code: 'ET-7A-101',
              grade_level: 'Grade 10',
              status: 'active',
              group: { id: PHYS_GROUP_ID, name: 'Physics Group F1', grade_level: 'Grade 10' },
              groups: [
                { id: PHYS_GROUP_ID, name: 'Physics Group F1', grade_level: 'Grade 10' },
                { id: MATH_GROUP_ID, name: 'Math Group M1', grade_level: 'Grade 10' },
              ],
            },
            attendance: [
              {
                id: 'p-att-phys',
                group_id: PHYS_GROUP_ID,
                group_name: 'Physics Group F1',
                date: '2026-11-28',
                status: 'Present',
                check_in_time: '09:00',
              },
              {
                id: 'p-att-math',
                group_id: MATH_GROUP_ID,
                group_name: 'Math Group M1',
                date: '2026-11-28',
                status: 'Present',
                check_in_time: '14:00',
              },
            ],
            grades: [],
            notes: [],
          });
        case 'get_parent_child_assignments':
          return rpcResolve({
            assignments: [
              {
                id: 'p-assign-phys',
                group_id: PHYS_GROUP_ID,
                group_name: 'Physics Group F1',
                title: 'Force Vectors Sheet',
                due_at: '2026-12-05T18:00:00Z',
                is_past_due: false,
                status: 'not_submitted',
                grade: null,
              },
              {
                id: 'p-assign-math',
                group_id: MATH_GROUP_ID,
                group_name: 'Math Group M1',
                title: 'Linear Algebra Sheet',
                due_at: '2026-12-06T18:00:00Z',
                is_past_due: false,
                status: 'pending_grading',
                grade: null,
              },
            ],
          });
        case 'get_my_notifications':
          return rpcResolve({ unread_count: 0, notifications: [] });
        default:
          return rpcResolve([]);
      }
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getAllByTestId('parent-attendance-row')).toHaveLength(2);
      expect(screen.getByTestId('parent-attendance-group-p-att-phys').textContent).toBe('Physics Group F1');
      expect(screen.getByTestId('parent-attendance-group-p-att-math').textContent).toBe('Math Group M1');
    });

    expect(screen.getByTestId('parent-assignment-group-p-assign-phys').textContent).toBe('Physics Group F1');
    expect(screen.getByTestId('parent-assignment-group-p-assign-math').textContent).toBe('Math Group M1');
  });
});
