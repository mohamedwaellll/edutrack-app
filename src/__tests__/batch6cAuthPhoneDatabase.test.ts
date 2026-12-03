import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import path from 'path';

describe('Batch 6C Database Execution: Self Sign-Up, Egyptian Mobile Validation & Role Hardening (PGlite)', () => {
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

  it('1. Validates Egyptian mobile numbers (Vodafone, Etisalat, Orange, WE, +20, 0020, Arabic numerals) and rejects invalid patterns', async () => {
    const db = await createMigratedDb();
    try {
      const validNumbers = [
        '01012345678',
        '01112345678',
        '01212345678',
        '01512345678',
        '+201012345678',
        '00201112345678',
        '+20 100 123 4567',
        '٠١٠١٢٣٤٥٦٧٨',
        '',
        null,
      ];
      for (const phone of validNumbers) {
        const res = await db.query<{ ok: boolean }>(
          `SELECT public.is_valid_egyptian_mobile($1::text) AS ok;`,
          [phone]
        );
        expect(res.rows[0].ok).toBe(true);
      }

      const invalidNumbers = [
        '01912345678',
        '0223456789',
        '0101234567',
        '010123456789',
        '01012abc678',
        '+14155552671',
      ];
      for (const phone of invalidNumbers) {
        const res = await db.query<{ ok: boolean }>(
          `SELECT public.is_valid_egyptian_mobile($1::text) AS ok;`,
          [phone]
        );
        expect(res.rows[0].ok).toBe(false);
      }
    } finally {
      await db.close();
    }
  });

  it('2. Triggers reject invalid Egyptian phone numbers on profiles, teachers, and students tables', async () => {
    const db = await createMigratedDb();
    try {
      const adminUid = 'a0000000-0000-4000-8000-000000000701';
      const userUid = 'c0000000-0000-4000-8000-000000000701';
      const grpId = 'f0000000-0000-4000-8000-000000000701';

      await db.exec(`
        INSERT INTO auth.users (id, email) VALUES
          ('${adminUid}', 'admin6c@edutrack.local'),
          ('${userUid}', 'user6c@edutrack.local');
        INSERT INTO public.profiles (id, email, full_name, role, phone) VALUES
          ('${adminUid}', 'admin6c@edutrack.local', 'Admin 6C', 'admin', '01012345678');
        INSERT INTO public.groups (id, name, grade_level, capacity) VALUES
          ('${grpId}', 'Phys 6C', 'Grade 10', 30);
      `);

      // Invalid phone on profiles
      await expect(
        db.exec(`
          INSERT INTO public.profiles (id, email, full_name, role, phone)
          VALUES ('${userUid}', 'user6c@edutrack.local', 'Student 6C', 'student', '01912345678');
        `)
      ).rejects.toThrow(/INVALID_EGYPTIAN_PHONE/);

      // Invalid phone on teachers
      await expect(
        db.exec(`
          INSERT INTO public.teachers (full_name, subject, email, phone)
          VALUES ('Teacher Bad Phone', 'Physics', 'badphone@edutrack.local', '12345');
        `)
      ).rejects.toThrow(/INVALID_EGYPTIAN_PHONE/);

      // Invalid parent_phone on students
      await expect(
        db.exec(`
          INSERT INTO public.students (full_name, student_code, grade_level, group_id, qr_code_hash, parent_phone)
          VALUES ('Student Bad Phone', 'ET-6C-1', 'Grade 10', '${grpId}', 'QR-6C-1', '01800000000');
        `)
      ).rejects.toThrow(/INVALID_EGYPTIAN_PHONE/);
    } finally {
      await db.close();
    }
  });

  it('3. Fail-closed ensure_self_registered_profile creates student/parent accounts only, enforces phone validity, and prevents role escalation', async () => {
    const db = await createMigratedDb();
    try {
      const stuUid = 'c0000000-0000-4000-8000-000000000711';
      const parUid = 'd0000000-0000-4000-8000-000000000712';
      const escUid = 'e0000000-0000-4000-8000-000000000713';

      await db.exec(`
        INSERT INTO auth.users (id, email) VALUES
          ('${stuUid}', 'self.student@gmail.com'),
          ('${parUid}', 'self.parent@gmail.com'),
          ('${escUid}', 'attacker@gmail.com');
      `);

      // Reject unprivileged attempt to self-register as admin or teacher
      await setSessionUser(db, escUid);
      await expect(
        db.query(`SELECT public.ensure_self_registered_profile('Evil Admin', '01012345678', 'admin');`)
      ).rejects.toThrow(/Unauthorized/i);
      await expect(
        db.query(`SELECT public.ensure_self_registered_profile('Evil Teacher', '01012345678', 'teacher');`)
      ).rejects.toThrow(/Unauthorized/i);

      // Reject invalid phone
      await expect(
        db.query(`SELECT public.ensure_self_registered_profile('Bad Phone', '01912345678', 'student');`)
      ).rejects.toThrow(/INVALID_EGYPTIAN_PHONE/);

      // Self-register student cleanly
      await setSessionUser(db, stuUid);
      const stuRes = await db.query<{ r: { role: string; phone: string; email: string } }>(
        `SELECT public.ensure_self_registered_profile('Nour Khaled', '01012345678', 'student') AS r;`
      );
      expect(stuRes.rows[0].r.role).toBe('student');
      expect(stuRes.rows[0].r.phone).toBe('01012345678');
      expect(stuRes.rows[0].r.email).toBe('self.student@gmail.com');

      // Calling again with 'parent' does NOT overwrite existing student role
      const replayRes = await db.query<{ r: { role: string } }>(
        `SELECT public.ensure_self_registered_profile('Nour Khaled', '01012345678', 'parent') AS r;`
      );
      expect(replayRes.rows[0].r.role).toBe('student');

      // Self-register parent cleanly
      await setSessionUser(db, parUid);
      const parRes = await db.query<{ r: { role: string; phone: string } }>(
        `SELECT public.ensure_self_registered_profile('Khaled Guardian', '+201555556666', 'parent') AS r;`
      );
      expect(parRes.rows[0].r.role).toBe('parent');
      expect(parRes.rows[0].r.phone).toBe('+201555556666');
    } finally {
      await db.close();
    }
  });
});
