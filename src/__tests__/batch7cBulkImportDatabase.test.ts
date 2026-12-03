import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import path from 'path';

describe('Batch 7C Database Execution: Bulk Groups & Multi-Group Students Import (PGlite)', () => {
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
      adminUid: 'a7c00000-0000-4000-8000-000000000001',
      teacherUid: 'b7c00000-0000-4000-8000-000000000001',
      studentUid: 'c7c00000-0000-4000-8000-000000000001',
      teacherId: 'e7c00000-0000-4000-8000-000000000001',
      existingGroupId: 'f7c00000-0000-4000-8000-000000000001',
      existingStudentId: '17c00000-0000-4000-8000-000000000001',
    };

    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES
        ('${ids.adminUid}', 'admin7c@edutrack.local'),
        ('${ids.teacherUid}', 't7c@edutrack.local'),
        ('${ids.studentUid}', 's7c@edutrack.local');

      INSERT INTO public.profiles (id, email, full_name, role) VALUES
        ('${ids.adminUid}', 'admin7c@edutrack.local', 'Admin 7C', 'admin'),
        ('${ids.teacherUid}', 't7c@edutrack.local', 'Mr. Rami 7C', 'teacher'),
        ('${ids.studentUid}', 's7c@edutrack.local', 'Existing Student', 'student');

      INSERT INTO public.teachers (id, full_name, subject, email) VALUES
        ('${ids.teacherId}', 'Mr. Rami 7C', 'Physics', 't7c@edutrack.local');

      INSERT INTO public.groups (id, name, grade_level, subject, teacher_id, capacity) VALUES
        ('${ids.existingGroupId}', 'Existing Physics', 'Secondary 1', 'Physics', '${ids.teacherId}', 10);

      INSERT INTO public.students (id, full_name, student_code, grade_level, group_id, qr_code_hash, parent_phone, status) VALUES
        ('${ids.existingStudentId}', 'Existing Student', 'ET-EXIST-1', 'Secondary 1', '${ids.existingGroupId}', 'QR-EXIST-1', '01099887766', 'active');
    `);

    await setSessionUser(db, ids.adminUid);
    await db.query(`SELECT public.admin_upsert_room(NULL, 'Hall Small', 20, 'Floor 1', TRUE, TRUE, 'smartboard');`);
    await db.exec(`RESET ROLE;`);
    return ids;
  }

  it('1. Enforces admin-only access, imports groups cleanly, skips duplicates, and blocks exceeding room capacity or missing teachers', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);

      // Non-admin teacher & student rejected (42501)
      await setSessionUser(db, ids.teacherUid);
      await expect(
        db.query(`SELECT public.admin_bulk_import_groups($1::jsonb);`, [
          JSON.stringify([{ row_number: 2, name: 'Physics S1B', grade_level: 'Secondary 1' }]),
        ])
      ).rejects.toThrow(/Access denied/i);

      await setSessionUser(db, ids.studentUid);
      await expect(
        db.query(`SELECT public.admin_bulk_import_students($1::jsonb);`, [
          JSON.stringify([{ row_number: 2, full_name: 'Bad Call', grade_level: 'Secondary 1', group_names: ['Existing Physics'] }]),
        ])
      ).rejects.toThrow(/Access denied/i);

      // Admin imports mixed batch of groups
      await setSessionUser(db, ids.adminUid);
      const res = await db.query<{
        r: {
          imported_count: number;
          duplicate_count: number;
          error_count: number;
          results: Array<{ row_number: number; status: string; name?: string; reason?: string }>;
        };
      }>(`SELECT public.admin_bulk_import_groups($1::jsonb) AS r;`, [
        JSON.stringify([
          {
            row_number: 2,
            name: 'Math M2',
            grade_level: 'Secondary 1',
            subject: 'Mathematics',
            capacity: 2,
            teacher_email: 't7c@edutrack.local',
            room_name: 'Hall Small',
          },
          {
            row_number: 3,
            name: 'Existing Physics',
            grade_level: 'Secondary 1',
          },
          {
            row_number: 4,
            name: 'Oversized Room Group',
            grade_level: 'Secondary 1',
            capacity: 50,
            room_name: 'Hall Small',
          },
          {
            row_number: 5,
            name: 'Missing Teacher Group',
            grade_level: 'Secondary 1',
            teacher_email: 'ghost@edutrack.local',
          },
          {
            row_number: 6,
            name: 'Biology B2',
            grade_level: 'Secondary 2',
            subject: 'Biology',
            capacity: 20,
          },
        ]),
      ]);

      expect(res.rows[0].r.imported_count).toBe(2);
      expect(res.rows[0].r.duplicate_count).toBe(1);
      expect(res.rows[0].r.error_count).toBe(2);

      expect(res.rows[0].r.results.find((x) => x.row_number === 2)?.status).toBe('imported');
      expect(res.rows[0].r.results.find((x) => x.row_number === 3)?.status).toBe('duplicate');
      expect(res.rows[0].r.results.find((x) => x.row_number === 4)?.status).toBe('error');
      expect(res.rows[0].r.results.find((x) => x.row_number === 5)?.status).toBe('error');
      expect(res.rows[0].r.results.find((x) => x.row_number === 6)?.status).toBe('imported');
    } finally {
      await db.close();
    }
  });

  it('2. Imports multi-group students atomically, enforces Egyptian phone & same-grade & capacity triggers, and syncs enrolled_count', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);
      await setSessionUser(db, ids.adminUid);

      // Create small Math Cap-2 group in Secondary 1 and Bio group in Secondary 2
      await db.query(`SELECT public.admin_bulk_import_groups($1::jsonb);`, [
        JSON.stringify([
          { row_number: 2, name: 'Math Cap2', grade_level: 'Secondary 1', subject: 'Mathematics', capacity: 2 },
          { row_number: 3, name: 'Biology S2', grade_level: 'Secondary 2', subject: 'Biology', capacity: 15 },
        ]),
      ]);

      const stuRes = await db.query<{
        r: {
          imported_count: number;
          duplicate_count: number;
          error_count: number;
          results: Array<{ row_number: number; status: string; student_code?: string; group_count?: number; reason?: string }>;
        };
      }>(`SELECT public.admin_bulk_import_students($1::jsonb) AS r;`, [
        JSON.stringify([
          {
            row_number: 2,
            full_name: 'Youssef Import',
            student_code: 'ET-IMP-1',
            grade_level: 'Secondary 1',
            group_names: ['Existing Physics', 'Math Cap2'],
            parent_name: 'Tariq',
            parent_phone: '01012345678',
          },
          {
            row_number: 3,
            full_name: 'Nour AutoCode',
            student_code: null,
            grade_level: 'Grade 10',
            group_names: ['Math Cap2'],
            parent_phone: '+201123456789',
          },
          {
            row_number: 4,
            full_name: 'Overflow Math',
            student_code: 'ET-OVER-1',
            grade_level: 'Secondary 1',
            group_names: ['Existing Physics', 'Math Cap2'],
          },
          {
            row_number: 5,
            full_name: 'Duplicate Code Student',
            student_code: 'ET-EXIST-1',
            grade_level: 'Secondary 1',
            group_names: ['Existing Physics'],
          },
          {
            row_number: 6,
            full_name: 'Existing Student',
            student_code: null,
            grade_level: 'Secondary 1',
            group_names: ['Existing Physics'],
            parent_phone: '+201099887766',
          },
          {
            row_number: 7,
            full_name: 'Wrong Phone Student',
            student_code: 'ET-BAD-PHONE',
            grade_level: 'Secondary 1',
            group_names: ['Existing Physics'],
            parent_phone: '0551234567',
          },
          {
            row_number: 8,
            full_name: 'Wrong Grade Student',
            student_code: 'ET-BAD-GRADE',
            grade_level: 'Secondary 1',
            group_names: ['Biology S2'],
          },
        ]),
      ]);

      expect(stuRes.rows[0].r.imported_count).toBe(2);
      expect(stuRes.rows[0].r.duplicate_count).toBe(2);
      expect(stuRes.rows[0].r.error_count).toBe(3);

      const row2 = stuRes.rows[0].r.results.find((x) => x.row_number === 2);
      const row3 = stuRes.rows[0].r.results.find((x) => x.row_number === 3);
      const row4 = stuRes.rows[0].r.results.find((x) => x.row_number === 4);
      expect(row2?.status).toBe('imported');
      expect(row2?.group_count).toBe(2);
      expect(row3?.status).toBe('imported');
      expect(row3?.student_code).toMatch(/^ET-/);
      expect(row4?.status).toBe('error');

      // Row 4 rolled back completely (no half-inserted student in Existing Physics!)
      await db.exec(`RESET ROLE;`);
      const counts = await db.query<{ name: string; enrolled_count: number }>(
        `SELECT name, enrolled_count FROM public.groups WHERE name IN ('Existing Physics', 'Math Cap2') ORDER BY name;`
      );
      expect(counts.rows).toEqual([
        { name: 'Existing Physics', enrolled_count: 2 },
        { name: 'Math Cap2', enrolled_count: 2 },
      ]);
      const orphanCheck = await db.query<{ cnt: number }>(
        `SELECT COUNT(*)::INT AS cnt FROM public.students WHERE student_code = 'ET-OVER-1';`
      );
      expect(orphanCheck.rows[0].cnt).toBe(0);
    } finally {
      await db.close();
    }
  });
});
