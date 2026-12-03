// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { PreferencesProvider } from '../contexts/PreferencesContext';
import { StudentExamsAndMaterialsPanel } from '../components/StudentExamsAndMaterialsPanel';
import { examService, type StudentExamAttemptPayload, type StudentExamSummary } from '../services/examService';
import { learningMaterialService } from '../services/learningMaterialService';

const EXAM_ID = '11111111-1111-4111-8111-200000000701';
const ATTEMPT_ID = '22222222-2222-4222-8222-200000000701';
const Q1_ID = '33333333-3333-4333-8333-200000000701';
const Q2_ID = '33333333-3333-4333-8333-200000000702';

function makeSummary(overrides: Partial<StudentExamSummary> = {}): StudentExamSummary {
  return {
    id: EXAM_ID,
    group_id: 'g-phys-1',
    group_name: 'Physics Group F1',
    title: 'Autosave Physics Exam',
    description: 'Timed practice',
    duration_minutes: 20,
    starts_at: '2026-11-28T10:00:00Z',
    ends_at: '2026-11-28T18:00:00Z',
    total_points: 10,
    question_count: 2,
    attempt_id: ATTEMPT_ID,
    attempt_status: 'in_progress',
    score: null,
    max_score: 10,
    submitted_at: null,
    expires_at: '2026-11-28T12:20:00Z',
    last_saved_at: null,
    answered_count: 0,
    is_open: true,
    is_ended: false,
    server_now: '2026-11-28T12:08:00Z',
    ...overrides,
  };
}

function makeAttemptPayload(overrides: Partial<StudentExamAttemptPayload> = {}): StudentExamAttemptPayload {
  return {
    attempt_id: ATTEMPT_ID,
    exam_id: EXAM_ID,
    title: 'Autosave Physics Exam',
    description: 'Timed practice',
    duration_minutes: 20,
    status: 'in_progress',
    started_at: '2026-11-28T12:00:00Z',
    expires_at: '2026-11-28T12:20:00Z',
    server_now: '2026-11-28T12:08:00Z',
    max_score: 10,
    answers: {},
    resumed: false,
    draft_version: 0,
    last_saved_at: null,
    questions: [
      {
        id: Q1_ID,
        sort_order: 0,
        question_type: 'mcq',
        prompt: 'SI unit of force?',
        options: ['Newton', 'Watt', 'Joule'],
        points: 6,
      },
      {
        id: Q2_ID,
        sort_order: 1,
        question_type: 'true_false',
        prompt: 'Velocity is a vector.',
        options: ['True', 'False'],
        points: 4,
      },
    ],
    review: null,
    ...overrides,
  };
}

