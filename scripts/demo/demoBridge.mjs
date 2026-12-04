import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../..');
const require = createRequire(path.join(repoRoot, 'package.json'));
const { PGlite } = require('@electric-sql/pglite');

const DEMO_HOST = '127.0.0.1';
const DEMO_BRIDGE_PORT = Number(process.env.DEMO_BRIDGE_PORT || 54399);
const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'demo-password';

const MIGRATIONS = [
  '20261103_edutrack_schema.sql',
  '20261117_edutrack_admin_auth_upgrade.sql',
  '20261118000001_edutrack_auth_triggers_fail_closed.sql',
  '20261119000001_edutrack_manual_attendance_and_grants.sql',
  '20261120000001_edutrack_qr_attendance_and_cairo_time.sql',
  '20261120000002_edutrack_qr_concurrency_and_time_fix.sql',
  '20261120000003_edutrack_grades_and_feedback_integrity.sql',
  '20261120000004_edutrack_assessment_lock_permissions.sql',
  '20261120000005_edutrack_teacher_management_and_group_assignment.sql',
  '20261121000001_edutrack_teacher_management_corrections.sql',
  '20261121000002_edutrack_secure_account_linking.sql',
  '20261121000003_edutrack_stage_b1_corrective_hardening.sql',
  '20261121000004_edutrack_stage_b2_expected_unlink_guards.sql',
  '20261121000005_edutrack_stage_c1_teacher_read_only_scope.sql',
  '20261121000006_edutrack_stage_c2_teacher_grade_and_note_writes.sql',
  '20261121000007_edutrack_stage_d_student_read_only_portal.sql',
  '20261122000001_edutrack_stage_e_parent_read_only_portal.sql',
  '20261124000001_edutrack_assignments_stage_f1.sql',
  '20261124000002_edutrack_assignment_submissions_stage_f2.sql',
  '20261124000003_edutrack_assignment_grading_stage_f3.sql',
  '20261124000004_edutrack_assignment_grade_version_concurrency.sql',
  '20261124000005_edutrack_assignment_pdf_attachments_stage_f4.sql',
  '20261124000006_edutrack_submission_pdf_attachments_stage_f5.sql',
  '20261124000007_edutrack_parent_child_assignments_stage_f6.sql',
  '20261124000008_edutrack_edit_assignment_stage_f7.sql',
  '20261124000009_edutrack_student_submit_version_conflict_stage_f8.sql',
  '20261124000010_edutrack_storage_rls_fix.sql',
  '20261124000011_edutrack_admin_edit_group_columns.sql',
  '20261124000012_edutrack_admin_student_enrollment_status.sql',
  '20261124000013_edutrack_group_discussion_chat.sql',
  '20261127000001_edutrack_rooms_schedules_and_teacher_attendance.sql',
  '20261127000002_edutrack_admin_account_management.sql',
  '20261127000003_edutrack_notifications_center.sql',
  '20261127000004_edutrack_online_exams_and_materials.sql',
  '20261127000005_edutrack_analytics_and_gamification.sql',
  '20261127000006_edutrack_communication_and_announcements.sql',
  '20261128000001_edutrack_rooms_specs_capacity_delete_and_reasons.sql',
  '20261128000002_edutrack_multi_group_enrollments_and_requests.sql',
  '20261128000003_edutrack_signup_phone_and_auth_hardening.sql',
  '20261128000004_edutrack_multi_group_attendance_assignments_exams.sql',
  '20261128000005_edutrack_exam_attempt_autosave.sql',
  '20261128000006_edutrack_bulk_import_rpcs.sql',
  '20261128000007_edutrack_qa_hardening_all_five.sql',
  '20261128000008_edutrack_qa_followup_three.sql',
  '20261128000009_edutrack_revoke_enrollment_helper_grants.sql',
  '20261129000001_edutrack_group_capacity_max_500.sql',
  '20261130000001_edutrack_same_grade_subject_group_requests.sql',
  '20261130000002_edutrack_extend_session_notify_parents.sql',
  '20261202000001_edutrack_single_parent_per_student.sql',
  '20261202000002_edutrack_committee_edge_cases_hardening.sql',
  '20261202000003_edutrack_request_source_and_grade_labels.sql',
  '20261202000004_edutrack_cairo_attendance_and_exam_time_bounds.sql',
  '20261202000005_edutrack_teacher_qr_session_window.sql',
  '20261204000001_edutrack_strict_teacher_attendance_session_lock.sql',
  '20261204000002_edutrack_mandatory_group_schedule.sql',
  '20261204000003_edutrack_group_request_rate_limit.sql',
  '20261204000004_edutrack_mcq_auto_graded_assignments.sql',
  '20261204000005_edutrack_restore_service_role_grants.sql',
];

export const DEMO_USERS = {
  'admin.demo@edutrack.local': {
    id: '90000000-0000-4000-8000-000000000001',
    email: 'admin.demo@edutrack.local',
    password: DEMO_PASSWORD,
    role: 'admin',
    name: 'Demo Admin',
  },
  'teacher.demo@edutrack.local': {
    id: '90000000-0000-4000-8000-000000000002',
    email: 'teacher.demo@edutrack.local',
    password: DEMO_PASSWORD,
    role: 'teacher',
    name: 'Mr. Rami Physics',
  },
  'student.demo@edutrack.local': {
    id: '90000000-0000-4000-8000-000000000003',
    email: 'student.demo@edutrack.local',
    password: DEMO_PASSWORD,
    role: 'student',
    name: 'Youssef Tariq',
  },
  'parent.demo@edutrack.local': {
    id: '90000000-0000-4000-8000-000000000004',
    email: 'parent.demo@edutrack.local',
    password: DEMO_PASSWORD,
    role: 'parent',
    name: 'Tariq Guardian',
  },
};

const TEACHER_REC_ID = '80000000-0000-4000-8000-000000000011';
const GROUP_ID = '70000000-0000-4000-8000-000000000011';
const GROUP_2_ID = '70000000-0000-4000-8000-000000000012';
const GROUP_3_ID = '70000000-0000-4000-8000-000000000013';
const STUDENT_REC_ID = '60000000-0000-4000-8000-000000000011';

