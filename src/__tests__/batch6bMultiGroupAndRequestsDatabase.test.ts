import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import { getNumericGradeLevel, ALL_ACADEMIC_GRADES } from '../constants/academicCatalog';
import path from 'path';

describe('Batch 6B Database Execution: Multi-Group Enrollments, Same-Grade Enforcement & Group Requests (PGlite)', () => {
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
      adminUid: 'a0000000-0000-4000-8000-000000000601',
      teacher1Uid: 'b0000000-0000-4000-8000-000000000601',
      teacher2Uid: 'b0000000-0000-4000-8000-000000000602',
      student1Uid: 'c0000000-0000-4000-8000-000000000601',
      student2Uid: 'c0000000-0000-4000-8000-000000000602',
      parentUid: 'd0000000-0000-4000-8000-000000000601',
      teacher1Id: 'e0000000-0000-4000-8000-000000000601',
      teacher2Id: 'e0000000-0000-4000-8000-000000000602',
      gPhys3: 'f0000000-0000-4000-8000-000000000601',
      gMath3: 'f0000000-0000-4000-8000-000000000602',
      gChem3Cap1: 'f0000000-0000-4000-8000-000000000603',
      gBio2: 'f0000000-0000-4000-8000-000000000604',
      gChem3Open: 'f0000000-0000-4000-8000-000000000605',
      gPhys3B: 'f0000000-0000-4000-8000-000000000606',
      gPhys3CAr: 'f0000000-0000-4000-8000-000000000607',
      gPhysUnknown: 'f0000000-0000-4000-8000-000000000608',
      student1Id: '10000000-0000-4000-8000-000000000601',
      student2Id: '10000000-0000-4000-8000-000000000602',
      student3Id: '10000000-0000-4000-8000-000000000603',
    };

    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES
        ('${ids.adminUid}', 'admin6b@edutrack.local'),
        ('${ids.teacher1Uid}', 't1_6b@edutrack.local'),
        ('${ids.teacher2Uid}', 't2_6b@edutrack.local'),
        ('${ids.student1Uid}', 's1_6b@edutrack.local'),
        ('${ids.student2Uid}', 's2_6b@edutrack.local'),
        ('${ids.parentUid}', 'p1_6b@edutrack.local');

      INSERT INTO public.profiles (id, email, full_name, role) VALUES
        ('${ids.adminUid}', 'admin6b@edutrack.local', 'Admin 6B', 'admin'),
        ('${ids.teacher1Uid}', 't1_6b@edutrack.local', 'Mr. Rami', 'teacher'),
        ('${ids.teacher2Uid}', 't2_6b@edutrack.local', 'Ms. Salma', 'teacher'),
        ('${ids.student1Uid}', 's1_6b@edutrack.local', 'Youssef Tariq', 'student'),
        ('${ids.student2Uid}', 's2_6b@edutrack.local', 'Laila Adel', 'student'),
        ('${ids.parentUid}', 'p1_6b@edutrack.local', 'Tariq Guardian', 'parent');

      INSERT INTO public.teachers (id, full_name, subject, email) VALUES
        ('${ids.teacher1Id}', 'Mr. Rami', 'Physics', 't1_6b@edutrack.local'),
        ('${ids.teacher2Id}', 'Ms. Salma', 'Mathematics', 't2_6b@edutrack.local');

      INSERT INTO public.groups (id, name, grade_level, subject, teacher_id, capacity) VALUES
        ('${ids.gPhys3}', 'Physics S3', 'Secondary 3', 'Physics', '${ids.teacher1Id}', 30),
        ('${ids.gMath3}', 'Math S3', 'Secondary 3', 'Mathematics', '${ids.teacher2Id}', 30),
        ('${ids.gChem3Cap1}', 'Chem S3 Small', 'Secondary 3', 'Chemistry', '${ids.teacher1Id}', 1),
        ('${ids.gBio2}', 'Biology S2', 'Secondary 2', 'Biology', '${ids.teacher1Id}', 30),
        ('${ids.gChem3Open}', 'Chemistry S3 Open', 'Secondary 3', 'Chemistry', '${ids.teacher1Id}', 25),
        ('${ids.gPhys3B}', 'Physics S3 Morning', 'Secondary 3', 'Physics', '${ids.teacher1Id}', 30),
        ('${ids.gPhys3CAr}', 'فيزياء ثالثة مسائي', 'Secondary 3', 'الفيزياء', '${ids.teacher1Id}', 30),
        ('${ids.gPhysUnknown}', 'Physics Unknown Grade', 'Unspecified', 'Physics', '${ids.teacher1Id}', 30);

      INSERT INTO public.students (id, full_name, student_code, grade_level, group_id, qr_code_hash, status) VALUES
        ('${ids.student1Id}', 'Youssef Tariq', 'ET-6B-1', 'Secondary 3', '${ids.gPhys3}', 'QR-6B-1', 'active'),
        ('${ids.student2Id}', 'Laila Adel', 'ET-6B-2', 'Secondary 2', '${ids.gBio2}', 'QR-6B-2', 'active'),
        ('${ids.student3Id}', 'Kareem Samy', 'ET-6B-3', 'Secondary 3', '${ids.gChem3Cap1}', 'QR-6B-3', 'active');
    `);

    await setSessionUser(db, ids.adminUid);
    await db.query(`SELECT public.link_teacher_account($1::uuid, $2::uuid);`, [ids.teacher1Id, ids.teacher1Uid]);
    await db.query(`SELECT public.link_teacher_account($1::uuid, $2::uuid);`, [ids.teacher2Id, ids.teacher2Uid]);
    await db.query(`SELECT public.link_student_account($1::uuid, $2::uuid);`, [ids.student1Id, ids.student1Uid]);
    await db.query(`SELECT public.link_student_account($1::uuid, $2::uuid);`, [ids.student2Id, ids.student2Uid]);
    await db.query(`SELECT public.link_parent_student($1::uuid, $2::uuid);`, [ids.parentUid, ids.student1Id]);

    const r1 = await db.query<{ r: { id: string } }>(
      `SELECT public.admin_upsert_room(NULL, 'Hall 1', 30, 'Floor 1', true, true, 'smartboard') AS r;`
    );
    const room1Id = r1.rows[0].r.id;
    await db.query(
      `SELECT public.admin_upsert_class_session(NULL, $1::uuid, $2::uuid, 0::smallint, '16:00'::time, '17:30'::time, 'Phys Sun');`,
      [ids.gPhys3, room1Id]
    );
    await db.query(
      `SELECT public.admin_upsert_class_session(NULL, $1::uuid, $2::uuid, 2::smallint, '18:00'::time, '19:30'::time, 'Math Tue');`,
      [ids.gMath3, room1Id]
    );

    await db.exec(`RESET ROLE;`);
    return ids;
  }

  it('1. Enrolls a student in multiple same-grade groups, syncs counts/rosters/portals/schedules, and promotes remaining group on delete', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);
      await setSessionUser(db, ids.adminUid);

      // Enroll Youssef in Physics S3 + Math S3
      const setRes = await db.query<{
        r: { student_id: string; group_id: string; groups: Array<{ id: string; name: string }> };
      }>(`SELECT public.admin_set_student_groups($1::uuid, ARRAY[$2::uuid, $3::uuid]) AS r;`, [
        ids.student1Id,
        ids.gPhys3,
        ids.gMath3,
      ]);
      expect(setRes.rows[0].r.group_id).toBe(ids.gPhys3);
      expect(setRes.rows[0].r.groups.map((g) => g.name)).toEqual(['Physics S3', 'Math S3']);

      // Group enrolled counts updated across both groups
      const countsRes = await db.query<{ id: string; enrolled_count: number }>(
        `SELECT id, enrolled_count FROM public.groups WHERE id IN ($1::uuid, $2::uuid) ORDER BY name;`,
        [ids.gMath3, ids.gPhys3]
      );
      expect(countsRes.rows.every((r) => Number(r.enrolled_count) === 1)).toBe(true);

      // admin_list_student_enrollments returns both groups for student1
      const enrRes = await db.query<{ r: Array<{ student_id: string; groups: Array<{ id: string }> }> }>(
        `SELECT public.admin_list_student_enrollments() AS r;`
      );
      const yEnr = enrRes.rows[0].r.find((item) => item.student_id === ids.student1Id);
      expect(yEnr?.groups.map((g) => g.id).sort()).toEqual([ids.gPhys3, ids.gMath3].sort());

      // Teacher 2 (Math S3) sees Youssef in Math S3 roster even though primary is Physics S3
      await setSessionUser(db, ids.teacher2Uid);
      const t2Roster = await db.query<{ r: { students: Array<{ id: string }> } }>(
        `SELECT public.get_teacher_group_students($1::uuid) AS r;`,
        [ids.gMath3]
      );
      expect(t2Roster.rows[0].r.students.some((s) => s.id === ids.student1Id)).toBe(true);

      // Student portal returns both groups + combined sessions from both groups
      await setSessionUser(db, ids.student1Uid);
      const stPortal = await db.query<{
        r: { student: { group: { id: string }; groups: Array<{ id: string; name: string }> } };
      }>(`SELECT public.get_student_portal_data() AS r;`);
      expect(stPortal.rows[0].r.student.group.id).toBe(ids.gPhys3);
      expect(stPortal.rows[0].r.student.groups.map((g) => g.name).sort()).toEqual(['Math S3', 'Physics S3']);

      const stSched = await db.query<{ r: Array<{ group_id: string }> }>(
        `SELECT public.get_student_weekly_schedule() AS r;`
      );
      expect(stSched.rows[0].r.map((s) => s.group_id).sort()).toEqual([ids.gPhys3, ids.gMath3].sort());

      // Parent portal children + details + combined weekly schedule show both groups
      await setSessionUser(db, ids.parentUid);
      const parChildren = await db.query<{ r: { children: Array<{ id: string; groups: Array<{ name: string }> }> } }>(
        `SELECT public.get_parent_portal_children() AS r;`
      );
      expect(parChildren.rows[0].r.children[0].groups.map((g) => g.name).sort()).toEqual(['Math S3', 'Physics S3']);

      const parDetails = await db.query<{ r: { child: { groups: Array<{ name: string }> } } }>(
        `SELECT public.get_parent_child_details($1::uuid) AS r;`,
        [ids.student1Id]
      );
      expect(parDetails.rows[0].r.child.groups.map((g) => g.name).sort()).toEqual(['Math S3', 'Physics S3']);

      const parSched = await db.query<{ r: Array<{ group_id: string }> }>(
        `SELECT public.get_parent_child_weekly_schedule($1::uuid) AS r;`,
        [ids.student1Id]
      );
      expect(parSched.rows[0].r.map((s) => s.group_id).sort()).toEqual([ids.gPhys3, ids.gMath3].sort());

      // Deleting Physics S3 promotes remaining Math S3 cleanly onto students.group_id
      await setSessionUser(db, ids.adminUid);
      await db.query(`SELECT public.admin_delete_group($1::uuid);`, [ids.gPhys3]);

      const stAfter = await db.query<{ group_id: string | null }>(
        `SELECT group_id FROM public.students WHERE id = $1::uuid;`,
        [ids.student1Id]
      );
      expect(stAfter.rows[0].group_id).toBe(ids.gMath3);
    } finally {
      await db.close();
    }
  });

  it('2. Strictly enforces same grade level (GRADE_LEVEL_MISMATCH) and capacity caps across multi-group & update flows', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);
      await setSessionUser(db, ids.adminUid);

      // Cannot enroll Secondary 3 student into Secondary 2 group via admin_set_student_groups
      await expect(
        db.query(`SELECT public.admin_set_student_groups($1::uuid, ARRAY[$2::uuid, $3::uuid]);`, [
          ids.student1Id,
          ids.gPhys3,
          ids.gBio2,
        ])
      ).rejects.toThrow(/GRADE_LEVEL_MISMATCH/);

      // Cannot move Secondary 3 student into Secondary 2 group via admin_update_student
      await expect(
        db.query(
          `SELECT public.admin_update_student($1::uuid, 'Youssef Tariq', 'Secondary 3', $2::uuid, NULL, NULL);`,
          [ids.student1Id, ids.gBio2]
        )
      ).rejects.toThrow(/GRADE_LEVEL_MISMATCH/);

      // Cannot enroll into a full group (capacity 1 already held by student3)
      await expect(
        db.query(`SELECT public.admin_set_student_groups($1::uuid, ARRAY[$2::uuid, $3::uuid]);`, [
          ids.student1Id,
          ids.gPhys3,
          ids.gChem3Cap1,
        ])
      ).rejects.toThrow(/GROUP_CAPACITY_FULL/);
    } finally {
      await db.close();
    }
  });

  it('3. Runs student_group_requests workflow end-to-end with transfer swap, makeup rejection, parent visibility, and notifications', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);
      await setSessionUser(db, ids.student1Uid);

      // Available transfer options only include Secondary 3 groups of the SAME subject (exclude Math, Chemistry, Biology S2, and unknown grade)
      const availRes = await db.query<{ r: Array<{ id: string; is_enrolled: boolean }> }>(
        `SELECT public.get_student_available_transfer_groups() AS r;`
      );
      const availIds = availRes.rows[0].r.map((g) => g.id);
      expect(availIds).toContain(ids.gPhys3B);
      expect(availIds).toContain(ids.gPhys3CAr);
      expect(availIds).not.toContain(ids.gMath3);
      expect(availIds).not.toContain(ids.gChem3Open);
      expect(availIds).not.toContain(ids.gBio2);
      expect(availIds).not.toContain(ids.gPhysUnknown);

      // Rejects cross-grade, fail-closed unknown-grade, and cross-subject requests
      await expect(
        db.query(
          `SELECT public.submit_student_group_request('permanent_transfer', $1::uuid, $2::uuid, 'Wrong grade', NULL);`,
          [ids.gPhys3, ids.gBio2]
        )
      ).rejects.toThrow(/GRADE_LEVEL_MISMATCH/);

      await expect(
        db.query(
          `SELECT public.submit_student_group_request('permanent_transfer', $1::uuid, $2::uuid, 'Unknown grade target', NULL);`,
          [ids.gPhys3, ids.gPhysUnknown]
        )
      ).rejects.toThrow(/GRADE_LEVEL_MISMATCH/);

      await expect(
        db.query(
          `SELECT public.submit_student_group_request('permanent_transfer', $1::uuid, $2::uuid, 'Cross subject transfer', NULL);`,
          [ids.gPhys3, ids.gMath3]
        )
      ).rejects.toThrow(/SUBJECT_MISMATCH/);

      await expect(
        db.query(
          `SELECT public.submit_student_group_request('temporary_makeup', $1::uuid, $2::uuid, 'Cross subject makeup', '2026-12-06'::date);`,
          [ids.gPhys3, ids.gChem3Open]
        )
      ).rejects.toThrow(/SUBJECT_MISMATCH/);

      // Rejects identical from/to group AND rejects already-enrolled target group
      await expect(
        db.query(
          `SELECT public.submit_student_group_request('permanent_transfer', $1::uuid, $1::uuid, 'Same group', NULL);`,
          [ids.gPhys3]
        )
      ).rejects.toThrow(/Target group must differ/);

      await expect(
        db.query(
          `SELECT public.submit_student_group_request('permanent_transfer', NULL, $1::uuid, 'Already enrolled group', NULL);`,
          [ids.gPhys3]
        )
      ).rejects.toThrow(/ALREADY_ENROLLED:/);

      // Submit valid same-subject permanent transfer (Physics -> Physics S3 Morning) + Arabic-aliased temporary makeup (Physics -> الفيزياء)
      const trRes = await db.query<{ r: { id: string; status: string } }>(
        `SELECT public.submit_student_group_request('permanent_transfer', $1::uuid, $2::uuid, 'Lab conflict on Sunday', NULL) AS r;`,
        [ids.gPhys3, ids.gPhys3B]
      );
      const transferId = trRes.rows[0].r.id;
      expect(trRes.rows[0].r.status).toBe('pending');

      const mkRes = await db.query<{ r: { id: string; status: string } }>(
        `SELECT public.submit_student_group_request('temporary_makeup', $1::uuid, $2::uuid, 'Family travel', '2026-12-06'::date) AS r;`,
        [ids.gPhys3, ids.gPhys3CAr]
      );
      const makeupId = mkRes.rows[0].r.id;
      expect(mkRes.rows[0].r.status).toBe('pending');

      const myReqs = await db.query<{ r: Array<{ id: string }> }>(
        `SELECT public.get_my_student_group_requests() AS r;`
      );
      expect(myReqs.rows[0].r.length).toBe(2);

      // Non-admin cannot review
      await expect(
        db.query(`SELECT public.admin_review_group_request($1::uuid, 'approved', NULL);`, [transferId])
      ).rejects.toThrow(/Unauthorized/i);

      // Parent can see student1's requests, but NOT unlinked student2
      await setSessionUser(db, ids.parentUid);
      const parReqs = await db.query<{ r: Array<{ id: string }> }>(
        `SELECT public.get_parent_child_group_requests($1::uuid) AS r;`,
        [ids.student1Id]
      );
      expect(parReqs.rows[0].r.length).toBe(2);
      await expect(
        db.query(`SELECT public.get_parent_child_group_requests($1::uuid) AS r;`, [ids.student2Id])
      ).rejects.toThrow(/Unauthorized|linked/i);

      // Admin lists pending, approves transfer (swapping Physics -> Physics S3 Morning)
      await setSessionUser(db, ids.adminUid);
      const adminPending = await db.query<{ r: Array<{ id: string }> }>(
        `SELECT public.admin_list_group_requests('pending') AS r;`
      );
      expect(adminPending.rows[0].r.length).toBe(2);

      // If pending target group's subject is drifted to Chemistry before admin approval, approval is blocked with SUBJECT_MISMATCH while rejection still works
      await db.exec(`RESET ROLE;`);
      await db.query(`UPDATE public.groups SET subject = 'Chemistry' WHERE id = $1::uuid;`, [ids.gPhys3CAr]);
      await setSessionUser(db, ids.adminUid);

      await expect(
        db.query(`SELECT public.admin_review_group_request($1::uuid, 'approved', 'Should fail') AS r;`, [makeupId])
      ).rejects.toThrow(/SUBJECT_MISMATCH/);

      const rejRes = await db.query<{ r: { status: string; admin_response_note: string } }>(
        `SELECT public.admin_review_group_request($1::uuid, 'rejected', 'Session full') AS r;`,
        [makeupId]
      );
      expect(rejRes.rows[0].r.status).toBe('rejected');

      // Admin approves transfer (swapping Physics -> Physics S3 Morning)
      const appRes = await db.query<{ r: { status: string; admin_response_note: string } }>(
        `SELECT public.admin_review_group_request($1::uuid, 'approved', 'Transfer confirmed') AS r;`,
        [transferId]
      );
      expect(appRes.rows[0].r.status).toBe('approved');
      expect(appRes.rows[0].r.admin_response_note).toBe('Transfer confirmed');

      // Check student enrollment swapped cleanly
      const enrAfter = await db.query<{ group_id: string }>(
        `SELECT group_id FROM public.student_group_enrollments WHERE student_id = $1::uuid;`,
        [ids.student1Id]
      );
      expect(enrAfter.rows.map((r) => r.group_id)).toEqual([ids.gPhys3B]);

      // Check notifications dispatched for both student & parent under category 'group_request'
      await setSessionUser(db, ids.student1Uid);
      const stuNotifs = await db.query<{ r: { notifications: Array<{ category: string }> } }>(
        `SELECT public.get_my_notifications(20) AS r;`
      );
      expect(stuNotifs.rows[0].r.notifications.filter((n) => n.category === 'group_request').length).toBe(2);

      await setSessionUser(db, ids.parentUid);
      const parNotifs = await db.query<{ r: { notifications: Array<{ category: string }> } }>(
        `SELECT public.get_my_notifications(20) AS r;`
      );
      expect(parNotifs.rows[0].r.notifications.filter((n) => n.category === 'group_request').length).toBe(2);
    } finally {
      await db.close();
    }
  });

  it('4. Enforces known catalog subjects, three-way grade match, and active source-group enrollment at approval while allowing rejection of stale requests', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);
      const gUnknownSubj = 'f0000000-0000-4000-8000-000000000691';
      const gUnknownSubj2 = 'f0000000-0000-4000-8000-000000000692';
      const gPhys3Alt = 'f0000000-0000-4000-8000-000000000693';

      await db.exec(`RESET ROLE;`);
      await db.exec(`
        INSERT INTO public.groups (id, name, grade_level, subject, teacher_id, capacity) VALUES
          ('${gUnknownSubj}', 'Robotics A', 'Secondary 3', 'Robotics Club', '${ids.teacher1Id}', 30),
          ('${gUnknownSubj2}', 'Robotics B', 'Secondary 3', 'Robotics Club', '${ids.teacher1Id}', 30),
          ('${gPhys3Alt}', 'Physics S3 Extra', 'Secondary 3', 'Physics', '${ids.teacher1Id}', 30);
      `);

      // Enroll student1 in Physics S3 + Robotics A (non-catalog subject)
      await setSessionUser(db, ids.adminUid);
      await db.query(`SELECT public.admin_set_student_groups($1::uuid, $2::uuid[]);`, [
        ids.student1Id,
        [ids.gPhys3, gUnknownSubj],
      ]);

      // 1. Unknown/non-catalog subject target is excluded from discovery and rejected at submit
      await setSessionUser(db, ids.student1Uid);
      const availRes = await db.query<{ r: Array<{ id: string }> }>(
        `SELECT public.get_student_available_transfer_groups() AS r;`
      );
      const availIds = availRes.rows[0].r.map((g) => g.id);
      expect(availIds).toContain(ids.gPhys3CAr);
      expect(availIds).not.toContain(gUnknownSubj2);

      await expect(
        db.query(
          `SELECT public.submit_student_group_request('permanent_transfer', $1::uuid, $2::uuid, 'Unknown subject', NULL);`,
          [gUnknownSubj, gUnknownSubj2]
        )
      ).rejects.toThrow(/SUBJECT_MISMATCH/);

      // Submit valid Physics -> الفيزياء makeup AND Physics -> Physics S3 Morning transfer
      const mkRes = await db.query<{ r: { id: string } }>(
        `SELECT public.submit_student_group_request('temporary_makeup', $1::uuid, $2::uuid, 'Makeup', '2026-12-10'::date) AS r;`,
        [ids.gPhys3, ids.gPhys3CAr]
      );
      const makeupId = mkRes.rows[0].r.id;

      const trRes = await db.query<{ r: { id: string } }>(
        `SELECT public.submit_student_group_request('permanent_transfer', $1::uuid, $2::uuid, 'Transfer', NULL) AS r;`,
        [ids.gPhys3, ids.gPhys3B]
      );
      const transferId = trRes.rows[0].r.id;

      // 2. If student is no longer enrolled in from_group (stale enrollment), approval fails with STALE_ENROLLMENT without changing membership
      await setSessionUser(db, ids.adminUid);
      await db.query(`SELECT public.admin_set_student_groups($1::uuid, $2::uuid[]);`, [
        ids.student1Id,
        [gPhys3Alt],
      ]);

      await expect(
        db.query(`SELECT public.admin_review_group_request($1::uuid, 'approved', 'Stale') AS r;`, [transferId])
      ).rejects.toThrow(/STALE_ENROLLMENT/);

      const enrAfterStale = await db.query<{ group_id: string }>(
        `SELECT group_id FROM public.student_group_enrollments WHERE student_id = $1::uuid;`,
        [ids.student1Id]
      );
      expect(enrAfterStale.rows.map((r) => r.group_id)).toEqual([gPhys3Alt]);

      // 3. Admin can still reject the stale request cleanly without mutating membership
      const rejRes = await db.query<{ r: { status: string } }>(
        `SELECT public.admin_review_group_request($1::uuid, 'rejected', 'No longer in source group') AS r;`,
        [transferId]
      );
      expect(rejRes.rows[0].r.status).toBe('rejected');

      // 4. If source group grade drifts or is archived before approval, approval is blocked while rejection remains allowed
      await db.exec(`RESET ROLE;`);
      await db.query(`UPDATE public.groups SET grade_level = 'Secondary 2' WHERE id = $1::uuid;`, [ids.gPhys3]);
      await setSessionUser(db, ids.adminUid);
      await db.query(`SELECT public.admin_set_student_groups($1::uuid, $2::uuid[]);`, [
        ids.student1Id,
        [gPhys3Alt],
      ]);
      await expect(
        db.query(`SELECT public.admin_review_group_request($1::uuid, 'approved', 'Bad source') AS r;`, [makeupId])
      ).rejects.toThrow(/STALE_ENROLLMENT|GRADE_LEVEL_MISMATCH/);

      const rejMakeup = await db.query<{ r: { status: string } }>(
        `SELECT public.admin_review_group_request($1::uuid, 'rejected', 'Stale makeup') AS r;`,
        [makeupId]
      );
      expect(rejMakeup.rows[0].r.status).toBe('rejected');
    } finally {
      await db.close();
    }
  });
  it('matches catalog labels in both languages and rejects numbers embedded in unknown grade labels', async () => {
    const db = await createMigratedDb();
    try {
      const labels: Array<[string, number | null]> = [
        ...ALL_ACADEMIC_GRADES.flatMap(g => [g.value, g.en, g.ar].map(label => [label, g.numericLevel] as [string, number])),
        ['12', 12], ['Grade ١٢', 12], ['sec 3', 12], ['أولى ثانوي', 10],
        ['Unassigned batch 12', null], ['Primary 1 (Grade 12)', null], ['Grade 13', null],
      ];
      for (const [label, expected] of labels) {
        const result = await db.query<{ level: number | null }>('SELECT public.normalize_grade_level_number($1) AS level', [label]);
        expect(result.rows[0].level, label).toBe(expected);
        expect(getNumericGradeLevel(label), label).toBe(expected);
      }
    } finally {
      await db.close();
    }
  });

  it('keeps the replacement primary group when the original group of a pending transfer is deleted', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);
      await setSessionUser(db, ids.student1Uid);
      const pending = await db.query<{ id: string }>(
        "SELECT public.submit_student_group_request('permanent_transfer', $1, $2, 'QA transfer', NULL)->>'id' AS id",
        [ids.gPhys3, ids.gPhys3B]
      );
      const id = pending.rows[0].id;
      await setSessionUser(db, ids.adminUid);
      await db.query('SELECT public.admin_set_student_groups($1, $2::uuid[])', [ids.student1Id, [ids.gPhys3CAr]]);
      await db.exec('RESET ROLE');
      await db.query('DELETE FROM public.groups WHERE id = $1', [ids.gPhys3]);
      await setSessionUser(db, ids.adminUid);
      await expect(db.query("SELECT public.admin_review_group_request($1,'approved', NULL)", [id])).rejects.toThrow(/STALE_ENROLLMENT/);
      const groups = await db.query('SELECT group_id FROM public.student_group_enrollments WHERE student_id = $1', [ids.student1Id]);
      expect(groups.rows).toEqual([{ group_id: ids.gPhys3CAr }]);
      await db.query("SELECT public.admin_review_group_request($1,'rejected', NULL)", [id]);
    } finally {
      await db.close();
    }
  });

  it('7. Enforces anti-crowding request caps: max 1 pending permanent transfer per source group and max 2 total pending requests per student', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);
      const gPhys3D = 'f0000000-0000-4000-8000-000000000609';

      await db.exec(`
        RESET ROLE;
        INSERT INTO public.groups (id, name, grade_level, subject, teacher_id, capacity)
        VALUES ('${gPhys3D}', 'Physics S3 Weekend', 'Secondary 3', 'Physics', '${ids.teacher2Id}', 30);
      `);

      // 1. Student submits 1 permanent transfer out of gPhys3 -> gPhys3B (pending = 1)
      await setSessionUser(db, ids.student1Uid);
      const req1 = await db.query<{ r: { id: string; status: string } }>(
        `SELECT public.submit_student_group_request('permanent_transfer', $1::uuid, $2::uuid, 'Morning slot better', NULL) AS r;`,
        [ids.gPhys3, ids.gPhys3B]
      );
      expect(req1.rows[0].r.status).toBe('pending');

      // 2. Trying a 2nd simultaneous permanent transfer out of the SAME source group gPhys3 fails with PENDING_TRANSFER_ALREADY_EXISTS
      await expect(
        db.query(
          `SELECT public.submit_student_group_request('permanent_transfer', $1::uuid, $2::uuid, 'Trying second simultaneous transfer', NULL);`,
          [ids.gPhys3, ids.gPhys3CAr]
        )
      ).rejects.toThrow(/PENDING_TRANSFER_ALREADY_EXISTS/);

      // 3. Submitting 1 temporary makeup to gPhys3CAr succeeds (total pending = 2)
      const req2 = await db.query<{ r: { id: string; status: string } }>(
        `SELECT public.submit_student_group_request('temporary_makeup', $1::uuid, $2::uuid, 'Travel this week', '2026-12-08'::date) AS r;`,
        [ids.gPhys3, ids.gPhys3CAr]
      );
      expect(req2.rows[0].r.status).toBe('pending');

      // 4. Trying a 3rd pending request (even temporary_makeup to gPhys3D) hits MAX_PENDING_REQUESTS_REACHED
      await expect(
        db.query(
          `SELECT public.submit_student_group_request('temporary_makeup', $1::uuid, $2::uuid, 'Third pending request blocked', '2026-12-09'::date);`,
          [ids.gPhys3, gPhys3D]
        )
      ).rejects.toThrow(/MAX_PENDING_REQUESTS_REACHED/);

      // 5. Once admin reviews (rejects) req2, pending count drops to 1 and student can submit again
      await setSessionUser(db, ids.adminUid);
      await db.query(
        `SELECT public.admin_review_group_request($1::uuid, 'rejected', 'Full that day');`,
        [req2.rows[0].r.id]
      );

      await setSessionUser(db, ids.student1Uid);
      const req3 = await db.query<{ r: { id: string; status: string } }>(
        `SELECT public.submit_student_group_request('temporary_makeup', $1::uuid, $2::uuid, 'Weekend makeup after slot freed', '2026-12-09'::date) AS r;`,
        [ids.gPhys3, gPhys3D]
      );
      expect(req3.rows[0].r.status).toBe('pending');
    } finally {
      await db.close();
    }
  });

  it('8. Supports enrolling one student in TWO groups of the SAME subject with independent attendance, grades, portals, and selective transfer', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);

      // Reassign gPhys3B to teacher2Id and gPhys3CAr to teacher2Id, and create rooms + active today Cairo sessions for gPhys3 & gPhys3B
      await db.exec(`
        RESET ROLE;
        UPDATE public.groups SET teacher_id = '${ids.teacher2Id}' WHERE id = '${ids.gPhys3B}';
        DO $$
        DECLARE
          v_dow SMALLINT := EXTRACT(DOW FROM (NOW() AT TIME ZONE 'Africa/Cairo')::DATE)::SMALLINT;
          v_now TIME := (NOW() AT TIME ZONE 'Africa/Cairo')::TIME;
          v_start TIME := GREATEST('00:02:00'::TIME, LEAST('23:45:00'::TIME, v_now - INTERVAL '2 minutes'));
          v_end TIME := LEAST('23:59:00'::TIME, v_start + INTERVAL '30 minutes');
          v_room_a UUID;
          v_room_b UUID;
        BEGIN
          INSERT INTO public.rooms (name, capacity, is_active) VALUES ('SameSubj Hall A', 40, TRUE) RETURNING id INTO v_room_a;
          INSERT INTO public.rooms (name, capacity, is_active) VALUES ('SameSubj Hall B', 40, TRUE) RETURNING id INTO v_room_b;
          INSERT INTO public.class_sessions (group_id, room_id, day_of_week, start_time, end_time) VALUES
            ('${ids.gPhys3}', v_room_a, v_dow, v_start, v_end),
            ('${ids.gPhys3B}', v_room_b, v_dow, v_start, v_end);
        END $$;
      `);

      // Admin enrolls Youssef in BOTH Physics S3 and Physics S3 Morning (same subject = Physics!)
      await setSessionUser(db, ids.adminUid);
      const setBoth = await db.query<{ r: { groups: Array<{ id: string; name: string }> } }>(
        `SELECT public.admin_set_student_groups($1::uuid, ARRAY[$2::uuid, $3::uuid]) AS r;`,
        [ids.student1Id, ids.gPhys3, ids.gPhys3B]
      );
      expect(setBoth.rows[0].r.groups.map((g) => g.id).sort()).toEqual([ids.gPhys3, ids.gPhys3B].sort());

      // Teacher 1 sees Youssef in Physics S3, scans QR & records grade 19/20
      await setSessionUser(db, ids.teacher1Uid);
      const t1Students = await db.query<{ r: { students: Array<{ id: string }> } }>(
        `SELECT public.get_teacher_group_students($1::uuid) AS r;`,
        [ids.gPhys3]
      );
      expect(t1Students.rows[0].r.students.some((s) => s.id === ids.student1Id)).toBe(true);
      const qr1 = await db.query<{ r: { success: boolean; code: string } }>(
        `SELECT public.record_teacher_qr_attendance('QR-6B-1', $1::uuid) AS r;`,
        [ids.gPhys3]
      );
      expect(qr1.rows[0].r.code).toBe('RECORDED');
      await db.query(
        `SELECT public.save_teacher_student_grade($1::uuid, $2::uuid, 'Physics A Quiz', 'quiz'::public.grade_category, 19, 20, CURRENT_DATE, NULL);`,
        [ids.gPhys3, ids.student1Id]
      );

      // Teacher 2 sees Youssef in Physics S3 Morning, scans QR on the SAME DAY & records grade 17/20
      await setSessionUser(db, ids.teacher2Uid);
      const t2Students = await db.query<{ r: { students: Array<{ id: string }> } }>(
        `SELECT public.get_teacher_group_students($1::uuid) AS r;`,
        [ids.gPhys3B]
      );
      expect(t2Students.rows[0].r.students.some((s) => s.id === ids.student1Id)).toBe(true);
      const qr2 = await db.query<{ r: { success: boolean; code: string } }>(
        `SELECT public.record_teacher_qr_attendance('QR-6B-1', $1::uuid) AS r;`,
        [ids.gPhys3B]
      );
      expect(qr2.rows[0].r.code).toBe('RECORDED');
      await db.query(
        `SELECT public.save_teacher_student_grade($1::uuid, $2::uuid, 'Physics B Quiz', 'quiz'::public.grade_category, 17, 20, CURRENT_DATE, NULL);`,
        [ids.gPhys3B, ids.student1Id]
      );

      // Student & Parent portals both reflect BOTH same-subject groups, 2 attendance logs, and 2 grades
      await setSessionUser(db, ids.student1Uid);
      const stuPortal = await db.query<{
        r: {
          student: { groups: Array<{ id: string }> };
          attendance: Array<{ id: string }>;
          grades: Array<{ assessment_title: string; score: number }>;
        };
      }>(`SELECT public.get_student_portal_data() AS r;`);
      expect(stuPortal.rows[0].r.student.groups).toHaveLength(2);
      expect(stuPortal.rows[0].r.attendance).toHaveLength(2);
      expect(stuPortal.rows[0].r.grades.map((g) => g.assessment_title).sort()).toEqual([
        'Physics A Quiz',
        'Physics B Quiz',
      ]);

      await setSessionUser(db, ids.parentUid);
      const parChildren = await db.query<{ r: { children: Array<{ groups: Array<{ id: string }> }> } }>(
        `SELECT public.get_parent_portal_children() AS r;`
      );
      expect(parChildren.rows[0].r.children[0].groups).toHaveLength(2);

      // Transfer ONLY gPhys3B -> gPhys3CAr while preserving enrollment in gPhys3
      await setSessionUser(db, ids.student1Uid);
      const trRes = await db.query<{ r: { id: string } }>(
        `SELECT public.submit_student_group_request('permanent_transfer', $1::uuid, $2::uuid, 'Switch 2nd physics slot', NULL) AS r;`,
        [ids.gPhys3B, ids.gPhys3CAr]
      );

      await setSessionUser(db, ids.adminUid);
      await db.query(
        `SELECT public.admin_review_group_request($1::uuid, 'approved', 'Moved second Physics slot');`,
        [trRes.rows[0].r.id]
      );

      await db.exec(`RESET ROLE;`);
      const finalEnr = await db.query<{ group_id: string }>(
        `SELECT group_id FROM public.student_group_enrollments WHERE student_id = $1::uuid;`,
        [ids.student1Id]
      );
      expect(finalEnr.rows.map((r) => r.group_id).sort()).toEqual([ids.gPhys3, ids.gPhys3CAr].sort());
    } finally {
      await db.close();
    }
  });

});
