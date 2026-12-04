import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import path from 'path';

describe('Graduation Committee Edge Cases Hardening (PGlite)', () => {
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

  async function seedBase(db: PGlite) {
    const ids = {
      adminUid: 'a9000000-0000-4000-8000-000000000001',
      teacher1Uid: 'b9000000-0000-4000-8000-000000000001',
      teacher2Uid: 'b9000000-0000-4000-8000-000000000002',
      student1Uid: 'c9000000-0000-4000-8000-000000000001',
      student2Uid: 'c9000000-0000-4000-8000-000000000002',
      student3Uid: 'c9000000-0000-4000-8000-000000000003',
      parentUid: 'd9000000-0000-4000-8000-000000000001',
      teacher1Id: 'e9000000-0000-4000-8000-000000000001',
      teacher2Id: 'e9000000-0000-4000-8000-000000000002',
      room1Id: '19000000-0000-4000-8000-000000000001',
      room2Id: '19000000-0000-4000-8000-000000000002',
      groupAId: 'f9000000-0000-4000-8000-000000000001',
      groupBId: 'f9000000-0000-4000-8000-000000000002',
      groupArchivedId: 'f9000000-0000-4000-8000-000000000003',
      student1Id: '29000000-0000-4000-8000-000000000001',
      student2Id: '29000000-0000-4000-8000-000000000002',
      student3Id: '29000000-0000-4000-8000-000000000003',
    };

    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES
        ('${ids.adminUid}', 'admin.edge@edutrack.local'),
        ('${ids.teacher1Uid}', 't1.edge@edutrack.local'),
        ('${ids.teacher2Uid}', 't2.edge@edutrack.local'),
        ('${ids.student1Uid}', 's1.edge@edutrack.local'),
        ('${ids.student2Uid}', 's2.edge@edutrack.local'),
        ('${ids.student3Uid}', 's3.edge@edutrack.local'),
        ('${ids.parentUid}', 'p1.edge@edutrack.local');

      INSERT INTO public.profiles (id, email, full_name, role) VALUES
        ('${ids.adminUid}', 'admin.edge@edutrack.local', 'Committee Admin', 'admin'),
        ('${ids.teacher1Uid}', 't1.edge@edutrack.local', 'Mr. Rami Physics', 'teacher'),
        ('${ids.teacher2Uid}', 't2.edge@edutrack.local', 'Ms. Salma Physics', 'teacher'),
        ('${ids.student1Uid}', 's1.edge@edutrack.local', 'Ali Ahmed', 'student'),
        ('${ids.student2Uid}', 's2.edge@edutrack.local', 'Mona Adel', 'student'),
        ('${ids.student3Uid}', 's3.edge@edutrack.local', 'Kareem Suspended', 'student'),
        ('${ids.parentUid}', 'p1.edge@edutrack.local', 'Ahmed Guardian', 'parent');

      INSERT INTO public.teachers (id, full_name, subject, email) VALUES
        ('${ids.teacher1Id}', 'Mr. Rami Physics', 'Physics', 't1.edge@edutrack.local'),
        ('${ids.teacher2Id}', 'Ms. Salma Physics', 'Physics', 't2.edge@edutrack.local');

      INSERT INTO public.rooms (id, name, capacity, is_active) VALUES
        ('${ids.room1Id}', 'Hall A', 2, TRUE),
        ('${ids.room2Id}', 'Hall B', 10, TRUE);

      INSERT INTO public.groups (id, name, grade_level, subject, teacher_id, room_id, capacity, is_archived) VALUES
        ('${ids.groupAId}', 'Physics 10A', 'Grade 10', 'Physics', '${ids.teacher1Id}', '${ids.room1Id}', 2, FALSE),
        ('${ids.groupBId}', 'Physics 10B', 'Grade 10', 'Physics', '${ids.teacher2Id}', NULL, 2, FALSE),
        ('${ids.groupArchivedId}', 'Physics Archived', 'Grade 10', 'Physics', '${ids.teacher1Id}', NULL, 2, TRUE);

      INSERT INTO public.students (id, full_name, student_code, grade_level, group_id, qr_code_hash, status) VALUES
        ('${ids.student1Id}', 'Ali Ahmed', 'ET-E101', 'Grade 10', '${ids.groupAId}', 'QR-E101', 'active'),
        ('${ids.student2Id}', 'Mona Adel', 'ET-E102', 'Grade 10', '${ids.groupBId}', 'QR-E102', 'active'),
        ('${ids.student3Id}', 'Kareem Suspended', 'ET-E103', 'Grade 10', '${ids.groupAId}', 'QR-E103', 'suspended');
    `);

    await setSessionUser(db, ids.adminUid);
    await db.query(`SELECT public.link_teacher_account($1::uuid, $2::uuid);`, [ids.teacher1Id, ids.teacher1Uid]);
    await db.query(`SELECT public.link_teacher_account($1::uuid, $2::uuid);`, [ids.teacher2Id, ids.teacher2Uid]);
    await db.query(`SELECT public.link_student_account($1::uuid, $2::uuid);`, [ids.student1Id, ids.student1Uid]);
    await db.query(`SELECT public.link_student_account($1::uuid, $2::uuid);`, [ids.student2Id, ids.student2Uid]);
    await db.query(`SELECT public.link_student_account($1::uuid, $2::uuid);`, [ids.student3Id, ids.student3Uid]);
    await db.query(`SELECT public.link_parent_student($1::uuid, $2::uuid);`, [ids.parentUid, ids.student1Id]);
    await setSessionUser(db, null);

    return ids;
  }

  it('auto-detects Late (>10 min) and Present (<=10 min) in both Admin and Teacher QR scans', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedBase(db);

      // Compute Cairo-aligned weekday and window that safely tests >10 min late and <=10 min present
      // even right around midnight.
      const timeInfo = await db.query<{
        dow: number;
        now_time: string;
        late_start: string;
        late_end: string;
        ontime_start: string;
        ontime_end: string;
      }>(`
        WITH t AS (
          SELECT
            EXTRACT(DOW FROM (NOW() AT TIME ZONE 'Africa/Cairo')::DATE)::SMALLINT AS dow,
            (NOW() AT TIME ZONE 'Africa/Cairo')::TIME AS nt
        )
        SELECT
          dow,
          nt::TEXT AS now_time,
          CASE
            WHEN nt >= '00:25:00'::TIME AND nt <= '23:30:00'::TIME THEN (nt - INTERVAL '20 minutes')::TIME::TEXT
            ELSE NULL
          END AS late_start,
          CASE
            WHEN nt >= '00:25:00'::TIME AND nt <= '23:30:00'::TIME THEN (nt + INTERVAL '25 minutes')::TIME::TEXT
            ELSE NULL
          END AS late_end,
          CASE
            WHEN nt >= '00:05:00'::TIME AND nt <= '23:40:00'::TIME THEN (nt - INTERVAL '2 minutes')::TIME::TEXT
            ELSE NULL
          END AS ontime_start,
          CASE
            WHEN nt >= '00:05:00'::TIME AND nt <= '23:40:00'::TIME THEN (nt + INTERVAL '40 minutes')::TIME::TEXT
            ELSE NULL
          END AS ontime_end
        FROM t;
      `);

      const row = timeInfo.rows[0];
      if (!row.late_start || !row.late_end || !row.ontime_start || !row.ontime_end) {
        // Near midnight Cairo boundary fallback: skip only time-window assertion if 00:00-00:25 or 23:30-23:59
        return;
      }

      // Group A session started 20 min ago -> Late
      // Group B session started 2 min ago -> Present
      await db.exec(`
        RESET ROLE;
        INSERT INTO public.class_sessions (group_id, room_id, day_of_week, start_time, end_time) VALUES
          ('${ids.groupAId}', '${ids.room1Id}', ${row.dow}, '${row.late_start}'::TIME, '${row.late_end}'::TIME),
          ('${ids.groupBId}', '${ids.room2Id}', ${row.dow}, '${row.ontime_start}'::TIME, '${row.ontime_end}'::TIME);
      `);

      // Teacher 1 scans Student 1 via QR on Group A -> should be 'Late'
      await setSessionUser(db, ids.teacher1Uid);
      const teacherScanRes = await db.query<{ res: { success: boolean; attendance: { status: string } } }>(
        `SELECT public.record_teacher_qr_attendance('QR-E101', '${ids.groupAId}') AS res;`
      );
      expect(teacherScanRes.rows[0].res.success).toBe(true);
      expect(teacherScanRes.rows[0].res.attendance.status).toBe('Late');

      // Admin scans Student 2 via QR on Group B -> should be 'Present'
      await setSessionUser(db, ids.adminUid);
      const adminScanRes = await db.query<{ res: { success: boolean; attendance: { status: string } } }>(
        `SELECT public.record_qr_attendance('QR-E102', '${ids.groupBId}') AS res;`
      );
      expect(adminScanRes.rows[0].res.success).toBe(true);
      expect(adminScanRes.rows[0].res.attendance.status).toBe('Present');
    } finally {
      await db.close();
    }
  });

  it('blocks group grade drift, room/group capacity below multi-group enrollment, and archived group assignment', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedBase(db);

      // Enroll student2 (Grade 10) into Group A as second group -> Group A now has 2 active enrollments (capacity 2)
      await db.exec(`
        RESET ROLE;
        INSERT INTO public.student_group_enrollments (student_id, group_id)
        VALUES ('${ids.student2Id}', '${ids.groupAId}');
      `);

      // 1. Changing Group A grade_level while Grade 10 active student is enrolled via multi-group -> GRADE_LEVEL_MISMATCH
      await expect(
        db.exec(`UPDATE public.groups SET grade_level = 'Grade 11' WHERE id = '${ids.groupAId}';`)
      ).rejects.toThrow(/GRADE_LEVEL_MISMATCH/i);

      // 2. Lowering Group A capacity below 2 active enrollments -> GROUP_CAPACITY_BELOW_ENROLLED
      await expect(
        db.exec(`UPDATE public.groups SET capacity = 1 WHERE id = '${ids.groupAId}';`)
      ).rejects.toThrow(/GROUP_CAPACITY_BELOW_ENROLLED/i);

      // 3. Lowering Hall A room capacity below active Group A capacity (2) -> ROOM_CAPACITY_IN_USE
      await expect(
        db.exec(`UPDATE public.rooms SET capacity = 1 WHERE id = '${ids.room1Id}';`)
      ).rejects.toThrow(/ROOM_CAPACITY_IN_USE/i);

      // 4. Assigning student to archived group via admin_update_student -> GROUP_ARCHIVED
      await setSessionUser(db, ids.adminUid);
      await expect(
        db.query(
          `SELECT public.admin_update_student($1::uuid, $2::text, $3::text, $4::uuid);`,
          [ids.student1Id, 'Ali Ahmed', 'Grade 10', ids.groupArchivedId]
        )
      ).rejects.toThrow(/GROUP_ARCHIVED/i);
    } finally {
      await db.close();
    }
  });

  it('guards admin_delete_teacher when teacher has academic records and counts distinct multi-group students in admin_delete_group', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedBase(db);

      // Author an assignment under teacher1
      await db.exec(`
        RESET ROLE;
        INSERT INTO public.assignments (group_id, teacher_id, title, instructions, due_at)
        VALUES ('${ids.groupAId}', '${ids.teacher1Id}', 'Optics Sheet', 'Solve Q1-Q5', NOW() + INTERVAL '3 days');
      `);

      await setSessionUser(db, ids.adminUid);
      await expect(
        db.query(`SELECT public.admin_delete_teacher($1::uuid);`, [ids.teacher1Id])
      ).rejects.toThrow(/TEACHER_HAS_ACADEMIC_RECORDS/i);

      // Delete a group with secondary enrollment in student_group_enrollments -> detached_students >= 2
      await db.exec(`
        RESET ROLE;
        INSERT INTO public.student_group_enrollments (student_id, group_id)
        VALUES ('${ids.student1Id}', '${ids.groupBId}');
      `);
      await setSessionUser(db, ids.adminUid);
      const delGroup = await db.query<{ res: { deleted: boolean; detached_students: number } }>(
        `SELECT public.admin_delete_group($1::uuid) AS res;`,
        [ids.groupBId]
      );
      expect(delGroup.rows[0].res.deleted).toBe(true);
      expect(delGroup.rows[0].res.detached_students).toBeGreaterThanOrEqual(2);
    } finally {
      await db.close();
    }
  });

  it('rejects non-later extend_session end_time, validates exam window/past ends_at, and blocks suspended student group transfer', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedBase(db);

      await db.exec(`
        RESET ROLE;
        INSERT INTO public.class_sessions (id, group_id, room_id, day_of_week, start_time, end_time)
        VALUES ('39000000-0000-4000-8000-000000000001', '${ids.groupAId}', '${ids.room1Id}', 1, '16:00', '17:30');
      `);

      // 1. Admin extend session with earlier/same time -> EXTEND_TIME_MUST_BE_LATER
      await setSessionUser(db, ids.adminUid);
      await expect(
        db.query(
          `SELECT public.admin_extend_class_session_and_notify($1::uuid, $2::time, $3);`,
          ['39000000-0000-4000-8000-000000000001', '17:30', 'No change']
        )
      ).rejects.toThrow(/EXTEND_TIME_MUST_BE_LATER/i);

      const okExtend = await db.query<{ res: { new_end_time: string; notified_parents: number } }>(
        `SELECT public.admin_extend_class_session_and_notify($1::uuid, $2::time, $3) AS res;`,
        ['39000000-0000-4000-8000-000000000001', '17:45', 'Extra Q&A']
      );
      expect(okExtend.rows[0].res.new_end_time).toBe('17:45');
      expect(okExtend.rows[0].res.notified_parents).toBe(1);

      // 2. Teacher online exam in the past -> EXAM_END_IN_PAST
      await setSessionUser(db, ids.teacher1Uid);
      const qJson = JSON.stringify([
        {
          prompt: 'Q1?',
          question_type: 'true_false',
          options: ['True', 'False'],
          correct_option_index: 0,
          points: 5,
        },
      ]);
      await expect(
        db.query(
          `SELECT public.create_teacher_online_exam($1::uuid, $2, $3, $4, NOW() - INTERVAL '2 hours', NOW() - INTERVAL '1 hour', $5::jsonb);`,
          [ids.groupAId, 'Past Exam', null, 30, qJson]
        )
      ).rejects.toThrow(/EXAM_END_IN_PAST/i);

      // Teacher online exam with duration > window -> EXAM_DURATION_EXCEEDS_WINDOW
      await expect(
        db.query(
          `SELECT public.create_teacher_online_exam($1::uuid, $2, $3, $4, NOW() + INTERVAL '1 hour', NOW() + INTERVAL '1 hour 20 minutes', $5::jsonb);`,
          [ids.groupAId, 'Too Long Exam', null, 45, qJson]
        )
      ).rejects.toThrow(/EXAM_DURATION_EXCEEDS_WINDOW/i);

      await expect(db.query(
        "SELECT public.create_teacher_online_exam($1, 'Short window', NULL, 1, NOW() + INTERVAL '1 hour', NOW() + INTERVAL '1 hour 59 seconds', $2::jsonb)",
        [ids.groupAId, qJson]
      )).rejects.toThrow(/EXAM_DURATION_EXCEEDS_WINDOW/);
      await db.query(
        "SELECT public.create_teacher_online_exam($1, 'Exact window', NULL, 1, NOW() + INTERVAL '1 hour', NOW() + INTERVAL '61 minutes', $2::jsonb)",
        [ids.groupAId, qJson]
      );

      // 3. Suspended student group transfer approval -> STUDENT_NOT_ACTIVE
      await db.exec(`
        RESET ROLE;
        INSERT INTO public.student_group_requests (id, student_id, requested_by_user_id, request_type, from_group_id, to_group_id, reason, status)
        VALUES ('49000000-0000-4000-8000-000000000001', '${ids.student3Id}', '${ids.student3Uid}', 'permanent_transfer', '${ids.groupAId}', '${ids.groupBId}', 'Schedule overlap request', 'pending');
      `);
      await setSessionUser(db, ids.adminUid);
      await expect(
        db.query(
          `SELECT public.admin_review_group_request($1::uuid, $2, $3);`,
          ['49000000-0000-4000-8000-000000000001', 'approved', null]
        )
      ).rejects.toThrow(/STUDENT_NOT_ACTIVE/i);
    } finally {
      await db.close();
    }
  });
  it('classifies Cairo scans around midnight and at the exact ten-minute boundary', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedBase(db);
      await db.exec('RESET ROLE');
      await db.query(
        "INSERT INTO public.class_sessions(group_id, room_id, day_of_week, start_time, end_time) VALUES ($1,$2,0,'00:10','01:10'),($1,$2,0,'23:00','23:55')",
        [ids.groupAId, ids.room1Id]
      );
      for (const [scan, expected] of [['00:20','Present'], ['00:20:01','Late'], ['23:10','Present'], ['23:10:01','Late'], ['12:00','Present']]) {
        const r = await db.query<{ status: string }>("SELECT public.classify_qr_attendance($1, DATE '2026-12-06', $2::time) AS status", [ids.groupAId, scan]);
        expect(r.rows[0].status, scan).toBe(expected);
      }
    } finally {
      await db.close();
    }
  });

  it('closes teacher QR scanning outside session window (-30m..+15m), preserves admin override, and re-opens on admin session extension', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedBase(db);
      const timeInfo = await db.query<{
        dow: number;
        closed_start: string | null;
        closed_end: string | null;
        extended_end: string | null;
      }>(`
        WITH t AS (
          SELECT
            EXTRACT(DOW FROM (NOW() AT TIME ZONE 'Africa/Cairo')::DATE)::SMALLINT AS dow,
            (NOW() AT TIME ZONE 'Africa/Cairo')::TIME AS nt
        )
        SELECT
          dow,
          CASE
            WHEN nt >= '01:40:00'::TIME AND nt <= '23:25:00'::TIME THEN (nt - INTERVAL '90 minutes')::TIME::TEXT
            ELSE NULL
          END AS closed_start,
          CASE
            WHEN nt >= '01:40:00'::TIME AND nt <= '23:25:00'::TIME THEN (nt - INTERVAL '25 minutes')::TIME::TEXT
            ELSE NULL
          END AS closed_end,
          CASE
            WHEN nt >= '01:40:00'::TIME AND nt <= '23:25:00'::TIME THEN (nt + INTERVAL '20 minutes')::TIME::TEXT
            ELSE NULL
          END AS extended_end
        FROM t;
      `);

      const row = timeInfo.rows[0];
      if (!row.closed_start || !row.closed_end || !row.extended_end) {
        return;
      }

      const sessionId = '59000000-0000-4000-8000-000000000001';

      // 0. With NO scheduled session today on Group A, BOTH Teacher QR & Manual Roll Call lock (NO_ACTIVE_SESSION)
      await setSessionUser(db, ids.teacher1Uid);
      const noSessQr = await db.query<{ res: { success: boolean; code: string } }>(
        `SELECT public.record_teacher_qr_attendance('QR-E101', '${ids.groupAId}') AS res;`
      );
      expect(noSessQr.rows[0].res.success).toBe(false);
      expect(noSessQr.rows[0].res.code).toBe('NO_ACTIVE_SESSION');
      await expect(
        db.query(
          `SELECT public.save_teacher_student_attendance($1::uuid, $2::uuid, NULL, 'Present'::public.attendance_status);`,
          [ids.student1Id, ids.groupAId]
        )
      ).rejects.toThrow(/NO_ACTIVE_SESSION/);

      await db.exec(`
        RESET ROLE;
        INSERT INTO public.class_sessions (id, group_id, room_id, day_of_week, start_time, end_time)
        VALUES ('${sessionId}', '${ids.groupAId}', '${ids.room1Id}', ${row.dow}, '${row.closed_start}'::TIME, '${row.closed_end}'::TIME);
        INSERT INTO public.student_group_enrollments (student_id, group_id)
        VALUES ('${ids.student2Id}', '${ids.groupAId}');
      `);

      // 1. Teacher scan & manual mark after session closed (>15 min past end_time) -> SESSION_WINDOW_CLOSED
      await setSessionUser(db, ids.teacher1Uid);
      const closedScan = await db.query<{ res: { success: boolean; code: string } }>(
        `SELECT public.record_teacher_qr_attendance('QR-E101', '${ids.groupAId}') AS res;`
      );
      expect(closedScan.rows[0].res.success).toBe(false);
      expect(closedScan.rows[0].res.code).toBe('SESSION_WINDOW_CLOSED');
      await expect(
        db.query(
          `SELECT public.save_teacher_student_attendance($1::uuid, $2::uuid, NULL, 'Present'::public.attendance_status);`,
          [ids.student1Id, ids.groupAId]
        )
      ).rejects.toThrow(/SESSION_WINDOW_CLOSED/);

      // 2. Admin QR scan still works as explicit override outside session window
      await setSessionUser(db, ids.adminUid);
      const adminOverride = await db.query<{ res: { success: boolean; code: string } }>(
        `SELECT public.record_qr_attendance('QR-E101', '${ids.groupAId}') AS res;`
      );
      expect(adminOverride.rows[0].res.success).toBe(true);
      expect(adminOverride.rows[0].res.code).toBe('RECORDED');

      // 3. Admin extends the session -> BOTH teacher QR & manual roll call re-open automatically
      await db.query(
        `SELECT public.admin_extend_class_session_and_notify($1::uuid, $2::time, $3);`,
        [sessionId, row.extended_end.slice(0, 5), 'Extended Q&A']
      );

      await setSessionUser(db, ids.teacher1Uid);
      const reopenedScan = await db.query<{
        res: { success: boolean; code: string; attendance: { status: string } };
      }>(
        `SELECT public.record_teacher_qr_attendance('QR-E102', '${ids.groupAId}') AS res;`
      );
      expect(reopenedScan.rows[0].res.success).toBe(true);
      expect(reopenedScan.rows[0].res.code).toBe('RECORDED');
      expect(reopenedScan.rows[0].res.attendance.status).toBe('Late');

      const reopenedManual = await db.query<{ res: { status: string } }>(
        `SELECT public.save_teacher_student_attendance($1::uuid, $2::uuid, NULL, 'Excused'::public.attendance_status) AS res;`,
        [ids.student1Id, ids.groupAId]
      );
      expect(reopenedManual.rows[0].res.status).toBe('Excused');
    } finally {
      await db.close();
    }
  });

  it('enforces mandatory weekly schedule on group creation, blocks deleting last active session, and guards attendance when a group has zero sessions', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedBase(db);
      await setSessionUser(db, ids.adminUid);

      // 1. admin_create_group_with_sessions rejects empty sessions & invalid time bounds
      await expect(
        db.query(
          `SELECT public.admin_create_group_with_sessions($1, $2, $3, $4::uuid, $5, $6, $7::uuid, $8::jsonb);`,
          ['No Schedule Group', 'Grade 10', 'Physics', ids.room1Id, 'Hall A', 2, ids.teacher1Id, '[]']
        )
      ).rejects.toThrow(/GROUP_SCHEDULE_REQUIRED/);

      await expect(
        db.query(
          `SELECT public.admin_create_group_with_sessions($1, $2, $3, $4::uuid, $5, $6, $7::uuid, $8::jsonb);`,
          [
            'Bad Time Group',
            'Grade 10',
            'Physics',
            ids.room1Id,
            'Hall A',
            2,
            ids.teacher1Id,
            JSON.stringify([{ day_of_week: 1, start_time: '18:00', end_time: '16:00', room_id: ids.room1Id }]),
          ]
        )
      ).rejects.toThrow(/SESSION_TIME_INVALID/);

      // 2. Seed an occupied slot on Thursday 16:00-18:00 for groupBId in room2Id, then try creating a 2-session group colliding on session #2 -> atomic rollback
      await db.exec(`
        RESET ROLE;
        INSERT INTO public.class_sessions (group_id, room_id, day_of_week, start_time, end_time)
        VALUES ('${ids.groupBId}', '${ids.room2Id}', 4, '16:00', '18:00');
      `);

      await setSessionUser(db, ids.adminUid);
      await expect(
        db.query(
          `SELECT public.admin_create_group_with_sessions($1, $2, $3, $4::uuid, $5, $6, $7::uuid, $8::jsonb);`,
          [
            'Atomic Rollback Group',
            'Grade 10',
            'Physics',
            ids.room1Id,
            'Hall A',
            2,
            null,
            JSON.stringify([
              { day_of_week: 1, start_time: '16:00', end_time: '18:00', room_id: ids.room1Id },
              { day_of_week: 4, start_time: '16:30', end_time: '17:30', room_id: ids.room2Id },
            ]),
          ]
        )
      ).rejects.toThrow(/ROOM_CONFLICT/);

      const rollbackCheck = await db.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM public.groups WHERE name = 'Atomic Rollback Group';`
      );
      expect(rollbackCheck.rows[0].cnt).toBe(0);

      // 3. Create valid 2-session/week group (Mon 16:00-18:00 + Thu 19:00-21:00)
      const createdRes = await db.query<{
        res: {
          id: string;
          schedule: string;
          sessions: Array<{ id: string; day_of_week: number }>;
        };
      }>(
        `SELECT public.admin_create_group_with_sessions($1, $2, $3, $4::uuid, $5, $6, $7::uuid, $8::jsonb) AS res;`,
        [
          'Physics Twice Weekly',
          'Grade 10',
          'Physics',
          ids.room1Id,
          'Hall A',
          2,
          null,
          JSON.stringify([
            { day_of_week: 4, start_time: '19:00', end_time: '21:00', room_id: ids.room2Id },
            { day_of_week: 1, start_time: '16:00', end_time: '18:00', room_id: ids.room1Id },
          ]),
        ]
      );
      const createdGroup = createdRes.rows[0].res;
      expect(createdGroup.sessions).toHaveLength(2);
      expect(createdGroup.schedule).toContain('Mon 16:00-18:00');
      expect(createdGroup.schedule).toContain('Thu 19:00-21:00');

      // 4. Deleting 1 of 2 sessions succeeds; deleting the last remaining session of active group fails with CANNOT_DELETE_LAST_SESSION
      const delFirst = await db.query<{ res: { deleted: boolean } }>(
        `SELECT public.admin_delete_class_session($1::uuid) AS res;`,
        [createdGroup.sessions[1].id]
      );
      expect(delFirst.rows[0].res.deleted).toBe(true);

      await expect(
        db.query(`SELECT public.admin_delete_class_session($1::uuid);`, [createdGroup.sessions[0].id])
      ).rejects.toThrow(/CANNOT_DELETE_LAST_SESSION/);

      // 5. Legacy groupAId has 0 sessions -> Admin QR and Admin manual attendance are blocked with NO_GROUP_SCHEDULE
      const noSchedQr = await db.query<{ res: { success: boolean; code: string } }>(
        `SELECT public.record_qr_attendance('QR-E101', '${ids.groupAId}') AS res;`
      );
      expect(noSchedQr.rows[0].res.success).toBe(false);
      expect(noSchedQr.rows[0].res.code).toBe('NO_GROUP_SCHEDULE');

      await expect(
        db.exec(
          `INSERT INTO public.attendance (student_id, group_id, date, status, scan_method) VALUES ('${ids.student1Id}', '${ids.groupAId}', '2026-12-01', 'Present', 'manual');`
        )
      ).rejects.toThrow(/NO_GROUP_SCHEDULE/);

      // Once a weekly session is added on another day, Admin override succeeds even outside today's active window
      await db.exec(`
        RESET ROLE;
        DO $$
        DECLARE
          v_other_dow SMALLINT := (EXTRACT(DOW FROM (NOW() AT TIME ZONE 'Africa/Cairo')::DATE)::INT + 2) % 7;
        BEGIN
          INSERT INTO public.class_sessions (group_id, room_id, day_of_week, start_time, end_time)
          VALUES ('${ids.groupAId}', '${ids.room1Id}', v_other_dow, '16:00', '18:00');
        END $$;
      `);
      await setSessionUser(db, ids.adminUid);
      const overrideQr = await db.query<{ res: { success: boolean; code: string } }>(
        `SELECT public.record_qr_attendance('QR-E101', '${ids.groupAId}') AS res;`
      );
      expect(overrideQr.rows[0].res.success).toBe(true);
      expect(overrideQr.rows[0].res.code).toBe('RECORDED');
    } finally {
      await db.close();
    }
  });
});
