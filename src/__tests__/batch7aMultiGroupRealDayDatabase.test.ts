import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import path from 'path';

describe('Batch 7A Database Acceptance: Multi-Group Full Real-Day Flow (PGlite)', () => {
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

  it('allows Youssef to attend Physics + Math on the same day with deduplicated QR scans, complete assignments/exams/materials/chat across both groups, and gives Parent full visibility', async () => {
    const db = await createMigratedDb();
    try {
      const ids = {
        adminUid: 'a7000000-0000-4000-8000-000000000001',
        tPhysUid: 'b7000000-0000-4000-8000-000000000001',
        tMathUid: 'b7000000-0000-4000-8000-000000000002',
        tChemUid: 'b7000000-0000-4000-8000-000000000003',
        youssefUid: 'c7000000-0000-4000-8000-000000000001',
        student2Uid: 'c7000000-0000-4000-8000-000000000002',
        parentUid: 'd7000000-0000-4000-8000-000000000001',
        tPhysId: 'e7000000-0000-4000-8000-000000000001',
        tMathId: 'e7000000-0000-4000-8000-000000000002',
        tChemId: 'e7000000-0000-4000-8000-000000000003',
        gPhys: 'f7000000-0000-4000-8000-000000000001',
        gMath: 'f7000000-0000-4000-8000-000000000002',
        gChem: 'f7000000-0000-4000-8000-000000000003',
        youssefId: '17000000-0000-4000-8000-000000000001',
        student2Id: '17000000-0000-4000-8000-000000000002',
        physAssignId: '27000000-0000-4000-8000-000000000001',
        mathAssignId: '27000000-0000-4000-8000-000000000002',
        chemAssignId: '27000000-0000-4000-8000-000000000003',
      };

      await db.exec(`
        INSERT INTO auth.users (id, email) VALUES
          ('${ids.adminUid}', 'admin7a@edutrack.local'),
          ('${ids.tPhysUid}', 'tphys7a@edutrack.local'),
          ('${ids.tMathUid}', 'tmath7a@edutrack.local'),
          ('${ids.tChemUid}', 'tchem7a@edutrack.local'),
          ('${ids.youssefUid}', 'youssef7a@edutrack.local'),
          ('${ids.student2Uid}', 'student27a@edutrack.local'),
          ('${ids.parentUid}', 'parent7a@edutrack.local');

        INSERT INTO public.profiles (id, email, full_name, role) VALUES
          ('${ids.adminUid}', 'admin7a@edutrack.local', 'Admin 7A', 'admin'),
          ('${ids.tPhysUid}', 'tphys7a@edutrack.local', 'Mr. Rami Physics', 'teacher'),
          ('${ids.tMathUid}', 'tmath7a@edutrack.local', 'Ms. Salma Math', 'teacher'),
          ('${ids.tChemUid}', 'tchem7a@edutrack.local', 'Dr. Hany Chem', 'teacher'),
          ('${ids.youssefUid}', 'youssef7a@edutrack.local', 'Youssef Tariq', 'student'),
          ('${ids.student2Uid}', 'student27a@edutrack.local', 'Mona Adel', 'student'),
          ('${ids.parentUid}', 'parent7a@edutrack.local', 'Tariq Guardian', 'parent');

        INSERT INTO public.teachers (id, full_name, subject, email) VALUES
          ('${ids.tPhysId}', 'Mr. Rami Physics', 'Physics', 'tphys7a@edutrack.local'),
          ('${ids.tMathId}', 'Ms. Salma Math', 'Mathematics', 'tmath7a@edutrack.local'),
          ('${ids.tChemId}', 'Dr. Hany Chem', 'Chemistry', 'tchem7a@edutrack.local');

        INSERT INTO public.groups (id, name, grade_level, subject, teacher_id, capacity) VALUES
          ('${ids.gPhys}', 'Physics Group F1', 'Grade 10', 'Physics', '${ids.tPhysId}', 30),
          ('${ids.gMath}', 'Math Group M1', 'Grade 10', 'Mathematics', '${ids.tMathId}', 30),
          ('${ids.gChem}', 'Chemistry Group C1', 'Grade 10', 'Chemistry', '${ids.tChemId}', 30);

        INSERT INTO public.students (id, full_name, student_code, grade_level, group_id, qr_code_hash, status) VALUES
          ('${ids.youssefId}', 'Youssef Tariq', 'ET-7A-101', 'Grade 10', '${ids.gPhys}', 'QR-YOUSSEF-7A', 'active'),
          ('${ids.student2Id}', 'Mona Adel', 'ET-7A-102', 'Grade 10', '${ids.gPhys}', 'QR-MONA-7A', 'active');
      `);

      await setSessionUser(db, ids.adminUid);
      await db.query(`SELECT public.link_teacher_account($1::uuid, $2::uuid);`, [ids.tPhysId, ids.tPhysUid]);
      await db.query(`SELECT public.link_teacher_account($1::uuid, $2::uuid);`, [ids.tMathId, ids.tMathUid]);
      await db.query(`SELECT public.link_teacher_account($1::uuid, $2::uuid);`, [ids.tChemId, ids.tChemUid]);
      await db.query(`SELECT public.link_student_account($1::uuid, $2::uuid);`, [ids.youssefId, ids.youssefUid]);
      await db.query(`SELECT public.link_student_account($1::uuid, $2::uuid);`, [ids.student2Id, ids.student2Uid]);
      await db.query(`SELECT public.link_parent_student($1::uuid, $2::uuid);`, [ids.parentUid, ids.youssefId]);

      await db.query(`SELECT public.admin_set_student_groups($1::uuid, ARRAY[$2::uuid, $3::uuid]);`, [
        ids.youssefId,
        ids.gPhys,
        ids.gMath,
      ]);
      await db.query(`SELECT public.admin_set_student_groups($1::uuid, ARRAY[$2::uuid, $3::uuid]);`, [
        ids.student2Id,
        ids.gPhys,
        ids.gMath,
      ]);

      // Seed active today Cairo sessions for Physics and Math so Teacher QR check-ins are within open window
      await db.exec(`
        RESET ROLE;
        DO $$
        DECLARE
          v_dow SMALLINT := EXTRACT(DOW FROM (NOW() AT TIME ZONE 'Africa/Cairo')::DATE)::SMALLINT;
          v_now TIME := (NOW() AT TIME ZONE 'Africa/Cairo')::TIME;
          v_start TIME := GREATEST('00:02:00'::TIME, LEAST('23:45:00'::TIME, v_now - INTERVAL '2 minutes'));
          v_end TIME := LEAST('23:59:00'::TIME, v_start + INTERVAL '30 minutes');
          v_r1 UUID;
          v_r2 UUID;
          v_r3 UUID;
        BEGIN
          INSERT INTO public.rooms (name, capacity, is_active) VALUES ('Phys Room 7A', 40, TRUE) RETURNING id INTO v_r1;
          INSERT INTO public.rooms (name, capacity, is_active) VALUES ('Math Room 7A', 40, TRUE) RETURNING id INTO v_r2;
          INSERT INTO public.rooms (name, capacity, is_active) VALUES ('Chem Room 7A', 40, TRUE) RETURNING id INTO v_r3;
          INSERT INTO public.class_sessions (group_id, room_id, day_of_week, start_time, end_time) VALUES
            ('${ids.gPhys}', v_r1, v_dow, v_start, v_end),
            ('${ids.gMath}', v_r2, v_dow, v_start, v_end),
            ('${ids.gChem}', v_r3, v_dow, v_start, v_end);
        END $$;
      `);

      // 1. Same-day QR attendance + deduplication inside each group
      await setSessionUser(db, ids.tPhysUid);
      const physScan1 = await db.query<{ r: { success: boolean; code: string; attendance: { group_id: string; status: string } } }>(
        `SELECT public.record_teacher_qr_attendance($1::text, $2::uuid) AS r;`,
        ['QR-YOUSSEF-7A', ids.gPhys]
      );
      expect(physScan1.rows[0].r.success).toBe(true);
      expect(physScan1.rows[0].r.code).toBe('RECORDED');

      const physScanDup = await db.query<{ r: { success: boolean; code: string } }>(
        `SELECT public.record_teacher_qr_attendance($1::text, $2::uuid) AS r;`,
        ['QR-YOUSSEF-7A', ids.gPhys]
      );
      expect(physScanDup.rows[0].r.success).toBe(true);
      expect(physScanDup.rows[0].r.code).toBe('ALREADY_RECORDED');

      await setSessionUser(db, ids.tMathUid);
      const mathScan1 = await db.query<{ r: { success: boolean; code: string; attendance: { group_id: string; status: string } } }>(
        `SELECT public.record_teacher_qr_attendance($1::text, $2::uuid) AS r;`,
        ['QR-YOUSSEF-7A', ids.gMath]
      );
      expect(mathScan1.rows[0].r.success).toBe(true);
      expect(mathScan1.rows[0].r.code).toBe('RECORDED');

      const mathScanDup = await db.query<{ r: { success: boolean; code: string } }>(
        `SELECT public.record_teacher_qr_attendance($1::text, $2::uuid) AS r;`,
        ['QR-YOUSSEF-7A', ids.gMath]
      );
      expect(mathScanDup.rows[0].r.success).toBe(true);
      expect(mathScanDup.rows[0].r.code).toBe('ALREADY_RECORDED');

      // Un-enrolled group teacher scan rejects
      await setSessionUser(db, ids.tChemUid);
      const chemScan = await db.query<{ r: { success: boolean; code: string } }>(
        `SELECT public.record_teacher_qr_attendance($1::text, $2::uuid) AS r;`,
        ['QR-YOUSSEF-7A', ids.gChem]
      );
      expect(chemScan.rows[0].r.success).toBe(false);
      expect(chemScan.rows[0].r.code).toBe('GROUP_MISMATCH');

      // Admin QR scan RPC also supports same-day multi-group attendance & dedup (tested on Mona)
      await setSessionUser(db, ids.adminUid);
      const adminScanPhys = await db.query<{ r: { success: boolean; code: string } }>(
        `SELECT public.record_qr_attendance($1::text, $2::uuid) AS r;`,
        ['QR-MONA-7A', ids.gPhys]
      );
      const adminScanMath = await db.query<{ r: { success: boolean; code: string } }>(
        `SELECT public.record_qr_attendance($1::text, $2::uuid) AS r;`,
        ['QR-MONA-7A', ids.gMath]
      );
      const adminScanMathDup = await db.query<{ r: { success: boolean; code: string } }>(
        `SELECT public.record_qr_attendance($1::text, $2::uuid) AS r;`,
        ['QR-MONA-7A', ids.gMath]
      );
      expect(adminScanPhys.rows[0].r.code).toBe('RECORDED');
      expect(adminScanMath.rows[0].r.code).toBe('RECORDED');
      expect(adminScanMathDup.rows[0].r.code).toBe('ALREADY_RECORDED');

      // Verify exactly 2 attendance rows exist today for Youssef (1 Physics + 1 Math)
      await db.exec(`RESET ROLE;`);
      const yRows = await db.query<{ group_id: string; status: string }>(
        `SELECT group_id, status FROM public.attendance WHERE student_id = $1::uuid AND date = (NOW() AT TIME ZONE 'Africa/Cairo')::date ORDER BY group_id;`,
        [ids.youssefId]
      );
      expect(yRows.rows).toHaveLength(2);
      expect(yRows.rows.map((r) => r.group_id).sort()).toEqual([ids.gPhys, ids.gMath].sort());

      // Both teachers see Youssef as Present in their respective rosters
      await setSessionUser(db, ids.tPhysUid);
      const physRoster = await db.query<{ r: Array<{ student_id: string; status: string }> }>(
        `SELECT public.get_teacher_group_attendance($1::uuid, (NOW() AT TIME ZONE 'Africa/Cairo')::date) AS r;`,
        [ids.gPhys]
      );
      expect(physRoster.rows[0].r.find((x) => x.student_id === ids.youssefId)?.status).toBe('Present');

      await setSessionUser(db, ids.tMathUid);
      const mathRoster = await db.query<{ r: Array<{ student_id: string; status: string }> }>(
        `SELECT public.get_teacher_group_attendance($1::uuid, (NOW() AT TIME ZONE 'Africa/Cairo')::date) AS r;`,
        [ids.gMath]
      );
      expect(mathRoster.rows[0].r.find((x) => x.student_id === ids.youssefId)?.status).toBe('Present');

      // 2. Assignments, submissions, exams & learning materials across Physics + Math (excluding Chemistry)
      await db.exec(`RESET ROLE;`);
      await db.exec(`
        INSERT INTO public.assignments (id, group_id, teacher_id, title, instructions, due_at) VALUES
          ('${ids.physAssignId}', '${ids.gPhys}', '${ids.tPhysId}', 'Physics HW 1', 'Calculate net force.', NOW() + INTERVAL '2 days'),
          ('${ids.mathAssignId}', '${ids.gMath}', '${ids.tMathId}', 'Math HW 1', 'Solve linear equations.', NOW() + INTERVAL '2 days'),
          ('${ids.chemAssignId}', '${ids.gChem}', '${ids.tChemId}', 'Chemistry HW 1', 'Balance reaction.', NOW() + INTERVAL '2 days');
      `);

      await setSessionUser(db, ids.tPhysUid);
      const physExamCreate = await db.query<{ r: { id: string } }>(
        `SELECT public.create_teacher_online_exam($1::uuid, 'Physics Quiz F1', 'Kinematics quiz', 20, NOW() - INTERVAL '1 hour', NOW() + INTERVAL '12 hours', $2::jsonb) AS r;`,
        [
          ids.gPhys,
          JSON.stringify([
            {
              question_type: 'mcq',
              prompt: 'SI unit of force?',
              options: ['Newton', 'Joule', 'Watt', 'Volt'],
              correct_option_index: 0,
              points: 10,
            },
          ]),
        ]
      );
      const physExamId = physExamCreate.rows[0].r.id;

      await setSessionUser(db, ids.tMathUid);
      const mathExamCreate = await db.query<{ r: { id: string } }>(
        `SELECT public.create_teacher_online_exam($1::uuid, 'Math Quiz M1', 'Algebra quiz', 15, NOW() - INTERVAL '1 hour', NOW() + INTERVAL '12 hours', $2::jsonb) AS r;`,
        [
          ids.gMath,
          JSON.stringify([
            {
              question_type: 'mcq',
              prompt: 'Solve 2x = 10',
              options: ['3', '5', '8', '10'],
              correct_option_index: 1,
              points: 10,
            },
          ]),
        ]
      );
      const mathExamId = mathExamCreate.rows[0].r.id;

      const mathMatCreate = await db.query<{ r: { id: string } }>(
        `SELECT public.create_teacher_learning_material($1::uuid, 'Math Algebra Summary', 'PDF formulas', $2::text, 'algebra.pdf', 2048, 'application/pdf') AS r;`,
        [ids.gMath, `${ids.gMath}/algebra.pdf`]
      );
      const mathMaterialId = mathMatCreate.rows[0].r.id;

      // Student Youssef sees both Physics & Math assignments, exams & Math material
      await setSessionUser(db, ids.youssefUid);
      const sAssigns = await db.query<{
        r: { linked: boolean; assignments: Array<{ id: string; group_id: string; group_name: string; title: string }> };
      }>(`SELECT public.get_student_assignments() AS r;`);
      expect(sAssigns.rows[0].r.assignments.map((a) => a.title).sort()).toEqual(['Math HW 1', 'Physics HW 1']);
      expect(sAssigns.rows[0].r.assignments.find((a) => a.id === ids.mathAssignId)?.group_name).toBe('Math Group M1');

      // Student submits secondary Math assignment
      const mathSub = await db.query<{ r: { saved: boolean; conflict: boolean } }>(
        `SELECT public.submit_student_assignment($1::uuid, $2::text, NULL, NULL, NULL, NULL, 1) AS r;`,
        [ids.mathAssignId, 'x = 5 verified']
      );
      expect(mathSub.rows[0].r.saved).toBe(true);
      expect(mathSub.rows[0].r.conflict).toBe(false);

      // Student sees both exams & Math learning material and submits Math exam
      const sExams = await db.query<{
        r: Array<{ id: string; group_id: string; group_name: string; title: string }>;
      }>(`SELECT public.get_student_online_exams() AS r;`);
      expect(sExams.rows[0].r.map((e) => e.title).sort()).toEqual(['Math Quiz M1', 'Physics Quiz F1']);
      expect(sExams.rows[0].r.find((e) => e.id === mathExamId)?.group_name).toBe('Math Group M1');

      const startMathExam = await db.query<{
        r: { attempt_id: string; questions: Array<{ id: string }> };
      }>(`SELECT public.start_student_exam_attempt($1::uuid) AS r;`, [mathExamId]);
      const qId = startMathExam.rows[0].r.questions[0].id;
      const submitMathExam = await db.query<{ r: { score: number; max_score: number; percentage: number } }>(
        `SELECT public.submit_student_exam_attempt($1::uuid, $2::jsonb) AS r;`,
        [startMathExam.rows[0].r.attempt_id, JSON.stringify({ [qId]: 1 })]
      );
      expect(submitMathExam.rows[0].r.score).toBe(10);
      expect(submitMathExam.rows[0].r.percentage).toBe(100);

      const sMats = await db.query<{ r: Array<{ id: string; group_name: string; title: string }> }>(
        `SELECT public.get_student_learning_materials() AS r;`
      );
      expect(sMats.rows[0].r).toHaveLength(1);
      expect(sMats.rows[0].r[0].group_name).toBe('Math Group M1');

      const dlMat = await db.query<{ r: { material: { bucket_id: string; object_path: string } } }>(
        `SELECT public.authorize_learning_material_download($1::uuid) AS r;`,
        [mathMaterialId]
      );
      expect(dlMat.rows[0].r.material.object_path).toBe(`${ids.gMath}/algebra.pdf`);

      // Group Chat works across both Physics F1 & Math M1, denied in Chemistry C1
      const physChat = await db.query<{ r: { group_id: string } }>(
        `SELECT public.send_group_chat_message($1::uuid, 'Hello Physics F1!') AS r;`,
        [ids.gPhys]
      );
      const mathChat = await db.query<{ r: { group_id: string } }>(
        `SELECT public.send_group_chat_message($1::uuid, 'Hello Math M1!') AS r;`,
        [ids.gMath]
      );
      expect(physChat.rows[0].r.group_id).toBe(ids.gPhys);
      expect(mathChat.rows[0].r.group_id).toBe(ids.gMath);
      await expect(
        db.query(`SELECT public.send_group_chat_message($1::uuid, 'Hi Chemistry');`, [ids.gChem])
      ).rejects.toThrow(/Access denied/i);

      // 3. Math teacher views secondary student records, grades, notes & exam results
      await setSessionUser(db, ids.tMathUid);
      const mathExamResults = await db.query<{
        r: { results: Array<{ student_id: string; attempt_status: string; score: number }> };
      }>(`SELECT public.get_teacher_exam_results($1::uuid) AS r;`, [mathExamId]);
      const yExamRes = mathExamResults.rows[0].r.results.find((r) => r.student_id === ids.youssefId);
      expect(yExamRes?.attempt_status).toBe('submitted');
      expect(yExamRes?.score).toBe(10);

      const mathRecBefore = await db.query<{ r: { student: { id: string } } }>(
        `SELECT public.get_teacher_student_records($1::uuid, $2::uuid) AS r;`,
        [ids.gMath, ids.youssefId]
      );
      expect(mathRecBefore.rows[0].r.student.id).toBe(ids.youssefId);

      await db.query(
        `SELECT public.save_teacher_student_grade($1::uuid, $2::uuid, 'Algebra Midterm', 'quiz'::public.grade_category, 19, 20, (NOW() AT TIME ZONE 'Africa/Cairo')::date, 'Solid work');`,
        [ids.gMath, ids.youssefId]
      );
      await db.query(
        `SELECT public.save_teacher_student_note($1::uuid, $2::uuid, 'Strong participation in Math M1.', TRUE);`,
        [ids.gMath, ids.youssefId]
      );

      // Keep reference to physExamId clean
      expect(physExamId).toBeTruthy();

      // 4. Parent sees BOTH same-day attendances + BOTH groups' assignments with group_name
      await setSessionUser(db, ids.parentUid);
      const pDetails = await db.query<{
        r: {
          attendance: Array<{ group_id: string; group_name: string; status: string }>;
          grades: Array<{ assessment_title: string; score: number }>;
          notes: Array<{ feedback_text: string }>;
        };
      }>(`SELECT public.get_parent_child_details($1::uuid) AS r;`, [ids.youssefId]);
      expect(pDetails.rows[0].r.attendance).toHaveLength(2);
      expect(pDetails.rows[0].r.attendance.map((a) => a.group_name).sort()).toEqual([
        'Math Group M1',
        'Physics Group F1',
      ]);
      expect(pDetails.rows[0].r.grades.some((g) => g.assessment_title === 'Algebra Midterm' && g.score === 19)).toBe(true);
      expect(pDetails.rows[0].r.notes.some((n) => n.feedback_text === 'Strong participation in Math M1.')).toBe(true);

      const pAssigns = await db.query<{
        r: { assignments: Array<{ id: string; group_name: string; title: string }> };
      }>(`SELECT public.get_parent_child_assignments($1::uuid) AS r;`, [ids.youssefId]);
      expect(pAssigns.rows[0].r.assignments).toHaveLength(2);
      expect(pAssigns.rows[0].r.assignments.map((a) => a.group_name).sort()).toEqual([
        'Math Group M1',
        'Physics Group F1',
      ]);
    } finally {
      await db.close();
    }
  });
});
