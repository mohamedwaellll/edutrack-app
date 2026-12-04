import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import path from 'path';

describe('Batch 1 Database Execution: Rooms, Weekly Schedules, Teacher Attendance/QR & Account Management (PGlite)', () => {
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
      adminUid: 'a0000000-0000-4000-8000-000000000011',
      teacher1Uid: 'b0000000-0000-4000-8000-000000000011',
      teacher2Uid: 'b0000000-0000-4000-8000-000000000012',
      student1Uid: 'c0000000-0000-4000-8000-000000000011',
      student2Uid: 'c0000000-0000-4000-8000-000000000012',
      parentUid: 'd0000000-0000-4000-8000-000000000011',
      otherParentUid: 'd0000000-0000-4000-8000-000000000012',
      teacher1Id: 'e0000000-0000-4000-8000-000000000011',
      teacher2Id: 'e0000000-0000-4000-8000-000000000012',
      group1Id: 'f0000000-0000-4000-8000-000000000011',
      group2Id: 'f0000000-0000-4000-8000-000000000012',
      group3Id: 'f0000000-0000-4000-8000-000000000013',
      student1Id: '10000000-0000-4000-8000-000000000011',
      student2Id: '10000000-0000-4000-8000-000000000012',
      studentNoLoginId: '10000000-0000-4000-8000-000000000013',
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
        ('${ids.group2Id}', 'Math B', 'Grade 10', '${ids.teacher2Id}', 30),
        ('${ids.group3Id}', 'Physics C', 'Grade 10', '${ids.teacher1Id}', 25);

      INSERT INTO public.students (id, full_name, student_code, grade_level, group_id, qr_code_hash, status) VALUES
        ('${ids.student1Id}', 'Youssef Tariq', 'ET-2001', 'Grade 10', '${ids.group1Id}', 'QR-2001', 'active'),
        ('${ids.student2Id}', 'Nour Hassan', 'ET-2002', 'Grade 10', '${ids.group2Id}', 'QR-2002', 'active'),
        ('${ids.studentNoLoginId}', 'Omar Tariq', 'ET-2003', 'Grade 10', '${ids.group3Id}', 'QR-2003', 'active');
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

  it('1. Enforces rooms CRUD, ROOM_CONFLICT, GROUP_CONFLICT, TEACHER_CONFLICT, and teacher reassignment conflict + scoped schedules', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);

      // Non-admin cannot create rooms
      await setSessionUser(db, ids.teacher1Uid);
      await expect(
        db.query(`SELECT public.admin_upsert_room(NULL, 'Hall 1', 40, 'Floor 1', true);`)
      ).rejects.toThrow(/Unauthorized/i);

      // Admin creates Room 1, Room 2, and Inactive Room 3
      await setSessionUser(db, ids.adminUid);
      const r1 = await db.query<{ r: { id: string; name: string } }>(
        `SELECT public.admin_upsert_room(NULL, 'Hall A', 40, 'Floor 1', true) AS r;`
      );
      const r2 = await db.query<{ r: { id: string; name: string } }>(
        `SELECT public.admin_upsert_room(NULL, 'Hall B', 30, 'Floor 2', true) AS r;`
      );
      const r3 = await db.query<{ r: { id: string; name: string } }>(
        `SELECT public.admin_upsert_room(NULL, 'Hall Old', 20, 'Floor 3', false) AS r;`
      );
      const room1Id = r1.rows[0].r.id;
      const room2Id = r2.rows[0].r.id;
      const room3Id = r3.rows[0].r.id;

      // Reject inactive room
      await expect(
        db.query(
          `SELECT public.admin_upsert_class_session(NULL, $1::uuid, $2::uuid, 0::smallint, '16:00'::time, '18:00'::time, NULL);`,
          [ids.group1Id, room3Id]
        )
      ).rejects.toThrow(/INACTIVE_ROOM/);

      // Schedule Group 1 (Teacher 1) in Hall A Sun 16:00-18:00
      await db.query(
        `SELECT public.admin_upsert_class_session(NULL, $1::uuid, $2::uuid, 0::smallint, '16:00'::time, '18:00'::time, 'Bring calculator');`,
        [ids.group1Id, room1Id]
      );

      // ROOM_CONFLICT: Group 2 (Teacher 2) in same Hall A Sun 17:00-19:00
      await expect(
        db.query(
          `SELECT public.admin_upsert_class_session(NULL, $1::uuid, $2::uuid, 0::smallint, '17:00'::time, '19:00'::time, NULL);`,
          [ids.group2Id, room1Id]
        )
      ).rejects.toThrow(/ROOM_CONFLICT/);

      // GROUP_CONFLICT: Group 1 in Hall B Sun 17:00-19:00
      await expect(
        db.query(
          `SELECT public.admin_upsert_class_session(NULL, $1::uuid, $2::uuid, 0::smallint, '17:00'::time, '19:00'::time, NULL);`,
          [ids.group1Id, room2Id]
        )
      ).rejects.toThrow(/GROUP_CONFLICT/);

      // TEACHER_CONFLICT: Group 3 (also assigned to Teacher 1) in Hall B Sun 17:00-19:00
      await expect(
        db.query(
          `SELECT public.admin_upsert_class_session(NULL, $1::uuid, $2::uuid, 0::smallint, '17:00'::time, '19:00'::time, NULL);`,
          [ids.group3Id, room2Id]
        )
      ).rejects.toThrow(/TEACHER_CONFLICT/);

      // Non-overlapping session in Hall B (Teacher 2 Sun 17:00-19:00) succeeds
      await db.query(
        `SELECT public.admin_upsert_class_session(NULL, $1::uuid, $2::uuid, 0::smallint, '17:00'::time, '19:00'::time, NULL);`,
        [ids.group2Id, room2Id]
      );

      // Group 3 (Teacher 1) on Monday 16:00-18:00 in Hall B succeeds
      await db.query(
        `SELECT public.admin_upsert_class_session(NULL, $1::uuid, $2::uuid, 1::smallint, '16:00'::time, '18:00'::time, NULL);`,
        [ids.group3Id, room2Id]
      );

      // Trigger check: reassigning Group 2 (Sun 17-19) to Teacher 1 (who already has Group 1 Sun 16-18) must raise TEACHER_CONFLICT
      await expect(
        db.query(`UPDATE public.groups SET teacher_id = $1::uuid WHERE id = $2::uuid;`, [
          ids.teacher1Id,
          ids.group2Id,
        ])
      ).rejects.toThrow(/TEACHER_CONFLICT/);

      // Teacher 1 sees only Physics A and Physics C
      await setSessionUser(db, ids.teacher1Uid);
      const tSched = await db.query<{ rows: { group_id: string }[] }>(
        `SELECT public.get_teacher_weekly_schedule() AS rows;`
      );
      expect(tSched.rows[0].rows.map((s) => s.group_id).sort()).toEqual(
        [ids.group1Id, ids.group3Id].sort()
      );

      // Student 1 sees only Group 1
      await setSessionUser(db, ids.student1Uid);
      const sSched = await db.query<{ rows: { group_id: string }[] }>(
        `SELECT public.get_student_weekly_schedule() AS rows;`
      );
      expect(sSched.rows[0].rows.map((s) => s.group_id)).toEqual([ids.group1Id]);

      // Linked parent sees Group 3 for Omar (even though Omar has NO auth login account)
      await setSessionUser(db, ids.parentUid);
      const pSched = await db.query<{ rows: { group_id: string }[] }>(
        `SELECT public.get_parent_child_weekly_schedule($1::uuid) AS rows;`,
        [ids.studentNoLoginId]
      );
      expect(pSched.rows[0].rows.map((s) => s.group_id)).toEqual([ids.group3Id]);

      // Unlinked parent is denied
      await setSessionUser(db, ids.otherParentUid);
      await expect(
        db.query(`SELECT public.get_parent_child_weekly_schedule($1::uuid);`, [ids.student1Id])
      ).rejects.toThrow(/Access denied/i);

      // Deleting room in use fails cleanly
      await setSessionUser(db, ids.adminUid);
      await expect(
        db.query(`SELECT public.admin_delete_room($1::uuid);`, [room1Id])
      ).rejects.toThrow(/ROOM_IN_USE/);
    } finally {
      await db.close();
    }
  });

  it('2. Enforces teacher-scoped manual & QR attendance (allows assigned group, denies other group & inactive student, preserves check-in time)', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);

      // Seed active today Cairo sessions for Group 1 and Group 3 (non-overlapping on Teacher 1)
      await db.exec(`
        DO $$
        DECLARE
          v_dow SMALLINT := EXTRACT(DOW FROM (NOW() AT TIME ZONE 'Africa/Cairo')::DATE)::SMALLINT;
          v_now TIME := (NOW() AT TIME ZONE 'Africa/Cairo')::TIME;
          v_start1 TIME := GREATEST('00:02:00'::TIME, LEAST('23:32:00'::TIME, v_now - INTERVAL '2 minutes'));
          v_end1 TIME := v_start1 + INTERVAL '8 minutes';
          v_start3 TIME := v_end1 + INTERVAL '4 minutes';
          v_end3 TIME := LEAST('23:59:00'::TIME, v_start3 + INTERVAL '8 minutes');
          v_r1 UUID;
          v_r3 UUID;
        BEGIN
          INSERT INTO public.rooms (name, capacity, is_active) VALUES ('TA Room 1', 40, TRUE) RETURNING id INTO v_r1;
          INSERT INTO public.rooms (name, capacity, is_active) VALUES ('TA Room 3', 40, TRUE) RETURNING id INTO v_r3;
          INSERT INTO public.class_sessions (group_id, room_id, day_of_week, start_time, end_time) VALUES
            ('${ids.group1Id}', v_r1, v_dow, v_start1, v_end1),
            ('${ids.group3Id}', v_r3, v_dow, v_start3, v_end3);
        END $$;
      `);

      // Teacher 1 cannot read or scan Group 2 (Math B assigned to Teacher 2)
      await setSessionUser(db, ids.teacher1Uid);
      await expect(
        db.query(`SELECT public.get_teacher_group_attendance($1::uuid, NULL);`, [ids.group2Id])
      ).rejects.toThrow(/Access denied/i);

      await expect(
        db.query(`SELECT public.record_teacher_qr_attendance('QR-2002', $1::uuid);`, [ids.group2Id])
      ).rejects.toThrow(/Access denied/i);

      // Teacher 1 scanning Nour (QR-2002, Group 2) while Teacher 1's Group 1 is selected returns GROUP_MISMATCH
      const mismatchRes = await db.query<{ res: { success: boolean; code: string } }>(
        `SELECT public.record_teacher_qr_attendance('QR-2002', $1::uuid) AS res;`,
        [ids.group1Id]
      );
      expect(mismatchRes.rows[0].res.success).toBe(false);
      expect(mismatchRes.rows[0].res.code).toBe('GROUP_MISMATCH');

      // Teacher 1 scans Youssef (QR-2001) into Group 1 -> RECORDED, second scan -> ALREADY_RECORDED
      const qr1 = await db.query<{ res: { success: boolean; code: string; attendance: { status: string } } }>(
        `SELECT public.record_teacher_qr_attendance('QR-2001', $1::uuid) AS res;`,
        [ids.group1Id]
      );
      expect(qr1.rows[0].res.success).toBe(true);
      expect(qr1.rows[0].res.code).toBe('RECORDED');
      expect(qr1.rows[0].res.attendance.status).toBe('Present');

      const qrDup = await db.query<{ res: { success: boolean; code: string } }>(
        `SELECT public.record_teacher_qr_attendance('QR-2001', $1::uuid) AS res;`,
        [ids.group1Id]
      );
      expect(qrDup.rows[0].res.success).toBe(true);
      expect(qrDup.rows[0].res.code).toBe('ALREADY_RECORDED');

      // Teacher 1 marks Omar (Group 3) Absent then Present manually on Cairo today
      const m1 = await db.query<{ res: { status: string; check_in_time: string | null } }>(
        `SELECT public.save_teacher_student_attendance($1::uuid, $2::uuid, NULL, 'Absent'::public.attendance_status) AS res;`,
        [ids.studentNoLoginId, ids.group3Id]
      );
      expect(m1.rows[0].res.status).toBe('Absent');
      expect(m1.rows[0].res.check_in_time).toBeNull();

      const m2 = await db.query<{ res: { status: string; check_in_time: string | null } }>(
        `SELECT public.save_teacher_student_attendance($1::uuid, $2::uuid, NULL, 'Present'::public.attendance_status) AS res;`,
        [ids.studentNoLoginId, ids.group3Id]
      );
      expect(m2.rows[0].res.status).toBe('Present');
      expect(m2.rows[0].res.check_in_time).not.toBeNull();

      // Suspend Omar via admin -> Teacher 1 QR scan returns INACTIVE_STUDENT
      await setSessionUser(db, ids.adminUid);
      await db.query(
        `SELECT public.update_student_enrollment_status($1::uuid, 'suspended', 'active');`,
        [ids.studentNoLoginId]
      );
      await setSessionUser(db, ids.teacher1Uid);
      const suspendedQr = await db.query<{ res: { success: boolean; code: string } }>(
        `SELECT public.record_teacher_qr_attendance('QR-2003', $1::uuid) AS res;`,
        [ids.group3Id]
      );
      expect(suspendedQr.rows[0].res.success).toBe(false);
      expect(suspendedQr.rows[0].res.code).toBe('INACTIVE_STUDENT');

      // Admin's existing record_qr_attendance cannot be called by teacher
      await expect(
        db.query(`SELECT public.record_qr_attendance('QR-2001', $1::uuid);`, [ids.group1Id])
      ).rejects.toThrow(/Unauthorized/i);
    } finally {
      await db.close();
    }
  });

  it('3. Executes admin_update_student, admin_delete_student, admin_update_teacher, admin_delete_teacher, admin_list_parent_accounts, and admin_update_user_profile securely', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);

      // Non-admin rejected
      await setSessionUser(db, ids.student1Uid);
      await expect(
        db.query(`SELECT public.admin_update_user_profile($1::uuid, 'Hacker Name', NULL);`, [ids.parentUid])
      ).rejects.toThrow(/Unauthorized/i);

      await setSessionUser(db, ids.adminUid);

      // Move student1 from Group 1 to Group 2 and update parent contact info
      const updSt = await db.query<{ r: { full_name: string; group_id: string } }>(
        `SELECT public.admin_update_student($1::uuid, 'Youssef Edited', 'Grade 10', $2::uuid, 'Tariq Edited', '01099999999') AS r;`,
        [ids.student1Id, ids.group2Id]
      );
      expect(updSt.rows[0].r.full_name).toBe('Youssef Edited');
      expect(updSt.rows[0].r.group_id).toBe(ids.group2Id);

      // Verify group enrolled_counts updated cleanly (Group 1 = 0, Group 2 = 2)
      const gCounts = await db.query<{ id: string; enrolled_count: number }>(
        `SELECT id, enrolled_count FROM public.groups WHERE id IN ($1::uuid, $2::uuid) ORDER BY name;`,
        [ids.group1Id, ids.group2Id]
      );
      const countMap = Object.fromEntries(gCounts.rows.map((r) => [r.id, r.enrolled_count]));
      expect(countMap[ids.group1Id]).toBe(0);
      expect(countMap[ids.group2Id]).toBe(2);

      // Admin lists parent accounts with linked children
      const parentsRes = await db.query<{
        rows: { id: string; role: string; children: { student_id: string }[] }[];
      }>(`SELECT public.admin_list_parent_accounts() AS rows;`);
      const p1 = parentsRes.rows[0].rows.find((p) => p.id === ids.parentUid);
      expect(p1).toBeDefined();
      expect(p1?.role).toBe('parent');
      expect(p1?.children.map((c) => c.student_id).sort()).toEqual(
        [ids.student1Id, ids.studentNoLoginId].sort()
      );

      // Admin updates parent profile name/phone without altering role
      const updProf = await db.query<{ r: { full_name: string; role: string; phone: string | null } }>(
        `SELECT public.admin_update_user_profile($1::uuid, 'Tariq Updated', '01234567890') AS r;`,
        [ids.parentUid]
      );
      expect(updProf.rows[0].r.full_name).toBe('Tariq Updated');
      expect(updProf.rows[0].r.role).toBe('parent');
      expect(updProf.rows[0].r.phone).toBe('01234567890');

      // Admin updates and deletes teacher2 -> group2 becomes teacher_id NULL
      const updTch = await db.query<{ r: { full_name: string; subject: string } }>(
        `SELECT public.admin_update_teacher($1::uuid, 'Ms. Salma Updated', 'Advanced Math', 'salma.new@edutrack.local', '01111111111', 'Hall B') AS r;`,
        [ids.teacher2Id]
      );
      expect(updTch.rows[0].r.full_name).toBe('Ms. Salma Updated');
      expect(updTch.rows[0].r.subject).toBe('Advanced Math');

      await db.query(`SELECT public.admin_delete_teacher($1::uuid);`, [ids.teacher2Id]);
      const g2After = await db.query<{ teacher_id: string | null }>(
        `SELECT teacher_id FROM public.groups WHERE id = $1::uuid;`,
        [ids.group2Id]
      );
      expect(g2After.rows[0].teacher_id).toBeNull();

      // Admin deletes student2 -> group2 enrolled_count drops to 1
      await db.query(`SELECT public.admin_delete_student($1::uuid);`, [ids.student2Id]);
      const g2CountAfter = await db.query<{ enrolled_count: number }>(
        `SELECT enrolled_count FROM public.groups WHERE id = $1::uuid;`,
        [ids.group2Id]
      );
      expect(g2CountAfter.rows[0].enrolled_count).toBe(1);
    } finally {
      await db.close();
    }
  });
});
