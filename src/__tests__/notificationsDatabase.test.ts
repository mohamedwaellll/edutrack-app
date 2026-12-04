import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import path from 'path';

describe('Batch 2 Database Execution: Notifications Center, Triggers, Exam Alerts & RLS (PGlite)', () => {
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
      adminUid: 'a0000000-0000-4000-8000-000000000021',
      teacher1Uid: 'b0000000-0000-4000-8000-000000000021',
      teacher2Uid: 'b0000000-0000-4000-8000-000000000022',
      student1Uid: 'c0000000-0000-4000-8000-000000000021',
      student2Uid: 'c0000000-0000-4000-8000-000000000022',
      parentUid: 'd0000000-0000-4000-8000-000000000021',
      otherParentUid: 'd0000000-0000-4000-8000-000000000022',
      teacher1Id: 'e0000000-0000-4000-8000-000000000021',
      teacher2Id: 'e0000000-0000-4000-8000-000000000022',
      group1Id: 'f0000000-0000-4000-8000-000000000021',
      group2Id: 'f0000000-0000-4000-8000-000000000022',
      student1Id: '10000000-0000-4000-8000-000000000021',
      student2Id: '10000000-0000-4000-8000-000000000022',
      studentNoLoginId: '10000000-0000-4000-8000-000000000023',
    };

    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES
        ('${ids.adminUid}', 'admin@edutrack.local'),
        ('${ids.teacher1Uid}', 't1@edutrack.local'),
        ('${ids.teacher2Uid}', 't2@edutrack.local'),
        ('${ids.student1Uid}', 's1@edutrack.local'),
        ('${ids.student2Uid}', 's2@edutrack.local'),
        ('${ids.parentUid}', 'p1@edutrack.local'),
        ('${ids.otherParentUid}', 'p2@edutrack.local');

      INSERT INTO public.profiles (id, email, full_name, role) VALUES
        ('${ids.adminUid}', 'admin@edutrack.local', 'Admin User', 'admin'),
        ('${ids.teacher1Uid}', 't1@edutrack.local', 'Mr. Rami', 'teacher'),
        ('${ids.teacher2Uid}', 't2@edutrack.local', 'Ms. Salma', 'teacher'),
        ('${ids.student1Uid}', 's1@edutrack.local', 'Youssef Tariq', 'student'),
        ('${ids.student2Uid}', 's2@edutrack.local', 'Nour Hassan', 'student'),
        ('${ids.parentUid}', 'p1@edutrack.local', 'Tariq Guardian', 'parent'),
        ('${ids.otherParentUid}', 'p2@edutrack.local', 'Other Guardian', 'parent');

      INSERT INTO public.teachers (id, full_name, subject, email) VALUES
        ('${ids.teacher1Id}', 'Mr. Rami', 'Physics', 't1@edutrack.local'),
        ('${ids.teacher2Id}', 'Ms. Salma', 'Math', 't2@edutrack.local');

      INSERT INTO public.groups (id, name, grade_level, teacher_id, capacity) VALUES
        ('${ids.group1Id}', 'Physics A', 'Grade 10', '${ids.teacher1Id}', 30),
        ('${ids.group2Id}', 'Math B', 'Grade 10', '${ids.teacher2Id}', 30);

      INSERT INTO public.students (id, full_name, student_code, grade_level, group_id, qr_code_hash, status) VALUES
        ('${ids.student1Id}', 'Youssef Tariq', 'ET-3001', 'Grade 10', '${ids.group1Id}', 'QR-3001', 'active'),
        ('${ids.student2Id}', 'Nour Hassan', 'ET-3002', 'Grade 10', '${ids.group2Id}', 'QR-3002', 'active'),
        ('${ids.studentNoLoginId}', 'Omar Tariq', 'ET-3003', 'Grade 10', '${ids.group1Id}', 'QR-3003', 'active');
    `);

    await setSessionUser(db, ids.adminUid);
    await db.query(`SELECT public.link_teacher_account($1::uuid, $2::uuid);`, [ids.teacher1Id, ids.teacher1Uid]);
    await db.query(`SELECT public.link_teacher_account($1::uuid, $2::uuid);`, [ids.teacher2Id, ids.teacher2Uid]);
    await db.query(`SELECT public.link_student_account($1::uuid, $2::uuid);`, [ids.student1Id, ids.student1Uid]);
    await db.query(`SELECT public.link_student_account($1::uuid, $2::uuid);`, [ids.student2Id, ids.student2Uid]);
    await db.query(`SELECT public.link_parent_student($1::uuid, $2::uuid);`, [ids.parentUid, ids.student1Id]);
    await db.query(`SELECT public.link_parent_student($1::uuid, $2::uuid);`, [ids.parentUid, ids.studentNoLoginId]);
    await db.exec(`RESET ROLE;`);

    return ids;
  }

  it('1. Publishes only notification_markers to realtime, fires automatic triggers for attendance/grades/assignments, syncs 48h due alerts cleanly, and isolates per-user reads/marks', async () => {
    const db = await createMigratedDb();
    try {
      const pubRes = await db.query<{ tablename: string }>(
        `SELECT tablename FROM pg_publication_tables WHERE pubname = 'supabase_realtime';`
      );
      const pubTables = pubRes.rows.map((r) => r.tablename);
      expect(pubTables).toContain('notification_markers');
      expect(pubTables).not.toContain('notifications');

      const ids = await seedFixture(db);

      // Seed an active today Cairo session for Group 1 so teacher attendance RPCs succeed
      await db.exec(`
        DO $$
        DECLARE
          v_dow SMALLINT := EXTRACT(DOW FROM (NOW() AT TIME ZONE 'Africa/Cairo')::DATE)::SMALLINT;
          v_now TIME := (NOW() AT TIME ZONE 'Africa/Cairo')::TIME;
          v_start TIME := GREATEST('00:02:00'::TIME, LEAST('23:45:00'::TIME, v_now - INTERVAL '2 minutes'));
          v_end TIME := LEAST('23:59:00'::TIME, v_start + INTERVAL '30 minutes');
          v_r1 UUID;
        BEGIN
          INSERT INTO public.rooms (name, capacity, is_active) VALUES ('Notif Room 1', 40, TRUE) RETURNING id INTO v_r1;
          INSERT INTO public.class_sessions (group_id, room_id, day_of_week, start_time, end_time)
          VALUES ('${ids.group1Id}', v_r1, v_dow, v_start, v_end);
        END $$;
      `);

      // Teacher 1 scans QR-3001 (Present) and marks Omar Absent manually
      await setSessionUser(db, ids.teacher1Uid);
      await db.query(`SELECT public.record_teacher_qr_attendance('QR-3001', $1::uuid);`, [ids.group1Id]);
      await db.query(
        `SELECT public.save_teacher_student_attendance($1::uuid, $2::uuid, NULL, 'Absent'::public.attendance_status);`,
        [ids.studentNoLoginId, ids.group1Id]
      );

      // Teacher 1 saves a grade for Youssef (18/20) and creates 2 assignments (one due in 12h, one due in 10 days)
      await db.query(
        `SELECT public.save_teacher_student_grade($1::uuid, $2::uuid, 'Midterm Quiz', 'quiz'::public.grade_category, 18, 20, (NOW() AT TIME ZONE 'Africa/Cairo')::DATE, 'Great job');`,
        [ids.group1Id, ids.student1Id]
      );
      const dueSoonRes = await db.query<{ res: { assignment: { id: string } } }>(
        `SELECT public.create_teacher_assignment($1::uuid, 'Homework 1', 'Solve page 14', NOW() + INTERVAL '12 hours') AS res;`,
        [ids.group1Id]
      );
      const dueSoonAssignmentId = dueSoonRes.rows[0].res.assignment.id;
      await db.query(
        `SELECT public.create_teacher_assignment($1::uuid, 'Homework 2', 'Read chapter 5', NOW() + INTERVAL '10 days') AS res;`,
        [ids.group1Id]
      );

      // Assigned Teacher 1 publishes exam alert -> succeeds; Student / Unassigned Teacher 2 -> rejected
      const examRes = await db.query<{ res: { notified_count: number } }>(
        `SELECT public.publish_exam_schedule_notification($1::uuid, 'Physics Final', NOW() + INTERVAL '5 days', 'Chapters 1-4') AS res;`,
        [ids.group1Id]
      );
      // Youssef (student + parent = 2) + Omar (no login, parent only = 1) => 3 notifications
      expect(examRes.rows[0].res.notified_count).toBe(3);

      await setSessionUser(db, ids.teacher2Uid);
      await expect(
        db.query(
          `SELECT public.publish_exam_schedule_notification($1::uuid, 'Hijack Exam', NOW() + INTERVAL '2 days', NULL);`,
          [ids.group1Id]
        )
      ).rejects.toThrow(/Access denied/i);

      await setSessionUser(db, ids.student1Uid);
      await expect(
        db.query(
          `SELECT public.publish_exam_schedule_notification($1::uuid, 'Fake Exam', NOW() + INTERVAL '2 days', NULL);`,
          [ids.group1Id]
        )
      ).rejects.toThrow(/Unauthorized/i);

      // Student 1 submits Homework 1 so it should NOT trigger due_soon for Youssef, while Omar hasn't submitted so parent still gets due_soon for Omar
      await db.query(
        `SELECT public.submit_student_assignment($1::uuid, 'Done!');`,
        [dueSoonAssignmentId]
      );

      // Verify Student 1 notifications: Present + Grade + Assignment x2 + Exam (no due_soon since submitted) = 5
      const s1Feed = await db.query<{
        res: { unread_count: number; notifications: { id: string; category: string; title_ar: string }[] };
      }>(`SELECT public.get_my_notifications(30) AS res;`);
      const s1Notifs = s1Feed.rows[0].res.notifications;
      expect(s1Feed.rows[0].res.unread_count).toBe(5);
      expect(s1Notifs.map((n) => n.category)).toContain('attendance_present');
      expect(s1Notifs.map((n) => n.category)).toContain('grade_posted');
      expect(s1Notifs.map((n) => n.category)).toContain('assignment_new');
      expect(s1Notifs.map((n) => n.category)).toContain('exam_scheduled');
      expect(s1Notifs.map((n) => n.category)).not.toContain('assignment_due_soon');
      expect(s1Notifs.every((n) => n.title_ar.length > 0)).toBe(true);

      // Parent 1 gets notifications for BOTH Youssef and Omar, including Absent and Omar's assignment_due_soon
      await setSessionUser(db, ids.parentUid);
      const p1Feed = await db.query<{
        res: { unread_count: number; notifications: { id: string; category: string }[] };
      }>(`SELECT public.get_my_notifications(30) AS res;`);
      const p1Categories = p1Feed.rows[0].res.notifications.map((n) => n.category);
      expect(p1Categories).toContain('attendance_present');
      expect(p1Categories).toContain('attendance_absent');
      expect(p1Categories).toContain('grade_posted');
      expect(p1Categories).toContain('assignment_new');
      expect(p1Categories).toContain('assignment_due_soon');
      expect(p1Categories).toContain('exam_scheduled');

      // Calling get_my_notifications again must NOT duplicate assignment_due_soon
      const countBefore = p1Feed.rows[0].res.notifications.length;
      const p1FeedRepeat = await db.query<{
        res: { notifications: { id: string }[] };
      }>(`SELECT public.get_my_notifications(30) AS res;`);
      expect(p1FeedRepeat.rows[0].res.notifications.length).toBe(countBefore);

      // Other Parent 2 sees 0 notifications and cannot mark Parent 1's notification as read
      await setSessionUser(db, ids.otherParentUid);
      const p2Feed = await db.query<{ res: { unread_count: number; notifications: unknown[] } }>(
        `SELECT public.get_my_notifications(30) AS res;`
      );
      expect(p2Feed.rows[0].res.unread_count).toBe(0);
      expect(p2Feed.rows[0].res.notifications).toEqual([]);
      await expect(
        db.query(`SELECT public.mark_notification_read($1::uuid);`, [p1Feed.rows[0].res.notifications[0].id])
      ).rejects.toThrow(/not found/i);

      // Parent 1 marks one read then marks all read
      await setSessionUser(db, ids.parentUid);
      const oneId = p1Feed.rows[0].res.notifications[0].id;
      const markOne = await db.query<{ res: { unread_count: number; is_read: boolean } }>(
        `SELECT public.mark_notification_read($1::uuid) AS res;`,
        [oneId]
      );
      expect(markOne.rows[0].res.is_read).toBe(true);
      expect(markOne.rows[0].res.unread_count).toBe(countBefore - 1);

      const markAll = await db.query<{ res: { unread_count: number; updated_count: number } }>(
        `SELECT public.mark_all_notifications_read() AS res;`
      );
      expect(markAll.rows[0].res.unread_count).toBe(0);
      expect(markAll.rows[0].res.updated_count).toBe(countBefore - 1);

      // Direct table queries on public.notifications are revoked; notification_markers shows ONLY own row
      await expect(db.query(`SELECT * FROM public.notifications;`)).rejects.toThrow(/permission denied/i);
      const markerRows = await db.query<{ user_id: string }>(`SELECT user_id FROM public.notification_markers;`);
      expect(markerRows.rows.map((r) => r.user_id)).toEqual([ids.parentUid]);
    } finally {
      await db.close();
    }
  });
});
