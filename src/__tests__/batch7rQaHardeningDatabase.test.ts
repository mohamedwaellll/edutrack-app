import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import path from 'path';

describe('Batch 7R Database Execution: QA Hardening Closure for All 5 Field Findings (PGlite)', () => {
  const rootDir = path.resolve(__dirname, '../../');
  const migrationFiles = fs
    .readdirSync(path.join(rootDir, 'supabase/migrations'))
    .filter((f) => f.endsWith('.sql'))
    .sort();

  async function createMigratedDb(files: string[] = migrationFiles): Promise<PGlite> {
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
    for (const file of files) {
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

  async function seedCenterFixture(db: PGlite) {
    const ids = {
      adminUid: 'a7e00000-0000-4000-8000-000000000001',
      physTeacherUid: 'b7e00000-0000-4000-8000-000000000001',
      mathTeacherUid: 'b7e00000-0000-4000-8000-000000000002',
      studentUid: 'c7e00000-0000-4000-8000-000000000001',
      parentUid: 'd7e00000-0000-4000-8000-000000000001',
      physTeacherId: 'e7e00000-0000-4000-8000-000000000001',
      mathTeacherId: 'e7e00000-0000-4000-8000-000000000002',
      physGroupId: 'f7e00000-0000-4000-8000-000000000001',
      mathGroupId: 'f7e00000-0000-4000-8000-000000000002',
      physAltGroupId: 'f7e00000-0000-4000-8000-000000000003',
      studentId: '17e00000-0000-4000-8000-000000000001',
    };

    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES
        ('${ids.adminUid}', 'admin7r@edutrack.local'),
        ('${ids.physTeacherUid}', 'phys7r@edutrack.local'),
        ('${ids.mathTeacherUid}', 'math7r@edutrack.local'),
        ('${ids.studentUid}', 'stu7r@edutrack.local'),
        ('${ids.parentUid}', 'par7r@edutrack.local');

      INSERT INTO public.profiles (id, email, full_name, role) VALUES
        ('${ids.adminUid}', 'admin7r@edutrack.local', 'Admin 7R', 'admin'),
        ('${ids.physTeacherUid}', 'phys7r@edutrack.local', 'Mr. Rami Physics', 'teacher'),
        ('${ids.mathTeacherUid}', 'math7r@edutrack.local', 'Ms. Nora Math', 'teacher'),
        ('${ids.studentUid}', 'stu7r@edutrack.local', 'Youssef 7R', 'student'),
        ('${ids.parentUid}', 'par7r@edutrack.local', 'Parent 7R', 'parent');

      INSERT INTO public.teachers (id, full_name, subject, email) VALUES
        ('${ids.physTeacherId}', 'Mr. Rami Physics', 'Physics', 'phys7r@edutrack.local'),
        ('${ids.mathTeacherId}', 'Ms. Nora Math', 'Mathematics', 'math7r@edutrack.local');

      INSERT INTO public.groups (id, name, grade_level, subject, teacher_id, capacity) VALUES
        ('${ids.physGroupId}', 'Physics 7R', 'Grade 10', 'Physics', '${ids.physTeacherId}', 30),
        ('${ids.mathGroupId}', 'Math 7R', 'Grade 10', 'Mathematics', '${ids.mathTeacherId}', 30),
        ('${ids.physAltGroupId}', 'Physics 7R Alt', 'Grade 10', 'Physics', '${ids.mathTeacherId}', 30);

      INSERT INTO public.students (id, full_name, student_code, grade_level, group_id, qr_code_hash, status) VALUES
        ('${ids.studentId}', 'Youssef 7R', 'ET-7R-1', 'Grade 10', '${ids.physGroupId}', 'QR-7R-1', 'active');
    `);

    await setSessionUser(db, ids.adminUid);
    await db.query(`SELECT public.link_teacher_account($1::uuid, $2::uuid);`, [ids.physTeacherId, ids.physTeacherUid]);
    await db.query(`SELECT public.link_teacher_account($1::uuid, $2::uuid);`, [ids.mathTeacherId, ids.mathTeacherUid]);
    await db.query(`SELECT public.link_student_account($1::uuid, $2::uuid);`, [ids.studentId, ids.studentUid]);
    await db.query(`SELECT public.link_parent_student($1::uuid, $2::uuid);`, [ids.parentUid, ids.studentId]);
    await db.exec(`RESET ROLE;`);

    return ids;
  }

  async function seedActiveSessionsFor7R(
    db: PGlite,
    groupIds: string[]
  ) {
    await db.exec(`
      RESET ROLE;
      DO $$
      DECLARE
        v_dow SMALLINT := EXTRACT(DOW FROM (NOW() AT TIME ZONE 'Africa/Cairo')::DATE)::SMALLINT;
        v_now TIME := (NOW() AT TIME ZONE 'Africa/Cairo')::TIME;
        v_start TIME := GREATEST('00:02:00'::TIME, LEAST('23:45:00'::TIME, v_now - INTERVAL '2 minutes'));
        v_end TIME := LEAST('23:59:00'::TIME, v_start + INTERVAL '30 minutes');
        v_gid UUID;
        v_idx INT := 0;
        v_rid UUID;
      BEGIN
        FOREACH v_gid IN ARRAY ARRAY[${groupIds.map((g) => `'${g}'::uuid`).join(', ')}] LOOP
          v_idx := v_idx + 1;
          INSERT INTO public.rooms (name, capacity, is_active)
          VALUES ('Room 7R-' || v_idx || '-' || substring(v_gid::text from 1 for 4), 40, TRUE)
          RETURNING id INTO v_rid;
          INSERT INTO public.class_sessions (group_id, room_id, day_of_week, start_time, end_time)
          VALUES (v_gid, v_rid, v_dow, v_start, v_end);
        END LOOP;
      END $$;
    `);
  }

  it('1. Rejects stale exam draft version via STALE_DRAFT_VERSION without overwriting newer server answer', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedCenterFixture(db);
      await setSessionUser(db, ids.physTeacherUid);

      const now = Date.now();
      const examRes = await db.query<{ res: { id: string } }>(
        `SELECT public.create_teacher_online_exam($1::uuid, $2, $3, $4, $5::timestamptz, $6::timestamptz, $7::jsonb) AS res;`,
        [
          ids.physGroupId,
          'Concurrency Exam',
          'Draft lock verification',
          30,
          new Date(now - 5 * 60_000).toISOString(),
          new Date(now + 60 * 60_000).toISOString(),
          JSON.stringify([
            {
              question_type: 'mcq',
              prompt: 'Pick option index',
              options: ['Alpha', 'Beta', 'Gamma'],
              correct_option_index: 2,
              points: 10,
            },
          ]),
        ]
      );

      await setSessionUser(db, ids.studentUid);
      const startRes = await db.query<{
        res: { attempt_id: string; draft_version: number; questions: Array<{ id: string }> };
      }>(`SELECT public.start_student_exam_attempt($1::uuid) AS res;`, [examRes.rows[0].res.id]);
      const attemptId = startRes.rows[0].res.attempt_id;
      const qId = startRes.rows[0].res.questions[0].id;
      expect(startRes.rows[0].res.draft_version).toBe(0);

      // Newer save advances draft_version to 1 with answer = 2
      const saveNewer = await db.query<{
        res: { saved: boolean; conflict: boolean; draft_version: number; answers: Record<string, number> };
      }>(`SELECT public.save_student_exam_draft($1::uuid, $2::jsonb, $3::integer) AS res;`, [
        attemptId,
        JSON.stringify({ [qId]: 2 }),
        0,
      ]);
      expect(saveNewer.rows[0].res.saved).toBe(true);
      expect(saveNewer.rows[0].res.conflict).toBe(false);
      expect(saveNewer.rows[0].res.draft_version).toBe(1);
      expect(saveNewer.rows[0].res.answers).toEqual({ [qId]: 2 });

      // Stale delayed save arrives with expected_draft_version = 0 trying to write old answer = 0
      const saveStale = await db.query<{
        res: {
          saved: boolean;
          conflict: boolean;
          reason: string;
          draft_version: number;
          answers: Record<string, number>;
        };
      }>(`SELECT public.save_student_exam_draft($1::uuid, $2::jsonb, $3::integer) AS res;`, [
        attemptId,
        JSON.stringify({ [qId]: 0 }),
        0,
      ]);
      expect(saveStale.rows[0].res.saved).toBe(false);
      expect(saveStale.rows[0].res.conflict).toBe(true);
      expect(saveStale.rows[0].res.reason).toBe('STALE_DRAFT_VERSION');
      expect(saveStale.rows[0].res.draft_version).toBe(1);
      expect(saveStale.rows[0].res.answers).toEqual({ [qId]: 2 });

      // Re-opening attempt still returns newer answer = 2
      const reopenRes = await db.query<{
        res: { draft_version: number; answers: Record<string, number> };
      }>(`SELECT public.start_student_exam_attempt($1::uuid) AS res;`, [examRes.rows[0].res.id]);
      expect(reopenRes.rows[0].res.draft_version).toBe(1);
      expect(reopenRes.rows[0].res.answers).toEqual({ [qId]: 2 });
    } finally {
      await db.close();
    }
  });

  it('2. Authorizes approved temporary makeup student attendance in target group ONLY on approved session_date while keeping original group', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedCenterFixture(db);
      await seedActiveSessionsFor7R(db, [ids.physAltGroupId]);
      const datesRes = await db.query<{ today: string; tomorrow: string }>(`
        SELECT
          (NOW() AT TIME ZONE 'Africa/Cairo')::DATE::TEXT AS today,
          ((NOW() AT TIME ZONE 'Africa/Cairo')::DATE + 1)::TEXT AS tomorrow;
      `);
      const { today, tomorrow } = datesRes.rows[0];

      // Student submits temporary makeup request for Physics 7R Alt on today
      await setSessionUser(db, ids.studentUid);
      const reqRes = await db.query<{ res: { id: string; status: string } }>(
        `SELECT public.submit_student_group_request('temporary_makeup', $1::uuid, $2::uuid, $3, $4::date) AS res;`,
        [ids.physGroupId, ids.physAltGroupId, 'Missed afternoon physics due to lab', today]
      );
      expect(reqRes.rows[0].res.status).toBe('pending');

      // Admin approves makeup request
      await setSessionUser(db, ids.adminUid);
      await db.query(
        `SELECT public.admin_review_group_request($1::uuid, 'approved', 'Approved for today') AS res;`,
        [reqRes.rows[0].res.id]
      );

      // Permanent membership remains strictly Physics 7R (inspected via privileged connection)
      await db.exec(`RESET ROLE;`);
      const permCheck = await db.query<{ in_phys: boolean; in_phys_alt: boolean }>(`
        SELECT
          public.is_student_enrolled_in_group('${ids.studentId}', '${ids.physGroupId}') AS in_phys,
          public.is_student_enrolled_in_group('${ids.studentId}', '${ids.physAltGroupId}') AS in_phys_alt;
      `);
      expect(permCheck.rows[0].in_phys).toBe(true);
      expect(permCheck.rows[0].in_phys_alt).toBe(false);
      await setSessionUser(db, ids.adminUid);

      // Admin makeup roster helper includes Youssef on today and excludes on tomorrow
      const adminMakeupToday = await db.query<{ res: Array<{ id: string; is_makeup: boolean }> }>(
        `SELECT public.get_group_makeup_students_for_date($1::uuid, $2::date) AS res;`,
        [ids.physAltGroupId, today]
      );
      expect(adminMakeupToday.rows[0].res).toHaveLength(1);
      expect(adminMakeupToday.rows[0].res[0].id).toBe(ids.studentId);
      expect(adminMakeupToday.rows[0].res[0].is_makeup).toBe(true);

      const adminMakeupTomorrow = await db.query<{ res: Array<{ id: string }> }>(
        `SELECT public.get_group_makeup_students_for_date($1::uuid, $2::date) AS res;`,
        [ids.physAltGroupId, tomorrow]
      );
      expect(adminMakeupTomorrow.rows[0].res).toHaveLength(0);

      // Target Teacher roster shows Youssef with is_makeup=true today, NOT tomorrow
      await setSessionUser(db, ids.mathTeacherUid);
      const rosterToday = await db.query<{ res: Array<{ student_id: string; is_makeup: boolean }> }>(
        `SELECT public.get_teacher_group_attendance($1::uuid, $2::date) AS res;`,
        [ids.physAltGroupId, today]
      );
      expect(rosterToday.rows[0].res.some((r) => r.student_id === ids.studentId && r.is_makeup)).toBe(true);

      const rosterTomorrow = await db.query<{ res: Array<{ student_id: string }> }>(
        `SELECT public.get_teacher_group_attendance($1::uuid, $2::date) AS res;`,
        [ids.physAltGroupId, tomorrow]
      );
      expect(rosterTomorrow.rows[0].res.some((r) => r.student_id === ids.studentId)).toBe(false);

      // Teacher QR scan succeeds for Youssef in Physics 7R Alt on approved today
      const qrScan = await db.query<{
        res: { success: boolean; code: string; attendance: { is_makeup: boolean; status: string } };
      }>(`SELECT public.record_teacher_qr_attendance('QR-7R-1', $1::uuid) AS res;`, [ids.physAltGroupId]);
      expect(qrScan.rows[0].res.success).toBe(true);
      expect(qrScan.rows[0].res.code).toBe('RECORDED');
      expect(qrScan.rows[0].res.attendance.is_makeup).toBe(true);

      // Teacher manual save succeeds on approved today and is rejected on unapproved tomorrow
      const manualToday = await db.query<{ res: { status: string; is_makeup: boolean } }>(
        `SELECT public.save_teacher_student_attendance($1::uuid, $2::uuid, $3::date, 'Late') AS res;`,
        [ids.studentId, ids.physAltGroupId, today]
      );
      expect(manualToday.rows[0].res.status).toBe('Late');
      expect(manualToday.rows[0].res.is_makeup).toBe(true);

      await expect(
        db.query(
          `SELECT public.save_teacher_student_attendance($1::uuid, $2::uuid, $3::date, 'Present') AS res;`,
          [ids.studentId, ids.physAltGroupId, tomorrow]
        )
      ).rejects.toThrow(/SESSION_WINDOW_CLOSED|does not currently belong/i);
    } finally {
      await db.close();
    }
  });

  it('3. Sends assignment, due-soon, exam alert, and online exam notifications to students & parents for secondary groups', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedCenterFixture(db);
      await setSessionUser(db, ids.adminUid);

      // Enroll Youssef in both Physics (primary) and Math (secondary)
      await db.query(`SELECT public.admin_set_student_groups($1::uuid, $2::uuid[]) AS res;`, [
        ids.studentId,
        [ids.physGroupId, ids.mathGroupId],
      ]);

      // Math Teacher creates assignment due in +12 hours + publishes exam alert + creates online exam
      await setSessionUser(db, ids.mathTeacherUid);
      const dueIso = new Date(Date.now() + 12 * 3600_000).toISOString();
      await db.query(
        `SELECT public.create_teacher_assignment($1::uuid, $2, $3, $4::timestamptz) AS res;`,
        [ids.mathGroupId, 'Calculus Vectors HW', 'Solve Q1-Q8', dueIso]
      );

      await db.query(
        `SELECT public.publish_exam_schedule_notification($1::uuid, $2, $3::timestamptz, $4) AS res;`,
        [ids.mathGroupId, 'Math Midterm', new Date(Date.now() + 72 * 3600_000).toISOString(), 'Room 204']
      );

      await db.query(
        `SELECT public.create_teacher_online_exam($1::uuid, $2, $3, $4, $5::timestamptz, $6::timestamptz, $7::jsonb) AS res;`,
        [
          ids.mathGroupId,
          'Math Quick Quiz',
          'Algebra check',
          15,
          new Date(Date.now() + 60_000).toISOString(),
          new Date(Date.now() + 3600_000).toISOString(),
          JSON.stringify([
            {
              question_type: 'true_false',
              prompt: '2 + 2 = 4',
              options: ['True', 'False'],
              correct_option_index: 0,
              points: 5,
            },
          ]),
        ]
      );

      // Student receives all 4 secondary-group notifications (assignment_new, due48, exam alert, online exam)
      await setSessionUser(db, ids.studentUid);
      const stuNotifRes = await db.query<{
        res: {
          unread_count: number;
          notifications: Array<{ category: string; title_en: string; body_en: string }>;
        };
      }>(`SELECT public.get_my_notifications(30) AS res;`);
      const stuCats = stuNotifRes.rows[0].res.notifications;
      expect(stuCats.some((n) => n.category === 'assignment_new' && n.body_en.includes('Math 7R'))).toBe(true);
      expect(stuCats.some((n) => n.category === 'assignment_due_soon' && n.body_en.includes('Math 7R'))).toBe(true);
      expect(stuCats.filter((n) => n.category === 'exam_scheduled' && n.body_en.includes('Math 7R'))).toHaveLength(2);

      // Parent receives all 4 secondary-group notifications too
      await setSessionUser(db, ids.parentUid);
      const parNotifRes = await db.query<{
        res: {
          unread_count: number;
          notifications: Array<{ category: string; body_en: string }>;
        };
      }>(`SELECT public.get_my_notifications(30) AS res;`);
      const parCats = parNotifRes.rows[0].res.notifications;
      expect(parCats.some((n) => n.category === 'assignment_new' && n.body_en.includes('Math 7R'))).toBe(true);
      expect(parCats.some((n) => n.category === 'assignment_due_soon' && n.body_en.includes('Math 7R'))).toBe(true);
      expect(parCats.filter((n) => n.category === 'exam_scheduled' && n.body_en.includes('Math 7R'))).toHaveLength(2);
    } finally {
      await db.close();
    }
  });

  it('4. Replays identical bulk import requests idempotently and flags uncoded/phoneless repeat students for review', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedCenterFixture(db);
      await setSessionUser(db, ids.adminUid);

      const uncodedPayload = [
        {
          row_number: 2,
          full_name: 'Salma Without Code',
          student_code: null,
          grade_level: 'Grade 10',
          group_names: ['Physics 7R'],
          parent_name: null,
          parent_phone: null,
          status: 'active',
        },
      ];

      // First submission imports once
      const firstRun = await db.query<{
        res: {
          imported_count: number;
          review_count: number;
          idempotent_replay: boolean;
          results: Array<{ status: string; student_code: string | null }>;
        };
      }>(`SELECT public.admin_bulk_import_students($1::jsonb, $2::text) AS res;`, [
        JSON.stringify(uncodedPayload),
        'batch-7r-key-alpha',
      ]);
      expect(firstRun.rows[0].res.imported_count).toBe(1);
      expect(firstRun.rows[0].res.review_count).toBe(0);
      expect(firstRun.rows[0].res.idempotent_replay).toBe(false);
      const generatedCode = firstRun.rows[0].res.results[0].student_code;

      // Exact retry with same idempotency key returns identical result without inserting a second student
      const retryRun = await db.query<{
        res: {
          imported_count: number;
          idempotent_replay: boolean;
          results: Array<{ student_code: string | null }>;
        };
      }>(`SELECT public.admin_bulk_import_students($1::jsonb, $2::text) AS res;`, [
        JSON.stringify(uncodedPayload),
        'batch-7r-key-alpha',
      ]);
      expect(retryRun.rows[0].res.imported_count).toBe(1);
      expect(retryRun.rows[0].res.idempotent_replay).toBe(true);
      expect(retryRun.rows[0].res.results[0].student_code).toBe(generatedCode);

      const countAfterRetry = await db.query<{ cnt: number }>(`
        SELECT COUNT(*)::int AS cnt FROM public.students WHERE full_name = 'Salma Without Code';
      `);
      expect(countAfterRetry.rows[0].cnt).toBe(1);

      // Re-uploading same student row without code/phone under a fresh key flags as 'review' instead of duplicating
      const reuploadRun = await db.query<{
        res: {
          imported_count: number;
          review_count: number;
          idempotent_replay: boolean;
          results: Array<{ status: string; reason: string | null }>;
        };
      }>(`SELECT public.admin_bulk_import_students($1::jsonb, $2::text) AS res;`, [
        JSON.stringify(uncodedPayload),
        'batch-7r-key-beta',
      ]);
      expect(reuploadRun.rows[0].res.imported_count).toBe(0);
      expect(reuploadRun.rows[0].res.review_count).toBe(1);
      expect(reuploadRun.rows[0].res.idempotent_replay).toBe(false);
      expect(reuploadRun.rows[0].res.results[0].status).toBe('review');
      expect(reuploadRun.rows[0].res.results[0].reason).toContain('POSSIBLE_DUPLICATE');

      // Explicit confirmation flag allows creating distinct student when intentionally homonymous
      const confirmedPayload = [{ ...uncodedPayload[0], allow_possible_duplicate: true }];
      const confirmedRun = await db.query<{ res: { imported_count: number; review_count: number } }>(
        `SELECT public.admin_bulk_import_students($1::jsonb, $2::text) AS res;`,
        [JSON.stringify(confirmedPayload), 'batch-7r-key-gamma']
      );
      expect(confirmedRun.rows[0].res.imported_count).toBe(1);
      expect(confirmedRun.rows[0].res.review_count).toBe(0);

      // Reusing an existing idempotency key with different payload throws conflict
      await expect(
        db.query(`SELECT public.admin_bulk_import_students($1::jsonb, $2::text) AS res;`, [
          JSON.stringify(confirmedPayload),
          'batch-7r-key-alpha',
        ])
      ).rejects.toThrow(/IDEMPOTENCY_KEY_CONFLICT/i);
    } finally {
      await db.close();
    }
  });

  it('5. Archives groups at end of term while preserving 18/20 grades & attendance and blocking new enrollments/requests', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedCenterFixture(db);
      await seedActiveSessionsFor7R(db, [ids.physGroupId]);
      await setSessionUser(db, ids.physTeacherUid);

      // Teacher records 18/20 grade + attendance in Physics 7R
      await db.query(
        `SELECT public.save_teacher_student_grade($1::uuid, $2::uuid, 'End of Term Final', 'exam', 18, 20, (NOW() AT TIME ZONE 'Africa/Cairo')::DATE, 'Well done') AS res;`,
        [ids.physGroupId, ids.studentId]
      );
      await db.query(
        `SELECT public.save_teacher_student_attendance($1::uuid, $2::uuid, (NOW() AT TIME ZONE 'Africa/Cairo')::DATE, 'Present') AS res;`,
        [ids.studentId, ids.physGroupId]
      );

      // Admin archives Physics 7R
      await setSessionUser(db, ids.adminUid);
      const archRes = await db.query<{
        res: { archived: boolean; already_archived: boolean; detached_students: number };
      }>(`SELECT public.admin_archive_group($1::uuid) AS res;`, [ids.physGroupId]);
      expect(archRes.rows[0].res.archived).toBe(true);
      expect(archRes.rows[0].res.detached_students).toBe(1);

      // Admin details reflect is_archived = true and enrolled_count = 0
      const listRes = await db.query<{
        res: Array<{ id: string; is_archived: boolean; enrolled_count: number }>;
      }>(`SELECT public.admin_list_groups_with_details() AS res;`);
      const physRow = listRes.rows[0].res.find((g) => g.id === ids.physGroupId);
      expect(physRow?.is_archived).toBe(true);
      expect(physRow?.enrolled_count).toBe(0);

      // Teacher context hides archived Physics 7R; bulk import & manual enroll reject archived group
      await setSessionUser(db, ids.physTeacherUid);
      const ctxRes = await db.query<{ res: { groups: Array<{ id: string }> } }>(
        `SELECT public.get_teacher_portal_context() AS res;`
      );
      expect(ctxRes.rows[0].res.groups).toHaveLength(0);

      await setSessionUser(db, ids.adminUid);
      await expect(
        db.query(`SELECT public.admin_set_student_groups($1::uuid, $2::uuid[]) AS res;`, [
          ids.studentId,
          [ids.physGroupId],
        ])
      ).rejects.toThrow(/GROUP_ARCHIVED/i);

      const bulkArchivedRes = await db.query<{
        res: { error_count: number; results: Array<{ status: string; reason: string }> };
      }>(`SELECT public.admin_bulk_import_students($1::jsonb, $2::text) AS res;`, [
        JSON.stringify([
          {
            row_number: 2,
            full_name: 'Late Applicant',
            grade_level: 'Grade 10',
            group_names: ['Physics 7R'],
            status: 'active',
          },
        ]),
        'batch-archived-check',
      ]);
      expect(bulkArchivedRes.rows[0].res.error_count).toBe(1);
      expect(bulkArchivedRes.rows[0].res.results[0].reason).toContain('GROUP_ARCHIVED');

      // Student & Parent portals still preserve the 18/20 grade and attendance record
      await setSessionUser(db, ids.studentUid);
      const availRes = await db.query<{ res: Array<{ id: string }> }>(
        `SELECT public.get_student_available_transfer_groups() AS res;`
      );
      expect(availRes.rows[0].res.some((g) => g.id === ids.physGroupId)).toBe(false);

      const stuPortal = await db.query<{
        res: {
          grades: Array<{ score: number; max_score: number; assessment_title: string }>;
          attendance: Array<{ status: string }>;
        };
      }>(`SELECT public.get_student_portal_data() AS res;`);
      expect(stuPortal.rows[0].res.grades).toHaveLength(1);
      expect(Number(stuPortal.rows[0].res.grades[0].score)).toBe(18);
      expect(Number(stuPortal.rows[0].res.grades[0].max_score)).toBe(20);
      expect(stuPortal.rows[0].res.attendance.some((a) => a.status === 'Present')).toBe(true);

      await setSessionUser(db, ids.parentUid);
      const parPortal = await db.query<{
        res: { grades: Array<{ score: number; max_score: number }> };
      }>(`SELECT public.get_parent_child_details($1::uuid) AS res;`, [ids.studentId]);
      expect(parPortal.rows[0].res.grades).toHaveLength(1);
      expect(Number(parPortal.rows[0].res.grades[0].score)).toBe(18);

      // Admin can restore archived group back to active
      await setSessionUser(db, ids.adminUid);
      const restoreRes = await db.query<{ res: { archived: boolean } }>(
        `SELECT public.admin_unarchive_group($1::uuid) AS res;`,
        [ids.physGroupId]
      );
      expect(restoreRes.rows[0].res.archived).toBe(false);

      await setSessionUser(db, ids.physTeacherUid);
      const restoredCtx = await db.query<{ res: { groups: Array<{ id: string }> } }>(
        `SELECT public.get_teacher_portal_context() AS res;`
      );
      expect(restoredCtx.rows[0].res.groups.some((g) => g.id === ids.physGroupId)).toBe(true);
    } finally {
      await db.close();
    }
  });

  it('6. Rejects approving pending permanent_transfer and temporary_makeup requests if target group is archived before review, keeping original group intact', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedCenterFixture(db);
      const todayRes = await db.query<{ today: string }>(
        `SELECT (NOW() AT TIME ZONE 'Africa/Cairo')::DATE::TEXT AS today;`
      );
      const today = todayRes.rows[0].today;

      // Student submits pending permanent_transfer AND temporary_makeup requests into Physics 7R Alt
      await setSessionUser(db, ids.studentUid);
      const transferReq = await db.query<{ res: { id: string } }>(
        `SELECT public.submit_student_group_request('permanent_transfer', $1::uuid, $2::uuid, 'Switch to alternate physics') AS res;`,
        [ids.physGroupId, ids.physAltGroupId]
      );

      // Submit a second pending makeup request to Physics 7R Alt via second student in Physics 7R
      const student2Id = '17e00000-0000-4000-8000-000000000002';
      const student2Uid = 'c7e00000-0000-4000-8000-000000000002';
      await db.exec(`RESET ROLE;`);
      await db.exec(`
        INSERT INTO auth.users (id, email) VALUES ('${student2Uid}', 'stu2_7r@edutrack.local');
        INSERT INTO public.profiles (id, email, full_name, role) VALUES ('${student2Uid}', 'stu2_7r@edutrack.local', 'Omar 7R', 'student');
        INSERT INTO public.students (id, full_name, student_code, grade_level, group_id, qr_code_hash, status)
        VALUES ('${student2Id}', 'Omar 7R', 'ET-7R-2', 'Grade 10', '${ids.physGroupId}', 'QR-7R-2', 'active');
      `);
      await setSessionUser(db, ids.adminUid);
      await db.query(`SELECT public.link_student_account($1::uuid, $2::uuid);`, [student2Id, student2Uid]);

      await setSessionUser(db, student2Uid);
      const makeupReq = await db.query<{ res: { id: string } }>(
        `SELECT public.submit_student_group_request('temporary_makeup', $1::uuid, $2::uuid, 'Makeup class today', $3::date) AS res;`,
        [ids.physGroupId, ids.physAltGroupId, today]
      );

      // Admin archives Physics 7R Alt BEFORE reviewing either open request
      await setSessionUser(db, ids.adminUid);
      await db.query(`SELECT public.admin_archive_group($1::uuid) AS res;`, [ids.physAltGroupId]);

      // Approving permanent_transfer MUST fail atomically with GROUP_ARCHIVED; student stays in Physics 7R
      await expect(
        db.query(
          `SELECT public.admin_review_group_request($1::uuid, 'approved', 'Approve late') AS res;`,
          [transferReq.rows[0].res.id]
        )
      ).rejects.toThrow(/GROUP_ARCHIVED/i);

      // Approving temporary_makeup MUST also fail with GROUP_ARCHIVED
      await expect(
        db.query(
          `SELECT public.admin_review_group_request($1::uuid, 'approved', 'Approve makeup late') AS res;`,
          [makeupReq.rows[0].res.id]
        )
      ).rejects.toThrow(/GROUP_ARCHIVED/i);

      await db.exec(`RESET ROLE;`);
      const postCheck = await db.query<{
        youssef_in_phys: boolean;
        youssef_in_alt: boolean;
        youssef_primary: string | null;
        omar_makeup: boolean;
      }>(`
        SELECT
          public.is_student_enrolled_in_group('${ids.studentId}', '${ids.physGroupId}') AS youssef_in_phys,
          public.is_student_enrolled_in_group('${ids.studentId}', '${ids.physAltGroupId}') AS youssef_in_alt,
          (SELECT group_id::text FROM public.students WHERE id = '${ids.studentId}') AS youssef_primary,
          public.has_approved_makeup_for_date('${student2Id}', '${ids.physAltGroupId}', '${today}'::date) AS omar_makeup;
      `);
      expect(postCheck.rows[0].youssef_in_phys).toBe(true);
      expect(postCheck.rows[0].youssef_in_alt).toBe(false);
      expect(postCheck.rows[0].youssef_primary).toBe(ids.physGroupId);
      expect(postCheck.rows[0].omar_makeup).toBe(false);
      await setSessionUser(db, ids.adminUid);

      // Rejecting the stale request remains allowed cleanly
      const rejRes = await db.query<{ res: { status: string } }>(
        `SELECT public.admin_review_group_request($1::uuid, 'rejected', 'Group closed for term') AS res;`,
        [transferReq.rows[0].res.id]
      );
      expect(rejRes.rows[0].res.status).toBe('rejected');
    } finally {
      await db.close();
    }
  });

  it('7. Releases room & teacher slots on archive while preserving old sessions, blocks conflicting restore, and restores once slot is free', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedCenterFixture(db);
      await setSessionUser(db, ids.adminUid);

      const roomRes = await db.query<{ res: { id: string } }>(
        `SELECT public.admin_upsert_room(NULL, 'Room Alpha 7R', 35, 'Floor 1', TRUE) AS res;`
      );
      const roomId = roomRes.rows[0].res.id;

      // Book Room Alpha on Sunday 16:00-18:00 for Physics 7R
      const oldSess = await db.query<{ res: { id: string } }>(
        `SELECT public.admin_upsert_class_session(NULL, $1::uuid, $2::uuid, 0::smallint, '16:00'::time, '18:00'::time, 'Term 1') AS res;`,
        [ids.physGroupId, roomId]
      );

      // Archive Physics 7R
      await db.query(`SELECT public.admin_archive_group($1::uuid) AS res;`, [ids.physGroupId]);

      // Historical class_sessions row stays preserved in DB + group details, while active schedules hide it
      const histCount = await db.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM public.class_sessions WHERE id = $1::uuid;`,
        [oldSess.rows[0].res.id]
      );
      expect(histCount.rows[0].cnt).toBe(1);

      const liveSessions = await db.query<{ res: Array<{ id: string }> }>(
        `SELECT public.admin_list_class_sessions() AS res;`
      );
      expect(liveSessions.rows[0].res.some((s) => s.id === oldSess.rows[0].res.id)).toBe(false);

      await setSessionUser(db, ids.physTeacherUid);
      const tSched = await db.query<{ res: Array<{ id: string }> }>(
        `SELECT public.get_teacher_weekly_schedule() AS res;`
      );
      expect(tSched.rows[0].res).toHaveLength(0);

      // Admin books the EXACT same room & Sunday 16:00-18:00 slot (and even same teacher or another teacher) for Term 2 group
      await setSessionUser(db, ids.adminUid);
      const newGroupId = 'f7e00000-0000-4000-8000-000000000099';
      await db.exec(`
        INSERT INTO public.groups (id, name, grade_level, subject, teacher_id, capacity)
        VALUES ('${newGroupId}', 'Physics Term 2', 'Grade 10', 'Physics', '${ids.physTeacherId}', 30);
      `);
      const newSess = await db.query<{ res: { id: string } }>(
        `SELECT public.admin_upsert_class_session(NULL, $1::uuid, $2::uuid, 0::smallint, '16:00'::time, '18:00'::time, 'Term 2') AS res;`,
        [newGroupId, roomId]
      );
      expect(newSess.rows[0].res.id).toBeTruthy();

      // Trying to restore old Physics 7R while Room Alpha 16:00-18:00 is occupied fails with ROOM_CONFLICT
      await expect(
        db.query(`SELECT public.admin_unarchive_group($1::uuid) AS res;`, [ids.physGroupId])
      ).rejects.toThrow(/ROOM_CONFLICT/i);

      // Move Term 2 booking to 18:00-20:00 -> Physics 7R can now be restored cleanly with its historical schedule intact
      await db.query(
        `SELECT public.admin_upsert_class_session($1::uuid, $2::uuid, $3::uuid, 0::smallint, '18:00'::time, '20:00'::time, 'Term 2 shifted') AS res;`,
        [newSess.rows[0].res.id, newGroupId, roomId]
      );
      const restoreOk = await db.query<{ res: { archived: boolean } }>(
        `SELECT public.admin_unarchive_group($1::uuid) AS res;`,
        [ids.physGroupId]
      );
      expect(restoreOk.rows[0].res.archived).toBe(false);

      const restoredSessions = await db.query<{ res: Array<{ id: string }> }>(
        `SELECT public.admin_list_class_sessions() AS res;`
      );
      expect(restoredSessions.rows[0].res.some((s) => s.id === oldSess.rows[0].res.id)).toBe(true);
    } finally {
      await db.close();
    }
  });

  it('8. Revokes direct anon and authenticated access to enrollment/makeup helpers while teacher attendance RPCs keep working cleanly', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedCenterFixture(db);
      const todayRes = await db.query<{ today: string }>(
        `SELECT (NOW() AT TIME ZONE 'Africa/Cairo')::DATE::TEXT AS today;`
      );
      const today = todayRes.rows[0].today;

      // Seed an unrelated / unlinked authenticated account
      const unlinkedUid = '99e00000-0000-4000-8000-000000000009';
      await db.exec(`
        INSERT INTO auth.users (id, email) VALUES ('${unlinkedUid}', 'stranger@edutrack.local');
        INSERT INTO public.profiles (id, email, full_name, role) VALUES ('${unlinkedUid}', 'stranger@edutrack.local', 'Stranger', 'teacher');
      `);

      // Verify privilege matrix in pg_proc ACL / has_function_privilege for anon & unlinked authenticated
      await db.exec(`RESET ROLE;`);
      await db.exec(`SET ROLE anon; SET request.jwt.claim.role = 'anon'; SET request.jwt.claim.sub = '';`);
      await expect(
        db.query(`SELECT public.is_student_enrolled_in_group($1::uuid, $2::uuid);`, [
          ids.studentId,
          ids.physGroupId,
        ])
      ).rejects.toThrow(/permission denied/i);
      await expect(
        db.query(`SELECT public.has_approved_makeup_for_date($1::uuid, $2::uuid, $3::date);`, [
          ids.studentId,
          ids.mathGroupId,
          today,
        ])
      ).rejects.toThrow(/permission denied/i);
      await expect(
        db.query(`SELECT public.can_student_attend_group_on_date($1::uuid, $2::uuid, $3::date);`, [
          ids.studentId,
          ids.physGroupId,
          today,
        ])
      ).rejects.toThrow(/permission denied/i);

      await db.exec(`RESET ROLE;`);
      await setSessionUser(db, unlinkedUid);
      await expect(
        db.query(`SELECT public.is_student_enrolled_in_group($1::uuid, $2::uuid);`, [
          ids.studentId,
          ids.physGroupId,
        ])
      ).rejects.toThrow(/permission denied/i);
      await expect(
        db.query(`SELECT public.has_approved_makeup_for_date($1::uuid, $2::uuid, $3::date);`, [
          ids.studentId,
          ids.mathGroupId,
          today,
        ])
      ).rejects.toThrow(/permission denied/i);
      await expect(
        db.query(`SELECT public.can_student_attend_group_on_date($1::uuid, $2::uuid, $3::date);`, [
          ids.studentId,
          ids.physGroupId,
          today,
        ])
      ).rejects.toThrow(/permission denied/i);
      await expect(
        db.query(`SELECT public.get_teacher_group_attendance($1::uuid, $2::date);`, [
          ids.physGroupId,
          today,
        ])
      ).rejects.toThrow(/Teacher record not linked|Access denied|Unauthorized/i);

      // Assigned Physics Teacher still records and reads attendance cleanly through authorized SECURITY DEFINER RPCs
      await db.exec(`RESET ROLE;`);
      await setSessionUser(db, ids.studentUid);
      const mkReq = await db.query<{ res: { id: string } }>(
        `SELECT public.submit_student_group_request('temporary_makeup', $1::uuid, $2::uuid, 'Lab overlap', $3::date) AS res;`,
        [ids.physGroupId, ids.physAltGroupId, today]
      );
      await db.exec(`RESET ROLE;`);
      await setSessionUser(db, ids.adminUid);
      await db.query(
        `SELECT public.admin_review_group_request($1::uuid, 'approved', 'OK') AS res;`,
        [mkReq.rows[0].res.id]
      );

      await seedActiveSessionsFor7R(db, [ids.physGroupId, ids.physAltGroupId]);
      await db.exec(`RESET ROLE;`);
      await setSessionUser(db, ids.physTeacherUid);
      const physRoster = await db.query<{ res: Array<{ student_id: string }> }>(
        `SELECT public.get_teacher_group_attendance($1::uuid, $2::date) AS res;`,
        [ids.physGroupId, today]
      );
      expect(physRoster.rows[0].res.some((r) => r.student_id === ids.studentId)).toBe(true);
      const physMark = await db.query<{ res: { status: string } }>(
        `SELECT public.save_teacher_student_attendance($1::uuid, $2::uuid, $3::date, 'Present') AS res;`,
        [ids.studentId, ids.physGroupId, today]
      );
      expect(physMark.rows[0].res.status).toBe('Present');

      await db.exec(`RESET ROLE;`);
      await setSessionUser(db, ids.mathTeacherUid);
      const altRoster = await db.query<{ res: Array<{ student_id: string; is_makeup: boolean }> }>(
        `SELECT public.get_teacher_group_attendance($1::uuid, $2::date) AS res;`,
        [ids.physAltGroupId, today]
      );
      expect(altRoster.rows[0].res.some((r) => r.student_id === ids.studentId && r.is_makeup)).toBe(true);
      const altQr = await db.query<{ res: { success: boolean; code: string } }>(
        `SELECT public.record_teacher_qr_attendance('QR-7R-1', $1::uuid) AS res;`,
        [ids.physAltGroupId]
      );
      expect(altQr.rows[0].res.success).toBe(true);

      // Verify PostgREST disambiguation FK name exists verbatim on public.students
      await db.exec(`RESET ROLE;`);
      const fkRes = await db.query<{ conname: string; target_table: string }>(`
        SELECT conname, confrelid::regclass::text AS target_table
        FROM pg_constraint
        WHERE conrelid = 'public.students'::regclass
          AND contype = 'f'
          AND conname = 'students_group_id_fkey';
      `);
      expect(fkRes.rows).toHaveLength(1);
      expect(fkRes.rows[0].target_table).toMatch(/groups$/);
    } finally {
      await db.close();
    }
  });

  it('9. Upgrading an existing DB already at 20261128000008 with 20261128000009 revokes direct helper access while preserving teacher attendance workflows', async () => {
    const pre000009Files = migrationFiles.filter((f) => !f.startsWith('20261128000009'));
    const migration000009File = migrationFiles.find((f) => f.startsWith('20261128000009'));
    expect(migration000009File).toBeTruthy();

    const db = await createMigratedDb(pre000009Files);
    try {
      const ids = await seedCenterFixture(db);
      const todayRes = await db.query<{ today: string }>(
        `SELECT (NOW() AT TIME ZONE 'Africa/Cairo')::DATE::TEXT AS today;`
      );
      const today = todayRes.rows[0].today;

      const unlinkedUid = '99e00000-0000-4000-8000-000000000019';
      await db.exec(`RESET ROLE;`);
      await db.exec(`
        INSERT INTO auth.users (id, email) VALUES ('${unlinkedUid}', 'stranger009@edutrack.local');
        INSERT INTO public.profiles (id, email, full_name, role) VALUES ('${unlinkedUid}', 'stranger009@edutrack.local', 'Stranger 009', 'teacher');
      `);

      // Seed approved temporary makeup request so both regular & makeup attendance paths are tested post-upgrade
      await setSessionUser(db, ids.studentUid);
      const mkReq = await db.query<{ res: { id: string } }>(
        `SELECT public.submit_student_group_request('temporary_makeup', $1::uuid, $2::uuid, 'Upgrade check makeup', $3::date) AS res;`,
        [ids.physGroupId, ids.physAltGroupId, today]
      );
      await db.exec(`RESET ROLE;`);
      await setSessionUser(db, ids.adminUid);
      await db.query(
        `SELECT public.admin_review_group_request($1::uuid, 'approved', 'OK') AS res;`,
        [mkReq.rows[0].res.id]
      );

      // Reproduce pre-000009 legacy state: direct EXECUTE on helper functions is still exposed on a DB already at 000008
      await db.exec(`RESET ROLE;`);
      await db.exec(`SET ROLE anon; SET request.jwt.claim.role = 'anon'; SET request.jwt.claim.sub = '';`);
      const preAnon = await db.query<{ res: boolean }>(
        `SELECT public.is_student_enrolled_in_group($1::uuid, $2::uuid) AS res;`,
        [ids.studentId, ids.physGroupId]
      );
      expect(preAnon.rows[0].res).toBe(true);

      await db.exec(`RESET ROLE;`);
      await setSessionUser(db, unlinkedUid);
      const preAuthMakeup = await db.query<{ res: boolean }>(
        `SELECT public.has_approved_makeup_for_date($1::uuid, $2::uuid, $3::date) AS res;`,
        [ids.studentId, ids.physAltGroupId, today]
      );
      expect(preAuthMakeup.rows[0].res).toBe(true);

      const preAuthAttend = await db.query<{ res: boolean }>(
        `SELECT public.can_student_attend_group_on_date($1::uuid, $2::uuid, $3::date) AS res;`,
        [ids.studentId, ids.physGroupId, today]
      );
      expect(preAuthAttend.rows[0].res).toBe(true);

      // Apply forward migration 20261128000009 on top of existing 000008 DB
      await db.exec(`RESET ROLE;`);
      const sql000009 = fs.readFileSync(
        path.join(rootDir, 'supabase/migrations', migration000009File!),
        'utf8'
      );
      await db.exec(sql000009);

      // Post-000009: both anon and unlinked authenticated are denied direct helper execution
      await db.exec(`SET ROLE anon; SET request.jwt.claim.role = 'anon'; SET request.jwt.claim.sub = '';`);
      await expect(
        db.query(`SELECT public.is_student_enrolled_in_group($1::uuid, $2::uuid);`, [
          ids.studentId,
          ids.physGroupId,
        ])
      ).rejects.toThrow(/permission denied/i);

      await db.exec(`RESET ROLE;`);
      await setSessionUser(db, unlinkedUid);
      await expect(
        db.query(`SELECT public.is_student_enrolled_in_group($1::uuid, $2::uuid);`, [
          ids.studentId,
          ids.physGroupId,
        ])
      ).rejects.toThrow(/permission denied/i);
      await expect(
        db.query(`SELECT public.has_approved_makeup_for_date($1::uuid, $2::uuid, $3::date);`, [
          ids.studentId,
          ids.physAltGroupId,
          today,
        ])
      ).rejects.toThrow(/permission denied/i);
      await expect(
        db.query(`SELECT public.can_student_attend_group_on_date($1::uuid, $2::uuid, $3::date);`, [
          ids.studentId,
          ids.physGroupId,
          today,
        ])
      ).rejects.toThrow(/permission denied/i);

      // Teachers STILL list rosters and record both manual & QR student attendance cleanly after 000009
      await seedActiveSessionsFor7R(db, [ids.physGroupId, ids.physAltGroupId]);
      await db.exec(`RESET ROLE;`);
      await setSessionUser(db, ids.physTeacherUid);
      const physRoster = await db.query<{ res: Array<{ student_id: string }> }>(
        `SELECT public.get_teacher_group_attendance($1::uuid, $2::date) AS res;`,
        [ids.physGroupId, today]
      );
      expect(physRoster.rows[0].res.some((r) => r.student_id === ids.studentId)).toBe(true);
      const physMark = await db.query<{ res: { status: string } }>(
        `SELECT public.save_teacher_student_attendance($1::uuid, $2::uuid, $3::date, 'Present') AS res;`,
        [ids.studentId, ids.physGroupId, today]
      );
      expect(physMark.rows[0].res.status).toBe('Present');

      await db.exec(`RESET ROLE;`);
      await setSessionUser(db, ids.mathTeacherUid);
      const altRoster = await db.query<{ res: Array<{ student_id: string; is_makeup: boolean }> }>(
        `SELECT public.get_teacher_group_attendance($1::uuid, $2::date) AS res;`,
        [ids.physAltGroupId, today]
      );
      expect(altRoster.rows[0].res.some((r) => r.student_id === ids.studentId && r.is_makeup)).toBe(true);
      const altQr = await db.query<{ res: { success: boolean; code: string } }>(
        `SELECT public.record_teacher_qr_attendance('QR-7R-1', $1::uuid) AS res;`,
        [ids.physAltGroupId]
      );
      expect(altQr.rows[0].res.success).toBe(true);
    } finally {
      await db.close();
    }
  });
});
