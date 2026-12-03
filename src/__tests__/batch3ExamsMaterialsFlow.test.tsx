// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Session, Subscription, User } from '@supabase/supabase-js';
import App from '../App';
import { supabase } from '../lib/supabaseClient';
import * as supabaseClientModule from '../lib/supabaseClient';
import { examService } from '../services/examService';
import { learningMaterialService } from '../services/learningMaterialService';
import { notificationService } from '../services/notificationService';
import { teacherPortalService } from '../services/teacherPortalService';
import { studentPortalService } from '../services/studentPortalService';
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
  role: 'teacher' | 'student',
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

describe('Batch 3 UI & Integration Flows: Online Timed Exams & Learning Materials Library', () => {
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

  it('1. Teacher creates a timed online exam (MCQ + True/False) and uploads a learning material', async () => {
    const user = userEvent.setup();
    mockPortalAuthSession('u-t1', 't1@edutrack.local', 'teacher', 'Mr. Rami');

    vi.spyOn(notificationService, 'getMyNotifications').mockResolvedValue({
      data: { unread_count: 0, notifications: [] },
      error: null,
    });
    vi.spyOn(teacherPortalService, 'getTeacherPortalContext').mockResolvedValue({
      data: {
        linked: true,
        teacher: { id: 't-1', full_name: 'Mr. Rami', subject: 'Physics' },
        groups: [{ id: 'g-1', name: 'Physics A', grade_level: 'Grade 10', student_count: 1 }],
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

    vi.spyOn(examService, 'getTeacherOnlineExams').mockResolvedValue({ data: [], error: null });
    const createExamSpy = vi.spyOn(examService, 'createOnlineExam').mockResolvedValue({
      data: { id: 'exam-1', title: 'Optics Midterm' },
      error: null,
    });
    vi.spyOn(learningMaterialService, 'getTeacherMaterials').mockResolvedValue({ data: [], error: null });
    const uploadMatSpy = vi.spyOn(learningMaterialService, 'uploadAndCreateMaterial').mockResolvedValue({
      data: {
        id: 'mat-1',
        group_id: 'g-1',
        title: 'Chapter 1 Booklet',
        description: 'PDF Summary',
        file_name: 'ch1.pdf',
        file_size_bytes: 2048,
        mime_type: 'application/pdf',
        created_at: '2026-11-27T10:00:00Z',
      },
      error: null,
    });

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('open-create-exam-btn')).toBeDefined());

    // Open Create Exam modal and build Q1 (MCQ) + Q2 (True/False)
    await user.click(screen.getByTestId('open-create-exam-btn'));
    await waitFor(() => expect(screen.getByTestId('create-exam-modal')).toBeDefined());

    await user.type(screen.getByLabelText(/Exam Title/i), 'Optics Midterm');
    await user.type(screen.getByPlaceholderText('Question Text 1'), 'Unit of power?');
    await user.type(screen.getByPlaceholderText('Option 1'), 'Watt');
    await user.type(screen.getByPlaceholderText('Option 2'), 'Newton');

    await user.click(screen.getByTestId('add-exam-question-btn'));
    await user.selectOptions(screen.getByLabelText(/Question Type 2/i), 'true_false');
    await user.type(screen.getByPlaceholderText('Question Text 2'), 'Refraction bends light.');

    await user.click(screen.getByTestId('publish-exam-submit-btn'));
    await waitFor(() => {
      expect(createExamSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          groupId: 'g-1',
          title: 'Optics Midterm',
          questions: expect.arrayContaining([
            expect.objectContaining({ question_type: 'mcq', prompt: 'Unit of power?' }),
            expect.objectContaining({ question_type: 'true_false', options: ['True', 'False'] }),
          ]),
        })
      );
    });

    // Switch to Learning Materials subtab & upload a PDF
    await user.click(screen.getByTestId('teacher-materials-subtab'));
    await waitFor(() => expect(screen.getByTestId('material-file-input')).toBeDefined());
    await user.type(screen.getByLabelText(/Material Title/i), 'Chapter 1 Booklet');
    const pdfFile = new File(['%PDF-1.4 content'], 'ch1.pdf', { type: 'application/pdf' });
    await user.upload(screen.getByTestId('material-file-input'), pdfFile);
    await user.click(screen.getByTestId('upload-material-submit-btn'));

    await waitFor(() => {
      expect(uploadMatSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          groupId: 'g-1',
          title: 'Chapter 1 Booklet',
          file: pdfFile,
        })
      );
    });
  });

  it('2. Student takes timed exam, submits answers, views auto-graded score & review, and opens a learning material', async () => {
    const user = userEvent.setup();
    mockPortalAuthSession('u-s1', 's1@edutrack.local', 'student', 'Youssef Tariq');

    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    vi.spyOn(notificationService, 'getMyNotifications').mockResolvedValue({
      data: { unread_count: 0, notifications: [] },
      error: null,
    });
    vi.spyOn(studentPortalService, 'getStudentPortalData').mockResolvedValue({
      data: {
        linked: true,
        student: {
          id: 's-1',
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
    vi.spyOn(scheduleService, 'getStudentWeeklySchedule').mockResolvedValue({ data: [], error: null });

    vi.spyOn(examService, 'getStudentOnlineExams').mockResolvedValue({
      data: [
        {
          id: 'exam-1',
          group_id: 'g-1',
          title: 'Optics Midterm',
          description: 'Timed exam',
          duration_minutes: 25,
          starts_at: '2026-11-27T10:00:00Z',
          ends_at: '2026-11-27T20:00:00Z',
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
          server_now: '2026-11-27T12:00:00Z',
        },
      ],
      error: null,
    });
    vi.spyOn(examService, 'startStudentExamAttempt').mockResolvedValue({
      data: {
        attempt_id: 'att-1',
        exam_id: 'exam-1',
        title: 'Optics Midterm',
        description: 'Timed exam',
        duration_minutes: 25,
        status: 'in_progress',
        started_at: '2026-11-27T12:00:00Z',
        expires_at: '2026-11-27T12:25:00Z',
        server_now: '2026-11-27T12:00:00Z',
        max_score: 10,
        answers: {},
        questions: [
          { id: 'q-1', sort_order: 0, question_type: 'mcq', prompt: 'Unit of power?', options: ['Watt', 'Newton'], points: 6 },
          { id: 'q-2', sort_order: 1, question_type: 'true_false', prompt: 'Refraction bends light.', options: ['True', 'False'], points: 4 },
        ],
        review: null,
      },
      error: null,
    });
    const submitExamSpy = vi.spyOn(examService, 'submitStudentExamAttempt').mockResolvedValue({
      data: {
        attempt_id: 'att-1',
        exam_id: 'exam-1',
        status: 'submitted',
        submitted_at: '2026-11-27T12:05:00Z',
        score: 10,
        max_score: 10,
        percentage: 100,
        review: [
          {
            question_id: 'q-1',
            sort_order: 0,
            question_type: 'mcq',
            prompt: 'Unit of power?',
            options: ['Watt', 'Newton'],
            points: 6,
            correct_option_index: 0,
            selected_option_index: 0,
            is_correct: true,
            earned_points: 6,
          },
          {
            question_id: 'q-2',
            sort_order: 1,
            question_type: 'true_false',
            prompt: 'Refraction bends light.',
            options: ['True', 'False'],
            points: 4,
            correct_option_index: 0,
            selected_option_index: 0,
            is_correct: true,
            earned_points: 4,
          },
        ],
      },
      error: null,
    });

    vi.spyOn(learningMaterialService, 'getStudentMaterials').mockResolvedValue({
      data: [
        {
          id: 'mat-1',
          group_id: 'g-1',
          title: 'Chapter 1 Booklet',
          description: 'Summary',
          file_name: 'ch1.pdf',
          file_size_bytes: 2048,
          mime_type: 'application/pdf',
          created_at: '2026-11-27T10:00:00Z',
        },
      ],
      error: null,
    });
    const openMatSpy = vi.spyOn(learningMaterialService, 'openLearningMaterial').mockResolvedValue({
      data: { signedUrl: 'https://storage.local/signed/ch1.pdf', fileName: 'ch1.pdf' },
      error: null,
    });

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('start-exam-btn-exam-1')).toBeDefined());

    // Open Learning Material first
    await user.click(screen.getByTestId('open-material-btn-mat-1'));
    await waitFor(() => {
      expect(openMatSpy).toHaveBeenCalledWith('mat-1');
      expect(openSpy).toHaveBeenCalled();
    });

    // Start exam, check timer, pick answers, submit & verify score summary
    await user.click(screen.getByTestId('start-exam-btn-exam-1'));
    await waitFor(() => {
      expect(screen.getByTestId('exam-runner-modal')).toBeDefined();
      expect(screen.getByTestId('exam-timer').textContent).toContain('25:00');
    });

    await user.click(screen.getByTestId('exam-option-q-1-0'));
    await user.click(screen.getByTestId('exam-option-q-2-0'));
    await user.click(screen.getByTestId('submit-exam-btn'));

    await waitFor(() => {
      expect(submitExamSpy).toHaveBeenCalledWith('att-1', { 'q-1': 0, 'q-2': 0 });
      expect(screen.getByTestId('exam-result-summary').textContent).toContain('10 / 10 (100%)');
    });
  });
});
