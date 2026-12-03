import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import path from 'path';

describe('Migration 20261202000001 Database Execution: Single Parent Per Student Enforcement (PGlite)', () => {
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

  it('allows 1:N children per parent, rejects linking a second parent with STUDENT_ALREADY_HAS_PARENT, and allows relinking after unlink', async () => {
    const db = await createMigratedDb();
    try {
      const adminUid = 'a9900000-0000-4000-8000-000000000001';
      const parent1Uid = 'd9900000-0000-4000-8000-000000000001';
      const parent2Uid = 'd9900000-0000-4000-8000-000000000002';
      const teacherId = 'e9900000-0000-4000-8000-000000000001';
      const groupId = 'f9900000-0000-4000-8000-000000000001';
      const student1Id = '19900000-0000-4000-8000-000000000001';
      const student2Id = '19900000-0000-4000-8000-000000000002';

      await db.exec(`
        INSERT INTO auth.users (id, email) VALUES
          ('${adminUid}', 'admin_sp@edutrack.local'),
          ('${parent1Uid}', 'p1_sp@edutrack.local'),
          ('${parent2Uid}', 'p2_sp@edutrack.local');

        INSERT INTO public.profiles (id, email, full_name, role) VALUES
          ('${adminUid}', 'admin_sp@edutrack.local', 'Admin SP', 'admin'),
          ('${parent1Uid}', 'p1_sp@edutrack.local', 'Essam Father', 'parent'),
          ('${parent2Uid}', 'p2_sp@edutrack.local', 'Mona Mother', 'parent');

        INSERT INTO public.teachers (id, full_name, subject, email) VALUES
          ('${teacherId}', 'Mr. Rami', 'Physics', 'rami_sp@edutrack.local');

        INSERT INTO public.groups (id, name, grade_level, subject, teacher_id, capacity) VALUES
          ('${groupId}', 'Physics SP', 'Grade 10', 'Physics', '${teacherId}', 30);

        INSERT INTO public.students (id, full_name, student_code, grade_level, group_id, qr_code_hash, status) VALUES
          ('${student1Id}', 'Kareem Essam', 'ET-SP-1', 'Grade 10', '${groupId}', 'QR-SP-1', 'active'),
          ('${student2Id}', 'Marwan Essam', 'ET-SP-2', 'Grade 10', '${groupId}', 'QR-SP-2', 'active');
      `);

      // 1. Admin links Parent 1 to BOTH children (1:N allowed)
      await setSessionUser(db, adminUid);
      const r1 = await db.query<{ r: { success: boolean } }>(
        `SELECT public.link_parent_student($1::uuid, $2::uuid) AS r;`,
        [parent1Uid, student1Id]
      );
      const r2 = await db.query<{ r: { success: boolean } }>(
        `SELECT public.link_parent_student($1::uuid, $2::uuid) AS r;`,
        [parent1Uid, student2Id]
      );
      expect(r1.rows[0].r.success).toBe(true);
      expect(r2.rows[0].r.success).toBe(true);

      // 2. Duplicate link to SAME parent rejected
      await expect(
        db.query(`SELECT public.link_parent_student($1::uuid, $2::uuid);`, [parent1Uid, student1Id])
      ).rejects.toThrow(/already exists/i);

      // 3. Linking a SECOND parent to already-linked student1 MUST fail with STUDENT_ALREADY_HAS_PARENT
      await expect(
        db.query(`SELECT public.link_parent_student($1::uuid, $2::uuid);`, [parent2Uid, student1Id])
      ).rejects.toThrow(/STUDENT_ALREADY_HAS_PARENT/);

      // 4. Direct SQL duplicate insert ALSO blocked at unique index level
      await db.exec(`RESET ROLE;`);
      await expect(
        db.query(
          `INSERT INTO public.parent_student_links (parent_id, student_id) VALUES ($1::uuid, $2::uuid);`,
          [parent2Uid, student1Id]
        )
      ).rejects.toThrow(/uq_parent_student_links_one_parent_per_student|unique constraint/i);

      // 5. Unlink Parent 1 from student1, then link Parent 2 to student1 -> succeeds cleanly
      await setSessionUser(db, adminUid);
      await db.query(`SELECT public.unlink_parent_student($1::uuid, $2::uuid);`, [parent1Uid, student1Id]);

      const relink = await db.query<{ r: { success: boolean } }>(
        `SELECT public.link_parent_student($1::uuid, $2::uuid) AS r;`,
        [parent2Uid, student1Id]
      );
      expect(relink.rows[0].r.success).toBe(true);

      // 6. Parent 1 loses student1 access (keeps student2), Parent 2 gains student1 access
      await setSessionUser(db, parent1Uid);
      const p1Children = await db.query<{ r: { children: Array<{ id: string }> } }>(
        `SELECT public.get_parent_portal_children() AS r;`
      );
      expect(p1Children.rows[0].r.children.map((c) => c.id)).toEqual([student2Id]);
      await expect(
        db.query(`SELECT public.get_parent_child_details($1::uuid);`, [student1Id])
      ).rejects.toThrow(/not linked|access denied/i);

      await setSessionUser(db, parent2Uid);
      const p2Children = await db.query<{ r: { children: Array<{ id: string }> } }>(
        `SELECT public.get_parent_portal_children() AS r;`
      );
      expect(p2Children.rows[0].r.children.map((c) => c.id)).toEqual([student1Id]);
      const p2Details = await db.query<{ r: { child: { student_code: string } } }>(
        `SELECT public.get_parent_child_details($1::uuid) AS r;`,
        [student1Id]
      );
      expect(p2Details.rows[0].r.child.student_code).toBe('ET-SP-1');
    } finally {
      await db.close();
    }
  });
});
