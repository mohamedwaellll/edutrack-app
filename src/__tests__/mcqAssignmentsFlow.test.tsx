// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { Session, Subscription, User } from '@supabase/supabase-js';
import App from '../App';
import { supabase } from '../lib/supabaseClient';
import * as supabaseClientModule from '../lib/supabaseClient';
import { teacherPortalService } from '../services/teacherPortalService';
import { studentPortalService } from '../services/studentPortalService';
import { scheduleService } from '../services/scheduleService';

global.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
};

function makeTestSession(id: string, email: string, accessToken: string): Session {
  return {
    user: { id, email } as User,
    access_token: accessToken,
  } as Session;
}

function makeMockSubscription(): Subscription {
  return { unsubscribe: vi.fn() } as unknown as Subscription;
}

function installTestLocalStorage(): void {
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
  Object.defineProperty(window, 'localStorage', {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
}

function futureCairoInputValue(daysAhead = 2): string {
  const target = new Date(Date.now() + daysAhead * 86_400_000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(target);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

describe('MCQ Auto-Graded Assignments End-to-End UI Flow', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState({}, '', '/');
    installTestLocalStorage();
    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
    vi.spyOn(supabase.auth, 'onAuthStateChange').mockImplementation(() => ({
      data: { subscription: makeMockSubscription() },
    }));
    vi.spyOn(scheduleService, 'getTeacherWeeklySchedule').mockResolvedValue({ data: [], error: null });
    vi.spyOn(scheduleService, 'getStudentWeeklySchedule').mockResolvedValue({ data: [], error: null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mockAuthAs(role: 'teacher' | 'student', id: string, email: string, fullName: string) {
    const session = makeTestSession(id, email, `tok-${role}`);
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

  it('1. Teacher switches to MCQ mode, builds a 3-choice question, marks correct option, and publishes', async () => {
    mockAuthAs('teacher', 'teacher-mcq-1', 'teacher.mcq@edutrack.local', 'Mr. Rami Physics');

    const groupId = '11111111-1111-4111-8111-111111111111';
    const studentId = '22222222-2222-4222-8222-222222222222';
    const dueIso = new Date(Date.now() + 2 * 86_400_000).toISOString();

    vi.spyOn(teacherPortalService, 'getTeacherPortalContext').mockResolvedValue({
      data: {
        linked: true,
        teacher: { id: 't-1', full_name: 'Mr. Rami Physics', subject: 'Physics' },
        groups: [{ id: groupId, name: 'Physics Group', grade_level: 'Grade 10', student_count: 1 }],
      },
      error: null,
    });
    vi.spyOn(teacherPortalService, 'getTeacherGroupStudents').mockResolvedValue({
      data: {
        group: { id: groupId, name: 'Physics Group', grade_level: 'Grade 10' },
        students: [
          {
            id: studentId,
            full_name: 'Salma Adel',
            student_code: 'ET-101',
            status: 'active',
            group_id: groupId,
          },
        ],
      },
      error: null,
    });

    const getAssignmentsSpy = vi.spyOn(teacherPortalService, 'getTeacherAssignments').mockResolvedValue({
      data: [],
      error: null,
    });

    const createSpy = vi.spyOn(teacherPortalService, 'createTeacherAssignment').mockImplementation(async (input) => ({
      data: {
        id: 'mcq-assign-1',
        group_id: input.groupId,
        group_name: 'Physics Group',
        teacher_name: 'Mr. Rami Physics',
        title: input.title,
        instructions: input.instructions || 'Answer all multiple-choice questions below.',
        due_at: dueIso,
        created_at: new Date().toISOString(),
        assignment_version: 1,
        mcq_questions: input.mcqQuestions ?? null,
      },
      error: null,
    }));

    render(<App />);

    const publishBtn = await screen.findByTestId('open-publish-assignment-btn');
    fireEvent.click(publishBtn);

    fireEvent.click(await screen.findByTestId('assignment-mode-mcq'));
    expect(screen.getByTestId('assignment-mcq-builder')).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/Assignment Title/i), {
      target: { value: 'Kinematics Quick Check' },
    });
    fireEvent.change(screen.getByLabelText(/Due Date/i), {
      target: { value: futureCairoInputValue(2) },
    });

    // Reduce default 4 choices to 3 choices
    fireEvent.click(screen.getByTestId('mcq-question-0-remove-option-3'));
    expect(screen.queryByTestId('mcq-question-0-option-3')).toBeNull();

    fireEvent.change(screen.getByTestId('mcq-question-prompt-0'), {
      target: { value: 'Unit of velocity?' },
    });
    fireEvent.change(screen.getByTestId('mcq-question-0-option-0'), { target: { value: 'kg' } });
    fireEvent.change(screen.getByTestId('mcq-question-0-option-1'), { target: { value: 'm/s' } });
    fireEvent.change(screen.getByTestId('mcq-question-0-option-2'), { target: { value: 'Joule' } });
    fireEvent.click(screen.getByTestId('mcq-question-0-correct-1'));
    fireEvent.change(screen.getByTestId('mcq-question-points-0'), { target: { value: '10' } });

    getAssignmentsSpy.mockResolvedValue({
      data: [
        {
          id: 'mcq-assign-1',
          group_id: groupId,
          group_name: 'Physics Group',
          teacher_name: 'Mr. Rami Physics',
          title: 'Kinematics Quick Check',
          instructions: 'Answer all multiple-choice questions below.',
          due_at: dueIso,
          created_at: new Date().toISOString(),
          assignment_version: 1,
          mcq_questions: [
            {
              id: 'q1',
              prompt: 'Unit of velocity?',
              options: ['kg', 'm/s', 'Joule'],
              correct_option: 1,
              points: 10,
            },
          ],
        },
      ],
      error: null,
    });

    fireEvent.click(screen.getByTestId('confirm-publish-assignment-btn'));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledTimes(1);
    });

    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Kinematics Quick Check',
        mcqQuestions: [
          {
            id: 'q1',
            prompt: 'Unit of velocity?',
            options: ['kg', 'm/s', 'Joule'],
            correct_option: 1,
            points: 10,
          },
        ],
      })
    );

    expect(await screen.findByTestId('teacher-assignment-mcq-badge-mcq-assign-1')).toBeTruthy();
  });

  it('2. Student selects MCQ option, submits, and sees instant Auto-Graded score and answer review', async () => {
    mockAuthAs('student', 'student-mcq-1', 'student.mcq@edutrack.local', 'Salma Adel');

    const groupId = '11111111-1111-4111-8111-111111111111';
    const assignmentId = 'mcq-assign-student-1';
    const dueIso = new Date(Date.now() + 2 * 86_400_000).toISOString();

    vi.spyOn(studentPortalService, 'getStudentPortalData').mockResolvedValue({
      data: {
        linked: true,
        student: {
          id: 'stu-1',
          full_name: 'Salma Adel',
          student_code: 'ET-101',
          grade_level: 'Grade 10',
          status: 'active',
          group: { id: groupId, name: 'Physics Group', grade_level: 'Grade 10', subject: 'Physics' },
          groups: [{ id: groupId, name: 'Physics Group', grade_level: 'Grade 10', subject: 'Physics' }],
        },
        attendance: [],
        grades: [],
      },
      error: null,
    });

    const getStudentAssignmentsSpy = vi
      .spyOn(studentPortalService, 'getStudentAssignments')
      .mockResolvedValue({
        data: {
          linked: true,
          assignments: [
            {
              id: assignmentId,
              group_id: groupId,
              group_name: 'Physics Group',
              title: 'Kinematics Quick Check',
              instructions: 'Answer all multiple-choice questions below.',
              due_at: dueIso,
              created_at: new Date().toISOString(),
              assignment_version: 1,
              is_past_due: false,
              mcq_questions: [
                {
                  id: 'q1',
                  prompt: 'Unit of velocity?',
                  options: ['kg', 'm/s', 'Joule'],
                  points: 10,
                },
              ],
              submission: null,
              grade: null,
            },
          ],
        },
        error: null,
      });

    const submitSpy = vi.spyOn(studentPortalService, 'submitStudentAssignment').mockResolvedValue({
      data: {
        saved: true,
        conflict: false,
        submission: {
          id: 'sub-mcq-1',
          answer_text: 'MCQ auto-graded: 1/1 correct',
          submitted_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          mcq_answers: { q1: 1 },
          is_auto_graded: true,
        },
        grade: {
          id: 'grade-mcq-1',
          score: 10,
          max_score: 10,
          assessment_date: '2026-12-04',
          updated_at: new Date().toISOString(),
          grade_version: 1,
        },
      },
      error: null,
    });

    render(<App />);

    const optionRadio = await screen.findByTestId(`student-mcq-option-${assignmentId}-q1-1`);
    fireEvent.click(optionRadio);

    getStudentAssignmentsSpy.mockResolvedValue({
      data: {
        linked: true,
        assignments: [
          {
            id: assignmentId,
            group_id: groupId,
            group_name: 'Physics Group',
            title: 'Kinematics Quick Check',
            instructions: 'Answer all multiple-choice questions below.',
            due_at: dueIso,
            created_at: new Date().toISOString(),
            assignment_version: 1,
            is_past_due: false,
            mcq_questions: [
              {
                id: 'q1',
                prompt: 'Unit of velocity?',
                options: ['kg', 'm/s', 'Joule'],
                correct_option: 1,
                points: 10,
              },
            ],
            submission: {
              id: 'sub-mcq-1',
              answer_text: 'MCQ auto-graded: 1/1 correct',
              submitted_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
              mcq_answers: { q1: 1 },
              is_auto_graded: true,
            },
            grade: {
              id: 'grade-mcq-1',
              score: 10,
              max_score: 10,
              assessment_date: '2026-12-04',
              updated_at: new Date().toISOString(),
              grade_version: 1,
            },
          },
        ],
      },
      error: null,
    });

    fireEvent.click(screen.getByTestId(`submit-student-mcq-btn-${assignmentId}`));

    await waitFor(() => {
      expect(submitSpy).toHaveBeenCalledWith(assignmentId, '', expect.objectContaining({
        mcqAnswers: { q1: 1 },
      }));
    });

    expect(await screen.findByTestId(`student-assignment-auto-graded-${assignmentId}`)).toBeTruthy();
    expect(screen.getByTestId(`student-assignment-grade-${assignmentId}`).textContent).toContain('10 / 10');
    expect(screen.getByTestId(`student-mcq-review-${assignmentId}`)).toBeTruthy();
  });
});
