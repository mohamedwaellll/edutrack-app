import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

type PortalInviteRole = 'student' | 'parent' | 'teacher';

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
    },
  });
}

function isUuid(val: unknown): val is string {
  return typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val.trim());
}

function isAllowedRedirectUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.pathname.replace(/\/+$/, '') !== '/reset-password') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ ok: false, code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  const supabaseServiceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

  if (!supabaseUrl || !supabaseAnonKey || !supabaseServiceRoleKey) {
    return jsonResponse(
      { ok: false, code: 'SERVER_MISCONFIGURED', message: 'Server authentication configuration is missing.' },
      500
    );
  }

  const authHeader = req.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) {
    return jsonResponse({ ok: false, code: 'UNAUTHORIZED', message: 'Authentication required.' }, 401);
  }

  let body: {
    role?: string;
    email?: string;
    fullName?: string;
    phone?: string | null;
    studentId?: string;
    studentIds?: string[];
    teacherId?: string;
    redirectTo?: string;
  };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ ok: false, code: 'INVALID_BODY', message: 'Invalid JSON request body.' }, 400);
  }

  const targetRole = (typeof body.role === 'string' ? body.role.trim().toLowerCase() : '') as PortalInviteRole;
  if (targetRole !== 'student' && targetRole !== 'parent' && targetRole !== 'teacher') {
    return jsonResponse({ ok: false, code: 'INVALID_ROLE', message: 'Role must be student, parent, or teacher.' }, 400);
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!email || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)) {
    return jsonResponse({ ok: false, code: 'INVALID_EMAIL', message: 'Valid email address is required.' }, 400);
  }

  const callerClient = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const adminClient = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // 1. Verify caller JWT and admin role via public.profiles
  const { data: userData, error: userErr } = await callerClient.auth.getUser();
  if (userErr || !userData?.user?.id) {
    return jsonResponse({ ok: false, code: 'UNAUTHORIZED', message: 'Invalid or expired user session.' }, 401);
  }

  const { data: callerProfile, error: callerProfileErr } = await adminClient
    .from('profiles')
    .select('role')
    .eq('id', userData.user.id)
    .maybeSingle();

  if (callerProfileErr || !callerProfile || callerProfile.role !== 'admin') {
    return jsonResponse(
      { ok: false, code: 'FORBIDDEN', message: 'Access denied: Administrator privileges required.' },
      403
    );
  }

  // 2. Validate role-specific target references
  let derivedFullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
  const phone = typeof body.phone === 'string' && body.phone.trim() ? body.phone.trim() : null;
  const studentId = isUuid(body.studentId) ? body.studentId.trim() : null;
  const teacherId = isUuid(body.teacherId) ? body.teacherId.trim() : null;
  const studentIds = Array.isArray(body.studentIds)
    ? Array.from(new Set(body.studentIds.filter((id) => isUuid(id)).map((id) => id.trim())))
    : [];

  if (targetRole === 'student') {
    if (!studentId) {
      return jsonResponse({ ok: false, code: 'INVALID_STUDENT_ID', message: 'Valid studentId is required.' }, 400);
    }
    const { data: studentRow, error: stErr } = await adminClient
      .from('students')
      .select('id, full_name, user_id')
      .eq('id', studentId)
      .maybeSingle();
    if (stErr || !studentRow) {
      return jsonResponse({ ok: false, code: 'STUDENT_NOT_FOUND', message: 'Student record not found.' }, 404);
    }
    if (studentRow.user_id) {
      return jsonResponse({
        ok: true,
        code: 'ALREADY_LINKED',
        userId: studentRow.user_id,
        email,
      });
    }
    derivedFullName = derivedFullName || String(studentRow.full_name || '').trim();
  } else if (targetRole === 'teacher') {
    if (!teacherId) {
      return jsonResponse({ ok: false, code: 'INVALID_TEACHER_ID', message: 'Valid teacherId is required.' }, 400);
    }
    const { data: teacherRow, error: trErr } = await adminClient
      .from('teachers')
      .select('id, full_name, user_id')
      .eq('id', teacherId)
      .maybeSingle();
    if (trErr || !teacherRow) {
      return jsonResponse({ ok: false, code: 'TEACHER_NOT_FOUND', message: 'Teacher record not found.' }, 404);
    }
    if (teacherRow.user_id) {
      return jsonResponse({
        ok: true,
        code: 'ALREADY_LINKED',
        userId: teacherRow.user_id,
        email,
      });
    }
    derivedFullName = derivedFullName || String(teacherRow.full_name || '').trim();
  } else if (!derivedFullName || derivedFullName.length < 2) {
    return jsonResponse(
      { ok: false, code: 'INVALID_FULL_NAME', message: 'Parent full name is required (at least 2 characters).' },
      400
    );
  }

  const redirectTo = isAllowedRedirectUrl(body.redirectTo) ?? 'http://localhost:3000/reset-password';

  // 3. Detect pre-existing account by lowercase email without mutating existing roles or links
  const { data: existingProfile } = await adminClient
    .from('profiles')
    .select('id, email, role')
    .ilike('email', email)
    .maybeSingle();

  let targetUserId: string | null = null;
  let resumed = false;

  if (existingProfile?.id) {
    const { data: existingAuthData } = await adminClient.auth.admin.getUserById(existingProfile.id);
    const meta = existingAuthData?.user?.user_metadata ?? {};
    const neverSignedIn = !existingAuthData?.user?.last_sign_in_at;
    const samePendingTarget =
      existingProfile.role === targetRole &&
      neverSignedIn &&
      ((targetRole === 'student' && meta.invited_for_student_id === studentId) ||
        (targetRole === 'teacher' && meta.invited_for_teacher_id === teacherId) ||
        (targetRole === 'parent' && meta.invited_role === 'parent'));

    if (samePendingTarget) {
      targetUserId = existingProfile.id;
      resumed = true;
    } else {
      return jsonResponse({
        ok: false,
        code: 'EXISTING_ACCOUNT',
        failedStep: 'existing_account',
        email,
        existingRole: existingProfile.role,
        message: 'An account with this email already exists. Review manual linking without altering its role.',
      });
    }
  }

  // 4. Send invitation via Supabase Auth Admin
  if (!resumed) {
    const { data: inviteData, error: inviteErr } = await adminClient.auth.admin.inviteUserByEmail(email, {
      redirectTo,
      data: {
        full_name: derivedFullName,
        invited_role: targetRole,
        ...(studentId ? { invited_for_student_id: studentId } : {}),
        ...(teacherId ? { invited_for_teacher_id: teacherId } : {}),
      },
    });

    if (inviteErr || !inviteData?.user?.id) {
      const msg = inviteErr?.message || 'Failed to send invitation email.';
      if (/already.*registered|already.*exists|email_exists/i.test(msg)) {
        return jsonResponse({
          ok: false,
          code: 'EXISTING_ACCOUNT',
          failedStep: 'existing_account',
          email,
          existingRole: null,
          message: 'An account with this email already exists. Review manual linking without altering its role.',
        });
      }
      return jsonResponse({
        ok: false,
        code: 'INVITE_FAILED',
        failedStep: 'invite',
        message: msg,
      });
    }
    targetUserId = inviteData.user.id;
  }

  if (!targetUserId) {
    return jsonResponse({
      ok: false,
      code: 'INVITE_FAILED',
      failedStep: 'invite',
      message: 'Auth user identifier was not returned after invitation.',
    });
  }

  // 5. Provision public.profiles row on server with requested role
  const { error: profileUpsertErr } = await adminClient
    .from('profiles')
    .upsert(
      {
        id: targetUserId,
        email,
        full_name: derivedFullName,
        role: targetRole,
        phone,
      },
      { onConflict: 'id' }
    );

  if (profileUpsertErr) {
    return jsonResponse({
      ok: false,
      code: 'PROFILE_FAILED',
      failedStep: 'profile',
      userId: targetUserId,
      message: profileUpsertErr.message || 'Failed to provision user profile.',
    });
  }

  // 6. Execute existing atomic linking RPCs under caller's authenticated admin session
  if (targetRole === 'student' && studentId) {
    const { error: linkErr } = await callerClient.rpc('link_student_account', {
      p_student_id: studentId,
      p_user_id: targetUserId,
    });
    if (linkErr) {
      return jsonResponse({
        ok: false,
        code: 'LINK_FAILED',
        failedStep: 'link',
        userId: targetUserId,
        message: linkErr.message || 'Failed to link invited account to student record.',
      });
    }
  } else if (targetRole === 'teacher' && teacherId) {
    const { error: linkErr } = await callerClient.rpc('link_teacher_account', {
      p_teacher_id: teacherId,
      p_user_id: targetUserId,
    });
    if (linkErr) {
      return jsonResponse({
        ok: false,
        code: 'LINK_FAILED',
        failedStep: 'link',
        userId: targetUserId,
        message: linkErr.message || 'Failed to link invited account to teacher record.',
      });
    }
  } else if (targetRole === 'parent' && studentIds.length > 0) {
    for (const cid of studentIds) {
      const { error: linkErr } = await callerClient.rpc('link_parent_student', {
        p_parent_id: targetUserId,
        p_student_id: cid,
      });
      if (linkErr) {
        return jsonResponse({
          ok: false,
          code: 'LINK_FAILED',
          failedStep: 'link',
          userId: targetUserId,
          message: linkErr.message || 'Failed to link invited parent account to child record.',
        });
      }
    }
  }

  return jsonResponse({
    ok: true,
    code: 'INVITED_AND_LINKED',
    role: targetRole,
    userId: targetUserId,
    email,
    resumed,
  });
});