function makeJwt(user) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({
    sub: user.id,
    email: user.email,
    role: 'authenticated',
    iat: now,
    exp: now + 3600,
  })}.local-demo-sig`;
}

function decodeJwtUid(authHeader) {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const tok = authHeader.slice(7).trim();
  const parts = tok.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return payload.sub || null;
  } catch {
    return null;
  }
}

const db = new PGlite();

async function initDemoDatabase() {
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
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
    GRANT EXECUTE ON FUNCTION auth.role() TO anon, authenticated, service_role;
  `);

  for (const file of MIGRATIONS) {
    const fullPath = path.join(repoRoot, 'supabase', 'migrations', file);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`Missing migration file: ${fullPath}`);
    }
    await db.exec(fs.readFileSync(fullPath, 'utf8'));
  }

  const adminId = DEMO_USERS['admin.demo@edutrack.local'].id;
  const teacherUserId = DEMO_USERS['teacher.demo@edutrack.local'].id;
  const studentUserId = DEMO_USERS['student.demo@edutrack.local'].id;
  const parentUserId = DEMO_USERS['parent.demo@edutrack.local'].id;

  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES
      ('${adminId}', 'admin.demo@edutrack.local'),
      ('${teacherUserId}', 'teacher.demo@edutrack.local'),
      ('${studentUserId}', 'student.demo@edutrack.local'),
      ('${parentUserId}', 'parent.demo@edutrack.local');

    INSERT INTO public.profiles (id, email, full_name, role) VALUES
      ('${adminId}', 'admin.demo@edutrack.local', 'Demo Admin', 'admin'),
      ('${teacherUserId}', 'teacher.demo@edutrack.local', 'Mr. Rami Physics', 'teacher'),
      ('${studentUserId}', 'student.demo@edutrack.local', 'Youssef Tariq', 'student'),
      ('${parentUserId}', 'parent.demo@edutrack.local', 'Tariq Guardian', 'parent');

    SET ROLE authenticated;
    SET request.jwt.claim.role = 'authenticated';
    SET request.jwt.claim.sub = '${adminId}';

    INSERT INTO public.teachers (id, full_name, subject, email)
      VALUES ('${TEACHER_REC_ID}', 'Mr. Rami Physics', 'Physics', 'rami.demo@edutrack.local');

    INSERT INTO public.groups (id, name, grade_level, subject, teacher_id, capacity)
      VALUES
        ('${GROUP_ID}', 'Physics Group F1', 'Grade 10', 'Physics', '${TEACHER_REC_ID}', 30),
        ('${GROUP_2_ID}', 'Math Group M1', 'Grade 10', 'Mathematics', '${TEACHER_REC_ID}', 20),
        ('${GROUP_3_ID}', 'Chemistry Group C1', 'Grade 10', 'Chemistry', '${TEACHER_REC_ID}', 25);

    INSERT INTO public.students (id, full_name, student_code, group_id, grade_level, qr_code_hash, parent_name, parent_phone, status)
      VALUES ('${STUDENT_REC_ID}', 'Youssef Tariq', 'ET-F-101', '${GROUP_ID}', 'Grade 10', 'QR-STAGEF-101', 'Tariq Guardian', '+201001234567', 'active');

    SELECT public.link_teacher_account('${TEACHER_REC_ID}'::uuid, '${teacherUserId}'::uuid);
    SELECT public.link_student_account('${STUDENT_REC_ID}'::uuid, '${studentUserId}'::uuid);
    SELECT public.link_parent_student('${parentUserId}'::uuid, '${STUDENT_REC_ID}'::uuid);

    INSERT INTO public.assignments (id, group_id, teacher_id, title, instructions, due_at)
      VALUES
        (
          '60000000-0000-4000-8000-000000000001'::uuid,
          '${GROUP_ID}'::uuid,
          '${TEACHER_REC_ID}'::uuid,
          'واجب الحركة (تجريبي)',
          'احسب السرعة المتوسطة مع كتابة مثال تطبيقي.',
          NOW() - INTERVAL '2 hours'
        ),
        (
          '60000000-0000-4000-8000-000000000002'::uuid,
          '${GROUP_2_ID}'::uuid,
          '${TEACHER_REC_ID}'::uuid,
          'واجب الجبر الخطي (تجريبي)',
          'حل مسائل المعادلات الخطية من المذكرة.',
          NOW() + INTERVAL '48 hours'
        );

    INSERT INTO public.assignment_submissions (id, assignment_id, student_id, answer_text, submitted_at, updated_at)
      VALUES (
        '70000000-0000-4000-8000-000000000001'::uuid,
        '60000000-0000-4000-8000-000000000001'::uuid,
        '${STUDENT_REC_ID}'::uuid,
        'السرعة = المسافة ÷ الزمن، مثال: 100م في 10ث = 10م/ث',
        NOW() - INTERVAL '3 hours',
        NOW() - INTERVAL '2 hours 30 minutes'
      );

    DO $$
    DECLARE
      v_room JSONB;
      v_lab JSONB;
      v_demo_dow SMALLINT := EXTRACT(DOW FROM (NOW() AT TIME ZONE 'Africa/Cairo')::DATE)::SMALLINT;
      v_demo_now TIME := (NOW() AT TIME ZONE 'Africa/Cairo')::TIME;
      v_demo_start TIME := GREATEST('00:05:00'::TIME, LEAST('22:50:00'::TIME, v_demo_now - INTERVAL '5 minutes'));
      v_demo_end TIME := LEAST('23:55:00'::TIME, v_demo_start + INTERVAL '90 minutes');
    BEGIN
      v_room := public.admin_upsert_room(NULL, 'Hall A', 30, 'Floor 1', TRUE, TRUE, 'smartboard');
      v_lab := public.admin_upsert_room(NULL, 'Lab B', 20, 'Floor 2', TRUE, FALSE, 'whiteboard');
      UPDATE public.groups
      SET room_id = (v_room ->> 'id')::uuid,
          room = 'Hall A'
      WHERE id IN ('${GROUP_ID}'::uuid, '${GROUP_3_ID}'::uuid);
      UPDATE public.groups
      SET room_id = (v_lab ->> 'id')::uuid,
          room = 'Lab B'
      WHERE id = '${GROUP_2_ID}'::uuid;
      PERFORM public.admin_upsert_class_session(
        NULL,
        '${GROUP_ID}'::uuid,
        (v_room ->> 'id')::uuid,
        v_demo_dow,
        v_demo_start,
        v_demo_end,
        'Live Demo Physics Session'
      );
      PERFORM public.admin_upsert_class_session(
        NULL,
        '${GROUP_2_ID}'::uuid,
        (v_lab ->> 'id')::uuid,
        ((v_demo_dow + 2) % 7)::smallint,
        '16:00'::time,
        '17:30'::time,
        'Weekly Math Session'
      );
      PERFORM public.admin_set_student_groups(
        '${STUDENT_REC_ID}'::uuid,
        ARRAY['${GROUP_ID}'::uuid, '${GROUP_2_ID}'::uuid]
      );
    END $$;

    SET request.jwt.claim.sub = '${teacherUserId}';

    SELECT public.create_teacher_online_exam(
      '${GROUP_ID}'::uuid,
      'Demo Physics Quiz',
      'Timed MCQ + True/False demo quiz.',
      20,
      NOW() - INTERVAL '1 hour',
      NOW() + INTERVAL '24 hours',
      '[{"question_type":"mcq","prompt":"What is the SI unit of force?","options":["Newton","Joule","Watt","Pascal"],"correct_option_index":0,"points":5},{"question_type":"true_false","prompt":"Velocity is a vector quantity.","options":["True","False"],"correct_option_index":0,"points":5}]'::jsonb
    );

    SELECT public.create_teacher_online_exam(
      '${GROUP_2_ID}'::uuid,
      'Demo Math Quiz',
      'Timed Algebra demo quiz for secondary enrolled group.',
      15,
      NOW() - INTERVAL '1 hour',
      NOW() + INTERVAL '24 hours',
      '[{"question_type":"mcq","prompt":"What is 2x = 10?","options":["x = 3","x = 5","x = 8","x = 10"],"correct_option_index":1,"points":5},{"question_type":"true_false","prompt":"Zero is an integer.","options":["True","False"],"correct_option_index":0,"points":5}]'::jsonb
    );

    SELECT public.save_teacher_student_attendance(
      '${STUDENT_REC_ID}'::uuid,
      '${GROUP_ID}'::uuid,
      (NOW() AT TIME ZONE 'Africa/Cairo')::date,
      'Present'::public.attendance_status
    );

    SELECT public.save_teacher_student_attendance(
      '${STUDENT_REC_ID}'::uuid,
      '${GROUP_2_ID}'::uuid,
      (NOW() AT TIME ZONE 'Africa/Cairo')::date,
      'Present'::public.attendance_status
    );

    SELECT public.award_student_bonus_points(
      '${STUDENT_REC_ID}'::uuid,
      15,
      'Active class participation'
    );

    SET request.jwt.claim.sub = '${adminId}';

    SELECT public.create_announcement(
      'all',
      NULL,
      'Welcome to EduTrack Learning Center',
      'Weekly schedules, online exams, analytics, and direct center messaging are active.',
      TRUE,
      NULL,
      NULL,
      NULL,
      NULL
    );

    SELECT public.send_direct_message(
      '${parentUserId}'::uuid,
      'Welcome! You can message center administration or group teachers directly here.',
      NULL,
      NULL,
      NULL,
      NULL
    );

    RESET ROLE;
  `);
}

let lock = Promise.resolve();
const withLock = (fn) => {
  const next = lock.then(fn, fn);
  lock = next.catch(() => undefined);
  return next;
};

async function setAuth(uid) {
  if (!uid) {
    await db.exec(`SET ROLE anon; SET request.jwt.claim.role = 'anon'; SET request.jwt.claim.sub = '';`);
  } else {
    await db.exec(
      `SET ROLE authenticated; SET request.jwt.claim.role = 'authenticated'; SET request.jwt.claim.sub = '${uid}';`
    );
  }
}

function parseBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        resolve({});
      }
    });
  });
}

function readRawBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

function extractUploadedFile(rawBuf, contentTypeHeader) {
  const ct = String(contentTypeHeader || '');
  const boundaryMatch = ct.match(/boundary=([^\s;]+)/i);
  if (!boundaryMatch) {
    return { buffer: rawBuf, mimeType: ct.split(';')[0].trim().toLowerCase() };
  }
  const boundary = boundaryMatch[1].replace(/^"|"$/g, '');
  const sep = Buffer.from(`--${boundary}`);
  let pos = rawBuf.indexOf(sep);
  while (pos !== -1) {
    const headerStart = pos + sep.length + 2; // skip \r\n
    if (headerStart >= rawBuf.length) break;
    const headerEnd = rawBuf.indexOf(Buffer.from('\r\n\r\n'), headerStart);
    if (headerEnd === -1) break;
    const headersText = rawBuf.subarray(headerStart, headerEnd).toString('utf8');
    const dataStart = headerEnd + 4;
    const nextSep = rawBuf.indexOf(sep, dataStart);
    if (nextSep === -1) break;
    const dataEnd = nextSep - 2; // strip trailing \r\n
    if (/filename=/i.test(headersText) || /name=""/i.test(headersText) || !/name="cacheControl"/i.test(headersText)) {
      const partCtMatch = headersText.match(/content-type:\s*([^\r\n;]+)/i);
      const partMime = partCtMatch ? partCtMatch[1].trim().toLowerCase() : 'application/octet-stream';
      return {
        buffer: rawBuf.subarray(dataStart, Math.max(dataStart, dataEnd)),
        mimeType: partMime,
      };
    }
    pos = nextSep;
  }
  return { buffer: rawBuf, mimeType: 'application/octet-stream' };
}

const demoStorageObjects = new Map();
const demoSignedTokens = new Map();
const MAX_ASSIGNMENT_PDF_BYTES = 5 * 1024 * 1024;
const MAX_LEARNING_MATERIAL_BYTES = 10 * 1024 * 1024;
const ALLOWED_LEARNING_MATERIAL_MIMES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
]);

async function isUidAuthorizedForAttachmentPath(targetUid, objectPath) {
  if (!targetUid) return false;
  return withLock(async () => {
    try {
      await db.exec('RESET ROLE;');
      const lookup = await db.query(
        `SELECT id FROM public.assignment_attachments WHERE object_path = $1::text LIMIT 1;`,
        [objectPath]
      );
      if (lookup.rows.length === 0) return false;
      const attachmentId = lookup.rows[0].id;
      await setAuth(targetUid);
      await db.query(`SELECT public.authorize_assignment_attachment_download($1::uuid);`, [attachmentId]);
      return true;
    } catch {
      return false;
    }
  });
}

async function isUidAuthorizedForSubmissionAttachmentPath(targetUid, objectPath) {
  if (!targetUid) return false;
  return withLock(async () => {
    try {
      await db.exec('RESET ROLE;');
      const lookup = await db.query(
        `SELECT id FROM public.assignment_submission_attachments WHERE object_path = $1::text LIMIT 1;`,
        [objectPath]
      );
      if (lookup.rows.length === 0) return false;
      const attachmentId = lookup.rows[0].id;
      await setAuth(targetUid);
      await db.query(`SELECT public.authorize_submission_attachment_download($1::uuid);`, [attachmentId]);
      return true;
    } catch {
      return false;
    }
  });
}

async function isUidAuthorizedForLearningMaterialPath(targetUid, objectPath) {
  if (!targetUid) return false;
  return withLock(async () => {
    try {
      await db.exec('RESET ROLE;');
      const lookup = await db.query(
        `SELECT id FROM public.learning_materials WHERE object_path = $1::text LIMIT 1;`,
        [objectPath]
      );
      if (lookup.rows.length === 0) return false;
      const materialId = lookup.rows[0].id;
      await setAuth(targetUid);
      await db.query(`SELECT public.authorize_learning_material_download($1::uuid);`, [materialId]);
      return true;
    } catch {
      return false;
    }
  });
}

async function isUidAuthorizedForCommunicationAttachmentPath(targetUid, objectPath) {
  if (!targetUid) return false;
  return withLock(async () => {
    try {
      await db.exec('RESET ROLE;');
      const annLookup = await db.query(
        `SELECT id FROM public.announcements WHERE attachment_object_path = $1::text LIMIT 1;`,
        [objectPath]
      );
      if (annLookup.rows.length > 0) {
        await setAuth(targetUid);
        await db.query(`SELECT public.authorize_announcement_attachment_download($1::uuid);`, [annLookup.rows[0].id]);
        return true;
      }
      const dmLookup = await db.query(
        `SELECT id FROM public.direct_messages WHERE attachment_object_path = $1::text LIMIT 1;`,
        [objectPath]
      );
      if (dmLookup.rows.length > 0) {
        await setAuth(targetUid);
        await db.query(`SELECT public.authorize_direct_message_attachment_download($1::uuid);`, [dmLookup.rows[0].id]);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  });
}

function sendJson(res, status, obj, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
    'Access-Control-Expose-Headers': 'Content-Range',
    ...extraHeaders,
  });
  res.end(obj === undefined ? '' : JSON.stringify(obj));
}

function sanitizeIdent(ident) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(ident)) {
    throw new Error(`Invalid SQL identifier: ${ident}`);
  }
  return ident;
}

function buildOrderSql(orderParam) {
  if (!orderParam) return '';
  const parts = orderParam.split(',').map((raw) => {
    const tokens = raw.trim().split('.');
    const col = sanitizeIdent(tokens[0]);
    const dir = tokens[1] === 'desc' ? 'DESC' : 'ASC';
    return `t.${col} ${dir}`;
  });
  return parts.length ? `ORDER BY ${parts.join(', ')}` : '';
}

function sessionPayloadForUser(user) {
  const token = makeJwt(user);
  return {
    access_token: token,
    token_type: 'bearer',
    expires_in: 3600,
    refresh_token: `ref-${user.id}`,
    user: {
      id: user.id,
      aud: 'authenticated',
      role: 'authenticated',
      email: user.email,
      user_metadata: { full_name: user.name },
    },
  };
}

try {
  await initDemoDatabase();
} catch (err) {
  console.error('DEMO_BRIDGE_INIT_ERROR:', err?.message || err);
  process.exit(1);
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
    });
    return res.end();
  }

  const url = new URL(req.url, `http://${DEMO_HOST}:${DEMO_BRIDGE_PORT}`);
  const uid = decodeJwtUid(req.headers.authorization);

  // STORAGE ENDPOINTS (Private buckets: assignment-attachments, assignment-submissions, learning-materials, communication-attachments)
  if (url.pathname.startsWith('/storage/v1/object/')) {
    try {
      const rest = url.pathname.slice('/storage/v1/object/'.length);
      const isSupportedBucket = (b) =>
        b === 'assignment-attachments' ||
        b === 'assignment-submissions' ||
        b === 'learning-materials' ||
        b === 'communication-attachments';

      // 1. Upload: POST /storage/v1/object/<bucket>/<path>
      const uploadBucketMatch = rest.match(
        /^(assignment-attachments|assignment-submissions|learning-materials|communication-attachments)\/(.+)$/
      );
      if (req.method === 'POST' && uploadBucketMatch) {
        const bucket = uploadBucketMatch[1];
        const objectPath = decodeURIComponent(uploadBucketMatch[2]);
        if (!uid) return sendJson(res, 401, { statusCode: '401', error: 'Unauthorized', message: 'Authentication required.' });
        if (req.headers['x-demo-storage-fail'] === '1') {
          return sendJson(res, 500, { statusCode: '500', error: 'StorageError', message: 'Simulated storage upload failure.' });
        }

        if (bucket === 'communication-attachments') {
          const commMatch = objectPath.match(/^(announcements|dm)\/([0-9a-f-]{36})\/[^/]+\.(pdf|png|jpe?g|webp)$/i);
          if (!commMatch || commMatch[2].toLowerCase() !== uid.toLowerCase()) {
            return sendJson(res, 403, { statusCode: '403', error: 'Forbidden', message: 'Invalid communication attachment path.' });
          }
          const kind = commMatch[1];
          const allowed = await withLock(async () => {
            await db.exec('RESET ROLE;');
            const pr = await db.query(`SELECT role FROM public.profiles WHERE id = $1::uuid;`, [uid]);
            const role = pr.rows[0]?.role;
            if (!role) return false;
            if (kind === 'announcements') return role === 'admin' || role === 'teacher';
            if (role === 'student') {
              const st = await db.query(`SELECT 1 FROM public.students WHERE user_id = $1::uuid AND status = 'active';`, [uid]);
              return st.rows.length > 0;
            }
            return role === 'admin' || role === 'teacher' || role === 'parent';
          });
          if (!allowed) {
            return sendJson(res, 403, { statusCode: '403', error: 'Forbidden', message: 'Not authorized to upload communication attachment.' });
          }
        } else if (bucket === 'assignment-attachments' || bucket === 'learning-materials') {
          const pathRegex =
            bucket === 'learning-materials'
              ? /^([0-9a-f-]{36})\/[^/]+\.(pdf|png|jpe?g|webp)$/i
              : /^([0-9a-f-]{36})\/[^/]+\.pdf$/i;
          const groupIdMatch = objectPath.match(pathRegex);
          if (!groupIdMatch) {
            return sendJson(res, 400, { statusCode: '400', error: 'InvalidPath', message: 'Invalid storage object path.' });
          }
          const targetGroupId = groupIdMatch[1];
          const allowed = await withLock(async () => {
            await db.exec('RESET ROLE;');
            const q = await db.query(
              `SELECT g.id
               FROM public.groups g
               JOIN public.teachers t ON t.id = g.teacher_id
               JOIN public.profiles p ON p.id = t.user_id
               WHERE g.id = $1::uuid AND p.id = $2::uuid AND p.role = 'teacher';`,
              [targetGroupId, uid]
            );
            return q.rows.length > 0;
          });
          if (!allowed) {
            return sendJson(res, 403, { statusCode: '403', error: 'Forbidden', message: 'Teacher is not assigned to this group.' });
          }
        } else {
          const subPathMatch = objectPath.match(/^([0-9a-f-]{36})\/([0-9a-f-]{36})\/[^/]+\.pdf$/i);
          if (!subPathMatch) {
            return sendJson(res, 400, { statusCode: '400', error: 'InvalidPath', message: 'Invalid submission PDF storage path.' });
          }
          const [, targetStudentId, targetAssignmentId] = subPathMatch;
          const allowed = await withLock(async () => {
            await db.exec('RESET ROLE;');
            const q = await db.query(
              `SELECT s.id
               FROM public.students s
               JOIN public.profiles p ON p.id = s.user_id
               JOIN public.assignments a ON a.group_id = s.group_id
               WHERE s.id = $1::uuid
                 AND a.id = $2::uuid
                 AND p.id = $3::uuid
                 AND p.role = 'student'
                 AND s.status = 'active'
                 AND NOW() < a.due_at;`,
              [targetStudentId, targetAssignmentId, uid]
            );
            return q.rows.length > 0;
          });
          if (!allowed) {
            return sendJson(res, 403, { statusCode: '403', error: 'Forbidden', message: 'Student is not authorized or deadline has passed.' });
          }
        }

        const rawBuf = await readRawBody(req);
        const { buffer, mimeType } = extractUploadedFile(rawBuf, req.headers['content-type']);
        if (bucket === 'learning-materials' || bucket === 'communication-attachments') {
          if (!ALLOWED_LEARNING_MATERIAL_MIMES.has(mimeType)) {
            return sendJson(res, 400, {
              statusCode: '400',
              error: 'InvalidMimeType',
              message: 'Only PDF, PNG, JPEG, or WEBP files are allowed.',
            });
          }
          if (mimeType === 'application/pdf' && !buffer.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
            return sendJson(res, 400, {
              statusCode: '400',
              error: 'InvalidMimeType',
              message: 'Only valid PDF files are allowed.',
            });
          }
          if (buffer.length <= 0 || buffer.length > MAX_LEARNING_MATERIAL_BYTES) {
            return sendJson(res, 400, {
              statusCode: '400',
              error: 'PayloadTooLarge',
              message: 'File size must be between 1 byte and 10 MB.',
            });
          }
        } else {
          if (mimeType !== 'application/pdf' || !buffer.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
            return sendJson(res, 400, { statusCode: '400', error: 'InvalidMimeType', message: 'Only valid PDF files are allowed.' });
          }
          if (buffer.length <= 0 || buffer.length > MAX_ASSIGNMENT_PDF_BYTES) {
            return sendJson(res, 400, { statusCode: '400', error: 'PayloadTooLarge', message: 'PDF size must be between 1 byte and 5 MB.' });
          }
        }
        demoStorageObjects.set(`${bucket}:${objectPath}`, {
          buffer,
          mimeType,
          sizeBytes: buffer.length,
          ownerUid: uid,
        });
        return sendJson(res, 200, { Key: `${bucket}/${objectPath}`, Id: objectPath });
      }

      // 2. Create signed URL: POST /storage/v1/object/sign/<bucket>/<path>
      const signMatch = rest.match(
        /^sign\/(assignment-attachments|assignment-submissions|learning-materials|communication-attachments)\/(.+)$/
      );
      if (req.method === 'POST' && signMatch) {
        const bucket = signMatch[1];
        const objectPath = decodeURIComponent(signMatch[2]);
        const authorized =
          bucket === 'assignment-attachments'
            ? await isUidAuthorizedForAttachmentPath(uid, objectPath)
            : bucket === 'learning-materials'
              ? await isUidAuthorizedForLearningMaterialPath(uid, objectPath)
              : bucket === 'communication-attachments'
                ? await isUidAuthorizedForCommunicationAttachmentPath(uid, objectPath)
                : await isUidAuthorizedForSubmissionAttachmentPath(uid, objectPath);
        if (!authorized) {
          return sendJson(res, 403, { statusCode: '403', error: 'Forbidden', message: 'Access denied to this attachment.' });
        }
        if (!demoStorageObjects.has(`${bucket}:${objectPath}`)) {
          return sendJson(res, 404, { statusCode: '404', error: 'NotFound', message: 'Object not found in storage.' });
        }
        const rawBody = await parseBody(req);
        const expiresIn = Math.max(10, Math.min(300, Number(rawBody.expiresIn) || 60));
        const token = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
        demoSignedTokens.set(token, {
          bucket,
          objectPath,
          uid,
          expiresAt: Date.now() + expiresIn * 1000,
        });
        return sendJson(res, 200, {
          signedURL: `/object/sign/${bucket}/${objectPath}?token=${encodeURIComponent(token)}`,
        });
      }

      // 3. Download via signed URL: GET /storage/v1/object/sign/<bucket>/<path>?token=...
      if (req.method === 'GET' && signMatch) {
        const bucket = signMatch[1];
        const objectPath = decodeURIComponent(signMatch[2]);
        const token = url.searchParams.get('token') || '';
        const tokenEntry = demoSignedTokens.get(token);
        if (!tokenEntry || tokenEntry.bucket !== bucket || tokenEntry.objectPath !== objectPath || Date.now() > tokenEntry.expiresAt) {
          return sendJson(res, 403, { statusCode: '403', error: 'InvalidToken', message: 'Signed URL is invalid or expired.' });
        }
        const stillAuthorized =
          bucket === 'assignment-attachments'
            ? await isUidAuthorizedForAttachmentPath(tokenEntry.uid, objectPath)
            : bucket === 'learning-materials'
              ? await isUidAuthorizedForLearningMaterialPath(tokenEntry.uid, objectPath)
              : bucket === 'communication-attachments'
                ? await isUidAuthorizedForCommunicationAttachmentPath(tokenEntry.uid, objectPath)
                : await isUidAuthorizedForSubmissionAttachmentPath(tokenEntry.uid, objectPath);
        if (!stillAuthorized) {
          return sendJson(res, 403, { statusCode: '403', error: 'Forbidden', message: 'Access revoked for this attachment.' });
        }
        const obj = demoStorageObjects.get(`${bucket}:${objectPath}`);
        if (!obj) {
          return sendJson(res, 404, { statusCode: '404', error: 'NotFound', message: 'Object not found.' });
        }
        res.writeHead(200, {
          'Content-Type': obj.mimeType || 'application/pdf',
          'Content-Length': String(obj.buffer.length),
          'Access-Control-Allow-Origin': '*',
        });
        return res.end(obj.buffer);
      }

      // 4. Delete object: DELETE /storage/v1/object/<bucket>
      if (req.method === 'DELETE' && isSupportedBucket(rest)) {
        if (!uid) return sendJson(res, 401, { message: 'Unauthorized' });
        const bodyDel = await parseBody(req);
        const prefixes = Array.isArray(bodyDel.prefixes) ? bodyDel.prefixes : [];
        for (const p of prefixes) {
          const key = `${rest}:${p}`;
          const obj = demoStorageObjects.get(key);
          if (obj && obj.ownerUid === uid) {
            demoStorageObjects.delete(key);
          }
        }
        return sendJson(res, 200, []);
      }

      return sendJson(res, 404, { message: `Unhandled storage route ${req.method} ${url.pathname}` });
    } catch (err) {
      return sendJson(res, 400, { message: err?.message || 'Storage error' });
    }
  }

  const body = req.method === 'GET' || req.method === 'HEAD' ? {} : await parseBody(req);

  try {
    if (url.pathname === '/health' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, mode: 'pglite-demo' });
    }

    // AUTH ENDPOINTS
    if (url.pathname === '/auth/v1/token' && req.method === 'POST') {
      const grantType = url.searchParams.get('grant_type') || 'password';
      if (grantType === 'refresh_token') {
        const refToken = String(body.refresh_token || '');
        const userId = refToken.startsWith('ref-') ? refToken.slice(4) : '';
        const user = Object.values(DEMO_USERS).find((u) => u.id === userId);
        if (!user) {
          return sendJson(res, 400, { error: 'invalid_grant', error_description: 'Invalid Refresh Token' });
        }
        return sendJson(res, 200, sessionPayloadForUser(user));
      }

      const email = String(body.email || '').trim().toLowerCase();
      const user = DEMO_USERS[email];
      if (!user || body.password !== user.password) {
        return sendJson(res, 400, { error: 'invalid_grant', error_description: 'Invalid login credentials' });
      }
      return sendJson(res, 200, sessionPayloadForUser(user));
    }

    if (url.pathname === '/auth/v1/user' && req.method === 'GET') {
      const user = Object.values(DEMO_USERS).find((u) => u.id === uid);
      if (!user) return sendJson(res, 401, { message: 'Invalid JWT' });
      return sendJson(res, 200, {
        id: user.id,
        aud: 'authenticated',
        role: 'authenticated',
        email: user.email,
        user_metadata: { full_name: user.name },
      });
    }

    if (url.pathname === '/auth/v1/user' && req.method === 'PUT') {
      const user = Object.values(DEMO_USERS).find((u) => u.id === uid);
      if (!user) return sendJson(res, 401, { message: 'Invalid JWT' });
      if (typeof body.password === 'string' && body.password.length >= 6) {
        user.password = body.password;
      }
      return sendJson(res, 200, {
        id: user.id,
        aud: 'authenticated',
        role: 'authenticated',
        email: user.email,
        user_metadata: { full_name: user.name },
      });
    }

    if (url.pathname === '/auth/v1/signup' && req.method === 'POST') {
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const meta = body.data && typeof body.data === 'object' ? body.data : {};
      const fullName = String(meta.full_name || meta.name || email.split('@')[0] || 'Demo User').trim();
      const phone = meta.phone ? String(meta.phone).trim() : null;
      const safeRole = meta.requested_role === 'parent' ? 'parent' : 'student';

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return sendJson(res, 400, { msg: 'Please enter a valid email address.' });
      }
      if (password.length < 8) {
        return sendJson(res, 400, { msg: 'Password must be at least 8 characters long.' });
      }
      if (DEMO_USERS[email]) {
        return sendJson(res, 400, { msg: 'User already registered' });
      }

      const createdUser = await withLock(async () => {
        if (phone) {
          const chk = await db.query(`SELECT public.is_valid_egyptian_mobile($1::text) AS ok;`, [phone]);
          if (!chk.rows[0]?.ok) {
            throw new Error('Please enter a valid Egyptian mobile number (010, 011, 012, or 015 — 11 digits).');
          }
        }
        const newId = crypto.randomUUID();
        await db.exec(`RESET ROLE;`);
        await db.query(`INSERT INTO auth.users (id, email) VALUES ($1::uuid, $2::text);`, [newId, email]);
        await setAuth(newId);
        await db.query(`SELECT public.ensure_self_registered_profile($1::text, $2::text, $3::text);`, [
          fullName,
          phone,
          safeRole,
        ]);
        await db.exec(`RESET ROLE;`);
        return {
          id: newId,
          email,
          password,
          role: safeRole,
          name: fullName,
        };
      });

      DEMO_USERS[email] = createdUser;
      return sendJson(res, 200, sessionPayloadForUser(createdUser));
    }

    if (url.pathname === '/auth/v1/resend' && req.method === 'POST') {
      return sendJson(res, 200, { messageId: 'demo-resend-noop' });
    }

    if (url.pathname === '/auth/v1/logout' && req.method === 'POST') {
      return sendJson(res, 204, undefined);
    }

    if (url.pathname === '/auth/v1/recover' && req.method === 'POST') {
      return sendJson(res, 501, {
        message:
          'Password reset email delivery requires Supabase Auth and is not supported by the local PGlite demo bridge.',
        error_code: 'demo_recovery_unsupported',
      });
    }

    // RPC ENDPOINTS
    if (url.pathname.startsWith('/rest/v1/rpc/') && req.method === 'POST') {
      const fn = url.pathname.replace('/rest/v1/rpc/', '');
      const result = await withLock(async () => {
        await setAuth(uid);
        let q;
        switch (fn) {
          case 'link_teacher_account':
            q = await db.query(`SELECT public.link_teacher_account($1::uuid, $2::uuid) AS res;`, [
              body.p_teacher_id,
              body.p_user_id,
            ]);
            break;
          case 'unlink_teacher_account':
            q = await db.query(`SELECT public.unlink_teacher_account($1::uuid, $2::uuid) AS res;`, [
              body.p_teacher_id,
              body.p_expected_user_id ?? null,
            ]);
            break;
          case 'link_student_account':
            q = await db.query(`SELECT public.link_student_account($1::uuid, $2::uuid) AS res;`, [
              body.p_student_id,
              body.p_user_id,
            ]);
            break;
          case 'unlink_student_account':
            q = await db.query(`SELECT public.unlink_student_account($1::uuid, $2::uuid) AS res;`, [
              body.p_student_id,
              body.p_expected_user_id ?? null,
            ]);
            break;
          case 'link_parent_student':
            q = await db.query(`SELECT public.link_parent_student($1::uuid, $2::uuid) AS res;`, [
              body.p_parent_id,
              body.p_student_id,
            ]);
            break;
          case 'unlink_parent_student':
            q = await db.query(`SELECT public.unlink_parent_student($1::uuid, $2::uuid) AS res;`, [
              body.p_parent_id,
              body.p_student_id,
            ]);
            break;
          case 'update_student_enrollment_status':
            q = await db.query(
              `SELECT public.update_student_enrollment_status($1::uuid, $2::text, $3::text, $4::text, $5::text) AS res;`,
              [
                body.p_student_id,
                body.p_new_status,
                body.p_expected_status ?? null,
                body.p_reason_category ?? null,
                body.p_reason ?? null,
              ]
            );
            break;
          case 'record_qr_attendance':
            q = await db.query(`SELECT public.record_qr_attendance($1::text, $2::uuid) AS res;`, [
              body.p_qr_hash,
              body.p_group_id,
            ]);
            break;
          case 'get_teacher_portal_context':
            q = await db.query(`SELECT public.get_teacher_portal_context() AS res;`);
            break;
          case 'get_teacher_group_students':
            q = await db.query(`SELECT public.get_teacher_group_students($1::uuid) AS res;`, [body.p_group_id]);
            break;
          case 'get_teacher_student_records':
            q = await db.query(`SELECT public.get_teacher_student_records($1::uuid, $2::uuid) AS res;`, [
              body.p_group_id,
              body.p_student_id,
            ]);
            break;
          case 'save_teacher_student_grade':
            q = await db.query(
              `SELECT public.save_teacher_student_grade($1::uuid, $2::uuid, $3::text, $4::public.grade_category, $5::numeric, $6::numeric, $7::date, $8::text) AS res;`,
              [
                body.p_group_id,
                body.p_student_id,
                body.p_assessment_title,
                body.p_grade_type,
                body.p_score,
                body.p_max_score,
                body.p_assessment_date,
                body.p_notes ?? body.p_remarks ?? null,
              ]
            );
            break;
          case 'save_teacher_student_note':
            q = await db.query(
              `SELECT public.save_teacher_student_note($1::uuid, $2::uuid, $3::text, $4::boolean) AS res;`,
              [body.p_group_id, body.p_student_id, body.p_feedback_text, body.p_is_parent_visible]
            );
            break;
          case 'get_student_portal_data':
            q = await db.query(`SELECT public.get_student_portal_data() AS res;`);
            break;
          case 'get_parent_portal_children':
            q = await db.query(`SELECT public.get_parent_portal_children() AS res;`);
            break;
          case 'get_parent_child_details':
            q = await db.query(`SELECT public.get_parent_child_details($1::uuid) AS res;`, [body.p_student_id]);
            break;
          case 'get_parent_child_assignments':
            q = await db.query(`SELECT public.get_parent_child_assignments($1::uuid) AS res;`, [body.p_student_id]);
            break;
          case 'create_teacher_assignment':
            q = await db.query(
              `SELECT public.create_teacher_assignment($1::uuid, $2::text, $3::text, $4::timestamptz, $5::text, $6::text, $7::integer, $8::text, $9::jsonb) AS res;`,
              [
                body.p_group_id,
                body.p_title,
                body.p_instructions,
                body.p_due_at,
                body.p_attachment_path ?? null,
                body.p_attachment_name ?? null,
                body.p_attachment_size ?? null,
                body.p_attachment_mime_type ?? null,
                body.p_mcq_questions ? JSON.stringify(body.p_mcq_questions) : null,
              ]
            );
            break;
          case 'authorize_assignment_attachment_download':
            q = await db.query(
              `SELECT public.authorize_assignment_attachment_download($1::uuid) AS res;`,
              [body.p_attachment_id]
            );
            break;
          case 'get_teacher_assignments':
            q = await db.query(`SELECT public.get_teacher_assignments($1::uuid) AS res;`, [body.p_group_id]);
            break;
          case 'update_teacher_assignment':
            q = await db.query(
              `SELECT public.update_teacher_assignment($1::uuid, $2::text, $3::text, $4::timestamptz, $5::integer, $6::jsonb) AS res;`,
              [
                body.p_assignment_id,
                body.p_title,
                body.p_instructions,
                body.p_due_at,
                body.p_expected_version ?? null,
                body.p_mcq_questions ? JSON.stringify(body.p_mcq_questions) : null,
              ]
            );
            break;
          case 'get_student_assignments':
            q = await db.query(`SELECT public.get_student_assignments() AS res;`);
            break;
          case 'submit_student_assignment':
            q = await db.query(
              `SELECT public.submit_student_assignment($1::uuid, $2::text, $3::text, $4::text, $5::integer, $6::text, $7::integer, $8::jsonb) AS res;`,
              [
                body.p_assignment_id,
                body.p_answer_text ?? null,
                body.p_attachment_path ?? null,
                body.p_attachment_name ?? null,
                body.p_attachment_size ?? null,
                body.p_attachment_mime_type ?? null,
                body.p_expected_assignment_version ?? null,
                body.p_mcq_answers ? JSON.stringify(body.p_mcq_answers) : null,
              ]
            );
            break;
          case 'authorize_submission_attachment_download':
            q = await db.query(
              `SELECT public.authorize_submission_attachment_download($1::uuid) AS res;`,
              [body.p_attachment_id]
            );
            break;
          case 'get_teacher_assignment_submissions':
            q = await db.query(
              `SELECT public.get_teacher_assignment_submissions($1::uuid) AS res;`,
              [body.p_assignment_id]
            );
            break;
          case 'grade_assignment_submission':
            q = await db.query(
              `SELECT public.grade_assignment_submission($1::uuid, $2::numeric, $3::numeric, $4::integer) AS res;`,
              [
                body.p_submission_id,
                body.p_score,
                body.p_max_score,
                body.p_expected_grade_version ?? null,
              ]
            );
            break;
          case 'get_group_chat_messages':
            q = await db.query(`SELECT public.get_group_chat_messages($1::uuid) AS res;`, [body.p_group_id]);
            break;
          case 'send_group_chat_message':
            q = await db.query(
              `SELECT public.send_group_chat_message($1::uuid, $2::text) AS res;`,
              [body.p_group_id, body.p_body]
            );
            break;
          // Batch 1: Rooms, Weekly Schedules & Teacher Scoped Attendance
          case 'admin_list_rooms':
            q = await db.query(`SELECT public.admin_list_rooms() AS res;`);
            break;
          case 'admin_upsert_room':
            q = await db.query(
              `SELECT public.admin_upsert_room($1::uuid, $2::text, $3::integer, $4::text, $5::boolean, $6::boolean, $7::text) AS res;`,
              [
                body.p_id ?? null,
                body.p_name ?? null,
                body.p_capacity ?? 30,
                body.p_floor_or_location ?? null,
                body.p_is_active ?? true,
                body.p_has_ac ?? false,
                body.p_board_type ?? 'whiteboard',
              ]
            );
            break;
          case 'admin_delete_group':
            q = await db.query(`SELECT public.admin_delete_group($1::uuid) AS res;`, [body.p_group_id]);
            break;
          case 'admin_list_groups_with_details':
            q = await db.query(`SELECT public.admin_list_groups_with_details() AS res;`);
            break;
          // Batch 6B: Multi-Group Enrollments & Student Transfer/Makeup Requests
          case 'admin_list_student_enrollments':
            q = await db.query(`SELECT public.admin_list_student_enrollments() AS res;`);
            break;
          case 'admin_set_student_groups':
            q = await db.query(
              `SELECT public.admin_set_student_groups($1::uuid, $2::uuid[]) AS res;`,
              [body.p_student_id, Array.isArray(body.p_group_ids) ? body.p_group_ids : []]
            );
            break;
          case 'get_student_available_transfer_groups':
            q = await db.query(`SELECT public.get_student_available_transfer_groups() AS res;`);
            break;
          case 'submit_student_group_request':
            q = await db.query(
              `SELECT public.submit_student_group_request($1::text, $2::uuid, $3::uuid, $4::text, $5::date) AS res;`,
              [
                body.p_request_type,
                body.p_from_group_id ?? null,
                body.p_to_group_id,
                body.p_reason,
                body.p_session_date ?? null,
              ]
            );
            break;
          case 'get_my_student_group_requests':
            q = await db.query(`SELECT public.get_my_student_group_requests() AS res;`);
            break;
          case 'get_parent_child_group_requests':
            q = await db.query(`SELECT public.get_parent_child_group_requests($1::uuid) AS res;`, [
              body.p_student_id,
            ]);
            break;
          case 'admin_list_group_requests':
            q = await db.query(`SELECT public.admin_list_group_requests($1::text) AS res;`, [
              body.p_status ?? null,
            ]);
            break;
          case 'admin_review_group_request':
            q = await db.query(
              `SELECT public.admin_review_group_request($1::uuid, $2::text, $3::text) AS res;`,
              [body.p_request_id, body.p_decision, body.p_admin_note ?? null]
            );
            break;
          // Batch 6C: Self-registration profile provisioning
          case 'ensure_self_registered_profile':
            q = await db.query(
              `SELECT public.ensure_self_registered_profile($1::text, $2::text, $3::text) AS res;`,
              [body.p_full_name ?? null, body.p_phone ?? null, body.p_role ?? 'student']
            );
            break;
          case 'admin_delete_room':
            q = await db.query(`SELECT public.admin_delete_room($1::uuid) AS res;`, [body.p_room_id]);
            break;
          case 'admin_list_class_sessions':
            q = await db.query(`SELECT public.admin_list_class_sessions() AS res;`);
            break;
          case 'admin_upsert_class_session':
            q = await db.query(
              `SELECT public.admin_upsert_class_session($1::uuid, $2::uuid, $3::uuid, $4::smallint, $5::time, $6::time, $7::text) AS res;`,
              [
                body.p_id ?? null,
                body.p_group_id ?? null,
                body.p_room_id ?? null,
                body.p_day_of_week ?? null,
                body.p_start_time ?? null,
                body.p_end_time ?? null,
                body.p_notes ?? null,
              ]
            );
            break;
          case 'admin_delete_class_session':
            q = await db.query(`SELECT public.admin_delete_class_session($1::uuid) AS res;`, [body.p_session_id]);
            break;
          case 'admin_create_group_with_sessions':
            q = await db.query(
              `SELECT public.admin_create_group_with_sessions($1::text, $2::text, $3::text, $4::uuid, $5::text, $6::integer, $7::uuid, $8::jsonb) AS res;`,
              [
                body.p_name ?? null,
                body.p_grade_level ?? null,
                body.p_subject ?? 'General',
                body.p_room_id ?? null,
                body.p_room ?? null,
                body.p_capacity ?? 30,
                body.p_teacher_id ?? null,
                JSON.stringify(Array.isArray(body.p_sessions) ? body.p_sessions : []),
              ]
            );
            break;
          case 'get_teacher_weekly_schedule':
            q = await db.query(`SELECT public.get_teacher_weekly_schedule() AS res;`);
            break;
          case 'get_student_weekly_schedule':
            q = await db.query(`SELECT public.get_student_weekly_schedule() AS res;`);
            break;
          case 'get_parent_child_weekly_schedule':
            q = await db.query(`SELECT public.get_parent_child_weekly_schedule($1::uuid) AS res;`, [body.p_student_id]);
            break;
          case 'get_teacher_group_attendance':
            q = await db.query(`SELECT public.get_teacher_group_attendance($1::uuid, $2::date) AS res;`, [
              body.p_group_id,
              body.p_date,
            ]);
            break;
          case 'save_teacher_student_attendance':
            q = await db.query(
              `SELECT public.save_teacher_student_attendance($1::uuid, $2::uuid, $3::date, $4::public.attendance_status) AS res;`,
              [body.p_student_id, body.p_group_id, body.p_date, body.p_status]
            );
            break;
          case 'record_teacher_qr_attendance':
            q = await db.query(`SELECT public.record_teacher_qr_attendance($1::text, $2::uuid) AS res;`, [
              body.p_qr_hash,
              body.p_group_id,
            ]);
            break;
          // Batch 1: Admin Account, Student, Teacher & Parent CRUD
          case 'admin_update_student':
            q = await db.query(
              `SELECT public.admin_update_student($1::uuid, $2::text, $3::text, $4::uuid, $5::text, $6::text) AS res;`,
              [
                body.p_student_id,
                body.p_full_name,
                body.p_grade_level,
                body.p_group_id ?? null,
                body.p_parent_name ?? null,
                body.p_parent_phone ?? null,
              ]
            );
            break;
          case 'admin_delete_student':
            q = await db.query(`SELECT public.admin_delete_student($1::uuid) AS res;`, [body.p_student_id]);
            break;
          case 'admin_update_teacher':
            q = await db.query(
              `SELECT public.admin_update_teacher($1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text) AS res;`,
              [
                body.p_teacher_id,
                body.p_full_name,
                body.p_subject,
                body.p_email,
                body.p_phone ?? null,
                body.p_room_number ?? null,
              ]
            );
            break;
          case 'admin_delete_teacher':
            q = await db.query(`SELECT public.admin_delete_teacher($1::uuid) AS res;`, [body.p_teacher_id]);
            break;
          case 'admin_list_parent_accounts':
            q = await db.query(`SELECT public.admin_list_parent_accounts() AS res;`);
            break;
          case 'admin_update_user_profile':
            q = await db.query(`SELECT public.admin_update_user_profile($1::uuid, $2::text, $3::text) AS res;`, [
              body.p_user_id,
              body.p_full_name,
              body.p_phone ?? null,
            ]);
            break;
          // Batch 2: Notifications Center & Exam Date Alerts
          case 'get_my_notifications':
            q = await db.query(`SELECT public.get_my_notifications($1::integer) AS res;`, [body.p_limit ?? 30]);
            break;
          case 'mark_notification_read':
            q = await db.query(`SELECT public.mark_notification_read($1::uuid) AS res;`, [body.p_notification_id]);
            break;
          case 'mark_all_notifications_read':
            q = await db.query(`SELECT public.mark_all_notifications_read() AS res;`);
            break;
          case 'publish_exam_schedule_notification':
            q = await db.query(
              `SELECT public.publish_exam_schedule_notification($1::uuid, $2::text, $3::timestamptz, $4::text) AS res;`,
              [body.p_group_id, body.p_exam_title, body.p_exam_date, body.p_details ?? null]
            );
            break;
          // Batch 3: Online Timed Exams & Learning Materials
          case 'create_teacher_online_exam':
            q = await db.query(
              `SELECT public.create_teacher_online_exam($1::uuid, $2::text, $3::text, $4::integer, $5::timestamptz, $6::timestamptz, $7::jsonb) AS res;`,
              [
                body.p_group_id,
                body.p_title,
                body.p_description ?? null,
                body.p_duration_minutes,
                body.p_starts_at,
                body.p_ends_at,
                JSON.stringify(body.p_questions ?? []),
              ]
            );
            break;
          case 'get_teacher_online_exams':
            q = await db.query(`SELECT public.get_teacher_online_exams($1::uuid) AS res;`, [body.p_group_id]);
            break;
          case 'get_teacher_exam_results':
            q = await db.query(`SELECT public.get_teacher_exam_results($1::uuid) AS res;`, [body.p_exam_id]);
            break;
          case 'get_student_online_exams':
            q = await db.query(`SELECT public.get_student_online_exams() AS res;`);
            break;
          case 'start_student_exam_attempt':
            q = await db.query(`SELECT public.start_student_exam_attempt($1::uuid) AS res;`, [body.p_exam_id]);
            break;
          case 'save_student_exam_draft':
            q = await db.query(
              `SELECT public.save_student_exam_draft($1::uuid, $2::jsonb, $3::integer) AS res;`,
              [
                body.p_attempt_id,
                JSON.stringify(body.p_answers ?? {}),
                typeof body.p_expected_draft_version === 'number' ? body.p_expected_draft_version : null,
              ]
            );
            break;
          case 'submit_student_exam_attempt':
            q = await db.query(`SELECT public.submit_student_exam_attempt($1::uuid, $2::jsonb) AS res;`, [
              body.p_attempt_id,
              JSON.stringify(body.p_answers ?? {}),
            ]);
            break;
          case 'create_teacher_learning_material':
            q = await db.query(
              `SELECT public.create_teacher_learning_material($1::uuid, $2::text, $3::text, $4::text, $5::text, $6::bigint, $7::text) AS res;`,
              [
                body.p_group_id,
                body.p_title,
                body.p_description ?? null,
                body.p_object_path,
                body.p_file_name,
                body.p_file_size_bytes,
                body.p_mime_type,
              ]
            );
            break;
          case 'get_teacher_learning_materials':
            q = await db.query(`SELECT public.get_teacher_learning_materials($1::uuid) AS res;`, [body.p_group_id]);
            break;
          case 'delete_teacher_learning_material':
            q = await db.query(`SELECT public.delete_teacher_learning_material($1::uuid) AS res;`, [
              body.p_material_id,
            ]);
            break;
          case 'get_student_learning_materials':
            q = await db.query(`SELECT public.get_student_learning_materials() AS res;`);
            break;
          case 'authorize_learning_material_download':
            q = await db.query(`SELECT public.authorize_learning_material_download($1::uuid) AS res;`, [
              body.p_material_id,
            ]);
            break;
          // Batch 4: Analytics, Reports & Gamification
          case 'get_admin_analytics_report':
            q = await db.query(
              `SELECT public.get_admin_analytics_report($1::integer, $2::uuid) AS res;`,
              [body.p_days ?? 30, body.p_group_id ?? null]
            );
            break;
          case 'get_teacher_group_analytics':
            q = await db.query(
              `SELECT public.get_teacher_group_analytics($1::uuid, $2::integer) AS res;`,
              [body.p_group_id, body.p_days ?? 30]
            );
            break;
          case 'award_student_bonus_points':
            q = await db.query(
              `SELECT public.award_student_bonus_points($1::uuid, $2::integer, $3::text) AS res;`,
              [body.p_student_id, body.p_points, body.p_reason]
            );
            break;
          case 'get_student_gamification_profile':
            q = await db.query(`SELECT public.get_student_gamification_profile() AS res;`);
            break;
          case 'get_parent_child_gamification':
            q = await db.query(
              `SELECT public.get_parent_child_gamification($1::uuid) AS res;`,
              [body.p_student_id]
            );
            break;
          // Batch 5: Communication, 1-on-1 DMs & Announcements
          case 'create_announcement':
            q = await db.query(
              `SELECT public.create_announcement($1::text, $2::uuid, $3::text, $4::text, $5::boolean, $6::text, $7::text, $8::bigint, $9::text) AS res;`,
              [
                body.p_scope,
                body.p_group_id ?? null,
                body.p_title,
                body.p_body,
                body.p_is_pinned ?? false,
                body.p_attachment_path ?? null,
                body.p_attachment_name ?? null,
                body.p_attachment_size ?? null,
                body.p_attachment_mime_type ?? null,
              ]
            );
            break;
          case 'get_my_announcements':
            q = await db.query(`SELECT public.get_my_announcements($1::integer) AS res;`, [body.p_limit ?? 30]);
            break;
          case 'delete_announcement':
            q = await db.query(`SELECT public.delete_announcement($1::uuid) AS res;`, [body.p_announcement_id]);
            break;
          case 'authorize_announcement_attachment_download':
            q = await db.query(`SELECT public.authorize_announcement_attachment_download($1::uuid) AS res;`, [
              body.p_announcement_id,
            ]);
            break;
          case 'get_direct_message_contacts':
            q = await db.query(`SELECT public.get_direct_message_contacts() AS res;`);
            break;
          case 'get_my_direct_threads':
            q = await db.query(`SELECT public.get_my_direct_threads() AS res;`);
            break;
          case 'get_direct_thread_messages':
            q = await db.query(
              `SELECT public.get_direct_thread_messages($1::uuid, $2::integer) AS res;`,
              [body.p_partner_user_id, body.p_limit ?? 60]
            );
            break;
          case 'send_direct_message':
            q = await db.query(
              `SELECT public.send_direct_message($1::uuid, $2::text, $3::text, $4::text, $5::bigint, $6::text) AS res;`,
              [
                body.p_recipient_user_id,
                body.p_body ?? null,
                body.p_attachment_path ?? null,
                body.p_attachment_name ?? null,
                body.p_attachment_size ?? null,
                body.p_attachment_mime_type ?? null,
              ]
            );
            break;
          case 'authorize_direct_message_attachment_download':
            q = await db.query(`SELECT public.authorize_direct_message_attachment_download($1::uuid) AS res;`, [
              body.p_message_id,
            ]);
            break;
          // Batch 7C + 7R: Bulk Import, Archiving & Makeup Roster RPCs
          case 'admin_bulk_import_groups':
            q = await db.query(`SELECT public.admin_bulk_import_groups($1::jsonb, $2::text) AS res;`, [
              JSON.stringify(body.p_rows ?? []),
              body.p_idempotency_key ?? null,
            ]);
            break;
          case 'admin_bulk_import_students':
            q = await db.query(`SELECT public.admin_bulk_import_students($1::jsonb, $2::text) AS res;`, [
              JSON.stringify(body.p_rows ?? []),
              body.p_idempotency_key ?? null,
            ]);
            break;
          case 'admin_archive_group':
            q = await db.query(`SELECT public.admin_archive_group($1::uuid) AS res;`, [
              body.p_group_id,
            ]);
            break;
          case 'admin_unarchive_group':
            q = await db.query(`SELECT public.admin_unarchive_group($1::uuid) AS res;`, [
              body.p_group_id,
            ]);
            break;
          case 'get_group_makeup_students_for_date':
            q = await db.query(
              `SELECT public.get_group_makeup_students_for_date($1::uuid, $2::date) AS res;`,
              [body.p_group_id ?? null, body.p_date ?? null]
            );
            break;
          default:
            return { err: { status: 404, message: `Unknown RPC ${fn}` } };
        }
        const raw = q.rows[0]?.res;
        return { data: typeof raw === 'string' ? JSON.parse(raw) : raw };
      });
      if (result.err) return sendJson(res, result.err.status, result.err);
      return sendJson(res, 200, result.data);
    }

    // TABLE REST ENDPOINTS
    if (url.pathname.startsWith('/rest/v1/')) {
      const table = sanitizeIdent(url.pathname.replace('/rest/v1/', ''));
      const selectParam = url.searchParams.get('select') || '*';
      const accept = String(req.headers.accept || '');
      const prefer = String(req.headers.prefer || '');
      const isSingleObj = accept.includes('application/vnd.pgrst.object+json');
      const isHead = req.method === 'HEAD';

      const whereClauses = [];
      const args = [];
      for (const [k, v] of url.searchParams.entries()) {
        if (['select', 'order', 'limit', 'offset', 'on_conflict'].includes(k)) continue;
        const col = sanitizeIdent(k);
        const dotIdx = v.indexOf('.');
        const op = v.slice(0, dotIdx);
        const rawVal = v.slice(dotIdx + 1);
        if (op === 'eq') {
          args.push(rawVal);
          whereClauses.push(`t.${col}::text = $${args.length}::text`);
        } else if (op === 'neq') {
          args.push(rawVal);
          whereClauses.push(`t.${col}::text <> $${args.length}::text`);
        } else if (op === 'gte') {
          args.push(rawVal);
          whereClauses.push(`t.${col}::text >= $${args.length}::text`);
        } else if (op === 'lte') {
          args.push(rawVal);
          whereClauses.push(`t.${col}::text <= $${args.length}::text`);
        } else if (op === 'is') {
          if (rawVal === 'null') {
            whereClauses.push(`t.${col} IS NULL`);
          } else if (rawVal === 'true' || rawVal === 'false') {
            whereClauses.push(`t.${col} IS ${rawVal.toUpperCase()}`);
          }
        } else if (op === 'in') {
          const items = rawVal
            .replace(/^\(|\)$/g, '')
            .split(',')
            .filter(Boolean);
          args.push(items);
          whereClauses.push(`t.${col}::text = ANY($${args.length}::text[])`);
        }
      }
      const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';

      if (req.method === 'GET' || isHead) {
        const orderSql = buildOrderSql(url.searchParams.get('order'));
        const limitParam = url.searchParams.get('limit');
        const limitSql = limitParam && /^\d+$/.test(limitParam) ? `LIMIT ${Number(limitParam)}` : '';

        const out = await withLock(async () => {
          await setAuth(uid);
          if (isHead && prefer.includes('count=exact')) {
            const c = await db.query(`SELECT count(*)::int AS cnt FROM public.${table} t ${whereSql};`, args);
            return { headCount: c.rows[0].cnt };
          }
          let sql = `SELECT t.* FROM public.${table} t ${whereSql} ${orderSql} ${limitSql};`;
          if (table === 'groups' && selectParam.includes('teachers')) {
            sql = `SELECT t.*, CASE WHEN tr.id IS NULL THEN NULL ELSE jsonb_build_object('full_name', tr.full_name) END AS teachers FROM public.groups t LEFT JOIN public.teachers tr ON tr.id = t.teacher_id ${whereSql} ${orderSql} ${limitSql};`;
          } else if (table === 'students' && selectParam.includes('groups')) {
            sql = `SELECT t.*, CASE WHEN gp.id IS NULL THEN NULL ELSE jsonb_build_object('name', gp.name) END AS groups FROM public.students t LEFT JOIN public.groups gp ON gp.id = t.group_id ${whereSql} ${orderSql} ${limitSql};`;
          } else if (table === 'attendance' && (selectParam.includes('students') || selectParam.includes('groups'))) {
            sql = `SELECT t.*, jsonb_build_object('full_name', st.full_name, 'student_code', st.student_code) AS students, CASE WHEN gp.id IS NULL THEN NULL ELSE jsonb_build_object('name', gp.name) END AS groups FROM public.attendance t LEFT JOIN public.students st ON st.id = t.student_id LEFT JOIN public.groups gp ON gp.id = t.group_id ${whereSql} ${orderSql} ${limitSql};`;
          } else if (
            table === 'parent_student_links' &&
            (selectParam.includes('profiles') || selectParam.includes('students'))
          ) {
            sql = `SELECT t.*, jsonb_build_object('full_name', pr.full_name, 'email', pr.email) AS parent, jsonb_build_object('full_name', st.full_name, 'student_code', st.student_code) AS student FROM public.parent_student_links t LEFT JOIN public.profiles pr ON pr.id = t.parent_id LEFT JOIN public.students st ON st.id = t.student_id ${whereSql} ${orderSql} ${limitSql};`;
          }
          const q = await db.query(sql, args);
          const normalized = q.rows.map((r) => ({
            ...r,
            date: r.date instanceof Date ? r.date.toISOString().slice(0, 10) : r.date,
            assessment_date:
              r.assessment_date instanceof Date ? r.assessment_date.toISOString().slice(0, 10) : r.assessment_date,
            check_in_time:
              typeof r.check_in_time === 'string' && r.check_in_time.length >= 5
                ? r.check_in_time.slice(0, 5)
                : r.check_in_time,
          }));
          return { rows: normalized };
        });

        if (isHead) {
          return sendJson(res, 200, undefined, { 'Content-Range': `0-0/${out.headCount}` });
        }
        if (isSingleObj) {
          if (out.rows.length === 0) return sendJson(res, 406, { code: 'PGRST116', message: '0 rows' });
          return sendJson(res, 200, out.rows[0]);
        }
        return sendJson(res, 200, out.rows);
      }

      if (req.method === 'PATCH') {
        const out = await withLock(async () => {
          await setAuth(uid);
          const keys = Object.keys(body).map(sanitizeIdent);
          const sets = keys
            .map((k, i) => (k.endsWith('_id') ? `${k} = $${i + 1}::uuid` : `${k} = $${i + 1}`))
            .join(', ');
          const allArgs = [...keys.map((k) => body[k]), ...args];
          const shiftedWhere = whereSql.replace(/\$(\d+)/g, (_, n) => `$${Number(n) + keys.length}`);
          const q = await db.query(`UPDATE public.${table} t SET ${sets} ${shiftedWhere} RETURNING t.*;`, allArgs);
          let rows = q.rows;
          if (table === 'groups' && selectParam.includes('teachers') && rows.length > 0) {
            const en = await db.query(
              `SELECT g.*, CASE WHEN tr.id IS NULL THEN NULL ELSE jsonb_build_object('full_name', tr.full_name) END AS teachers FROM public.groups g LEFT JOIN public.teachers tr ON tr.id = g.teacher_id WHERE g.id = $1::uuid;`,
              [rows[0].id]
            );
            rows = en.rows;
          }
          return rows;
        });
        return sendJson(res, 200, isSingleObj ? out[0] ?? null : out);
      }

      if (req.method === 'POST') {
        const rowsIn = Array.isArray(body) ? body : [body];
        if (table === 'activity_logs') {
          try {
            const r = rowsIn[0];
            if (r) {
              const keys = Object.keys(r).map(sanitizeIdent);
              await withLock(async () => {
                await setAuth(uid);
                await db.query(
                  `INSERT INTO public.activity_logs (${keys.join(',')}) VALUES (${keys
                    .map((_, i) => `$${i + 1}`)
                    .join(',')});`,
                  keys.map((k) => r[k])
                );
              });
            }
          } catch {
            // Activity logs must never block primary operations
          }
          return sendJson(res, 201, rowsIn);
        }
        const out = await withLock(async () => {
          await setAuth(uid);
          const r = rowsIn[0];
          const keys = Object.keys(r).map(sanitizeIdent);
          let conflictSql = '';
          if (
            table === 'attendance' &&
            (url.searchParams.get('on_conflict') === 'student_id,group_id,date' ||
              url.searchParams.get('on_conflict') === 'student_id,date') &&
            prefer.split(',').some((option) => option.trim() === 'resolution=merge-duplicates')
          ) {
            const updates = keys
              .filter((key) => key !== 'student_id' && key !== 'group_id' && key !== 'date')
              .map((key) => `${key} = EXCLUDED.${key}`);
            conflictSql = ` ON CONFLICT (student_id, group_id, date) DO UPDATE SET ${updates.join(', ')}`;
          }
          const q = await db.query(
            `INSERT INTO public.${table} (${keys.join(',')}) VALUES (${keys
              .map((_, i) => `$${i + 1}`)
              .join(',')})${conflictSql} RETURNING *;`,
            keys.map((k) => r[k])
          );
          return q.rows;
        });
        return sendJson(res, 201, isSingleObj ? out[0] : out);
      }

      if (req.method === 'DELETE') {
        const out = await withLock(async () => {
          await setAuth(uid);
          const q = await db.query(`DELETE FROM public.${table} t ${whereSql} RETURNING *;`, args);
          return q.rows;
        });
        return sendJson(res, 200, out);
      }
    }

    return sendJson(res, 404, { message: `Unhandled route ${req.method} ${url.pathname}` });
  } catch (err) {
    return sendJson(res, 400, { message: err?.message || 'SQL error', code: err?.code });
  }
});

server.on('error', (err) => {
  console.error(`DEMO_BRIDGE_LISTEN_ERROR (${DEMO_HOST}:${DEMO_BRIDGE_PORT}): ${err?.message || err}`);
  process.exit(1);
});

server.listen(DEMO_BRIDGE_PORT, DEMO_HOST, () => {
  console.log(`DEMO_BRIDGE_READY http://${DEMO_HOST}:${DEMO_BRIDGE_PORT}`);
});
