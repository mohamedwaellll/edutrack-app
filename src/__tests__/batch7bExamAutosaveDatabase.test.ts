import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import path from 'path';

describe('Batch 7B Database Execution: Exam Auto-Save, Resume & Expired Draft Finalization (PGlite)', () => {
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
      DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      CREATE PUBLICATION supabase_realtime;
    `);
    for (const file of migrationFiles) {
      const sql = fs.readFileSync(path.join(rootDir, 'supabase/migrations', file), 'utf8');
      await db.exec(sql);
    }
    return db;
  }

  async function setSessionUser(db: PGlite, uid: string | null) {
    if (!uid) {
      await db.exec(`RESET ROLE; SET request.jwt.claim.role = 'anon'; SET request.jwt.claim.sub = '';`);
    } else {
      await db.exec(
        `SET ROLE authenticated; SET request.jwt.claim.role = 'authenticated'; SET request.jwt.claim.sub = '${uid}';`
      );
    }
  }

  async function seedFixture(db: PGlite) {
    const ids = {
      adminUid: 'a7b00000-0000-4000-8000-000000000001',
      teacherUid: 'b7b00000-0000-4000-8000-000000000001',
      student1Uid: 'c7b00000-0000-4000-8000-000000000001',
      student2Uid: 'c7b00000-0000-4000-8000-000000000002',
      teacherId: 'e7b00000-0000-4000-8000-000000000001',
      group1Id: 'f7b00000-0000-4000-8000-000000000001',
      student1Id: '17b00000-0000-4000-8000-000000000001',
      student2Id: '17b00000-0000-4000-8000-000000000002',
    };

    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES
        ('${ids.adminUid}', 'admin7b@edutrack.local'),
        ('${ids.teacherUid}', 't7b@edutrack.local'),
        ('${ids.student1Uid}', 's1_7b@edutrack.local'),
        ('${ids.student2Uid}', 's2_7b@edutrack.local');

      INSERT INTO public.profiles (id, email, full_name, role) VALUES
        ('${ids.adminUid}', 'admin7b@edutrack.local', 'Admin 7B', 'admin'),
        ('${ids.teacherUid}', 't7b@edutrack.local', 'Mr. Rami 7B', 'teacher'),
        ('${ids.student1Uid}', 's1_7b@edutrack.local', 'Youssef 7B', 'student'),
        ('${ids.student2Uid}', 's2_7b@edutrack.local', 'Mona 7B', 'student');

      INSERT INTO public.teachers (id, full_name, subject, email) VALUES
        ('${ids.teacherId}', 'Mr. Rami 7B', 'Physics', 't7b@edutrack.local');

      INSERT INTO public.groups (id, name, grade_level, subject, teacher_id, capacity) VALUES
        ('${ids.group1Id}', 'Physics 7B', 'Grade 10', 'Physics', '${ids.teacherId}', 30);

      INSERT INTO public.students (id, full_name, student_code, grade_level, group_id, qr_code_hash, status) VALUES
        ('${ids.student1Id}', 'Youssef 7B', 'ET-7B-1', 'Grade 10', '${ids.group1Id}', 'QR-7B-1', 'active'),
        ('${ids.student2Id}', 'Mona 7B', 'ET-7B-2', 'Grade 10', '${ids.group1Id}', 'QR-7B-2', 'active');
    `);

    await setSessionUser(db, ids.adminUid);
    await db.query(`SELECT public.link_teacher_account($1::uuid, $2::uuid);`, [ids.teacherId, ids.teacherUid]);
    await db.query(`SELECT public.link_student_account($1::uuid, $2::uuid);`, [ids.student1Id, ids.student1Uid]);
    await db.query(`SELECT public.link_student_account($1::uuid, $2::uuid);`, [ids.student2Id, ids.student2Uid]);
    await db.exec(`RESET ROLE;`);
    return ids;
  }

  it('1. Saves sanitized exam drafts, isolates peers, resumes with preserved expires_at and answers, and blocks drafts after submit', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);
      await setSessionUser(db, ids.teacherUid);

      const createRes = await db.query<{ res: { id: string } }>(
        `SELECT public.create_teacher_online_exam($1::uuid, 'Autosave Physics Quiz', 'Midterm practice', 20, NOW() - INTERVAL '1 hour', NOW() + INTERVAL '4 hours', $2::jsonb) AS res;`,
        [
          ids.group1Id,
          JSON.stringify([
            {
              question_type: 'mcq',
              prompt: 'Unit of Force?',
              options: ['Newton', 'Watt', 'Joule'],
              correct_option_index: 0,
              points: 6,
            },
            {
              question_type: 'true_false',
              prompt: 'Speed is scalar.',
              options: ['True', 'False'],
              correct_option_index: 0,
              points: 4,
            },
          ]),
        ]
      );
      const examId = createRes.rows[0].res.id;

      // Student 1 starts fresh attempt
      await setSessionUser(db, ids.student1Uid);
      const firstStart = await db.query<{
        res: {
          attempt_id: string;
          expires_at: string;
          resumed: boolean;
          draft_version: number;
          questions: Array<{ id: string; correct_option_index?: number }>;
        };
      }>(`SELECT public.start_student_exam_attempt($1::uuid) AS res;`, [examId]);
      const attempt1 = firstStart.rows[0].res;
      expect(attempt1.resumed).toBe(false);
      expect(attempt1.draft_version).toBe(0);
      expect(attempt1.questions[0].correct_option_index).toBeUndefined();

      const q1 = attempt1.questions[0].id;
      const q2 = attempt1.questions[1].id;

      // Save partial answer + verify out-of-range/unknown keys are stripped cleanly
      const save1 = await db.query<{
        res: { saved: boolean; draft_version: number; answered_count: number; last_saved_at: string };
      }>(`SELECT public.save_student_exam_draft($1::uuid, $2::jsonb) AS res;`, [
        attempt1.attempt_id,
        JSON.stringify({
          [q1]: 0,
          [q2]: 99,
          '99999999-9999-4999-8999-999999999999': 0,
        }),
      ]);
      expect(save1.rows[0].res.saved).toBe(true);
      expect(save1.rows[0].res.draft_version).toBe(1);
      expect(save1.rows[0].res.answered_count).toBe(1);
      expect(save1.rows[0].res.last_saved_at).toBeTruthy();

      // Same-group peer Student 2 cannot overwrite Student 1's draft
      await setSessionUser(db, ids.student2Uid);
      await expect(
        db.query(`SELECT public.save_student_exam_draft($1::uuid, $2::jsonb);`, [
          attempt1.attempt_id,
          JSON.stringify({ [q1]: 2 }),
        ])
      ).rejects.toThrow(/Access denied/i);

      // Exam summary list shows saved count for Student 1
      await setSessionUser(db, ids.student1Uid);
      const listRes = await db.query<{
        rows: Array<{ id: string; attempt_status: string; answered_count: number; last_saved_at: string | null }>;
      }>(`SELECT public.get_student_online_exams() AS rows;`);
      expect(listRes.rows[0].rows[0].attempt_status).toBe('in_progress');
      expect(listRes.rows[0].rows[0].answered_count).toBe(1);
      expect(listRes.rows[0].rows[0].last_saved_at).toBeTruthy();

      // Simulated Refresh -> start_student_exam_attempt resumes exact attempt, expires_at & answers
      const resumed = await db.query<{
        res: {
          attempt_id: string;
          expires_at: string;
          resumed: boolean;
          draft_version: number;
          answers: Record<string, number>;
          questions: Array<{ id: string; correct_option_index?: number }>;
        };
      }>(`SELECT public.start_student_exam_attempt($1::uuid) AS res;`, [examId]);
      expect(resumed.rows[0].res.attempt_id).toBe(attempt1.attempt_id);
      expect(resumed.rows[0].res.expires_at).toBe(attempt1.expires_at);
      expect(resumed.rows[0].res.resumed).toBe(true);
      expect(resumed.rows[0].res.draft_version).toBe(1);
      expect(resumed.rows[0].res.answers).toEqual({ [q1]: 0 });
      expect(resumed.rows[0].res.questions[0].correct_option_index).toBeUndefined();

      // Second auto-save + submit
      const save2 = await db.query<{ res: { saved: boolean; draft_version: number; answered_count: number } }>(
        `SELECT public.save_student_exam_draft($1::uuid, $2::jsonb) AS res;`,
        [attempt1.attempt_id, JSON.stringify({ [q1]: 0, [q2]: 0 })]
      );
      expect(save2.rows[0].res.draft_version).toBe(2);
      expect(save2.rows[0].res.answered_count).toBe(2);

      // Submit even with partial client payload preserves merged server draft answers
      const subRes = await db.query<{
        res: { score: number; max_score: number; percentage: number; auto_submitted_on_expiry: boolean };
      }>(`SELECT public.submit_student_exam_attempt($1::uuid, '{}'::jsonb) AS res;`, [attempt1.attempt_id]);
      expect(subRes.rows[0].res.score).toBe(10);
      expect(subRes.rows[0].res.percentage).toBe(100);
      expect(subRes.rows[0].res.auto_submitted_on_expiry).toBe(false);

      // Post-submit draft saves are rejected cleanly as ALREADY_SUBMITTED
      const postSubSave = await db.query<{ res: { saved: boolean; reason: string } }>(
        `SELECT public.save_student_exam_draft($1::uuid, $2::jsonb) AS res;`,
        [attempt1.attempt_id, JSON.stringify({ [q1]: 1 })]
      );
      expect(postSubSave.rows[0].res.saved).toBe(false);
      expect(postSubSave.rows[0].res.reason).toBe('ALREADY_SUBMITTED');
    } finally {
      await db.close();
    }
  });

  it('2. Auto-finalizes and auto-grades pre-saved server draft when attempt expires offline and rejects post-expiry draft changes', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);
      await setSessionUser(db, ids.teacherUid);

      const examCreate = await db.query<{ res: { id: string } }>(
        `SELECT public.create_teacher_online_exam($1::uuid, 'Expired Draft Quiz', NULL, 15, NOW() - INTERVAL '1 hour', NOW() + INTERVAL '4 hours', $2::jsonb) AS res;`,
        [
          ids.group1Id,
          JSON.stringify([
            {
              question_type: 'mcq',
              prompt: '2 + 3 = ?',
              options: ['4', '5', '6'],
              correct_option_index: 1,
              points: 5,
            },
            {
              question_type: 'true_false',
              prompt: 'Earth orbits the Sun.',
              options: ['True', 'False'],
              correct_option_index: 0,
              points: 5,
            },
          ]),
        ]
      );
      const examId = examCreate.rows[0].res.id;

      // Student 1 saves full answers before expiry
      await setSessionUser(db, ids.student1Uid);
      const startRes = await db.query<{ res: { attempt_id: string; questions: Array<{ id: string }> } }>(
        `SELECT public.start_student_exam_attempt($1::uuid) AS res;`,
        [examId]
      );
      const attemptId = startRes.rows[0].res.attempt_id;
      const q1 = startRes.rows[0].res.questions[0].id;
      const q2 = startRes.rows[0].res.questions[1].id;

      await db.query(`SELECT public.save_student_exam_draft($1::uuid, $2::jsonb);`, [
        attemptId,
        JSON.stringify({ [q1]: 1, [q2]: 0 }),
      ]);

      // Student 2 also saves partial draft { q1: 1 } (5/10), then attempt expires beyond 30s grace
      await setSessionUser(db, ids.student2Uid);
      const start2Res = await db.query<{ res: { attempt_id: string } }>(
        `SELECT public.start_student_exam_attempt($1::uuid) AS res;`,
        [examId]
      );
      const attempt2Id = start2Res.rows[0].res.attempt_id;
      await db.query(`SELECT public.save_student_exam_draft($1::uuid, $2::jsonb);`, [
        attempt2Id,
        JSON.stringify({ [q1]: 1 }),
      ]);

      // Advance expiration past deadline in DB
      await db.exec(`RESET ROLE;`);
      await db.query(
        `UPDATE public.exam_attempts SET expires_at = NOW() - INTERVAL '2 minutes' WHERE id IN ($1::uuid, $2::uuid);`,
        [attemptId, attempt2Id]
      );

      // Student 1 cannot save new answers after expiry, and re-opening auto-submits 10/10
      await setSessionUser(db, ids.student1Uid);
      const expiredDraftRes = await db.query<{ res: { saved: boolean; reason: string } }>(
        `SELECT public.save_student_exam_draft($1::uuid, $2::jsonb) AS res;`,
        [attemptId, JSON.stringify({ [q1]: 0 })]
      );
      expect(expiredDraftRes.rows[0].res.saved).toBe(false);
      expect(expiredDraftRes.rows[0].res.reason).toBe('EXPIRED');

      const autoFinalized = await db.query<{
        res: { status: string; score: number; max_score: number; auto_submitted_on_expiry: boolean };
      }>(`SELECT public.start_student_exam_attempt($1::uuid) AS res;`, [examId]);
      expect(autoFinalized.rows[0].res.status).toBe('submitted');
      expect(autoFinalized.rows[0].res.auto_submitted_on_expiry).toBe(true);
      expect(autoFinalized.rows[0].res.score).toBe(10);

      // Grade synced cleanly to grades table & visible in student portal
      const stPortal = await db.query<{ res: { grades: Array<{ assessment_title: string; score: number }> } }>(
        `SELECT public.get_student_portal_data() AS res;`
      );
      expect(
        stPortal.rows[0].res.grades.some((g) => g.assessment_title === 'Expired Draft Quiz' && g.score === 10)
      ).toBe(true);

      // Student 2 calling submit_student_exam_attempt after 30s expiry cannot inject new Q2 answer; graded strictly on pre-expiry draft (5/10)
      await setSessionUser(db, ids.student2Uid);
      const lateSubmitRes = await db.query<{
        res: { status: string; score: number; max_score: number; auto_submitted_on_expiry: boolean };
      }>(`SELECT public.submit_student_exam_attempt($1::uuid, $2::jsonb) AS res;`, [
        attempt2Id,
        JSON.stringify({ [q1]: 1, [q2]: 0 }),
      ]);
      expect(lateSubmitRes.rows[0].res.status).toBe('submitted');
      expect(lateSubmitRes.rows[0].res.auto_submitted_on_expiry).toBe(true);
      expect(lateSubmitRes.rows[0].res.score).toBe(5);
    } finally {
      await db.close();
    }
  });
});
