import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import path from 'path';

describe('Batch 4 Database Execution: Analytics, Reporting, Bonus Points & Gamification (PGlite)', () => {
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
      adminUid: 'a0000000-0000-4000-8000-000000000041',
      teacher1Uid: 'b0000000-0000-4000-8000-000000000041',
      teacher2Uid: 'b0000000-0000-4000-8000-000000000042',
      student1Uid: 'c0000000-0000-4000-8000-000000000041',
      student2Uid: 'c0000000-0000-4000-8000-000000000042',
      parentUid: 'd0000000-0000-4000-8000-000000000041',
      teacher1Id: 'e0000000-0000-4000-8000-000000000041',
      teacher2Id: 'e0000000-0000-4000-8000-000000000042',
      group1Id: 'f0000000-0000-4000-8000-000000000041',
      group2Id: 'f0000000-0000-4000-8000-000000000042',
      student1Id: '10000000-0000-4000-8000-000000000041',
      student2Id: '10000000-0000-4000-8000-000000000042',
      studentNoLoginId: '10000000-0000-4000-8000-000000000043',
      studentOtherGroupId: '10000000-0000-4000-8000-000000000044',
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
        ('${ids.adminUid}', 'admin@edutrack.local', 'Center Admin', 'admin'),
        ('${ids.teacher1Uid}', 't1@edutrack.local', 'Mr. Rami Physics', 'teacher'),
        ('${ids.teacher2Uid}', 't2@edutrack.local', 'Ms. Salma Math', 'teacher'),
        ('${ids.student1Uid}', 's1@edutrack.local', 'Youssef Tariq', 'student'),
        ('${ids.student2Uid}', 's2@edutrack.local', 'Omar Hassan', 'student'),
        ('${ids.parentUid}', 'p1@edutrack.local', 'Tariq Guardian', 'parent');
    `);

    await setSessionUser(db, ids.adminUid);
    await db.exec(`
      INSERT INTO public.teachers (id, full_name, subject, email) VALUES
        ('${ids.teacher1Id}', 'Mr. Rami Physics', 'Physics', 't1@edutrack.local'),
        ('${ids.teacher2Id}', 'Ms. Salma Math', 'Math', 't2@edutrack.local');

      INSERT INTO public.groups (id, name, grade_level, teacher_id, capacity) VALUES
        ('${ids.group1Id}', 'Physics Group A', 'Grade 10', '${ids.teacher1Id}', 30),
        ('${ids.group2Id}', 'Math Group B', 'Grade 10', '${ids.teacher2Id}', 30);

      INSERT INTO public.students (id, full_name, student_code, group_id, grade_level, qr_code_hash, status) VALUES
        ('${ids.student1Id}', 'Youssef Tariq', 'ET-B4-101', '${ids.group1Id}', 'Grade 10', 'QR-B4-101', 'active'),
        ('${ids.student2Id}', 'Omar Hassan', 'ET-B4-102', '${ids.group1Id}', 'Grade 10', 'QR-B4-102', 'active'),
        ('${ids.studentNoLoginId}', 'Nour Tariq', 'ET-B4-103', '${ids.group1Id}', 'Grade 10', 'QR-B4-103', 'active'),
        ('${ids.studentOtherGroupId}', 'Karim Adel', 'ET-B4-201', '${ids.group2Id}', 'Grade 10', 'QR-B4-201', 'active');

      SELECT public.link_teacher_account('${ids.teacher1Id}'::uuid, '${ids.teacher1Uid}'::uuid);
      SELECT public.link_teacher_account('${ids.teacher2Id}'::uuid, '${ids.teacher2Uid}'::uuid);
      SELECT public.link_student_account('${ids.student1Id}'::uuid, '${ids.student1Uid}'::uuid);
      SELECT public.link_student_account('${ids.student2Id}'::uuid, '${ids.student2Uid}'::uuid);
      SELECT public.link_parent_student('${ids.parentUid}'::uuid, '${ids.student1Id}'::uuid);
      SELECT public.link_parent_student('${ids.parentUid}'::uuid, '${ids.studentNoLoginId}'::uuid);
    `);

    await setSessionUser(db, null);
    return ids;
  }

  it('1. Computes deterministic points, level, attendance streak, all 7 badges, bonus notifications, and analytics rollups', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);

      // Seed active today Cairo session for Group 1; seed historical attendance as admin for d2/d1 and mark today d0 as teacher
      await setSessionUser(db, ids.adminUid);
      const todayRes = await db.query<{ d0: string; d1: string; d2: string }>(`
        SELECT
          ((NOW() AT TIME ZONE 'Africa/Cairo')::date)::text AS d0,
          ((NOW() AT TIME ZONE 'Africa/Cairo')::date - 1)::text AS d1,
          ((NOW() AT TIME ZONE 'Africa/Cairo')::date - 2)::text AS d2;
      `);
      const { d0, d1, d2 } = todayRes.rows[0];
      await db.exec(`
        RESET ROLE;
        DO $$
        DECLARE
          v_dow SMALLINT := EXTRACT(DOW FROM (NOW() AT TIME ZONE 'Africa/Cairo')::DATE)::SMALLINT;
          v_now TIME := (NOW() AT TIME ZONE 'Africa/Cairo')::TIME;
          v_start TIME := GREATEST('00:02:00'::TIME, LEAST('23:45:00'::TIME, v_now - INTERVAL '2 minutes'));
          v_end TIME := LEAST('23:59:00'::TIME, v_start + INTERVAL '30 minutes');
          v_r1 UUID;
        BEGIN
          INSERT INTO public.rooms (name, capacity, is_active) VALUES ('Analytics Room 1', 40, TRUE) RETURNING id INTO v_r1;
          INSERT INTO public.class_sessions (group_id, room_id, day_of_week, start_time, end_time)
          VALUES ('${ids.group1Id}', v_r1, v_dow, v_start, v_end);
        END $$;
      `);
      await db.query(`INSERT INTO public.attendance (student_id, group_id, date, status, scan_method, scanned_by) VALUES ($1::uuid, $2::uuid, $3::date, 'Present', 'manual', $4::uuid), ($1::uuid, $2::uuid, $5::date, 'Present', 'manual', $4::uuid);`, [ids.student1Id, ids.group1Id, d2, ids.adminUid, d1]);
      await db.query(`INSERT INTO public.attendance (student_id, group_id, date, status, scan_method, scanned_by) VALUES ($1::uuid, $2::uuid, $3::date, 'Absent', 'manual', $4::uuid);`, [ids.student2Id, ids.group1Id, d1, ids.adminUid]);

      // Teacher records today's (d0) attendance during the active session
      await setSessionUser(db, ids.teacher1Uid);
      await db.query(`SELECT public.save_teacher_student_attendance($1::uuid, $2::uuid, $3::date, 'Present');`, [ids.student1Id, ids.group1Id, d0]);
      await db.query(`SELECT public.save_teacher_student_attendance($1::uuid, $2::uuid, $3::date, 'Absent');`, [ids.student2Id, ids.group1Id, d0]);

      // Teacher creates assignment (+15 when submitted) & exam (+20 when submitted + >=85% -> +25 excellence)
      const asgRes = await db.query<{ res: { assignment: { id: string } } }>(`
        SELECT public.create_teacher_assignment($1::uuid, 'Forces HW', 'Solve Q1-5', NOW() + INTERVAL '2 days', NULL, NULL, NULL, NULL) AS res;
      `, [ids.group1Id]);
      const assignmentId = asgRes.rows[0].res.assignment.id;

      const examRes = await db.query<{ res: { id: string } }>(`
        SELECT public.create_teacher_online_exam($1::uuid, 'Mechanics Quiz', 'Timed', 20, NOW() - INTERVAL '1 hour', NOW() + INTERVAL '4 hours', $2::jsonb) AS res;
      `, [
        ids.group1Id,
        JSON.stringify([{ question_type: 'true_false', prompt: 'F=ma', options: ['True', 'False'], correct_option_index: 0, points: 10 }]),
      ]);
      const examId = examRes.rows[0].res.id;

      // Student1 submits assignment & passes exam 100% (10/10)
      await setSessionUser(db, ids.student1Uid);
      await db.query(`SELECT public.submit_student_assignment($1::uuid, 'My homework answer', NULL, NULL, NULL, NULL, 1);`, [assignmentId]);
      const startRes = await db.query<{ res: { attempt_id: string; questions: { id: string }[] } }>(
        `SELECT public.start_student_exam_attempt($1::uuid) AS res;`,
        [examId]
      );
      await db.query(`SELECT public.submit_student_exam_attempt($1::uuid, $2::jsonb);`, [
        startRes.rows[0].res.attempt_id,
        JSON.stringify({ [startRes.rows[0].res.questions[0].id]: 0 }),
      ]);

      // Teacher awards +15 bonus points to Student1
      await setSessionUser(db, ids.teacher1Uid);
      const bonusRes = await db.query<{
        res: { student_total_points: number; student_level: number; points: number };
      }>(`SELECT public.award_student_bonus_points($1::uuid, 15, 'Excellent lab teamwork') AS res;`, [
        ids.student1Id,
      ]);
      // Expected total: 30 (att) + 15 (assign) + 20 (exam) + 25 (high_score) + 15 (bonus) = 105 pts -> Level 2!
      expect(bonusRes.rows[0].res.student_total_points).toBe(105);
      expect(bonusRes.rows[0].res.student_level).toBe(2);

      // Student profile check: all 7 badges unlocked + masked peer label for Omar Hassan
      await setSessionUser(db, ids.student1Uid);
      const studentGam = await db.query<{
        res: {
          my_rank: number;
          gamification: { total_points: number; level: number; attendance_streak: number; badges: string[] };
          group_leaderboard: Array<{ rank: number; display_label: string; is_current_student: boolean; student_code?: string }>;
        };
      }>(`SELECT public.get_student_gamification_profile() AS res;`);
      const sData = studentGam.rows[0].res;
      expect(sData.gamification.total_points).toBe(105);
      expect(sData.gamification.level).toBe(2);
      expect(sData.gamification.attendance_streak).toBe(3);
      expect(sData.gamification.badges).toEqual(
        expect.arrayContaining([
          'first_step',
          'punctual_streak',
          'homework_hero',
          'exam_challenger',
          'honor_roll',
          'star_bonus',
          'centurion',
        ])
      );
      expect(sData.my_rank).toBe(1);
      const peerEntry = sData.group_leaderboard.find((e) => !e.is_current_student && e.display_label.startsWith('Omar'));
      expect(peerEntry?.display_label).toBe('Omar H.');
      expect('student_code' in (peerEntry || {})).toBe(false);

      // Student received bonus_points notification
      const sNotifs = await db.query<{ res: { notifications: Array<{ category: string; body_en: string }> } }>(
        `SELECT public.get_my_notifications(20) AS res;`
      );
      expect(sNotifs.rows[0].res.notifications.some((n) => n.category === 'bonus_points' && n.body_en.includes('Excellent lab teamwork'))).toBe(true);

      // Parent also received bonus_points notification
      await setSessionUser(db, ids.parentUid);
      const pNotifs = await db.query<{ res: { notifications: Array<{ category: string }> } }>(
        `SELECT public.get_my_notifications(20) AS res;`
      );
      expect(pNotifs.rows[0].res.notifications.some((n) => n.category === 'bonus_points')).toBe(true);

      // Admin analytics report shows summary, grade distribution, top students & Omar in at-risk
      await setSessionUser(db, ids.adminUid);
      const adminRep = await db.query<{
        res: {
          summary: { active_students: number; total_bonus_points: number; exam_attempts_submitted: number };
          grade_distribution: { excellent_85_plus: number };
          at_risk_students: Array<{ student_id: string }>;
          top_students: Array<{ student_id: string; total_points: number }>;
        };
      }>(`SELECT public.get_admin_analytics_report(30, NULL) AS res;`);
      expect(adminRep.rows[0].res.summary.active_students).toBe(4);
      expect(adminRep.rows[0].res.summary.total_bonus_points).toBe(15);
      expect(adminRep.rows[0].res.summary.exam_attempts_submitted).toBe(1);
      expect(adminRep.rows[0].res.grade_distribution.excellent_85_plus).toBe(1);
      expect(adminRep.rows[0].res.top_students[0].student_id).toBe(ids.student1Id);
      expect(adminRep.rows[0].res.at_risk_students.some((s) => s.student_id === ids.student2Id)).toBe(true);
    } finally {
      await db.close();
    }
  });

  it('2. Enforces strict role isolation on analytics, cross-group teacher bonus denial, parent child-without-login access, and unlink revocation', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);

      // Unauthenticated and non-admins cannot read center analytics
      await setSessionUser(db, ids.teacher1Uid);
      await expect(db.query(`SELECT public.get_admin_analytics_report(30, NULL);`)).rejects.toThrow(/Administrator/i);

      await setSessionUser(db, ids.student1Uid);
      await expect(db.query(`SELECT public.get_admin_analytics_report(30, NULL);`)).rejects.toThrow(/Administrator/i);
      await expect(db.query(`SELECT public.get_teacher_group_analytics($1::uuid, 30);`, [ids.group1Id])).rejects.toThrow(/Teacher account required/i);

      // Teacher2 (Math Group B) cannot read Group1 analytics or award bonus to Group1 student
      await setSessionUser(db, ids.teacher2Uid);
      await expect(db.query(`SELECT public.get_teacher_group_analytics($1::uuid, 30);`, [ids.group1Id])).rejects.toThrow(/not assigned/i);
      await expect(db.query(`SELECT public.award_student_bonus_points($1::uuid, 20, 'Good job');`, [ids.student1Id])).rejects.toThrow(/not assigned/i);

      // Teacher1 cannot award bonus points to suspended student
      await setSessionUser(db, ids.adminUid);
      await db.query(`SELECT public.update_student_enrollment_status($1::uuid, 'suspended', 'active');`, [ids.student2Id]);
      await setSessionUser(db, ids.teacher1Uid);
      await expect(db.query(`SELECT public.award_student_bonus_points($1::uuid, 10, 'Test');`, [ids.student2Id])).rejects.toThrow(/active students/i);

      // Parent can view gamification for linked child WITHOUT login account (no peer leaderboard leaked)
      await setSessionUser(db, ids.parentUid);
      const pChild = await db.query<{
        res: { student_id: string; student_name: string; gamification: { total_points: number } } & Record<string, unknown>;
      }>(`SELECT public.get_parent_child_gamification($1::uuid) AS res;`, [ids.studentNoLoginId]);
      expect(pChild.rows[0].res.student_id).toBe(ids.studentNoLoginId);
      expect(pChild.rows[0].res.student_name).toBe('Nour Tariq');
      expect('group_leaderboard' in pChild.rows[0].res).toBe(false);

      // Parent denied for unlinked student
      await expect(db.query(`SELECT public.get_parent_child_gamification($1::uuid);`, [ids.studentOtherGroupId])).rejects.toThrow(/not linked/i);

      // Unlinking parent revokes access immediately
      await setSessionUser(db, ids.adminUid);
      await db.query(`SELECT public.unlink_parent_student($1::uuid, $2::uuid);`, [ids.parentUid, ids.studentNoLoginId]);
      await setSessionUser(db, ids.parentUid);
      await expect(db.query(`SELECT public.get_parent_child_gamification($1::uuid);`, [ids.studentNoLoginId])).rejects.toThrow(/not linked/i);
    } finally {
      await db.close();
    }
  });
});
