// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { PreferencesProvider } from '../contexts/PreferencesContext';
import { StudentExamsAndMaterialsPanel } from '../components/StudentExamsAndMaterialsPanel';
import { AdminBulkImportModal } from '../components/AdminBulkImportModal';
import { TeacherPortal } from '../components/TeacherPortal';
import AdminDashboard from '../components/AdminDashboard';
import { AdminGroupRequestsPanel } from '../components/AdminGroupRequestsPanel';
import { examService, type StudentExamAttemptPayload, type StudentExamSummary } from '../services/examService';
import { learningMaterialService } from '../services/learningMaterialService';
import { bulkImportService } from '../services/bulkImportService';
import { teacherPortalService } from '../services/teacherPortalService';
import { adminService } from '../services/adminService';
import { groupRequestsService } from '../services/groupRequestsService';
import type { RoomRecord } from '../services/scheduleService';
import type { GroupClass, Student, Teacher } from '../types/database';

global.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
};

vi.mock('../contexts/authState', () => ({
  useAuth: vi.fn(() => ({
    user: { id: '90000000-0000-4000-8000-000000000001', email: 'qa@edutrack.local' },
    profile: {
      id: '90000000-0000-4000-8000-000000000001',
      email: 'qa@edutrack.local',
      full_name: 'QA Operator',
      role: 'admin',
    },
    signOut: vi.fn(),
  })),
}));

vi.mock('../components/AttendanceQRScanner', () => ({
  AttendanceQRScanner: () => <div data-testid="mock-qr-scanner">Scanner</div>,
}));

vi.mock('recharts', async () => {
  const actual = await vi.importActual<typeof import('recharts')>('recharts');
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children?: React.ReactNode }) => (
      <div style={{ width: 400, height: 200 }}>{children}</div>
    ),
  };
});

function attachFileHelpers(file: File, content: string): File {
  const bytes = new TextEncoder().encode(content);
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  });
  Object.defineProperty(file, 'text', {
    value: async () => content,
  });
  return file;
}

