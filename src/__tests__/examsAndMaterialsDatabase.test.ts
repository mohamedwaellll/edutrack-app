import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import path from 'path';

describe('Batch 3 Database Execution: Online Timed Exams, Auto-Grading, Grades Sync & Learning Materials (PGlite)', () => {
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
      adminUid: 'a0000000-0000-4000-8000-000000000031',
      teacher1Uid: 'b0000000-0000-4000-8000-000000000031',
      teacher2Uid: 'b0000000-0000-4000-8000-000000000032',
      student1Uid: 'c0000000-0000-4000-8000-000000000031',
      student2Uid: 'c0000000-0000-4000-8000-000000000032',
      parentUid: 'd0000000-0000-4000-8000-000000000031',
      teacher1Id: 'e0000000-0000-4000-8000-000000000031',
      teacher2Id: 'e0000000-0000-4000-8000-000000000032',
      group1Id: 'f0000000-0000-4000-8000-000000000031',
      group2Id: 'f0000000-0000-4000-8000-000000000032',
      student1Id: '10000000-0000-4000-8000-000000000031',
      student2Id: '10000000-0000-4000-8000-000000000032',
    };

    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES
        ('${ids.adminUid}', 'admin@edutrack.local'),
        ('${ids.teacher1Uid}', 't1@edutrack.local'),
        ('${ids.teacher2Uid}', 't2@edutrack.local'),
        ('${ids.student1Uid}', 's1@edutrack.local'),
        ('${ids.student2Uid}', 's2@edutrack.local'),
        ('${ids.parentUid}', 'p1@edutrack.local');

      INSERT INTO public.profiles (id, email, full_name, role) VALUES
        ('${ids.adminUid}', 'admin@edutrack.local', 'Admin User', 'admin'),
        ('${ids.teacher1Uid}', 't1@edutrack.local', 'Mr. Rami', 'teacher'),
        ('${ids.teacher2Uid}', 't2@edutrack.local', 'Ms. Salma', 'teacher'),
        ('${ids.student1Uid}', 's1@edutrack.local', 'Youssef Tariq', 'student'),
        ('${ids.student2Uid}', 's2@edutrack.local', 'Nour Hassan', 'student'),
        ('${ids.parentUid}', 'p1@edutrack.local', 'Tariq Guardian', 'parent');

      INSERT INTO public.teachers (id, full_name, subject, email) VALUES
        ('${ids.teacher1Id}', 'Mr. Rami', 'Physics', 't1@edutrack.local'),
        ('${ids.teacher2Id}', 'Ms. Salma', 'Math', 't2@edutrack.local');

      INSERT INTO public.groups (id, name, grade_level, teacher_id, capacity) VALUES
        ('${ids.group1Id}', 'Physics A', 'Grade 10', '${ids.teacher1Id}', 30),
        ('${ids.group2Id}', 'Math B', 'Grade 10', '${ids.teacher2Id}', 30);

      INSERT INTO public.students (id, full_name, student_code, grade_level, group_id, qr_code_hash, status) VALUES
        ('${ids.student1Id}', 'Youssef Tariq', 'ET-4001', 'Grade 10', '${ids.group1Id}', 'QR-4001', 'active'),
        ('${ids.student2Id}', 'Nour Hassan', 'ET-4002', 'Grade 10', '${ids.group2Id}', 'QR-4002', 'active');
    `);

    await setSessionUser(db, ids.adminUid);
    await db.query(`SELECT public.link_teacher_account($1::uuid, $2::uuid);`, [ids.teacher1Id, ids.teacher1Uid]);
    await db.query(`SELECT public.link_teacher_account($1::uuid, $2::uuid);`, [ids.teacher2Id, ids.teacher2Uid]);
    await db.query(`SELECT public.link_student_account($1::uuid, $2::uuid);`, [ids.student1Id, ids.student1Uid]);
    await db.query(`SELECT public.link_student_account($1::uuid, $2::uuid);`, [ids.student2Id, ids.student2Uid]);
    await db.query(`SELECT public.link_parent_student($1::uuid, $2::uuid);`, [ids.parentUid, ids.student1Id]);
    await db.exec(`RESET ROLE;`);

    return ids;
  }

  it('1. Teacher creates MCQ + True/False exam, hides answer key before submit, auto-grades accurately, syncs single grade_posted row to grades + parent portal, and blocks cross-group students', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);

      const questions = [
        {
          question_type: 'mcq',
          prompt: 'SI unit of force?',
          options: ['Newton', 'Joule', 'Watt'],
          correct_option_index: 0,
          points: 6,
        },
        {
          question_type: 'true_false',
          prompt: 'Light speed in vacuum is constant.',
          options: ['True', 'False'],
          correct_option_index: 0,
          points: 4,
        },
      ];

      await setSessionUser(db, ids.teacher1Uid);
      const createRes = await db.query<{ res: { id: string; total_points: number } }>(
        `SELECT public.create_teacher_online_exam($1::uuid, 'Mechanics Quiz', 'Ch 1-2', 20, NOW() - INTERVAL '1 hour', NOW() + INTERVAL '2 hours', $2::jsonb) AS res;`,
        [ids.group1Id, JSON.stringify(questions)]
      );
      const examId = createRes.rows[0].res.id;
      expect(createRes.rows[0].res.total_points).toBe(10);

      // Cross-group Student 2 sees 0 exams and cannot start Group 1's exam
      await setSessionUser(db, ids.student2Uid);
      const s2Exams = await db.query<{ rows: unknown[] }>(`SELECT public.get_student_online_exams() AS rows;`);
      expect(s2Exams.rows[0].rows).toEqual([]);
      await expect(
        db.query(`SELECT public.start_student_exam_attempt($1::uuid);`, [examId])
      ).rejects.toThrow(/Access denied/i);

      // Student 1 starts attempt -> must NOT expose correct_option_index
      await setSessionUser(db, ids.student1Uid);
      const startRes = await db.query<{
        res: {
          attempt_id: string;
          status: string;
          questions: { id: string; prompt: string; correct_option_index?: number }[];
        };
      }>(`SELECT public.start_student_exam_attempt($1::uuid) AS res;`, [examId]);
      const attempt = startRes.rows[0].res;
      expect(attempt.status).toBe('in_progress');
      expect(attempt.questions).toHaveLength(2);
      expect(attempt.questions[0].correct_option_index).toBeUndefined();
      expect(attempt.questions[1].correct_option_index).toBeUndefined();

      // Answer Q1 correctly (index 0 -> 6 pts), Q2 wrong (index 1 -> 0 pts) => 6/10 = 60%
      const answers = {
        [attempt.questions[0].id]: 0,
        [attempt.questions[1].id]: 1,
      };
      const submitRes = await db.query<{
        res: { score: number; max_score: number; percentage: number; review: { correct_option_index: number; is_correct: boolean }[] };
      }>(`SELECT public.submit_student_exam_attempt($1::uuid, $2::jsonb) AS res;`, [
        attempt.attempt_id,
        JSON.stringify(answers),
      ]);
      expect(submitRes.rows[0].res.score).toBe(6);
      expect(submitRes.rows[0].res.max_score).toBe(10);
      expect(submitRes.rows[0].res.percentage).toBe(60);
      expect(submitRes.rows[0].res.review[0].is_correct).toBe(true);
      expect(submitRes.rows[0].res.review[1].is_correct).toBe(false);
      expect(submitRes.rows[0].res.review[1].correct_option_index).toBe(0);

      // Idempotent second submit returns same score without duplicating grade row
      const dupRes = await db.query<{ res: { score: number } }>(
        `SELECT public.submit_student_exam_attempt($1::uuid, $2::jsonb) AS res;`,
        [attempt.attempt_id, JSON.stringify({ [attempt.questions[1].id]: 0 })]
      );
      expect(dupRes.rows[0].res.score).toBe(6);

      // Verify student & parent gradebooks show 1 exam grade row = 6/10
      const s1Portal = await db.query<{ res: { grades: { assessment_title: string; score: number; grade_type: string }[] } }>(
        `SELECT public.get_student_portal_data() AS res;`
      );
      const examGrades = s1Portal.rows[0].res.grades.filter((g) => g.assessment_title === 'Mechanics Quiz');
      expect(examGrades).toHaveLength(1);
      expect(examGrades[0].score).toBe(6);
      expect(examGrades[0].grade_type).toBe('exam');

      // Teacher sees results & average 6/10
      await setSessionUser(db, ids.teacher1Uid);
      const tResults = await db.query<{
        res: { average_score: number; results: { student_id: string; score: number; percentage: number }[] };
      }>(`SELECT public.get_teacher_exam_results($1::uuid) AS res;`, [examId]);
      expect(tResults.rows[0].res.average_score).toBe(6);
      expect(tResults.rows[0].res.results[0].score).toBe(6);
      expect(tResults.rows[0].res.results[0].percentage).toBe(60);

      // Parent received automatic exam_scheduled AND grade_posted notifications
      await setSessionUser(db, ids.parentUid);
      const pNotifs = await db.query<{ res: { notifications: { category: string }[] } }>(
        `SELECT public.get_my_notifications(20) AS res;`
      );
      const cats = pNotifs.rows[0].res.notifications.map((n) => n.category);
      expect(cats).toContain('exam_scheduled');
      expect(cats).toContain('grade_posted');
    } finally {
      await db.close();
    }
  });

  it('2. Enforces learning materials upload validation, hides raw object_path in student list, authorizes downloads strictly by group & status, and denies parents/cross-group users', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);

      // Unassigned teacher 2 cannot upload to Group 1
      await setSessionUser(db, ids.teacher2Uid);
      await expect(
        db.query(
          `SELECT public.create_teacher_learning_material($1::uuid, 'Stealth Sheet', NULL, $2::text, 'sheet.pdf', 1024, 'application/pdf');`,
          [ids.group1Id, `${ids.group1Id}/f1.pdf`]
        )
      ).rejects.toThrow(/Access denied/i);

      // Assigned Teacher 1 creates material
      await setSessionUser(db, ids.teacher1Uid);
      const matRes = await db.query<{ res: { id: string; title: string } }>(
        `SELECT public.create_teacher_learning_material($1::uuid, 'Physics Summary Ch1', 'Review notes', $2::text, 'ch1.pdf', 20480, 'application/pdf') AS res;`,
        [ids.group1Id, `${ids.group1Id}/ch1.pdf`]
      );
      const matId = matRes.rows[0].res.id;

      // Active student in Group 1 lists materials without raw object_path and authorizes download
      await setSessionUser(db, ids.student1Uid);
      const s1Mats = await db.query<{ rows: { id: string; object_path?: string }[] }>(
        `SELECT public.get_student_learning_materials() AS rows;`
      );
      expect(s1Mats.rows[0].rows).toHaveLength(1);
      expect(s1Mats.rows[0].rows[0].object_path).toBeUndefined();

      const dlAuth = await db.query<{ res: { material: { bucket_id: string; object_path: string } } }>(
        `SELECT public.authorize_learning_material_download($1::uuid) AS res;`,
        [matId]
      );
      expect(dlAuth.rows[0].res.material.bucket_id).toBe('learning-materials');
      expect(dlAuth.rows[0].res.material.object_path).toBe(`${ids.group1Id}/ch1.pdf`);

      // Cross-group Student 2 & Parent are denied download authorization
      await setSessionUser(db, ids.student2Uid);
      await expect(
        db.query(`SELECT public.authorize_learning_material_download($1::uuid);`, [matId])
      ).rejects.toThrow(/Access denied/i);

      await setSessionUser(db, ids.parentUid);
      await expect(
        db.query(`SELECT public.authorize_learning_material_download($1::uuid);`, [matId])
      ).rejects.toThrow(/Access denied/i);

      // Suspending Student 1 revokes download authorization
      await setSessionUser(db, ids.adminUid);
      await db.query(
        `SELECT public.update_student_enrollment_status($1::uuid, 'suspended', 'active');`,
        [ids.student1Id]
      );
      await setSessionUser(db, ids.student1Uid);
      await expect(
        db.query(`SELECT public.authorize_learning_material_download($1::uuid);`, [matId])
      ).rejects.toThrow(/Access denied/i);

      // Teacher 1 deletes material -> removed
      await setSessionUser(db, ids.teacher1Uid);
      const delRes = await db.query<{ res: { deleted: boolean; object_path: string } }>(
        `SELECT public.delete_teacher_learning_material($1::uuid) AS res;`,
        [matId]
      );
      expect(delRes.rows[0].res.deleted).toBe(true);
      expect(delRes.rows[0].res.object_path).toBe(`${ids.group1Id}/ch1.pdf`);
    } finally {
      await db.close();
    }
  });
});
