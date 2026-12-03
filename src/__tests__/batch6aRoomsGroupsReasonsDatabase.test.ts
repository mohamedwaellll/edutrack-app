import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import path from 'path';

describe('Batch 6A Database Execution: Rooms Specs, Capacity Enforcement, Delete Group, Suspension Reasons & Enriched Details (PGlite)', () => {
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
      teacherUid: 'b0000000-0000-4000-8000-000000000601',
      student1Uid: 'c0000000-0000-4000-8000-000000000601',
      parentUid: 'd0000000-0000-4000-8000-000000000601',
      teacherId: 'e0000000-0000-4000-8000-000000000601',
      groupId: 'f0000000-0000-4000-8000-000000000601',
      student1Id: '10000000-0000-4000-8000-000000000601',
    };

    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES
        ('${ids.adminUid}', 'admin6a@edutrack.local'),
        ('${ids.teacherUid}', 'teacher6a@edutrack.local'),
        ('${ids.student1Uid}', 'student6a@edutrack.local'),
        ('${ids.parentUid}', 'parent6a@edutrack.local');

      INSERT INTO public.profiles (id, email, full_name, role) VALUES
        ('${ids.adminUid}', 'admin6a@edutrack.local', 'Admin 6A', 'admin'),
        ('${ids.teacherUid}', 'teacher6a@edutrack.local', 'Mr. Rami 6A', 'teacher'),
        ('${ids.student1Uid}', 'student6a@edutrack.local', 'Youssef 6A', 'student'),
        ('${ids.parentUid}', 'parent6a@edutrack.local', 'Tariq Parent 6A', 'parent');

      INSERT INTO public.teachers (id, full_name, subject, email) VALUES
        ('${ids.teacherId}', 'Mr. Rami 6A', 'Physics', 'teacher6a@edutrack.local');

      INSERT INTO public.groups (id, name, grade_level, subject, teacher_id, capacity) VALUES
        ('${ids.groupId}', 'Physics Sec 3', 'Secondary 3', 'Physics', '${ids.teacherId}', 2);

      INSERT INTO public.students (id, full_name, student_code, grade_level, group_id, qr_code_hash, status, parent_name, parent_phone) VALUES
        ('${ids.student1Id}', 'Youssef 6A', 'ET-6A01', 'Secondary 3', '${ids.groupId}', 'QR-6A01', 'active', 'Tariq Guardian', '01012345678');
    `);

    await setSessionUser(db, ids.adminUid);
    await db.query(`SELECT public.link_teacher_account($1::uuid, $2::uuid);`, [ids.teacherId, ids.teacherUid]);
    await db.query(`SELECT public.link_student_account($1::uuid, $2::uuid);`, [ids.student1Id, ids.student1Uid]);
    await db.query(`SELECT public.link_parent_student($1::uuid, $2::uuid);`, [ids.parentUid, ids.student1Id]);
    await db.exec(`RESET ROLE;`);

    return ids;
  }

  it('1. Persists room AC/board_type specs, enforces room & group capacity limits, syncs room renames, and returns enriched group details', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);
      await setSessionUser(db, ids.adminUid);

      const roomRes = await db.query<{
        r: { id: string; name: string; capacity: number; has_ac: boolean; board_type: string };
      }>(
        `SELECT public.admin_upsert_room(NULL, 'Hall Alpha', 2, 'Floor 1', TRUE, TRUE, 'smartboard') AS r;`
      );
      const roomId = roomRes.rows[0].r.id;
      expect(roomRes.rows[0].r.has_ac).toBe(true);
      expect(roomRes.rows[0].r.board_type).toBe('smartboard');

      const roomsList = await db.query<{ r: Array<{ id: string; has_ac: boolean; board_type: string }> }>(
        `SELECT public.admin_list_rooms() AS r;`
      );
      expect(roomsList.rows[0].r[0]).toMatchObject({
        id: roomId,
        has_ac: true,
        board_type: 'smartboard',
      });

      // Exceeding room capacity when creating/updating a group must fail
      await expect(
        db.query(
          `INSERT INTO public.groups (name, grade_level, subject, room_id, capacity) VALUES ('Too Big Group', 'Secondary 3', 'Physics', $1::uuid, 5);`,
          [roomId]
        )
      ).rejects.toThrow(/ROOM_CAPACITY_EXCEEDED/);

      // Link seeded group to Hall Alpha (capacity 2 <= room capacity 2)
      await db.query(`UPDATE public.groups SET room_id = $1::uuid, capacity = 2 WHERE id = $2::uuid;`, [
        roomId,
        ids.groupId,
      ]);

      // Lowering room capacity below linked group's capacity must fail
      await expect(
        db.query(
          `SELECT public.admin_upsert_room($1::uuid, 'Hall Alpha', 1, 'Floor 1', TRUE, TRUE, 'smartboard');`,
          [roomId]
        )
      ).rejects.toThrow(/ROOM_CAPACITY_IN_USE/);

      // Renaming room syncs groups.room automatically
      await db.query(
        `SELECT public.admin_upsert_room($1::uuid, 'Hall Alpha Renamed', 2, 'Floor 1', TRUE, TRUE, 'smartboard');`,
        [roomId]
      );
      const grpRoomRes = await db.query<{ room: string }>(
        `SELECT room FROM public.groups WHERE id = $1::uuid;`,
        [ids.groupId]
      );
      expect(grpRoomRes.rows[0].room).toBe('Hall Alpha Renamed');

      // Second active student fills capacity (2/2), third active student must be rejected by GROUP_CAPACITY_FULL
      await db.query(
        `INSERT INTO public.students (full_name, student_code, grade_level, group_id, qr_code_hash, status) VALUES ('Sara Adel', 'ET-6A02', 'Secondary 3', $1::uuid, 'QR-6A02', 'active');`,
        [ids.groupId]
      );
      await expect(
        db.query(
          `INSERT INTO public.students (full_name, student_code, grade_level, group_id, qr_code_hash, status) VALUES ('Mina Magdy', 'ET-6A03', 'Secondary 3', $1::uuid, 'QR-6A03', 'active');`,
          [ids.groupId]
        )
      ).rejects.toThrow(/GROUP_CAPACITY_FULL/);

      // Schedule two weekly sessions (2h + 1.5h = 3.5h)
      await db.query(
        `SELECT public.admin_upsert_class_session(NULL, $1::uuid, $2::uuid, 0::smallint, '16:00'::time, '18:00'::time, NULL);`,
        [ids.groupId, roomId]
      );
      await db.query(
        `SELECT public.admin_upsert_class_session(NULL, $1::uuid, $2::uuid, 2::smallint, '16:00'::time, '17:30'::time, NULL);`,
        [ids.groupId, roomId]
      );

      // Enriched groups details RPC returns room_details, sessions, weekly_hours, and students
      const detailsRes = await db.query<{
        res: Array<{
          id: string;
          weekly_hours: number;
          room_details: { name: string; has_ac: boolean; board_type: string };
          sessions: unknown[];
          students: Array<{ full_name: string }>;
        }>;
      }>(`SELECT public.admin_list_groups_with_details() AS res;`);
      expect(detailsRes.rows[0].res).toHaveLength(1);
      expect(Number(detailsRes.rows[0].res[0].weekly_hours)).toBe(3.5);
      expect(detailsRes.rows[0].res[0].room_details).toMatchObject({
        name: 'Hall Alpha Renamed',
        has_ac: true,
        board_type: 'smartboard',
      });
      expect(detailsRes.rows[0].res[0].sessions).toHaveLength(2);
      expect(detailsRes.rows[0].res[0].students.map((s) => s.full_name)).toEqual([
        'Sara Adel',
        'Youssef 6A',
      ]);

      // Non-admin cannot call admin_list_groups_with_details
      await setSessionUser(db, ids.teacherUid);
      await expect(db.query(`SELECT public.admin_list_groups_with_details();`)).rejects.toThrow(/Unauthorized/i);
    } finally {
      await db.close();
    }
  });

  it('2. Saves & clears student suspension reasons, exposes them to student & parent detail portals, and deletes group cleanly', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);
      await setSessionUser(db, ids.adminUid);

      // Suspend student with behavioral_fight reason
      const susRes = await db.query<{
        res: {
          id: string;
          status: string;
          status_reason_category: string;
          status_reason: string;
        };
      }>(
        `SELECT public.update_student_enrollment_status($1::uuid, 'suspended', 'active', 'behavioral_fight', 'Physical fight after session') AS res;`,
        [ids.student1Id]
      );
      expect(susRes.rows[0].res).toEqual({
        id: ids.student1Id,
        status: 'suspended',
        status_reason_category: 'behavioral_fight',
        status_reason: 'Physical fight after session',
      });

      // Student & Parent portals display the reason while suspended
      await setSessionUser(db, ids.student1Uid);
      const stuPortal = await db.query<{
        res: { student: { status: string; status_reason_category: string; status_reason: string } };
      }>(`SELECT public.get_student_portal_data() AS res;`);
      expect(stuPortal.rows[0].res.student.status_reason_category).toBe('behavioral_fight');
      expect(stuPortal.rows[0].res.student.status_reason).toBe('Physical fight after session');

      await setSessionUser(db, ids.parentUid);
      const parPortal = await db.query<{
        res: { child: { status: string; status_reason_category: string; status_reason: string } };
      }>(`SELECT public.get_parent_child_details($1::uuid) AS res;`, [ids.student1Id]);
      expect(parPortal.rows[0].res.child.status_reason_category).toBe('behavioral_fight');
      expect(parPortal.rows[0].res.child.status_reason).toBe('Physical fight after session');

      // Reactivating student clears status_reason_category & status_reason
      await setSessionUser(db, ids.adminUid);
      const actRes = await db.query<{ res: { id: string; status: string } }>(
        `SELECT public.update_student_enrollment_status($1::uuid, 'active', 'suspended') AS res;`,
        [ids.student1Id]
      );
      expect(actRes.rows[0].res).toEqual({ id: ids.student1Id, status: 'active' });

      // Non-admin cannot delete group
      await setSessionUser(db, ids.teacherUid);
      await expect(
        db.query(`SELECT public.admin_delete_group($1::uuid);`, [ids.groupId])
      ).rejects.toThrow(/Unauthorized/i);

      // Admin deletes group: detaches student cleanly without deleting student account
      await setSessionUser(db, ids.adminUid);
      const delRes = await db.query<{ res: { deleted: boolean; id: string; detached_students: number } }>(
        `SELECT public.admin_delete_group($1::uuid) AS res;`,
        [ids.groupId]
      );
      expect(delRes.rows[0].res).toEqual({
        deleted: true,
        id: ids.groupId,
        detached_students: 1,
      });

      const stuCheck = await db.query<{ group_id: string | null }>(
        `SELECT group_id FROM public.students WHERE id = $1::uuid;`,
        [ids.student1Id]
      );
      expect(stuCheck.rows[0].group_id).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('3. Migration 20261129000001 clamps legacy oversized group capacity and blocks > 500 on insert/update', async () => {
    const db = new PGlite();
    try {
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

      const preMigrations = migrationFiles.filter((f) => f < '20261129000001');
      const capMigration = path.join(
        rootDir,
        'supabase/migrations/20261129000001_edutrack_group_capacity_max_500.sql'
      );
      for (const file of preMigrations) {
        const sql = fs.readFileSync(path.join(rootDir, 'supabase/migrations', file), 'utf8');
        await db.exec(sql);
      }

      const legacyGrpId = 'f0000000-0000-4000-8000-000000000999';
      await db.exec(`
        INSERT INTO public.groups (id, name, grade_level, subject, capacity)
        VALUES ('${legacyGrpId}', 'Legacy Huge Group', 'Secondary 1', 'Physics', 100000);
      `);

      // Apply forward migration 20261129000001 -> must normalize 100000 down to 500
      await db.exec(fs.readFileSync(capMigration, 'utf8'));

      const normalized = await db.query<{ capacity: number }>(
        `SELECT capacity FROM public.groups WHERE id = $1::uuid;`,
        [legacyGrpId]
      );
      expect(normalized.rows[0].capacity).toBe(500);

      // Direct insert & update above 500 must fail with GROUP_CAPACITY_MAX_EXCEEDED
      await expect(
        db.exec(`
          INSERT INTO public.groups (name, grade_level, subject, capacity)
          VALUES ('Too Big Insert', 'Secondary 1', 'Math', 501);
        `)
      ).rejects.toThrow(/GROUP_CAPACITY_MAX_EXCEEDED/i);

      await expect(
        db.exec(`
          UPDATE public.groups SET capacity = 1000000 WHERE id = '${legacyGrpId}';
        `)
      ).rejects.toThrow(/GROUP_CAPACITY_MAX_EXCEEDED/i);
    } finally {
      await db.close();
    }
  });
});