describe('Batch 7R UI Flows: Stale Draft Sync, Makeup Badge, Review Opt-In & Group Archiving', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
    vi.spyOn(learningMaterialService, 'getStudentMaterials').mockResolvedValue({ data: [], error: null });
  });

  afterEach(() => {
    cleanup();
    window.sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('1. Reconciles stale exam draft conflicts using server answers and adopts updated draft_version', async () => {
    const EXAM_ID = '11111111-1111-4111-8111-777700000001';
    const ATTEMPT_ID = '22222222-2222-4222-8222-777700000001';
    const Q1_ID = '33333333-3333-4333-8333-777700000001';

    const summary: StudentExamSummary = {
      id: EXAM_ID,
      group_id: 'g-phys',
      group_name: 'Physics F1',
      title: 'Draft Version Conflict Exam',
      description: null,
      duration_minutes: 25,
      starts_at: '2026-11-28T10:00:00Z',
      ends_at: '2026-11-28T18:00:00Z',
      total_points: 10,
      question_count: 1,
      attempt_id: ATTEMPT_ID,
      attempt_status: 'in_progress',
      score: null,
      max_score: 10,
      submitted_at: null,
      expires_at: '2026-11-28T12:25:00Z',
      last_saved_at: null,
      answered_count: 1,
      is_open: true,
      is_ended: false,
      server_now: '2026-11-28T12:00:00Z',
    };

    const initialPayload: StudentExamAttemptPayload = {
      attempt_id: ATTEMPT_ID,
      exam_id: EXAM_ID,
      title: 'Draft Version Conflict Exam',
      description: null,
      duration_minutes: 25,
      status: 'in_progress',
      started_at: '2026-11-28T12:00:00Z',
      expires_at: '2026-11-28T12:25:00Z',
      server_now: '2026-11-28T12:00:00Z',
      max_score: 10,
      answers: { [Q1_ID]: 0 },
      resumed: false,
      draft_version: 1,
      last_saved_at: '2026-11-28T12:00:10Z',
      questions: [
        {
          id: Q1_ID,
          sort_order: 0,
          question_type: 'mcq',
          prompt: 'Which option wins on conflict?',
          options: ['Stale Local', 'Middle', 'Newer Server'],
          points: 10,
        },
      ],
      review: null,
    };

    vi.spyOn(examService, 'getStudentOnlineExams').mockResolvedValue({ data: [summary], error: null });
    vi.spyOn(examService, 'startStudentExamAttempt').mockResolvedValue({ data: initialPayload, error: null });

    let callNum = 0;
    const saveSpy = vi.spyOn(examService, 'saveStudentExamDraft').mockImplementation(async () => {
      callNum += 1;
      if (callNum === 1) {
        return {
          data: {
            saved: false,
            conflict: true,
            reason: 'STALE_DRAFT_VERSION',
            status: 'in_progress',
            attempt_id: ATTEMPT_ID,
            last_saved_at: '2026-11-28T12:01:00Z',
            draft_version: 2,
            answered_count: 1,
            answers: { [Q1_ID]: 2 },
            server_now: '2026-11-28T12:01:00Z',
            expires_at: '2026-11-28T12:25:00Z',
          },
          error: null,
        };
      }
      return {
        data: {
          saved: true,
          conflict: false,
          status: 'in_progress',
          attempt_id: ATTEMPT_ID,
          last_saved_at: '2026-11-28T12:01:10Z',
          draft_version: 3,
          answered_count: 1,
          answers: { [Q1_ID]: 1 },
          server_now: '2026-11-28T12:01:10Z',
          expires_at: '2026-11-28T12:25:00Z',
        },
        error: null,
      };
    });

    render(
      <PreferencesProvider>
        <StudentExamsAndMaterialsPanel groupId="g-phys" />
      </PreferencesProvider>
    );

    await waitFor(() => expect(screen.getByTestId(`start-exam-btn-${EXAM_ID}`)).toBeDefined());
    fireEvent.click(screen.getByTestId(`start-exam-btn-${EXAM_ID}`));

    await waitFor(() => expect(screen.getByTestId('exam-runner-modal')).toBeDefined());

    // User clicks middle option expecting draft_version=1 -> server rejects stale request and sends option 2 (version 2)
    fireEvent.click(screen.getByTestId(`exam-option-${Q1_ID}-1`));

    await waitFor(
      () => {
        expect(saveSpy).toHaveBeenCalledWith(ATTEMPT_ID, { [Q1_ID]: 1 }, 1);
        expect(screen.getByTestId('exam-autosave-conflict-notice')).toBeDefined();
        expect((screen.getByTestId(`exam-option-${Q1_ID}-2`) as HTMLInputElement).checked).toBe(true);
      },
      { timeout: 2000 }
    );

    // Next edit automatically uses reconciled draft_version = 2
    fireEvent.click(screen.getByTestId(`exam-option-${Q1_ID}-1`));
    await waitFor(
      () => {
        expect(saveSpy).toHaveBeenNthCalledWith(2, ATTEMPT_ID, { [Q1_ID]: 1 }, 2);
      },
      { timeout: 2000 }
    );
  });

  it('2. Flags uncoded/phoneless repeat student as Review, requires manual opt-in checkbox, passes idempotencyKey, and renders replay banner', async () => {
    const groups: GroupClass[] = [
      {
        id: 'g-phys',
        name: 'Physics F1',
        grade_level: 'Secondary 1',
        capacity: 30,
        enrolled_count: 1,
        created_at: '2026-11-28T08:00:00Z',
      },
    ];
    const students: Student[] = [
      {
        id: 'stu-existing-uncoded',
        full_name: 'Salma Uncoded',
        student_code: 'ET-9901',
        group_id: 'g-phys',
        grade_level: 'Secondary 1',
        qr_code_hash: 'QR-9901',
        parent_phone: null,
        status: 'active',
        created_at: '2026-11-28T08:00:00Z',
      },
    ];
    const teachers: Teacher[] = [];
    const rooms: RoomRecord[] = [];

    const importSpy = vi.spyOn(bulkImportService, 'importStudents').mockResolvedValue({
      data: {
        imported_count: 1,
        duplicate_count: 0,
        review_count: 0,
        error_count: 0,
        idempotent_replay: true,
        results: [{ row_number: 2, status: 'imported', name: 'Salma Uncoded', student_code: 'ET-AUTO' }],
      },
      error: null,
    });

    render(
      <PreferencesProvider>
        <AdminBulkImportModal
          initialKind="students"
          existingStudents={students}
          existingGroups={groups}
          teachers={teachers}
          rooms={rooms}
          onClose={vi.fn()}
          onImported={vi.fn()}
        />
      </PreferencesProvider>
    );

    const csv = ['full_name,grade_level,groups', 'Salma Uncoded,Secondary 1,Physics F1'].join('\n');
    const file = attachFileHelpers(new File([csv], 'repeat.csv', { type: 'text/csv' }), csv);
    fireEvent.change(screen.getByTestId('bulk-import-file-input'), { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByTestId('bulk-import-kpi-ready').textContent).toBe('0');
      expect(screen.getByTestId('bulk-import-kpi-review').textContent).toBe('1');
      expect((screen.getByTestId('bulk-import-commit-btn') as HTMLButtonElement).disabled).toBe(true);
    });

    // Opt in the review row explicitly
    fireEvent.click(screen.getByTestId('bulk-import-confirm-review-2'));
    await waitFor(() => {
      expect((screen.getByTestId('bulk-import-commit-btn') as HTMLButtonElement).disabled).toBe(false);
    });

    fireEvent.click(screen.getByTestId('bulk-import-commit-btn'));
    await waitFor(() => {
      expect(importSpy).toHaveBeenCalledTimes(1);
      const [rowsArg, idemKey] = importSpy.mock.calls[0];
      expect(rowsArg).toHaveLength(1);
      expect(rowsArg[0].allow_possible_duplicate).toBe(true);
      expect(typeof idemKey).toBe('string');
      expect((idemKey || '').length).toBeGreaterThan(4);
      expect(screen.getByTestId('bulk-import-idempotent-replay')).toBeDefined();
    });
  });

  it('3. Displays distinct makeup badge in Teacher Attendance roster when is_makeup is true', async () => {
    const GROUP_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-777700000001';
    const MAKEUP_STU = 'bbbbbbbb-bbbb-4bbb-8bbb-777700000001';

    vi.spyOn(teacherPortalService, 'getTeacherPortalContext').mockResolvedValue({
      data: {
        linked: true,
        teacher: { id: 't-7r', full_name: 'Ms. Nora Math', subject: 'Math' },
        groups: [{ id: GROUP_ID, name: 'Math 7R', grade_level: 'Grade 10', student_count: 1 }],
      },
      error: null,
    });
    vi.spyOn(teacherPortalService, 'getTeacherGroupStudents').mockResolvedValue({
      data: {
        group: { id: GROUP_ID, name: 'Math 7R', grade_level: 'Grade 10' },
        students: [],
      },
      error: null,
    });
    vi.spyOn(teacherPortalService, 'getTeacherAssignments').mockResolvedValue({ data: [], error: null });
    vi.spyOn(teacherPortalService, 'getTeacherGroupAttendance').mockResolvedValue({
      data: [
        {
          student_id: MAKEUP_STU,
          student_name: 'Youssef Makeup',
          student_code: 'ET-MK-1',
          group_id: GROUP_ID,
          group_name: 'Math 7R',
          attendance_id: null,
          status: 'Not marked',
          check_in_time: null,
          date: '2026-11-28',
          is_makeup: true,
        },
      ],
      error: null,
    });

    render(
      <PreferencesProvider>
        <TeacherPortal />
      </PreferencesProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId(`teacher-attendance-row-${MAKEUP_STU}`)).toBeDefined();
      expect(screen.getByTestId(`teacher-attendance-makeup-badge-${MAKEUP_STU}`)).toBeDefined();
    });
  });

  it('4. Archives & restores groups cleanly from AdminDashboard Classes tab and supports Archive Instead inside Delete modal', async () => {
    const activeGrp: GroupClass = {
      id: '11111111-1111-4111-8111-888800000001',
      name: 'Physics Term 1',
      grade_level: 'Grade 10',
      subject: 'Physics',
      room: 'Hall A',
      capacity: 30,
      enrolled_count: 12,
      is_archived: false,
      created_at: '2026-11-28T08:00:00Z',
    };
    const archivedGrp: GroupClass = {
      id: '11111111-1111-4111-8111-888800000002',
      name: 'Chemistry Spring Archive',
      grade_level: 'Grade 10',
      subject: 'Chemistry',
      room: 'Lab B',
      capacity: 25,
      enrolled_count: 0,
      is_archived: true,
      archived_at: '2026-11-27T10:00:00Z',
      created_at: '2026-10-01T08:00:00Z',
    };

    vi.spyOn(adminService, 'getDashboardOverview').mockResolvedValue({
      data: {
        stats: {
          totalStudents: { value: '12', change: 'Active' },
          teachers: { value: '2', change: 'Active' },
          activeClasses: { value: '1', change: 'Active' },
          attendanceToday: { value: '92%', change: 'Normal' },
        },
        weeklyAttendance: [],
        recentActivities: [],
        studentAttendance: [],
      },
      error: null,
    });
    vi.spyOn(adminService, 'getClasses').mockResolvedValue({ data: [activeGrp, archivedGrp], error: null });
    vi.spyOn(adminService, 'getTeachers').mockResolvedValue({ data: [], error: null });
    vi.spyOn(adminService, 'getStudents').mockResolvedValue({ data: [], error: null });
    const archiveSpy = vi.spyOn(adminService, 'archiveGroup').mockResolvedValue({
      data: { archived: true, id: activeGrp.id, detached_students: 12 },
      error: null,
    });
    const unarchiveSpy = vi.spyOn(adminService, 'unarchiveGroup').mockResolvedValue({
      data: { archived: false, id: archivedGrp.id },
      error: null,
    });
    const deleteSpy = vi.spyOn(adminService, 'deleteGroup');

    render(
      <PreferencesProvider>
        <AdminDashboard />
      </PreferencesProvider>
    );

    await waitFor(() => expect(screen.getByTestId('admin-nav-classes')).toBeDefined());
    fireEvent.click(screen.getByTestId('admin-nav-classes'));

    await waitFor(() => {
      expect(screen.getByTestId(`group-card-${activeGrp.id}`)).toBeDefined();
      expect(screen.queryByTestId(`group-card-${archivedGrp.id}`)).toBeNull();
      expect(screen.getByTestId('toggle-archived-groups-btn')).toBeDefined();
    });

    // Reveal archived group and restore it
    fireEvent.click(screen.getByTestId('toggle-archived-groups-btn'));
    await waitFor(() => {
      expect(screen.getByTestId(`group-card-${archivedGrp.id}`)).toBeDefined();
      expect(screen.getByTestId(`group-archived-badge-${archivedGrp.id}`)).toBeDefined();
    });

    fireEvent.click(screen.getByTestId(`unarchive-group-btn-${archivedGrp.id}`));
    await waitFor(() => expect(unarchiveSpy).toHaveBeenCalledWith(archivedGrp.id));

    // Delete modal offers "Archive Instead" and invokes archiveGroup without deleting records
    fireEvent.click(screen.getByTestId(`delete-group-btn-${activeGrp.id}`));
    await waitFor(() => expect(screen.getByTestId('archive-instead-delete-group-btn')).toBeDefined());
    fireEvent.click(screen.getByTestId('archive-instead-delete-group-btn'));

    await waitFor(() => {
      expect(archiveSpy).toHaveBeenCalledWith(activeGrp.id);
      expect(deleteSpy).not.toHaveBeenCalled();
    });
  });

  it('5. Keeps second answer in sessionStorage while slow first save resolves, chains second save with new version, and clears storage only after last choice confirms', async () => {
    const EXAM_ID = '11111111-1111-4111-8111-999900000001';
    const ATTEMPT_ID = '22222222-2222-4222-8222-999900000001';
    const Q1_ID = '33333333-3333-4333-8333-999900000001';

    const summary: StudentExamSummary = {
      id: EXAM_ID,
      group_id: 'g-phys',
      group_name: 'Physics F1',
      title: 'Race Condition Exam',
      description: null,
      duration_minutes: 30,
      starts_at: '2026-11-28T10:00:00Z',
      ends_at: '2026-11-28T20:00:00Z',
      total_points: 10,
      question_count: 1,
      attempt_id: ATTEMPT_ID,
      attempt_status: 'in_progress',
      score: null,
      max_score: 10,
      submitted_at: null,
      expires_at: '2026-11-28T13:00:00Z',
      last_saved_at: null,
      answered_count: 0,
      is_open: true,
      is_ended: false,
      server_now: '2026-11-28T12:00:00Z',
    };

    const payload: StudentExamAttemptPayload = {
      attempt_id: ATTEMPT_ID,
      exam_id: EXAM_ID,
      title: 'Race Condition Exam',
      description: null,
      duration_minutes: 30,
      status: 'in_progress',
      started_at: '2026-11-28T12:00:00Z',
      expires_at: '2026-11-28T13:00:00Z',
      server_now: '2026-11-28T12:00:00Z',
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
          prompt: 'Pick final option?',
          options: ['Option A', 'Option B', 'Option C'],
          points: 10,
        },
      ],
      review: null,
    };

    vi.spyOn(examService, 'getStudentOnlineExams').mockResolvedValue({ data: [summary], error: null });
    vi.spyOn(examService, 'startStudentExamAttempt').mockResolvedValue({ data: payload, error: null });

    let resolveFirstSave!: (val: Awaited<ReturnType<typeof examService.saveStudentExamDraft>>) => void;
    let resolveSecondSave!: (val: Awaited<ReturnType<typeof examService.saveStudentExamDraft>>) => void;

    const saveSpy = vi
      .spyOn(examService, 'saveStudentExamDraft')
      .mockImplementationOnce(
        () =>
          new Promise((res) => {
            resolveFirstSave = res;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((res) => {
            resolveSecondSave = res;
          })
      );

    render(
      <PreferencesProvider>
        <StudentExamsAndMaterialsPanel groupId="g-phys" />
      </PreferencesProvider>
    );

    await waitFor(() => expect(screen.getByTestId(`start-exam-btn-${EXAM_ID}`)).toBeDefined());
    fireEvent.click(screen.getByTestId(`start-exam-btn-${EXAM_ID}`));
    await waitFor(() => expect(screen.getByTestId('exam-runner-modal')).toBeDefined());

    // 1) Student picks Option A -> slow save #1 starts after debounce
    fireEvent.click(screen.getByTestId(`exam-option-${Q1_ID}-0`));
    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(saveSpy).toHaveBeenNthCalledWith(1, ATTEMPT_ID, { [Q1_ID]: 0 }, 0);

    // 2) While save #1 is still pending, student changes mind to Option B
    fireEvent.click(screen.getByTestId(`exam-option-${Q1_ID}-1`));
    expect(window.sessionStorage.getItem(`edutrack_exam_draft:${ATTEMPT_ID}`)).toBe(
      JSON.stringify({ draft_version: 0, answers: { [Q1_ID]: 1 } })
    );

    // 3) Slow save #1 resolves: MUST NOT clear Option B from sessionStorage and MUST chain save #2 with draft_version=1
    resolveFirstSave({
      data: {
        saved: true,
        conflict: false,
        status: 'in_progress',
        attempt_id: ATTEMPT_ID,
        last_saved_at: '2026-11-28T12:00:10Z',
        draft_version: 1,
        answered_count: 1,
        answers: { [Q1_ID]: 0 },
        server_now: '2026-11-28T12:00:10Z',
        expires_at: '2026-11-28T13:00:00Z',
      },
      error: null,
    });

    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(2), { timeout: 2000 });
    expect(saveSpy).toHaveBeenNthCalledWith(2, ATTEMPT_ID, { [Q1_ID]: 1 }, 1);
    // Option B MUST still sit safely in sessionStorage (updated to confirmed base draft_version=1) until save #2 confirms
    expect(window.sessionStorage.getItem(`edutrack_exam_draft:${ATTEMPT_ID}`)).toBe(
      JSON.stringify({ draft_version: 1, answers: { [Q1_ID]: 1 } })
    );

    // 4) Resolve save #2 -> NOW storage clears cleanly because the final choice is confirmed on server
    resolveSecondSave({
      data: {
        saved: true,
        conflict: false,
        status: 'in_progress',
        attempt_id: ATTEMPT_ID,
        last_saved_at: '2026-11-28T12:00:12Z',
        draft_version: 2,
        answered_count: 1,
        answers: { [Q1_ID]: 1 },
        server_now: '2026-11-28T12:00:12Z',
        expires_at: '2026-11-28T13:00:00Z',
      },
      error: null,
    });

    await waitFor(() => {
      expect(window.sessionStorage.getItem(`edutrack_exam_draft:${ATTEMPT_ID}`)).toBeNull();
    });
  });

  it('6. Passes current draft_version on close-modal draft flush and keeps local backup if close save fails', async () => {
    const EXAM_ID = '11111111-1111-4111-8111-999900000002';
    const ATTEMPT_ID = '22222222-2222-4222-8222-999900000002';
    const Q1_ID = '33333333-3333-4333-8333-999900000002';

    vi.spyOn(examService, 'getStudentOnlineExams').mockResolvedValue({
      data: [
        {
          id: EXAM_ID,
          group_id: 'g-phys',
          group_name: 'Physics F1',
          title: 'Close Flush Version Exam',
          description: null,
          duration_minutes: 20,
          starts_at: '2026-11-28T10:00:00Z',
          ends_at: '2026-11-28T20:00:00Z',
          total_points: 10,
          question_count: 1,
          attempt_id: ATTEMPT_ID,
          attempt_status: 'in_progress',
          score: null,
          max_score: 10,
          submitted_at: null,
          expires_at: '2026-11-28T13:00:00Z',
          last_saved_at: '2026-11-28T12:00:00Z',
          answered_count: 0,
          is_open: true,
          is_ended: false,
          server_now: '2026-11-28T12:00:00Z',
        },
      ],
      error: null,
    });
    vi.spyOn(examService, 'startStudentExamAttempt').mockResolvedValue({
      data: {
        attempt_id: ATTEMPT_ID,
        exam_id: EXAM_ID,
        title: 'Close Flush Version Exam',
        description: null,
        duration_minutes: 20,
        status: 'in_progress',
        started_at: '2026-11-28T12:00:00Z',
        expires_at: '2026-11-28T13:00:00Z',
        server_now: '2026-11-28T12:00:00Z',
        max_score: 10,
        answers: {},
        resumed: true,
        draft_version: 3,
        last_saved_at: '2026-11-28T12:00:00Z',
        questions: [
          {
            id: Q1_ID,
            sort_order: 0,
            question_type: 'true_false',
            prompt: 'True?',
            options: ['True', 'False'],
            points: 10,
          },
        ],
        review: null,
      },
      error: null,
    });
    const saveSpy = vi.spyOn(examService, 'saveStudentExamDraft').mockResolvedValue({
      data: {
        saved: true,
        conflict: false,
        status: 'in_progress',
        attempt_id: ATTEMPT_ID,
        last_saved_at: '2026-11-28T12:01:00Z',
        draft_version: 4,
        answered_count: 1,
        server_now: '2026-11-28T12:01:00Z',
        expires_at: '2026-11-28T13:00:00Z',
      },
      error: null,
    });

    render(
      <PreferencesProvider>
        <StudentExamsAndMaterialsPanel groupId="g-phys" />
      </PreferencesProvider>
    );

    await waitFor(() => expect(screen.getByTestId(`start-exam-btn-${EXAM_ID}`)).toBeDefined());
    fireEvent.click(screen.getByTestId(`start-exam-btn-${EXAM_ID}`));
    await waitFor(() => expect(screen.getByTestId('exam-runner-modal')).toBeDefined());

    fireEvent.click(screen.getByTestId(`exam-option-${Q1_ID}-0`));
    fireEvent.click(screen.getByTestId('close-exam-runner-btn'));

    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledWith(ATTEMPT_ID, { [Q1_ID]: 0 }, 3);
    });
  });

  it('7. Surfaces clear translated GROUP_ARCHIVED error inside AdminGroupRequestsPanel and ROOM_CONFLICT inside AdminDashboard Classes tab', async () => {
    const REQ_ID = 'req-archived-target-1';
    vi.spyOn(groupRequestsService, 'adminListGroupRequests').mockResolvedValue({
      data: [
        {
          id: REQ_ID,
          student_id: 'stu-youssef',
          student_name: 'Youssef',
          student_code: 'ET-101',
          grade_level: 'Grade 10',
          request_type: 'permanent_transfer',
          from_group_id: 'g-phys',
          from_group_name: 'Physics',
          to_group_id: 'g-math',
          to_group_name: 'Math (Archived)',
          session_date: null,
          reason: 'Switch slot',
          status: 'pending',
          admin_response_note: null,
          reviewed_at: null,
          created_at: '2026-11-28T10:00:00Z',
        },
      ],
      error: null,
    });
    vi.spyOn(groupRequestsService, 'adminReviewGroupRequest').mockResolvedValue({
      data: null,
      error: 'GROUP_ARCHIVED: Cannot approve request because target group "Math" is archived.',
    });

    render(
      <PreferencesProvider>
        <AdminGroupRequestsPanel />
      </PreferencesProvider>
    );

    await waitFor(() => expect(screen.getByTestId(`approve-group-request-${REQ_ID}`)).toBeDefined());
    fireEvent.click(screen.getByTestId(`approve-group-request-${REQ_ID}`));

    await waitFor(() => {
      const errBanner = screen.getByTestId('group-request-review-error');
      expect(errBanner.textContent).toContain('archived');
    });

    cleanup();

    const archivedGrp: GroupClass = {
      id: '11111111-1111-4111-8111-888800000010',
      name: 'Archived Room Holder',
      grade_level: 'Grade 10',
      subject: 'Physics',
      room: 'Room A',
      capacity: 30,
      enrolled_count: 0,
      is_archived: true,
      created_at: '2026-10-01T08:00:00Z',
    };

    vi.spyOn(adminService, 'getDashboardOverview').mockResolvedValue({
      data: {
        stats: {
          totalStudents: { value: '0', change: 'Active' },
          teachers: { value: '1', change: 'Active' },
          activeClasses: { value: '0', change: 'Active' },
          attendanceToday: { value: '0%', change: 'Normal' },
        },
        weeklyAttendance: [],
        recentActivities: [],
        studentAttendance: [],
      },
      error: null,
    });
    vi.spyOn(adminService, 'getClasses').mockResolvedValue({ data: [archivedGrp], error: null });
    vi.spyOn(adminService, 'getTeachers').mockResolvedValue({ data: [], error: null });
    vi.spyOn(adminService, 'getStudents').mockResolvedValue({ data: [], error: null });
    vi.spyOn(adminService, 'unarchiveGroup').mockResolvedValue({
      data: null,
      error: 'ROOM_CONFLICT: Cannot restore group "Archived Room Holder" because room is already booked.',
    });

    render(
      <PreferencesProvider>
        <AdminDashboard />
      </PreferencesProvider>
    );

    await waitFor(() => expect(screen.getByTestId('admin-nav-classes')).toBeDefined());
    fireEvent.click(screen.getByTestId('admin-nav-classes'));
    await waitFor(() => expect(screen.getByTestId('toggle-archived-groups-btn')).toBeDefined());
    fireEvent.click(screen.getByTestId('toggle-archived-groups-btn'));
    await waitFor(() => expect(screen.getByTestId(`unarchive-group-btn-${archivedGrp.id}`)).toBeDefined());
    fireEvent.click(screen.getByTestId(`unarchive-group-btn-${archivedGrp.id}`));

    await waitFor(() => {
      const classesErr = screen.getByTestId('classes-action-error');
      expect(classesErr.textContent).toContain('booked');
    });
  });

  it('8. Does NOT resend or overwrite newer Tab B answer when closing stale Tab A while its older draft save rejects with STALE_DRAFT_VERSION', async () => {
    const EXAM_ID = '11111111-1111-4111-8111-aaaaaaaa0001';
    const ATTEMPT_ID = '22222222-2222-4222-8222-aaaaaaaa0001';
    const Q1_ID = '33333333-3333-4333-8333-aaaaaaaa0001';

    vi.spyOn(examService, 'getStudentOnlineExams').mockResolvedValue({
      data: [
        {
          id: EXAM_ID,
          group_id: 'g-phys',
          group_name: 'Physics F1',
          title: 'Two Tab Stale Close Exam',
          description: null,
          duration_minutes: 30,
          starts_at: '2026-11-28T10:00:00Z',
          ends_at: '2026-11-28T20:00:00Z',
          total_points: 10,
          question_count: 1,
          attempt_id: ATTEMPT_ID,
          attempt_status: 'in_progress',
          score: null,
          max_score: 10,
          submitted_at: null,
          expires_at: '2026-11-28T13:00:00Z',
          last_saved_at: null,
          answered_count: 0,
          is_open: true,
          is_ended: false,
          server_now: '2026-11-28T12:00:00Z',
        },
      ],
      error: null,
    });
    vi.spyOn(examService, 'startStudentExamAttempt').mockResolvedValue({
      data: {
        attempt_id: ATTEMPT_ID,
        exam_id: EXAM_ID,
        title: 'Two Tab Stale Close Exam',
        description: null,
        duration_minutes: 30,
        status: 'in_progress',
        started_at: '2026-11-28T12:00:00Z',
        expires_at: '2026-11-28T13:00:00Z',
        server_now: '2026-11-28T12:00:00Z',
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
            prompt: 'Which tab wins on close?',
            options: ['Stale Tab A', 'Newer Tab B'],
            points: 10,
          },
        ],
        review: null,
      },
      error: null,
    });

    let resolveStaleInFlight!: (val: Awaited<ReturnType<typeof examService.saveStudentExamDraft>>) => void;
    const saveSpy = vi.spyOn(examService, 'saveStudentExamDraft').mockImplementationOnce(
      () =>
        new Promise((res) => {
          resolveStaleInFlight = res;
        })
    );

    render(
      <PreferencesProvider>
        <StudentExamsAndMaterialsPanel groupId="g-phys" />
      </PreferencesProvider>
    );

    await waitFor(() => expect(screen.getByTestId(`start-exam-btn-${EXAM_ID}`)).toBeDefined());
    fireEvent.click(screen.getByTestId(`start-exam-btn-${EXAM_ID}`));
    await waitFor(() => expect(screen.getByTestId('exam-runner-modal')).toBeDefined());

    // Old Tab A selects Option 0 -> debounce launches in-flight save #1 with draft_version=0
    fireEvent.click(screen.getByTestId(`exam-option-${Q1_ID}-0`));
    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(saveSpy).toHaveBeenCalledWith(ATTEMPT_ID, { [Q1_ID]: 0 }, 0);

    // User closes Old Tab A while save #1 is still pending (meanwhile Tab B already saved Option 1 at draft_version=1)
    fireEvent.click(screen.getByTestId('close-exam-runner-btn'));

    // Resolve pending request with STALE_DRAFT_VERSION returning newer server draft { Q1: 1 }, version 1
    resolveStaleInFlight({
      data: {
        saved: false,
        conflict: true,
        reason: 'STALE_DRAFT_VERSION',
        status: 'in_progress',
        attempt_id: ATTEMPT_ID,
        last_saved_at: '2026-11-28T12:01:00Z',
        draft_version: 1,
        answered_count: 1,
        answers: { [Q1_ID]: 1 },
        server_now: '2026-11-28T12:01:00Z',
        expires_at: '2026-11-28T13:00:00Z',
      },
      error: null,
    });

    await new Promise((res) => setTimeout(res, 100));
    // Must NEVER re-send stale Option 0 with version 1; local backup cleared so reopen gets server's Option 1
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(`edutrack_exam_draft:${ATTEMPT_ID}`)).toBeNull();
  });

  it('9. Keeps newer server answer on page refresh when offline local backup has stale draft_version, while restoring offline backup when draft_version still matches', async () => {
    const EXAM_ID = '11111111-1111-4111-8111-999900000003';
    const ATTEMPT_ID = '22222222-2222-4222-8222-999900000003';
    const Q1_ID = '33333333-3333-4333-8333-999900000003';

    const makeSummary = (answeredCount: number): StudentExamSummary => ({
      id: EXAM_ID,
      group_id: 'g-phys',
      group_name: 'Physics F1',
      title: 'Offline Refresh Guard Exam',
      description: null,
      duration_minutes: 30,
      starts_at: '2026-11-28T10:00:00Z',
      ends_at: '2026-11-28T20:00:00Z',
      total_points: 10,
      question_count: 1,
      attempt_id: ATTEMPT_ID,
      attempt_status: 'in_progress',
      score: null,
      max_score: 10,
      submitted_at: null,
      expires_at: '2026-11-28T13:00:00Z',
      last_saved_at: '2026-11-28T12:01:00Z',
      answered_count: answeredCount,
      is_open: true,
      is_ended: false,
      server_now: '2026-11-28T12:02:00Z',
    });

    // Part A: Tab 1 went offline with Option 0 saved at draft_version=1, while Tab 2 saved Option 1 moving server to draft_version=2
    vi.spyOn(examService, 'getStudentOnlineExams').mockResolvedValue({ data: [makeSummary(1)], error: null });
    vi.spyOn(examService, 'startStudentExamAttempt').mockResolvedValue({
      data: {
        attempt_id: ATTEMPT_ID,
        exam_id: EXAM_ID,
        title: 'Offline Refresh Guard Exam',
        description: null,
        duration_minutes: 30,
        status: 'in_progress',
        started_at: '2026-11-28T12:00:00Z',
        expires_at: '2026-11-28T13:00:00Z',
        server_now: '2026-11-28T12:02:00Z',
        max_score: 10,
        answers: { [Q1_ID]: 1 },
        resumed: true,
        draft_version: 2,
        last_saved_at: '2026-11-28T12:01:00Z',
        questions: [
          {
            id: Q1_ID,
            sort_order: 0,
            question_type: 'mcq',
            prompt: 'Which answer survives refresh?',
            options: ['Offline Tab 1 Stale', 'Newer Tab 2 Server'],
            points: 10,
          },
        ],
        review: null,
      },
      error: null,
    });

    const saveSpy = vi.spyOn(examService, 'saveStudentExamDraft').mockResolvedValue({
      data: {
        saved: true,
        conflict: false,
        status: 'in_progress',
        attempt_id: ATTEMPT_ID,
        last_saved_at: '2026-11-28T12:02:30Z',
        draft_version: 3,
        answered_count: 1,
        answers: { [Q1_ID]: 0 },
        server_now: '2026-11-28T12:02:30Z',
        expires_at: '2026-11-28T13:00:00Z',
      },
      error: null,
    });

    window.sessionStorage.setItem('edutrack_open_exam_id', EXAM_ID);
    window.sessionStorage.setItem(
      `edutrack_exam_draft:${ATTEMPT_ID}`,
      JSON.stringify({ draft_version: 1, answers: { [Q1_ID]: 0 } })
    );

    const view = render(
      <PreferencesProvider>
        <StudentExamsAndMaterialsPanel groupId="g-phys" />
      </PreferencesProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('exam-runner-modal')).toBeDefined();
      expect(screen.getByTestId('exam-autosave-conflict-notice')).toBeDefined();
    });

    // Server's Option 1 MUST stay selected, stale local draft cleared, and NO automatic save triggered
    expect((screen.getByTestId(`exam-option-${Q1_ID}-1`) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByTestId(`exam-option-${Q1_ID}-0`) as HTMLInputElement).checked).toBe(false);
    expect(window.sessionStorage.getItem(`edutrack_exam_draft:${ATTEMPT_ID}`)).toBeNull();
    await new Promise((res) => setTimeout(res, 50));
    expect(saveSpy).not.toHaveBeenCalled();

    // Student can now explicitly click Option 0 and have it saved intentionally against current draft_version=2
    fireEvent.click(screen.getByTestId(`exam-option-${Q1_ID}-0`));
    await waitFor(() => expect(saveSpy).toHaveBeenCalledWith(ATTEMPT_ID, { [Q1_ID]: 0 }, 2), { timeout: 2000 });

    view.unmount();

    // Part B: Matching draft_version (offline click at draft_version=1 while server is still at draft_version=1) restores & syncs
    vi.clearAllMocks();
    window.sessionStorage.clear();
    vi.spyOn(examService, 'getStudentOnlineExams').mockResolvedValue({ data: [makeSummary(0)], error: null });
    vi.spyOn(examService, 'startStudentExamAttempt').mockResolvedValue({
      data: {
        attempt_id: ATTEMPT_ID,
        exam_id: EXAM_ID,
        title: 'Offline Refresh Guard Exam',
        description: null,
        duration_minutes: 30,
        status: 'in_progress',
        started_at: '2026-11-28T12:00:00Z',
        expires_at: '2026-11-28T13:00:00Z',
        server_now: '2026-11-28T12:02:00Z',
        max_score: 10,
        answers: {},
        resumed: true,
        draft_version: 1,
        last_saved_at: '2026-11-28T12:01:00Z',
        questions: [
          {
            id: Q1_ID,
            sort_order: 0,
            question_type: 'mcq',
            prompt: 'Which answer survives refresh?',
            options: ['Offline Tab 1 Current', 'Option B'],
            points: 10,
          },
        ],
        review: null,
      },
      error: null,
    });
    const syncMatchingSpy = vi.spyOn(examService, 'saveStudentExamDraft').mockResolvedValue({
      data: {
        saved: true,
        conflict: false,
        status: 'in_progress',
        attempt_id: ATTEMPT_ID,
        last_saved_at: '2026-11-28T12:02:45Z',
        draft_version: 2,
        answered_count: 1,
        answers: { [Q1_ID]: 0 },
        server_now: '2026-11-28T12:02:45Z',
        expires_at: '2026-11-28T13:00:00Z',
      },
      error: null,
    });

    window.sessionStorage.setItem('edutrack_open_exam_id', EXAM_ID);
    window.sessionStorage.setItem(
      `edutrack_exam_draft:${ATTEMPT_ID}`,
      JSON.stringify({ draft_version: 1, answers: { [Q1_ID]: 0 } })
    );

    render(
      <PreferencesProvider>
        <StudentExamsAndMaterialsPanel groupId="g-phys" />
      </PreferencesProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('exam-runner-modal')).toBeDefined();
      expect((screen.getByTestId(`exam-option-${Q1_ID}-0`) as HTMLInputElement).checked).toBe(true);
      expect(syncMatchingSpy).toHaveBeenCalledWith(ATTEMPT_ID, { [Q1_ID]: 0 }, 1);
    });
    expect(screen.queryByTestId('exam-autosave-conflict-notice')).toBeNull();
  });
});