describe('Batch 7B UI Flows: Exam Auto-Save, Offline Queue Recovery & Refresh Auto-Resume', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
    vi.spyOn(learningMaterialService, 'getStudentMaterials').mockResolvedValue({ data: [], error: null });
  });

  afterEach(() => {
    window.sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('1. Auto-saves debounced options, holds local draft offline on disconnect, and syncs automatically on reconnect', async () => {
    vi.spyOn(examService, 'getStudentOnlineExams').mockResolvedValue({
      data: [makeSummary({ attempt_status: 'not_started', attempt_id: null })],
      error: null,
    });
    vi.spyOn(examService, 'startStudentExamAttempt').mockResolvedValue({
      data: makeAttemptPayload(),
      error: null,
    });

    let allowSave = false;
    const saveSpy = vi.spyOn(examService, 'saveStudentExamDraft').mockImplementation(async () => {
      if (!allowSave) {
        return { data: null, error: 'Failed to fetch' };
      }
      return {
        data: {
          saved: true,
          status: 'in_progress',
          attempt_id: ATTEMPT_ID,
          last_saved_at: '2026-11-28T12:09:15Z',
          draft_version: 1,
          answered_count: 1,
          server_now: '2026-11-28T12:09:15Z',
          expires_at: '2026-11-28T12:20:00Z',
        },
        error: null,
      };
    });

    render(
      <PreferencesProvider>
        <StudentExamsAndMaterialsPanel groupId="g-phys-1" />
      </PreferencesProvider>
    );

    await waitFor(() => expect(screen.getByTestId(`start-exam-btn-${EXAM_ID}`)).toBeDefined());
    fireEvent.click(screen.getByTestId(`start-exam-btn-${EXAM_ID}`));

    await waitFor(() => expect(screen.getByTestId('exam-runner-modal')).toBeDefined());

    // Pick option -> immediate saving status + versioned sessionStorage backup, then offline error after debounce
    fireEvent.click(screen.getByTestId(`exam-option-${Q1_ID}-0`));
    expect(screen.getByTestId('exam-autosave-status').textContent).toContain('Auto-saving');
    expect(window.sessionStorage.getItem(`edutrack_exam_draft:${ATTEMPT_ID}`)).toBe(
      JSON.stringify({ draft_version: 0, answers: { [Q1_ID]: 0 } })
    );

    await waitFor(
      () => {
        expect(saveSpy).toHaveBeenCalledWith(ATTEMPT_ID, { [Q1_ID]: 0 }, 0);
        expect(screen.getByTestId('exam-autosave-offline')).toBeDefined();
        expect(screen.getByTestId('exam-save-now-btn')).toBeDefined();
      },
      { timeout: 2000 }
    );

    // Reconnect triggers automatic flush via `online` event and clears pending local draft
    allowSave = true;
    fireEvent(window, new Event('online'));

    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledTimes(2);
      expect(screen.queryByTestId('exam-autosave-offline')).toBeNull();
      expect(screen.getByTestId('exam-autosave-status').textContent).toContain('auto-saved');
      expect(window.sessionStorage.getItem(`edutrack_exam_draft:${ATTEMPT_ID}`)).toBeNull();
    });
  });

  it('2. Auto-resumes open attempt on remount/refresh with restored answers, remaining timer, and syncs any unsaved local click', async () => {
    vi.spyOn(examService, 'getStudentOnlineExams').mockResolvedValue({
      data: [makeSummary({ attempt_status: 'in_progress', answered_count: 1 })],
      error: null,
    });
    const startSpy = vi.spyOn(examService, 'startStudentExamAttempt').mockResolvedValue({
      data: makeAttemptPayload({
        resumed: true,
        draft_version: 1,
        last_saved_at: '2026-11-28T12:07:30Z',
        answers: { [Q1_ID]: 1 },
      }),
      error: null,
    });
    const saveSpy = vi.spyOn(examService, 'saveStudentExamDraft').mockResolvedValue({
      data: {
        saved: true,
        status: 'in_progress',
        attempt_id: ATTEMPT_ID,
        last_saved_at: '2026-11-28T12:08:05Z',
        draft_version: 2,
        answered_count: 2,
        server_now: '2026-11-28T12:08:05Z',
        expires_at: '2026-11-28T12:20:00Z',
      },
      error: null,
    });

    // Simulate open exam tab before browser refresh + 1 unsynced click stored locally with matching draft_version
    window.sessionStorage.setItem('edutrack_open_exam_id', EXAM_ID);
    window.sessionStorage.setItem(
      `edutrack_exam_draft:${ATTEMPT_ID}`,
      JSON.stringify({ draft_version: 1, answers: { [Q1_ID]: 1, [Q2_ID]: 0 } })
    );

    render(
      <PreferencesProvider>
        <StudentExamsAndMaterialsPanel groupId="g-phys-1" />
      </PreferencesProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId(`student-exam-progress-${EXAM_ID}`).textContent).toContain('1/2 saved');
      expect(startSpy).toHaveBeenCalledWith(EXAM_ID);
      expect(screen.getByTestId('exam-runner-modal')).toBeDefined();
      expect(screen.getByTestId('exam-resumed-banner')).toBeDefined();
    });

    // Both server-saved Q1=1 and locally-recovered Q2=0 are checked, remaining time ~11:55-12:00 preserved
    const q1Radio = screen.getByTestId(`exam-option-${Q1_ID}-1`) as HTMLInputElement;
    const q2Radio = screen.getByTestId(`exam-option-${Q2_ID}-0`) as HTMLInputElement;
    expect(q1Radio.checked).toBe(true);
    expect(q2Radio.checked).toBe(true);
    expect(screen.getByTestId('exam-timer').textContent).toMatch(/1[12]:/);

    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledWith(ATTEMPT_ID, { [Q1_ID]: 1, [Q2_ID]: 0 }, 1);
    });
  });
});
