import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import path from 'path';

describe('MCQ Auto-Graded Assignments Database Tests (PGlite)', () => {
  const rootDir = path.resolve(__dirname, '../../');
  const migrationFiles = fs
    .readdirSync(path.join(rootDir, 'supabase/migrations'))
    .filter((f) => f.endsWith('.sql'))
    .sort();

  async function createMigratedDb(): Promise<PGlite> {
    const db = new PGlite();

    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE IF NOT EXISTS auth.users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email TEXT UNIQUE,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::UUID;
      $$ LANGUAGE sql STABLE;

      CREATE OR REPLACE FUNCTION auth.role() RETURNS TEXT AS $$
        SELECT COALESCE(current_setting('request.jwt.claim.role', true), 'anon');
      $$ LANGUAGE sql STABLE;

      DO $$ BEGIN
        CREATE ROLE anon NOLOGIN;
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;

      DO $$ BEGIN
        CREATE ROLE authenticated NOLOGIN;
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;

      DO $$ BEGIN
        CREATE ROLE service_role NOLOGIN;
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `);

    for (const file of migrationFiles) {
      const sql = fs.readFileSync(path.join(rootDir, 'supabase/migrations', file), 'utf8');
      await db.exec(sql);
    }

    return db;
  }

  async function asUser<T>(
    db: PGlite,
    userId: string,
    role: 'authenticated' | 'anon',
    fn: () => Promise<T>
  ): Promise<T> {
    await db.exec('BEGIN');
    try {
      await db.query(`SELECT set_config('role', $1, true)`, [role]);
      await db.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [userId]);
      await db.query(`SELECT set_config('request.jwt.claim.role', $1, true)`, [role]);
      const result = await fn();
      await db.exec('COMMIT');
      return result;
    } catch (err) {
      await db.exec('ROLLBACK');
      throw err;
    }
  }

  it('creates MCQ assignments, hides correct_option before submit, auto-grades on submit, blocks resubmission, and propagates grades', async () => {
    const db = await createMigratedDb();

    const adminId = '00000000-0000-0000-0000-000000000101';
    const teacherUserId = '00000000-0000-0000-0000-000000000111';
    const studentUserId = '00000000-0000-0000-0000-000000000121';
    const parentUserId = '00000000-0000-0000-0000-000000000131';

    await db.query(
      `INSERT INTO auth.users (id, email) VALUES
        ($1, 'admin.mcq@edutrack.local'),
        ($2, 'teacher.mcq@edutrack.local'),
        ($3, 'student.mcq@edutrack.local'),
        ($4, 'parent.mcq@edutrack.local')`,
      [adminId, teacherUserId, studentUserId, parentUserId]
    );

    await db.query(
      `INSERT INTO public.profiles (id, email, full_name, role) VALUES
        ($1, 'admin.mcq@edutrack.local', 'Admin MCQ', 'admin'),
        ($2, 'teacher.mcq@edutrack.local', 'Mr. Khaled Physics', 'teacher'),
        ($3, 'student.mcq@edutrack.local', 'Salma Adel', 'student'),
        ($4, 'parent.mcq@edutrack.local', 'Adel Father', 'parent')`,
      [adminId, teacherUserId, studentUserId, parentUserId]
    );

    const tRes = await db.query<{ id: string }>(
      `INSERT INTO public.teachers (full_name, subject, email) VALUES ('Mr. Khaled Physics', 'Physics', 'teacher.mcq@edutrack.local') RETURNING id`
    );
    const teacherId = tRes.rows[0].id;

    await asUser(db, adminId, 'authenticated', async () => {
      await db.query(`SELECT public.link_teacher_account($1::uuid, $2::uuid)`, [teacherId, teacherUserId]);
    });

    const gRes = await db.query<{ id: string }>(
      `INSERT INTO public.groups (name, grade_level, teacher_id, capacity) VALUES ('Physics MCQ Group', 'Grade 10', $1, 30) RETURNING id`,
      [teacherId]
    );
    const groupId = gRes.rows[0].id;

    const sRes = await db.query<{ id: string }>(
      `INSERT INTO public.students (full_name, grade_level, student_code, qr_code_hash, group_id, status)
       VALUES ('Salma Adel', 'Grade 10', 'ET-MCQ-101', 'qr-mcq-101', $1, 'active') RETURNING id`,
      [groupId]
    );
    const studentId = sRes.rows[0].id;

    await asUser(db, adminId, 'authenticated', async () => {
      await db.query(`SELECT public.link_student_account($1::uuid, $2::uuid)`, [studentId, studentUserId]);
      await db.query(`SELECT public.link_parent_student($1::uuid, $2::uuid)`, [parentUserId, studentId]);
    });

    const dueFuture = new Date(Date.now() + 86_400_000).toISOString();

    // 1. Invalid MCQ payloads must fail with 22023
    await expect(
      asUser(db, teacherUserId, 'authenticated', async () => {
        await db.query(
          `SELECT public.create_teacher_assignment($1::uuid, $2::text, $3::text, $4::timestamptz, NULL, NULL, NULL, NULL, $5::jsonb)`,
          [
            groupId,
            'Bad Single Option',
            'Bad',
            dueFuture,
            JSON.stringify([
              { id: 'q1', prompt: 'Only one option?', options: ['Only A'], correct_option: 0, points: 5 },
            ]),
          ]
        );
      })
    ).rejects.toThrow(/MCQ_QUESTIONS_INVALID/);

    await expect(
      asUser(db, teacherUserId, 'authenticated', async () => {
        await db.query(
          `SELECT public.create_teacher_assignment($1::uuid, $2::text, $3::text, $4::timestamptz, NULL, NULL, NULL, NULL, $5::jsonb)`,
          [
            groupId,
            'Bad Correct Index',
            'Bad',
            dueFuture,
            JSON.stringify([
              { id: 'q1', prompt: 'OOB', options: ['A', 'B', 'C'], correct_option: 3, points: 5 },
            ]),
          ]
        );
      })
    ).rejects.toThrow(/MCQ_QUESTIONS_INVALID/);

    // 2. Teacher creates valid 2-question MCQ assignment (Q1: 3 choices / 10 pts, Q2: 4 choices / 10 pts)
    const mcqQuestions = [
      {
        id: 'q1',
        prompt: 'What is the SI unit of force?',
        options: ['Joule', 'Newton', 'Watt'],
        correct_option: 1,
        points: 10,
      },
      {
        id: 'q2',
        prompt: 'Acceleration due to gravity on Earth is closest to?',
        options: ['3.2 m/s^2', '9.8 m/s^2', '15.0 m/s^2', '1.6 m/s^2'],
        correct_option: 1,
        points: 10,
      },
    ];

    const createdRes = await asUser(db, teacherUserId, 'authenticated', async () => {
      return db.query<{
        res: {
          assignment: {
            id: string;
            mcq_questions: Array<{ id: string; correct_option: number }>;
          };
        };
      }>(
        `SELECT public.create_teacher_assignment($1::uuid, $2::text, $3::text, $4::timestamptz, NULL, NULL, NULL, NULL, $5::jsonb) AS res`,
        [groupId, 'Newton Laws MCQ Homework', '', dueFuture, JSON.stringify(mcqQuestions)]
      );
    });

    const mcqAssignmentId = createdRes.rows[0].res.assignment.id;
    expect(createdRes.rows[0].res.assignment.mcq_questions).toHaveLength(2);
    expect(createdRes.rows[0].res.assignment.mcq_questions[0].correct_option).toBe(1);

    // 3. Student loads assignments BEFORE submit -> correct_option MUST NOT be exposed
    const preSubmitList = await asUser(db, studentUserId, 'authenticated', async () => {
      return db.query<{
        res: {
          linked: boolean;
          assignments: Array<{
            id: string;
            mcq_questions: Array<Record<string, unknown>> | null;
          }>;
        };
      }>(`SELECT public.get_student_assignments() AS res`);
    });

    const preMcq = preSubmitList.rows[0].res.assignments.find((a) => a.id === mcqAssignmentId);
    expect(preMcq).toBeDefined();
    expect(preMcq?.mcq_questions).toHaveLength(2);
    expect(preMcq?.mcq_questions?.[0]).not.toHaveProperty('correct_option');
    expect(preMcq?.mcq_questions?.[1]).not.toHaveProperty('correct_option');

    // 4. Incomplete answers rejected
    await expect(
      asUser(db, studentUserId, 'authenticated', async () => {
        await db.query(
          `SELECT public.submit_student_assignment($1::uuid, NULL, NULL, NULL, NULL, NULL, 1, $2::jsonb)`,
          [mcqAssignmentId, JSON.stringify({ q1: 1 })]
        );
      })
    ).rejects.toThrow(/MCQ_ANSWERS_INCOMPLETE/);

    // 5. Student submits Q1 correct (1 -> Newton) + Q2 wrong (0 -> 3.2 m/s^2) -> auto-graded 10 / 20
    const submitRes = await asUser(db, studentUserId, 'authenticated', async () => {
      return db.query<{
        res: {
          saved: boolean;
          submission: { id: string; is_auto_graded: boolean; mcq_answers: Record<string, number> };
          grade: { id: string; score: number; max_score: number };
        };
      }>(
        `SELECT public.submit_student_assignment($1::uuid, NULL, NULL, NULL, NULL, NULL, 1, $2::jsonb) AS res`,
        [mcqAssignmentId, JSON.stringify({ q1: 1, q2: 0 })]
      );
    });

    expect(submitRes.rows[0].res.saved).toBe(true);
    expect(submitRes.rows[0].res.submission.is_auto_graded).toBe(true);
    expect(submitRes.rows[0].res.submission.mcq_answers).toEqual({ q1: 1, q2: 0 });
    expect(Number(submitRes.rows[0].res.grade.score)).toBe(10);
    expect(Number(submitRes.rows[0].res.grade.max_score)).toBe(20);

    // 6. Verify public.grades row inserted with grade_type = 'assignment'
    const gradeCheck = await db.query<{
      grade_type: string;
      score: string;
      max_score: string;
      assignment_submission_id: string;
    }>(
      `SELECT grade_type::text, score::text, max_score::text, assignment_submission_id
       FROM public.grades WHERE student_id = $1`,
      [studentId]
    );
    expect(gradeCheck.rows).toHaveLength(1);
    expect(gradeCheck.rows[0].grade_type).toBe('assignment');
    expect(Number(gradeCheck.rows[0].score)).toBe(10);
    expect(Number(gradeCheck.rows[0].max_score)).toBe(20);
    expect(gradeCheck.rows[0].assignment_submission_id).toBe(submitRes.rows[0].res.submission.id);

    // 7. Student loads assignments AFTER submit -> correct_option is revealed + score shown
    const postSubmitList = await asUser(db, studentUserId, 'authenticated', async () => {
      return db.query<{
        res: {
          assignments: Array<{
            id: string;
            mcq_questions: Array<{ id: string; correct_option?: number }>;
            submission: { is_auto_graded: boolean; mcq_answers: Record<string, number> };
            grade: { score: number; max_score: number };
          }>;
        };
      }>(`SELECT public.get_student_assignments() AS res`);
    });

    const postMcq = postSubmitList.rows[0].res.assignments.find((a) => a.id === mcqAssignmentId);
    expect(postMcq?.mcq_questions?.[0].correct_option).toBe(1);
    expect(postMcq?.mcq_questions?.[1].correct_option).toBe(1);
    expect(postMcq?.submission.is_auto_graded).toBe(true);
    expect(Number(postMcq?.grade.score)).toBe(10);
    expect(Number(postMcq?.grade.max_score)).toBe(20);

    // 8. Resubmitting already auto-graded MCQ is blocked
    await expect(
      asUser(db, studentUserId, 'authenticated', async () => {
        await db.query(
          `SELECT public.submit_student_assignment($1::uuid, NULL, NULL, NULL, NULL, NULL, 1, $2::jsonb)`,
          [mcqAssignmentId, JSON.stringify({ q1: 1, q2: 1 })]
        );
      })
    ).rejects.toThrow(/MCQ_ALREADY_SUBMITTED/);

    // 9. Teacher sees auto-graded submission + MCQ breakdown
    const teacherSubs = await asUser(db, teacherUserId, 'authenticated', async () => {
      return db.query<{
        res: {
          assignment: { mcq_questions: Array<{ id: string }> };
          submissions: Array<{
            is_auto_graded: boolean;
            mcq_answers: Record<string, number>;
            grade: { score: number; max_score: number };
          }>;
        };
      }>(`SELECT public.get_teacher_assignment_submissions($1::uuid) AS res`, [mcqAssignmentId]);
    });

    expect(teacherSubs.rows[0].res.assignment.mcq_questions).toHaveLength(2);
    expect(teacherSubs.rows[0].res.submissions).toHaveLength(1);
    expect(teacherSubs.rows[0].res.submissions[0].is_auto_graded).toBe(true);
    expect(Number(teacherSubs.rows[0].res.submissions[0].grade.score)).toBe(10);

    // 10. Parent immediately sees 'graded' status & 10/20 grade
    const parentRes = await asUser(db, parentUserId, 'authenticated', async () => {
      return db.query<{
        res: {
          assignments: Array<{
            id: string;
            status: string;
            grade: { score: number; max_score: number } | null;
          }>;
        };
      }>(`SELECT public.get_parent_child_assignments($1::uuid) AS res`, [studentId]);
    });

    const parentMcq = parentRes.rows[0].res.assignments.find((a) => a.id === mcqAssignmentId);
    expect(parentMcq?.status).toBe('graded');
    expect(Number(parentMcq?.grade?.score)).toBe(10);
    expect(Number(parentMcq?.grade?.max_score)).toBe(20);

    // 11. Standard written assignment still works with 0 regression
    const stdRes = await asUser(db, teacherUserId, 'authenticated', async () => {
      return db.query<{ res: { assignment: { id: string; mcq_questions: unknown } } }>(
        `SELECT public.create_teacher_assignment($1::uuid, $2::text, $3::text, $4::timestamptz) AS res`,
        [groupId, 'Written Essay', 'Explain Newton 3rd law in a paragraph.', dueFuture]
      );
    });
    const stdId = stdRes.rows[0].res.assignment.id;
    expect(stdRes.rows[0].res.assignment.mcq_questions).toBeNull();

    const stdSubmit = await asUser(db, studentUserId, 'authenticated', async () => {
      return db.query<{ res: { saved: boolean; submission: { is_auto_graded: boolean } } }>(
        `SELECT public.submit_student_assignment($1::uuid, $2::text) AS res`,
        [stdId, 'Every action has an equal and opposite reaction.']
      );
    });
    expect(stdSubmit.rows[0].res.saved).toBe(true);
    expect(stdSubmit.rows[0].res.submission.is_auto_graded).toBe(false);
  }, 45000);
});
