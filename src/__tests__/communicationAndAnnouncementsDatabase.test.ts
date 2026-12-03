import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import path from 'path';

describe('Batch 5 Database Execution: 1-on-1 Direct Messaging, Announcements & Private Attachments (PGlite)', () => {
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
      adminUid: 'a0000000-0000-4000-8000-000000000051',
      teacher1Uid: 'b0000000-0000-4000-8000-000000000051',
      teacher2Uid: 'b0000000-0000-4000-8000-000000000052',
      student1Uid: 'c0000000-0000-4000-8000-000000000051',
      student1PeerUid: 'c0000000-0000-4000-8000-000000000053',
      student2Uid: 'c0000000-0000-4000-8000-000000000052',
      parent1Uid: 'd0000000-0000-4000-8000-000000000051',
      parent2Uid: 'd0000000-0000-4000-8000-000000000052',
      teacher1Id: 'e0000000-0000-4000-8000-000000000051',
      teacher2Id: 'e0000000-0000-4000-8000-000000000052',
      group1Id: 'f0000000-0000-4000-8000-000000000051',
      group2Id: 'f0000000-0000-4000-8000-000000000052',
      student1Id: '10000000-0000-4000-8000-000000000051',
      student1PeerId: '10000000-0000-4000-8000-000000000053',
      student2Id: '10000000-0000-4000-8000-000000000052',
    };

    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES
        ('${ids.adminUid}', 'admin@edutrack.local'),
        ('${ids.teacher1Uid}', 't1@edutrack.local'),
        ('${ids.teacher2Uid}', 't2@edutrack.local'),
        ('${ids.student1Uid}', 's1@edutrack.local'),
        ('${ids.student1PeerUid}', 's1peer@edutrack.local'),
        ('${ids.student2Uid}', 's2@edutrack.local'),
        ('${ids.parent1Uid}', 'p1@edutrack.local'),
        ('${ids.parent2Uid}', 'p2@edutrack.local');

      INSERT INTO public.profiles (id, email, full_name, role) VALUES
        ('${ids.adminUid}', 'admin@edutrack.local', 'Center Admin', 'admin'),
        ('${ids.teacher1Uid}', 't1@edutrack.local', 'Mr. Rami Physics', 'teacher'),
        ('${ids.teacher2Uid}', 't2@edutrack.local', 'Ms. Salma Math', 'teacher'),
        ('${ids.student1Uid}', 's1@edutrack.local', 'Youssef Tariq', 'student'),
        ('${ids.student1PeerUid}', 's1peer@edutrack.local', 'Omar Hassan', 'student'),
        ('${ids.student2Uid}', 's2@edutrack.local', 'Karim Adel', 'student'),
        ('${ids.parent1Uid}', 'p1@edutrack.local', 'Tariq Guardian', 'parent'),
        ('${ids.parent2Uid}', 'p2@edutrack.local', 'Adel Guardian', 'parent');
    `);

    await setSessionUser(db, ids.adminUid);
    await db.exec(`
      INSERT INTO public.teachers (id, full_name, subject, email) VALUES
        ('${ids.teacher1Id}', 'Mr. Rami Physics', 'Physics', 't1@edutrack.local'),
        ('${ids.teacher2Id}', 'Ms. Salma Math', 'Math', 't2@edutrack.local');

      INSERT INTO public.groups (id, name, grade_level, teacher_id, capacity) VALUES
        ('${ids.group1Id}', 'Physics Group A', 'Grade 10', '${ids.teacher1Id}', 30),
        ('${ids.group2Id}', 'Math Group B', 'Grade 10', '${ids.teacher2Id}', 30);

      INSERT INTO public.students (id, full_name, student_code, group_id, grade_level, qr_code_hash, status) VALUES
        ('${ids.student1Id}', 'Youssef Tariq', 'ET-B5-101', '${ids.group1Id}', 'Grade 10', 'QR-B5-101', 'active'),
        ('${ids.student1PeerId}', 'Omar Hassan', 'ET-B5-102', '${ids.group1Id}', 'Grade 10', 'QR-B5-102', 'active'),
        ('${ids.student2Id}', 'Karim Adel', 'ET-B5-201', '${ids.group2Id}', 'Grade 10', 'QR-B5-201', 'active');

      SELECT public.link_teacher_account('${ids.teacher1Id}'::uuid, '${ids.teacher1Uid}'::uuid);
      SELECT public.link_teacher_account('${ids.teacher2Id}'::uuid, '${ids.teacher2Uid}'::uuid);
      SELECT public.link_student_account('${ids.student1Id}'::uuid, '${ids.student1Uid}'::uuid);
      SELECT public.link_student_account('${ids.student1PeerId}'::uuid, '${ids.student1PeerUid}'::uuid);
      SELECT public.link_student_account('${ids.student2Id}'::uuid, '${ids.student2Uid}'::uuid);
      SELECT public.link_parent_student('${ids.parent1Uid}'::uuid, '${ids.student1Id}'::uuid);
      SELECT public.link_parent_student('${ids.parent2Uid}'::uuid, '${ids.student2Id}'::uuid);
    `);
    await setSessionUser(db, null);
    return ids;
  }

  it('1. Enforces announcement scopes, pinning, attachment path privacy, download authorization, and delete ownership', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);

      // Admin publishes Parents-only unpinned announcement, then Group 1 pinned announcement with attachment
      await setSessionUser(db, ids.adminUid);
      const parentsAnn = await db.query<{ res: { id: string } }>(`
        SELECT public.create_announcement('parents', NULL, 'Parent Meeting', 'Friday 5 PM in Hall A', FALSE, NULL, NULL, NULL, NULL) AS res;
      `);
      const parentsAnnId = parentsAnn.rows[0].res.id;

      // Teacher1 cannot publish center-wide ('all') or unassigned group announcement
      await setSessionUser(db, ids.teacher1Uid);
      await expect(
        db.query(`SELECT public.create_announcement('all', NULL, 'Bad Scope', 'Should fail', FALSE, NULL, NULL, NULL, NULL);`)
      ).rejects.toThrow(/assigned group/i);
      await expect(
        db.query(`SELECT public.create_announcement('group', $1::uuid, 'Other Group', 'Should fail', FALSE, NULL, NULL, NULL, NULL);`, [ids.group2Id])
      ).rejects.toThrow(/not assigned/i);

      // Teacher1 publishes pinned Group 1 announcement with attachment
      const tAnn = await db.query<{ res: { id: string; has_attachment: boolean } & Record<string, unknown> }>(`
        SELECT public.create_announcement(
          'group', $1::uuid, 'Optics Notes', 'Read before Thursday', TRUE,
          $2::text, 'optics.pdf', 12048, 'application/pdf'
        ) AS res;
      `, [ids.group1Id, `announcements/${ids.teacher1Uid}/optics.pdf`]);
      const group1AnnId = tAnn.rows[0].res.id;
      expect(tAnn.rows[0].res.has_attachment).toBe(true);
      expect('attachment_object_path' in tAnn.rows[0].res).toBe(false);

      // Group 1 student sees Group 1 pinned announcement, NOT Parents-only announcement; can authorize attachment download
      await setSessionUser(db, ids.student1Uid);
      const s1Anns = await db.query<{ res: Array<{ id: string; is_pinned: boolean; attachment_object_path?: string }> }>(
        `SELECT public.get_my_announcements(30) AS res;`
      );
      expect(s1Anns.rows[0].res.some((a) => a.id === group1AnnId)).toBe(true);
      expect(s1Anns.rows[0].res.some((a) => a.id === parentsAnnId)).toBe(false);
      expect(s1Anns.rows[0].res[0].attachment_object_path).toBeUndefined();

      const dlS1 = await db.query<{ res: { attachment: { bucket_id: string; file_name: string } } }>(
        `SELECT public.authorize_announcement_attachment_download($1::uuid) AS res;`,
        [group1AnnId]
      );
      expect(dlS1.rows[0].res.attachment.bucket_id).toBe('communication-attachments');
      expect(dlS1.rows[0].res.attachment.file_name).toBe('optics.pdf');

      // Student received announcement notification
      const s1Notifs = await db.query<{ res: { notifications: Array<{ category: string; related_entity_id: string }> } }>(
        `SELECT public.get_my_notifications(20) AS res;`
      );
      expect(s1Notifs.rows[0].res.notifications.some((n) => n.category === 'announcement' && n.related_entity_id === group1AnnId)).toBe(true);

      // Group 2 student & Group 2 teacher CANNOT see or download Group 1 announcement
      await setSessionUser(db, ids.student2Uid);
      const s2Anns = await db.query<{ res: Array<{ id: string }> }>(`SELECT public.get_my_announcements(30) AS res;`);
      expect(s2Anns.rows[0].res.some((a) => a.id === group1AnnId)).toBe(false);
      await expect(
        db.query(`SELECT public.authorize_announcement_attachment_download($1::uuid);`, [group1AnnId])
      ).rejects.toThrow(/Access denied/i);

      // Parent1 sees BOTH Parents-only AND Group 1 announcements (pinned first)
      await setSessionUser(db, ids.parent1Uid);
      const p1Anns = await db.query<{ res: Array<{ id: string }> }>(`SELECT public.get_my_announcements(30) AS res;`);
      expect(p1Anns.rows[0].res.map((a) => a.id)).toEqual([group1AnnId, parentsAnnId]);

      // Teacher2 cannot delete Teacher1's announcement; Admin CAN delete it
      await setSessionUser(db, ids.teacher2Uid);
      await expect(db.query(`SELECT public.delete_announcement($1::uuid);`, [group1AnnId])).rejects.toThrow(/Access denied/i);
      await setSessionUser(db, ids.adminUid);
      const delRes = await db.query<{ res: { deleted: boolean } }>(`SELECT public.delete_announcement($1::uuid) AS res;`, [group1AnnId]);
      expect(delRes.rows[0].res.deleted).toBe(true);
    } finally {
      await db.close();
    }
  });

  it('2. Enforces 1-on-1 & Parent-Center DM matrix, blocks peer/cross-group messaging, marks read, and isolates attachments', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedFixture(db);

      // Parent1 -> Admin & Teacher1 allowed; Parent1 -> Parent2 / Teacher2 denied
      await setSessionUser(db, ids.parent1Uid);
      const p1Contacts = await db.query<{ res: Array<{ user_id: string }> }>(`SELECT public.get_direct_message_contacts() AS res;`);
      const contactUids = p1Contacts.rows[0].res.map((c) => c.user_id);
      expect(contactUids).toContain(ids.adminUid);
      expect(contactUids).toContain(ids.teacher1Uid);
      expect(contactUids).not.toContain(ids.teacher2Uid);
      expect(contactUids).not.toContain(ids.parent2Uid);
      expect(contactUids).not.toContain(ids.student1PeerUid);

      // Parent1 sends DM with attachment to Teacher1
      const dmSend = await db.query<{ res: { id: string; thread_id: string; has_attachment: boolean } & Record<string, unknown> }>(`
        SELECT public.send_direct_message(
          $1::uuid, 'Hello Mr. Rami, quick question about Youssef.',
          $2::text, 'note.png', 4096, 'image/png'
        ) AS res;
      `, [ids.teacher1Uid, `dm/${ids.parent1Uid}/note.png`]);
      const msgId = dmSend.rows[0].res.id;
      expect(dmSend.rows[0].res.has_attachment).toBe(true);
      expect('attachment_object_path' in dmSend.rows[0].res).toBe(false);

      // Student1 <-> Student1Peer blocked; Parent1 <-> Parent2 blocked
      await expect(db.query(`SELECT public.send_direct_message($1::uuid, 'Hi peer', NULL, NULL, NULL, NULL);`, [ids.parent2Uid])).rejects.toThrow(/not authorized/i);
      await setSessionUser(db, ids.student1Uid);
      await expect(db.query(`SELECT public.send_direct_message($1::uuid, 'Hi classmate', NULL, NULL, NULL, NULL);`, [ids.student1PeerUid])).rejects.toThrow(/not authorized/i);

      // Uninvolved student / teacher2 / admin CANNOT download Parent1 <-> Teacher1 DM attachment
      await expect(db.query(`SELECT public.authorize_direct_message_attachment_download($1::uuid);`, [msgId])).rejects.toThrow(/Access denied/i);
      await setSessionUser(db, ids.teacher2Uid);
      await expect(db.query(`SELECT public.authorize_direct_message_attachment_download($1::uuid);`, [msgId])).rejects.toThrow(/Access denied/i);

      // Teacher1 receives notification, opens thread (marking message read), and downloads attachment
      await setSessionUser(db, ids.teacher1Uid);
      const t1Notifs = await db.query<{ res: { notifications: Array<{ category: string; related_entity_id: string }> } }>(
        `SELECT public.get_my_notifications(20) AS res;`
      );
      expect(t1Notifs.rows[0].res.notifications.some((n) => n.category === 'direct_message' && n.related_entity_id === msgId)).toBe(true);

      const t1ThreadBefore = await db.query<{ res: { can_reply: boolean; messages: Array<{ id: string; is_read: boolean }> } }>(
        `SELECT public.get_direct_thread_messages($1::uuid, 60) AS res;`,
        [ids.parent1Uid]
      );
      expect(t1ThreadBefore.rows[0].res.can_reply).toBe(true);
      expect(t1ThreadBefore.rows[0].res.messages[0].id).toBe(msgId);

      const dlDm = await db.query<{ res: { attachment: { file_name: string } } }>(
        `SELECT public.authorize_direct_message_attachment_download($1::uuid) AS res;`,
        [msgId]
      );
      expect(dlDm.rows[0].res.attachment.file_name).toBe('note.png');

      // Check unread count cleared after reading
      const t1Threads = await db.query<{ res: Array<{ partner_user_id: string; unread_count: number }> }>(
        `SELECT public.get_my_direct_threads() AS res;`
      );
      expect(t1Threads.rows[0].res.find((t) => t.partner_user_id === ids.parent1Uid)?.unread_count).toBe(0);

      // When Admin unlinks Parent1 from Student1, Parent1 can still read old Teacher1 thread history (`can_reply: false`), but cannot send new replies
      await setSessionUser(db, ids.adminUid);
      await db.query(`SELECT public.unlink_parent_student($1::uuid, $2::uuid);`, [ids.parent1Uid, ids.student1Id]);

      await setSessionUser(db, ids.parent1Uid);
      const p1Archive = await db.query<{ res: { can_reply: boolean; messages: Array<{ id: string }> } }>(
        `SELECT public.get_direct_thread_messages($1::uuid, 60) AS res;`,
        [ids.teacher1Uid]
      );
      expect(p1Archive.rows[0].res.can_reply).toBe(false);
      expect(p1Archive.rows[0].res.messages.length).toBe(1);
      await expect(
        db.query(`SELECT public.send_direct_message($1::uuid, 'Can I still send?', NULL, NULL, NULL, NULL);`, [ids.teacher1Uid])
      ).rejects.toThrow(/not authorized/i);
    } finally {
      await db.close();
    }
  });
});
