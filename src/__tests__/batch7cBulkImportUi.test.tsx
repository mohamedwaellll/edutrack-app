// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { PreferencesProvider } from '../contexts/PreferencesContext';
import { AdminBulkImportModal } from '../components/AdminBulkImportModal';
import { buildXlsxFromRows, parseXlsxBuffer } from '../services/bulkImportParser';
import { bulkImportService } from '../services/bulkImportService';
import type { RoomRecord } from '../services/scheduleService';
import type { GroupClass, Student, Teacher } from '../types/database';

function attachFileReaderHelpers(file: File, bytes: Uint8Array): File {
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  });
  Object.defineProperty(file, 'text', {
    value: async () => new TextDecoder('utf-8').decode(bytes),
  });
  return file;
}

describe('Batch 7C UI & Parser: Excel (.xlsx) & CSV Import Preview & Commit', () => {
  const existingGroups: GroupClass[] = [
    {
      id: 'g-phys',
      name: 'Physics Group F1',
      grade_level: 'Secondary 1',
      subject: 'Physics',
      room_id: 'r-1',
      room: 'Hall A',
      capacity: 10,
      enrolled_count: 1,
      created_at: '2026-11-28T08:00:00Z',
    },
    {
      id: 'g-math',
      name: 'Math Group M1',
      grade_level: 'Secondary 1',
      subject: 'Mathematics',
      room_id: 'r-2',
      room: 'Lab B',
      capacity: 2,
      enrolled_count: 1,
      created_at: '2026-11-28T08:00:00Z',
    },
    {
      id: 'g-bio',
      name: 'Biology S2',
      grade_level: 'Secondary 2',
      subject: 'Biology',
      capacity: 20,
      enrolled_count: 0,
      created_at: '2026-11-28T08:00:00Z',
    },
  ];

  const existingStudents: Student[] = [
    {
      id: 'stu-existing',
      full_name: 'Existing Student',
      student_code: 'ET-101',
      group_id: 'g-phys',
      grade_level: 'Secondary 1',
      qr_code_hash: 'QR-101',
      parent_phone: '01099887766',
      status: 'active',
      created_at: '2026-11-28T08:00:00Z',
    },
  ];

  const teachers: Teacher[] = [
    {
      id: 't-1',
      full_name: 'Mr. Rami Physics',
      subject: 'Physics',
      email: 'rami@edutrack.local',
      created_at: '2026-11-28T08:00:00Z',
    },
  ];

  const rooms: RoomRecord[] = [
    { id: 'r-1', name: 'Hall A', capacity: 30, floor_or_location: 'Floor 1', is_active: true },
    { id: 'r-2', name: 'Lab B', capacity: 2, floor_or_location: 'Floor 2', is_active: true },
  ];

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1. Parses CSV students with errors, DB/in-file duplicates, and capacity overflow in preview, filters rows, and commits only ready rows', async () => {
    const importStudentsSpy = vi.spyOn(bulkImportService, 'importStudents').mockResolvedValue({
      data: {
        imported_count: 2,
        duplicate_count: 0,
        error_count: 0,
        results: [
          { row_number: 2, status: 'imported', name: 'Omar Khaled', student_code: 'ET-201', group_count: 2 },
          { row_number: 3, status: 'imported', name: 'Salma Nabil', student_code: 'ET-202', group_count: 1 },
        ],
      },
      error: null,
    });
    const onImported = vi.fn().mockResolvedValue(undefined);

    render(
      <PreferencesProvider>
        <AdminBulkImportModal
          initialKind="students"
          existingStudents={existingStudents}
          existingGroups={existingGroups}
          teachers={teachers}
          rooms={rooms}
          onClose={vi.fn()}
          onImported={onImported}
        />
      </PreferencesProvider>
    );

    const csvText = [
      'full_name,student_code,grade_level,groups,parent_name,parent_phone,status',
      'Omar Khaled,ET-201,Secondary 1,"Physics Group F1 | Math Group M1",Khaled,01012345678,active',
      'Salma Nabil,ET-202,Grade 10,Physics Group F1,Nabil,01112345678,active',
      'Dup Student,ET-101,Secondary 1,Physics Group F1,Ali,01212345678,active',
      'InFile Dup,ET-201,Secondary 1,Physics Group F1,Same,01512345678,active',
      'Over Capacity,ET-203,Secondary 1,Math Group M1,Full,01055556666,active',
      'Bad Phone,ET-204,Secondary 1,Physics Group F1,Wrong,0551234567,active',
      'Wrong Grade,ET-205,Secondary 1,Biology S2,Grade,01077778888,active',
    ].join('\n');

    const csvBytes = new TextEncoder().encode('\uFEFF' + csvText);
    const file = attachFileReaderHelpers(new File([csvBytes], 'students.csv', { type: 'text/csv' }), csvBytes);

    fireEvent.change(screen.getByTestId('bulk-import-file-input'), {
      target: { files: [file] },
    });

    await waitFor(() => {
      expect(screen.getByTestId('bulk-import-kpi-total').textContent).toBe('7');
      expect(screen.getByTestId('bulk-import-kpi-ready').textContent).toBe('2');
      expect(screen.getByTestId('bulk-import-kpi-duplicate').textContent).toBe('2');
      expect(screen.getByTestId('bulk-import-kpi-error').textContent).toBe('3');
    });

    // Filter to Errors only -> shows the 3 error rows cleanly
    fireEvent.click(screen.getByTestId('bulk-import-filter-error'));
    expect(screen.queryByTestId('bulk-import-row-2')).toBeNull();
    expect(screen.getByTestId('bulk-import-row-6')).toBeDefined();
    expect(screen.getByTestId('bulk-import-row-7')).toBeDefined();
    expect(screen.getByTestId('bulk-import-row-8')).toBeDefined();

    // Commit valid rows -> sends ONLY the 2 valid rows (Omar & Salma)
    fireEvent.click(screen.getByTestId('bulk-import-commit-btn'));

    await waitFor(() => {
      expect(importStudentsSpy).toHaveBeenCalledTimes(1);
      const sentRows = importStudentsSpy.mock.calls[0][0];
      expect(sentRows).toHaveLength(2);
      expect(sentRows.map((r) => r.full_name)).toEqual(['Omar Khaled', 'Salma Nabil']);
      expect(sentRows[0].group_names).toEqual(['Physics Group F1', 'Math Group M1']);
      expect(screen.getByTestId('bulk-import-result-banner').textContent).toContain('2 saved');
      expect(onImported).toHaveBeenCalledTimes(1);
    });
  });

  it('2. Parses real .xlsx spreadsheet for groups import preview and commits only valid non-duplicate groups', async () => {
    const importGroupsSpy = vi.spyOn(bulkImportService, 'importGroups').mockResolvedValue({
      data: {
        imported_count: 1,
        duplicate_count: 0,
        error_count: 0,
        results: [{ row_number: 2, status: 'imported', name: 'Chemistry C2' }],
      },
      error: null,
    });

    const xlsxBlob = buildXlsxFromRows([
      ['name', 'grade_level', 'subject', 'capacity', 'teacher_email', 'room_name'],
      ['Chemistry C2', 'Secondary 1', 'Chemistry', '25', 'rami@edutrack.local', 'Hall A'],
      ['Physics Group F1', 'Secondary 1', 'Physics', '20', '', 'Hall A'],
      ['Room Overflow', 'Secondary 1', 'Physics', '10', '', 'Lab B'],
    ]);
    const xlsxBytes = new Uint8Array(await xlsxBlob.arrayBuffer());

    // Direct parser smoke check on generated workbook
    const rawParsed = await parseXlsxBuffer(xlsxBytes.buffer);
    expect(rawParsed).toHaveLength(4);

    render(
      <PreferencesProvider>
        <AdminBulkImportModal
          initialKind="groups"
          existingStudents={existingStudents}
          existingGroups={existingGroups}
          teachers={teachers}
          rooms={rooms}
          onClose={vi.fn()}
          onImported={vi.fn()}
        />
      </PreferencesProvider>
    );

    const xlsxFile = attachFileReaderHelpers(
      new File([xlsxBytes], 'groups.xlsx', {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
      xlsxBytes
    );

    fireEvent.change(screen.getByTestId('bulk-import-file-input'), {
      target: { files: [xlsxFile] },
    });

    await waitFor(() => {
      expect(screen.getByTestId('bulk-import-kpi-total').textContent).toBe('3');
      expect(screen.getByTestId('bulk-import-kpi-ready').textContent).toBe('1');
      expect(screen.getByTestId('bulk-import-kpi-duplicate').textContent).toBe('1');
      expect(screen.getByTestId('bulk-import-kpi-error').textContent).toBe('1');
    });

    fireEvent.click(screen.getByTestId('bulk-import-commit-btn'));

    await waitFor(() => {
      expect(importGroupsSpy).toHaveBeenCalledTimes(1);
      expect(importGroupsSpy.mock.calls[0][0]).toHaveLength(1);
      expect(importGroupsSpy.mock.calls[0][0][0].name).toBe('Chemistry C2');
      expect(screen.getByTestId('bulk-import-result-banner').textContent).toContain('1 saved');
    });
  });
});
